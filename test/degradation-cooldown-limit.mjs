import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DegradationCooldown } from "../src/degradation-cooldown.mjs";
import { normalizeDegradationCooldown } from "../shared/degradation-cooldown-settings.mjs";

assert.equal(normalizeDegradationCooldown().maxCooldownCount, 0);
assert.equal(normalizeDegradationCooldown({ maxCooldownCount: "2" }).maxCooldownCount, 2);
for (const value of [null, true, false, "", " ", -1, 1.5, Number.MAX_SAFE_INTEGER + 1, [], {}, NaN, Infinity]) {
  assert.throws(() => normalizeDegradationCooldown({ maxCooldownCount: value }), { status: 400 });
}

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "degradation-limit-"));
const filePath = path.join(dir, "state.json"), email = "limit@example.test", other = "other@example.test";
let rule = normalizeDegradationCooldown({ enabled: true, longTerm: true, rotating: true, cooldownMinutes: 1, maxCooldownCount: 2 });
let now = Date.parse("2026-11-30T00:00:00Z"), failPause = true, listings = 0, afterList = () => {};
const rows = new Map([[email, [{ id: "1", enabled: false }, { id: "2", enabled: false }]], [other, [{ id: "3", enabled: true }]]]);
const writes = [];
const options = {
  filePath, getConfig: () => ({ baseUrl: "fixture", adminApiKey: "fixture" }), backendIdentity: c => c.baseUrl,
  getRule: () => rule, getValidity: () => "长效", now: () => now,
  setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => { listings++; afterList(); return structuredClone(rows); },
  request: async (_config, url, request) => {
    const id = url.split("/").at(-2), enabled = JSON.parse(request.body).schedulable;
    const saved = JSON.parse(await fs.readFile(filePath, "utf8")).accounts[email];
    assert(saved.cooldownCount > 0, "count must persist before pause writes");
    if (!enabled && id === "2" && failPause) throw Error("fixture partial pause");
    for (const records of rows.values()) {
      const row = records.find(row => row.id === id);
      if (row) row.enabled = enabled;
    }
    writes.push([id, enabled]);
  },
};
let service = new DegradationCooldown(options);
const round = id => ({ id, status: "mismatch", backend: "fixture" });
const settle = async () => { while (service.running) await service.running; };
const detect = async (id, account = email) => { await service.observeVerdict(account, round(id)); await settle(); };
const expire = async () => { now += 60_001; await service.refresh(); await settle(); };
try {
  service.start();
  await service.observeVerdict(email, { ...round("match"), status: "match" });
  await detect("no-targets");
  assert.equal(service.snapshot(email).cooldownCount, 0);
  rows.get(email).forEach(row => { row.enabled = true; });
  await detect("first");
  assert.equal(service.snapshot(email).cooldownCount, 1);
  assert(service.snapshot(email).lastError);
  failPause = false; await service.refresh(); await settle();
  await Promise.all([detect("first"), detect("diagnostic")]);
  assert.equal(service.snapshot(email).cooldownCount, 1, "retries and in-cooldown diagnostics count once");
  rule = { ...rule, maxCooldownCount: 1 };
  await service.refresh(); await settle();
  assert.equal(service.snapshot(email).paused, true, "lowering the limit must not end an active cooldown");
  await expire();
  const before = writes.length, beforeLists = listings;
  await detect("at-limit");
  assert.equal(writes.length, before);
  assert.equal(listings, beforeLists, "exhausted limit skips listing and scheduling writes");
  assert.equal(service.snapshot(email).limitReached, true);
  rule = { ...rule, maxCooldownCount: 2 };
  await Promise.all([detect("second"), detect("racing-third")]);
  assert.equal(service.snapshot(email).cooldownCount, 2, "concurrent verdicts consume only one remaining slot");
  await service.stop(); service = new DegradationCooldown(options); await service.load();
  assert.equal(service.snapshot(email).cooldownCount, 2);
  service.start(); await settle(); await expire();
  await detect("after-restart");
  assert.equal(service.snapshot(email).paused, false);
  assert(rows.get(email).every(row => row.enabled), "degraded account stays schedulable after limit");
  await detect("independent", other);
  assert.equal(service.snapshot(other).cooldownCount, 1, "limits apply independently per account");
  rule = { ...rule, maxCooldownCount: 0 };
  await detect("unlimited");
  assert.equal(service.snapshot(email).cooldownCount, 3);
  await service.lock(email, () => service.manualOverrideLocked(email, ["1", "2"]));
  assert.equal(service.snapshot(email).cooldownCount, 3, "manual takeover retains history");
  rows.get(email).forEach(row => { row.enabled = true; });
  rule = { ...rule, maxCooldownCount: 4 };
  afterList = () => { rule = { ...rule, maxCooldownCount: 3 }; };
  await detect("limit-edited-during-listing");
  afterList = () => {};
  assert.equal(service.snapshot(email).paused, false, "limit is rechecked after an awaited listing");
  assert.equal(service.snapshot(email).cooldownCount, 3);
  await service.stop();
  const saved = JSON.parse(await fs.readFile(filePath, "utf8"));
  delete saved.accounts[email].cooldownCount;
  await fs.writeFile(filePath, JSON.stringify(saved));
  service = new DegradationCooldown(options); await service.load();
  assert.equal(service.snapshot(email).cooldownCount, 1, "legacy accepted cooldown migrates once");
  assert.equal(JSON.parse(await fs.readFile(filePath, "utf8")).accounts[email].cooldownCount, 1);
  await service.remove(email);
  assert.equal(service.snapshot(email).cooldownCount, 0);
  console.log("DEGRADATION_COOLDOWN_LIMIT_PASS max=2 allows two cooldowns; next mismatch stays schedulable; restart preserves count; per-account isolation; unlimited=0; validation; concurrency; retries; legacy migration; live edits");
} finally { await service.stop(); await fs.rm(dir, { recursive: true, force: true }); }

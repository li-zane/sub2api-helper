import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { OverloadCooldown, normalizeOverloadCooldown } from "../src/overload-cooldown.mjs";
import { normalizeOverloadStrategy } from "../shared/overload-strategy.mjs";
import { recentOperation } from "../web/src/recent-operation.mjs";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "overload-strategies-"));
const email = "strategy@example.test", filePath = path.join(temp, "state.json");
let now = Date.parse("2026-12-05T04:19:00Z"), config = { baseUrl: "fixture-a", adminApiKey: "fixture" };
let settings = { windowMinutes: 15, threshold: 3, cooldownMinutes: 30, strategy: "reduce-concurrency", concurrency: 4 };
let failId = null, blocked = false, listIncomplete = false, listGate, onList;
const rows = [{ id: "1", enabled: true, concurrency: 10 }, { id: "2", enabled: true, concurrency: 2 }, { id: "3", enabled: false, concurrency: 9 }, { id: "4", enabled: true, concurrency: 8 }];
const writes = [];
const options = { filePath, now: () => now, getConfig: () => config, backendIdentity: c => c.baseUrl,
  getSettings: () => settings, isCountBlocked: () => blocked,
  setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => {
    if (listGate) { onList?.(); await listGate; }
    if (listIncomplete) throw Error("incomplete list");
    return new Map([[email, structuredClone(rows)]]);
  },
  request: async (_config, route, req = {}) => {
    const id = /accounts\/(\d+)$/.exec(route)?.[1]; assert(id, "only account requests expected");
    const row = rows.find(r => r.id === id);
    if (req.method !== "PUT") return { data: structuredClone(row) };
    assert.equal(JSON.parse(await fs.readFile(filePath)).accounts[email].concurrencyAdjustment.status, "pending", "intent must precede remote write");
    assert.notEqual(id, failId, "fixture partial failure");
    const body = JSON.parse(req.body); assert.deepEqual(Object.keys(body), ["concurrency"]);
    assert(body.concurrency <= row.concurrency); writes.push([id, body.concurrency]); row.concurrency = body.concurrency;
  } };
let service = new OverloadCooldown(options);
const sample = (count = 3) => {
  const span = settings.windowMinutes * 60000, start = Math.floor(now / span) * span;
  return { config, accountIds: rows.map(r => r.id), windowMinutes: settings.windowMinutes, sampledAt: now,
    point: { start: new Date(start).toISOString(), end: new Date(start + span).toISOString(), count } };
};
const next = () => { now += 15 * 60000; };
const refresh = async () => { await service.running; await service.refresh(); await service.running; };
try {
  assert.deepEqual(normalizeOverloadCooldown({ strategy: "reduce-concurrency", concurrency: "4" }), { windowMinutes: 15, threshold: 10, cooldownMinutes: 60, strategy: "reduce-concurrency", concurrency: 4 });
  for (const bad of [{ strategy: "invalid" }, { strategy: null }, { concurrency: null }, { concurrency: [] }, { concurrency: true }, { concurrency: " " }, { concurrency: 0 }, { concurrency: 10001 }, { concurrency: 1.5 }]) assert.throws(() => normalizeOverloadStrategy(bad));
  service.stopped = false; await service.setEnabled(email, true);
  failId = "4"; await service.observeCounts(email, sample());
  assert.deepEqual(rows.map(r => r.concurrency), [4, 2, 9, 8]);
  assert(rows.every((r, i) => r.enabled === (i !== 2))); assert(!service.isPaused(email));
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, "pending");
  assert.equal(service.snapshot(email).operation, null); assert.match(service.snapshot(email).lastError, /fixture partial failure/);
  assert(!service.countTargets().includes(email));
  await service.stop(); service = new OverloadCooldown(options); await service.load(); service.stopped = false;
  failId = null; await refresh(); assert.deepEqual(rows.map(r => r.concurrency), [4, 2, 9, 4]);
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, "completed");
  assert(service.countTargets().includes(email));
  rows[0].concurrency = 10; now += 1000; await service.observeCounts(email, sample(10));
  assert.equal(rows[0].concurrency, 10, "same bucket must not repeat");
  next(); await service.setEnabled(email, true, { strategy: "reduce-concurrency", concurrency: 1 });
  assert.equal(service.snapshot(email).settings.concurrency, 1);
  failId = "4"; await service.observeCounts(email, sample());
  await service.manualConcurrencyOverride(email, ["4"], async () => { rows[3].concurrency = 7; });
  failId = null; await refresh(); assert.equal(rows[3].concurrency, 7, "manual edit wins over pending retry");
  assert.equal(service.snapshot(email).concurrencyAdjustment.results["4"].manual, true);
  const operation = recentOperation({ createdAt: "2026-01-01", overloadAutoCooldown: service.snapshot(email) });
  assert.equal(operation.type, "overload_concurrency"); assert(operation.text.includes("手动修改优先"));
  next(); rows[0].concurrency = 9; failId = "1"; await service.observeCounts(email, sample());
  config = { ...config, baseUrl: "fixture-b" }; failId = null; await refresh(); assert.equal(rows[0].concurrency, 9);
  assert.match(service.snapshot(email).lastError, /后端已变化/);
  config = { ...config, baseUrl: "fixture-a" }; await service.setEnabled(email, false); await refresh();
  assert.equal(rows[0].concurrency, 9); assert.equal(service.snapshot(email).concurrencyAdjustment.status, "canceled");
  await service.setEnabled(email, true, null); assert.equal(service.snapshot(email).strategyOverride, null);
  blocked = true; next(); await service.observeCounts(email, sample()); assert.equal(rows[0].concurrency, 9); blocked = false;
  listIncomplete = true; await service.observeCounts(email, sample()); assert.equal(rows[0].concurrency, 9); listIncomplete = false;
  now += 1000; await service.observeCounts(email, sample()); assert.equal(rows[0].concurrency, 4);
  // Invalid/unknown remote values never raise concurrency or invent a baseline.
  next(); rows[0].concurrency = null; await service.observeCounts(email, sample());
  assert.match(service.snapshot(email).lastError, /并发值不可用/);
  rows[0].concurrency = 0; await refresh(); assert.equal(rows[0].concurrency, 0);
  next(); rows[0].concurrency = 10; await service.running;
  let releaseList; listGate = new Promise(resolve => { releaseList = resolve; });
  const listing = new Promise(resolve => { onList = resolve; });
  const inflight = service.observeCounts(email, sample()); await listing;
  config = { ...config, baseUrl: "fixture-b" }; releaseList(); await inflight; listGate = null; onList = null;
  assert.equal(rows[0].concurrency, 10, "backend change during listing must prevent mutation");
  config = { ...config, baseUrl: "fixture-a" };
  await service.setEnabled(email, true, { strategy: "cooldown" });
  assert.equal(service.snapshot(email).settings.strategy, "cooldown");
  assert.deepEqual(normalizeOverloadCooldown(), { windowMinutes: 15, threshold: 10, cooldownMinutes: 60 });
  console.log("OVERLOAD_STRATEGIES_PASS validation; global/account override; lower-only; no cooldown/logout; same-bin dedupe; durable partial retry/restart; manual precedence; backend isolation; disabled cancellation; restricted/incomplete-list/unknown-value guards; recent feedback");
} finally { await service.stop(); await fs.rm(temp, { recursive: true, force: true }); }

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DegradationCooldown } from "../src/degradation-cooldown.mjs";
import { normalizeDegradationCooldown } from "../shared/degradation-cooldown-settings.mjs";

assert.equal(normalizeDegradationCooldown().reloginEnabled, false);
assert.equal(normalizeDegradationCooldown().reloginTiming, "end");
for (const input of [{ reloginEnabled: "true" }, { reloginEnabled: null }, { reloginTiming: "middle" }, { reloginTiming: null }])
  assert.throws(() => normalizeDegradationCooldown(input));
for (const timing of ["start", "end"]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "degraded-relogin-")), email = "fixture@example.test";
  let now = Date.parse("2026-12-01T00:00:00Z"), paused = false, dispatched = false;
  let outcome = { status: "pending" }, rule = normalizeDegradationCooldown({ enabled: true, longTerm: true, cooldownMinutes: 2, reloginEnabled: true, reloginTiming: timing });
  const calls = [], requests = [];
  const options = { filePath: path.join(dir, "state.json"), getRule: () => rule, getValidity: () => "长效",
    getConfig: () => ({ baseUrl: "fixture", adminApiKey: "fixture" }), backendIdentity: c => c.baseUrl, now: () => now,
    dispatchPaused: () => dispatched, setTimer: () => ({ unref() {} }), clearTimer: () => {},
    listAccounts: async () => new Map([[email, [{ id: "7", enabled: !paused }]]]),
    request: async (_config, _url, request) => { paused = !JSON.parse(request.body).schedulable; calls.push(paused); },
    prepareRelogin: (_email, request) => { assert(paused, "logout must follow pool pause"); requests.push(request); return outcome; } };
  let service = new DegradationCooldown(options);
  const settle = async () => { await service.running; await service.running; };
  try {
    service.start(); await service.observeVerdict(email, { id: "round-1", status: "mismatch", backend: "fixture" }); await settle();
    const deadline = service.snapshot(email).coolingUntil, requestId = service.accounts.get(email).resetRequestId;
    assert(requestId); assert(paused); assert.equal(requests.length > 0, timing === "start");
    rule = normalizeDegradationCooldown({ enabled: false, reloginEnabled: false, reloginTiming: timing === "start" ? "end" : "start" });
    await service.stop(); service = new DegradationCooldown(options); await service.load(); service.start(); await settle();
    assert.equal(service.snapshot(email).reloginTiming, timing); assert.equal(service.snapshot(email).coolingUntil, deadline);
    assert.equal(service.snapshot(email).cooldownCount, 1);
    if (timing === "start") {
      outcome = { status: "completed" }; await service.refresh(); await settle();
      assert(paused, "start re-login must not resume early"); assert(service.snapshot(email).reloginCompletedAt);
      const before = requests.length; await service.refresh(); await settle(); assert.equal(requests.length, before, "completed re-login repeated");
      await service.stop(); service = new DegradationCooldown(options); await service.load(); service.start(); await settle();
      assert.equal(requests.length, before, "restart repeated completed re-login");
    }
    now += 120_000; dispatched = true; await service.refresh(); await settle(); assert(paused);
    dispatched = false;
    if (timing === "end") {
      outcome = { status: "failed", error: "fixture logout rejected" }; await service.refresh(); await settle();
      assert(paused); assert.equal(service.snapshot(email).phase, "refreshing"); assert.equal(service.snapshot(email).lastError, outcome.error);
      await service.stop(); service = new DegradationCooldown(options); await service.load(); service.start(); await settle(); assert(paused);
      outcome = { status: "completed" };
    }
    await service.refresh(); await settle(); assert.equal(paused, false); assert.equal(service.snapshot(email).paused, false);
    assert(requests.every(r => r.id === requestId), "poll/restart changed durable reset identity");
    assert.deepEqual(calls, [true, false]);
    rule = normalizeDegradationCooldown({ enabled: true, longTerm: true, reloginEnabled: true, reloginTiming: timing }); outcome = { status: "pending" };
    await service.observeVerdict(email, { id: "round-2", status: "mismatch", backend: "fixture" }); await settle();
    await service.lock(email, () => service.manualOverrideLocked(email, ["7"]));
    now += 3_600_000; outcome = { status: "completed" }; await service.refresh(); await settle(); assert(paused, "manual disable must win");
  } finally { await service.stop(); await fs.rm(dir, { recursive: true, force: true }); }
}
console.log("DEGRADATION_RELOGIN_PASS default off; start/end; captured policy; pause-before-reset; no early resume; fixed ID; restart; failure; manual priority; dispatch pause");

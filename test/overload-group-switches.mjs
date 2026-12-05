import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OverloadCooldown, normalizeOverloadCooldown } from '../src/overload-cooldown.mjs';
import { normalizeStateEnabled, resolveOverloadStrategy } from '../shared/overload-strategy.mjs';
import { taskSettingsPatch } from '../web/src/task-settings-form.mjs';

const caps = { mismatchedLongTerm: 1, matchedLongTerm: 6, mismatchedRotation: 2, matchedRotation: 8 };
const keys = Object.keys(caps), enabled = normalizeStateEnabled();
const settings = normalizeOverloadCooldown({ stateConcurrencies: caps, stateEnabled: enabled, threshold: 3 });
const statuses = ['mismatch', 'match', 'mismatch', 'match'], types = ['长效', '长效', '轮转', '轮转'];
for (const bad of [null, [], true, { matchedLongTerm: 'false' }, { mismatchedRotation: 0 }]) assert.throws(() => normalizeStateEnabled(bad));
for (const [i, key] of keys.entries()) {
  const toggles = { ...enabled, [key]: false };
  for (const [j, other] of keys.entries()) assert.equal(resolveOverloadStrategy({ ...settings, stateEnabled: toggles }, statuses[j], types[j]).strategy, other === key ? 'skip' : 'reduce-concurrency');
}
const previous = { overloadAutoCooldown: { stateConcurrencies: caps, stateEnabled: enabled } };
assert.deepEqual(taskSettingsPatch({ overloadAutoCooldown: { stateConcurrencies: { ...caps, matchedLongTerm: 5 }, stateEnabled: { ...enabled, mismatchedRotation: false } } }, previous),
  { overloadAutoCooldown: { stateConcurrencies: { matchedLongTerm: 5 }, stateEnabled: { mismatchedRotation: false } } });
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'group-switches-'));
const email = 'pending@example.test', config = { baseUrl: 'fixture', adminApiKey: 'fixture' };
let now = Date.parse('2026-12-05T04:19:00Z'), current = 10, fail = true;
const writes = [];
const options = { filePath: path.join(dir, 'state.json'), getSettings: () => settings, getConfig: () => config, backendIdentity: c => c.baseUrl,
  getValidity: () => '长效', now: () => now, setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => new Map([[email, [{ id: '1', enabled: true }]]]),
  request: async (_config, _route, req = {}) => {
    if (!req.method) return { data: { concurrency: current } };
    if (fail) throw Error('fixture failure'); current = JSON.parse(req.body).concurrency; writes.push(current);
  } };
let service = new OverloadCooldown(options);
const attach = () => { service.getFingerprintStatus = () => 'mismatch'; service.stopped = false; };
const observe = async () => { now++; const start = Math.floor(now / 900000) * 900000;
  await service.observeCounts(email, { config, accountIds: ['1'], sampledAt: now, windowMinutes: 15, point: { start: new Date(start).toISOString(), end: new Date(start + 900000).toISOString(), count: 3 } }); await service.running; };
try {
  attach(); await service.setEnabled(email, true); await observe();
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, 'pending');
  await service.stop(); service = new OverloadCooldown(options); await service.load(); attach();
  settings.stateEnabled.mismatchedLongTerm = false; fail = false; await service.refresh(); await service.running;
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, 'canceled'); assert.equal(current, 10); assert.equal(writes.length, 0);
  settings.stateEnabled.mismatchedLongTerm = true; await observe(); assert.equal(current, 1);
  console.log('OVERLOAD_GROUP_SWITCHES_PASS four independent booleans; disabled group skips only its category; sparse per-group patches; pending retry canceled after off/restart; reenable applies; validation');
} finally { await service.stop(); await fs.rm(dir, { recursive: true, force: true }); }

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OverloadCooldown, normalizeOverloadCooldown } from '../src/overload-cooldown.mjs';
import { normalizeStateConcurrencies, resolveOverloadStrategy, stateConcurrenciesFor } from '../shared/overload-strategy.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-four-'));
const caps = { mismatchedLongTerm: 1, matchedLongTerm: 6, mismatchedRotation: 2, matchedRotation: 8 };
const settings = normalizeOverloadCooldown({ stateConcurrencies: caps, windowMinutes: 15, threshold: 3, longTerm: false, rotating: false });
const config = { baseUrl: 'fixture', adminApiKey: 'fixture' };
let now = Date.parse('2026-12-05T04:19:00Z'), failId;
const rows = Array.from({ length: 6 }, (_, i) => ({ id: String(i + 1), email: `four-${i}@example.test`, enabled: true, concurrency: 10 }));
const types = new Map(rows.map((r, i) => [r.email, i < 2 ? '长效' : i < 4 || i === 5 ? '轮转' : null]));
const verdicts = new Map(rows.map((r, i) => [r.email, i === 5 ? null : i % 2 ? 'match' : 'mismatch']));
const writes = [];
const options = { filePath: path.join(dir, 'state.json'), getConfig: () => config, backendIdentity: c => c.baseUrl,
  getSettings: () => settings, getValidity: email => types.get(email), now: () => now,
  setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => new Map(rows.map(r => [r.email, [{ ...r }]])),
  request: async (_config, route, req = {}) => {
    assert(!route.includes('schedulable'), 'four concurrency strategies must not cool accounts');
    const row = rows.find(r => r.id === /accounts\/(\d+)/.exec(route)[1]);
    if (!req.method) return { data: { ...row } };
    if (row.id === failId) throw Error('fixture partial failure');
    assert.equal(req.method, 'PUT'); const body = JSON.parse(req.body); assert.deepEqual(Object.keys(body), ['concurrency']);
    writes.push([row.id, body.concurrency]); row.concurrency = body.concurrency;
  } };
let service = new OverloadCooldown(options);
const attach = () => { service.getFingerprintStatus = email => verdicts.get(email); service.stopped = false; };
const observe = async (row, count = 3) => {
  now++; const start = Math.floor(now / 900000) * 900000;
  await service.observeCounts(row.email, { config, accountIds: [row.id], sampledAt: now, windowMinutes: 15,
    point: { start: new Date(start).toISOString(), end: new Date(start + 900000).toISOString(), count } });
  await service.running;
};
const refresh = async () => { await service.running; await service.refresh(); await service.running; };
try {
  for (const raw of [null, [], {}, { ...caps, matchedLongTerm: '' }, { ...caps, matchedRotation: true }, { ...caps, mismatchedRotation: 0 }, { ...caps, mismatchedLongTerm: 10001 }]) assert.throws(() => normalizeStateConcurrencies(raw));
  assert.deepEqual(normalizeStateConcurrencies({ ...caps, matchedLongTerm: '6' }), caps);
  assert.equal(resolveOverloadStrategy(settings, 'mismatch', '长效').concurrency, 1);
  assert.equal(resolveOverloadStrategy(settings, 'match', '长效').concurrency, 6);
  assert.equal(resolveOverloadStrategy(settings, 'mismatch', '轮转').concurrency, 2);
  assert.equal(resolveOverloadStrategy(settings, 'match', '轮转').concurrency, 8);
  assert.equal(resolveOverloadStrategy(settings, 'match', null).strategy, 'skip');
  assert.equal(resolveOverloadStrategy(settings, null, '长效').strategy, 'skip');
  assert.deepEqual(stateConcurrenciesFor({ strategy: 'reduce-concurrency', concurrency: 3 }), { mismatchedLongTerm: 3, matchedLongTerm: 3, mismatchedRotation: 3, matchedRotation: 3 });
  attach(); for (const row of rows) await service.setEnabled(row.email, true);
  for (const row of rows) await observe(row, 2); assert.equal(writes.length, 0);
  for (const row of rows) await observe(row);
  assert.deepEqual(rows.map(r => r.concurrency), [1, 6, 2, 8, 10, 10]);
  assert(rows.every(r => r.enabled)); assert(rows.every(r => !service.isPaused(r.email)));
  assert.deepEqual(rows.slice(0, 4).map(r => service.snapshot(r.email).concurrencyAdjustment.stateKey), Object.keys(caps));
  assert.equal(service.snapshot(rows[4].email).concurrencyAdjustment, null);
  const previous = writes.length; await observe(rows[0]); assert.equal(writes.length, previous);
  now += 900000; rows[0].concurrency = 10; failId = '1'; await observe(rows[0]);
  assert.equal(service.snapshot(rows[0].email).concurrencyAdjustment.status, 'pending');
  await service.stop(); service = new OverloadCooldown(options); await service.load(); attach();
  types.set(rows[0].email, '轮转'); failId = null; await refresh(); assert.equal(rows[0].concurrency, 10);
  assert.equal(service.snapshot(rows[0].email).concurrencyAdjustment.status, 'canceled');
  await observe(rows[0]); assert.equal(rows[0].concurrency, 2);
  const own = { ...caps, matchedLongTerm: 3 };
  now += 900000; rows[1].concurrency = 10;
  await service.setEnabled(rows[1].email, true, { stateConcurrencies: own }); await observe(rows[1]); assert.equal(rows[1].concurrency, 6, 'group rule takes precedence over retired account overrides');
  assert.equal(service.snapshot(rows[1].email).strategyOverride, null);
  assert.equal(service.snapshot(rows[3].email).settings.stateConcurrencies.matchedLongTerm, 6);
  await service.setEnabled(rows[1].email, true, null);
  now += 900000; rows[1].concurrency = 2; await observe(rows[1]); assert.equal(rows[1].concurrency, 2, 'lower current concurrency is preserved');
  console.log('OVERLOAD_FOUR_PASS threshold-only; degraded-long=1 normal-long=6 degraded-rotation=2 normal-rotation=8; no selectors/cooldown; unknown skips; group rules override retired account settings; validation; lower-only; dedupe; type-change cancels stale retry after restart');
} finally { await service.stop(); await fs.rm(dir, { recursive: true, force: true }); }

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OverloadCooldown, normalizeOverloadCooldown } from '../src/overload-cooldown.mjs';
import { normalizeOverloadStrategy, resolveOverloadStrategy, defaultFingerprintStrategies } from '../shared/overload-strategy.mjs';
import { recentOperation } from '../web/src/recent-operation.mjs';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-verdict-'));
let now = Date.parse('2026-12-05T04:19:00Z');
const config = { baseUrl: 'fixture', adminApiKey: 'fixture' };
const settings = normalizeOverloadCooldown({ windowMinutes: 15, threshold: 3, cooldownMinutes: 30, strategy: 'by-fingerprint', fingerprintStrategies: defaultFingerprintStrategies() });
const emails = ['normal@example.test', 'degraded@example.test', 'unknown@example.test'];
const verdicts = new Map([[emails[0], 'match'], [emails[1], 'mismatch']]);
const rows = emails.map((email, index) => ({ email, id: String(index + 1), enabled: true, concurrency: 10 }));
const writes = []; let failId = null, gate = null, onList, readGate, onRead;
const options = { filePath: path.join(temp, 'state.json'), now: () => now, getConfig: () => config, backendIdentity: c => c.baseUrl,
  getSettings: () => settings, setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => {
    if (gate) { onList?.(); await gate; }
    return new Map(rows.map(row => [row.email, [structuredClone(row)]]));
  },
  request: async (_config, route, req = {}) => {
    const id = /accounts\/(\d+)/.exec(route)[1], row = rows.find(r => r.id === id);
    if (!req.method) { if (readGate) { onRead?.(); await readGate; } return { data: { ...row } }; }
    if (req.method === 'PUT') {
      if (id === failId) throw Error('fixture write failed');
      const value = JSON.parse(req.body).concurrency; assert(value <= row.concurrency);
      row.concurrency = value; writes.push([id, value]);
    } else { row.enabled = JSON.parse(req.body).schedulable; writes.push([id, row.enabled]); }
  } };
let service = new OverloadCooldown(options);
const attach = () => { service.getFingerprintStatus = email => verdicts.get(email); service.stopped = false; };
const sample = (email, count = 3) => {
  const start = Math.floor(now / 900000) * 900000;
  return { config, accountIds: [rows.find(r => r.email === email).id], sampledAt: now, windowMinutes: 15,
    point: { start: new Date(start).toISOString(), end: new Date(start + 900000).toISOString(), count } };
};
const observe = async (email, count = 3) => { now++; await service.observeCounts(email, sample(email, count)); await service.running; };
const refresh = async () => { await service.running; await service.refresh(); await service.running; };
try {
  assert.equal(settings.fingerprintStrategies.match.concurrency, 4);
  for (const fingerprintStrategies of [null, [], {}, { ...defaultFingerprintStrategies(), match: { strategy: 'by-fingerprint', concurrency: 2 } }, { ...defaultFingerprintStrategies(), mismatch: { strategy: 'reduce-concurrency', concurrency: -1 } }]) {
    assert.throws(() => normalizeOverloadStrategy({ strategy: 'by-fingerprint', fingerprintStrategies }));
  }
  assert.equal(resolveOverloadStrategy(settings, 'match').concurrency, 4);
  assert.equal(resolveOverloadStrategy(settings, 'mismatch').concurrency, 1);
  for (const status of [null, undefined, 'unknown', 'error']) assert.equal(resolveOverloadStrategy(settings, status).fingerprintStatus, 'unknown');
  attach(); for (const email of emails) await service.setEnabled(email, true);
  for (const email of emails) await observe(email, 2);
  assert.deepEqual(rows.map(r => r.concurrency), [10, 10, 10]); assert.equal(writes.length, 0, 'verdict alone must not apply overload policy');
  for (const email of emails) await observe(email);
  assert.deepEqual(rows.map(r => r.concurrency), [4, 1, 10]); assert.deepEqual(rows.map(r => r.enabled), [true, true, false]);
  assert.equal(service.snapshot(emails[0]).concurrencyAdjustment.fingerprintStatus, 'match');
  assert.equal(service.snapshot(emails[1]).concurrencyAdjustment.fingerprintStatus, 'mismatch');
  assert.equal(service.snapshot(emails[2]).operation.fingerprintStatus, 'unknown');
  assert(recentOperation({ createdAt: '2026-01-01', overloadAutoCooldown: service.snapshot(emails[1]) }).text.includes('已降智'));
  const count = writes.length; await observe(emails[0]); assert.equal(writes.length, count, 'same branch must dedupe');
  verdicts.set(emails[0], 'mismatch'); await observe(emails[0]); assert.equal(rows[0].concurrency, 1, 'new verdict selects its own cap in the same bucket');
  now += 900000; rows[0].concurrency = 10; verdicts.set(emails[0], 'match'); failId = '1'; await observe(emails[0]);
  assert.equal(service.snapshot(emails[0]).concurrencyAdjustment.status, 'pending');
  await service.stop(); service = new OverloadCooldown(options); await service.load(); attach();
  verdicts.set(emails[0], 'mismatch'); failId = null; await refresh();
  assert.equal(rows[0].concurrency, 10, 'stale branch must cancel after restart');
  assert.equal(service.snapshot(emails[0]).concurrencyAdjustment.status, 'canceled');
  await observe(emails[0]); assert.equal(rows[0].concurrency, 1);
  now += 900000; verdicts.set(emails[0], 'match'); rows[0].concurrency = 10;
  let release; gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { onList = resolve; });
  now++; const inflight = service.observeCounts(emails[0], sample(emails[0])); await entered;
  verdicts.set(emails[0], 'mismatch'); release(); await inflight; gate = null;
  assert.equal(rows[0].concurrency, 10, 'verdict change during listing prevents old-branch writes');
  await observe(emails[0]); assert.equal(rows[0].concurrency, 1);
  now += 900000; rows[0].concurrency = 10; verdicts.set(emails[0], 'match');
  const override = { strategy: 'by-fingerprint', fingerprintStrategies: { ...defaultFingerprintStrategies(), match: { strategy: 'reduce-concurrency', concurrency: 2 } } };
  await service.setEnabled(emails[0], true, override); await observe(emails[0]); assert.equal(rows[0].concurrency, 2);
  assert.equal(service.snapshot(emails[1]).settings.fingerprintStrategies.match.concurrency, 4, 'per-account branch must not change global rule');
  await service.setEnabled(emails[0], true, null);
  now += 900000; rows[0].concurrency = 10;
  let releaseRead; readGate = new Promise(resolve => { releaseRead = resolve; });
  const reading = new Promise(resolve => { onRead = resolve; });
  const duringRead = observe(emails[0]); await reading;
  verdicts.set(emails[0], 'mismatch'); releaseRead(); await duringRead; readGate = null;
  assert.equal(rows[0].concurrency, 10, 'verdict change during account read prevents stale write');
  await refresh(); await observe(emails[0]); assert.equal(rows[0].concurrency, 1);
  verdicts.delete(emails[0]);
  assert.equal(service.snapshot(emails[0]).effectiveStrategy.fingerprintStatus, 'unknown');
  console.log('OVERLOAD_FINGERPRINT_PASS threshold-only; match=4 mismatch=1 unknown=cooldown; independent branches; same-branch dedupe; verdict transitions; partial failure/restart; stale-branch cancellation; in-flight verdict race; account override; feedback');
} finally { await service.stop(); await fs.rm(temp, { recursive: true, force: true }); }

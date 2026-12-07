import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OverloadCooldown } from '../src/overload-cooldown.mjs';
import { normalizeStateStrategies, stateStrategiesFor } from '../shared/overload-strategy.mjs';
import { policyToDraft, draftToPolicy, validatePolicyDraft } from '../web/src/fingerprint-pool-policy.mjs';
import { recentOperation } from '../web/src/recent-operation.mjs';

const groups = stateStrategiesFor({ strategy: 'reduce-concurrency', concurrency: 2 });
groups.matchedLongTerm.reductionMinutes = 5;
assert.equal(normalizeStateStrategies(groups).matchedLongTerm.reductionMinutes, 5);
for (const reductionMinutes of [-1, 43201, true, '', ' ', null, 1.2, []]) {
  assert.throws(() => normalizeStateStrategies({ ...groups, matchedLongTerm: { ...groups.matchedLongTerm, reductionMinutes } }));
}
const draft = policyToDraft({ overload: groups });
assert.equal(draft.overload.matchedLongTerm.reductionMinutes, '5');
assert.equal(draftToPolicy(draft).overload.matchedLongTerm.reductionMinutes, 5);
draft.overload.matchedLongTerm.reductionMinutes = '-1';
assert.equal(validatePolicyDraft(draft).firstErrorField, 'overload.matchedLongTerm.reductionMinutes');
draft.overload.matchedLongTerm.reductionMinutes = '0';
assert.equal(validatePolicyDraft(draft).valid, true);
assert.equal(draftToPolicy(draft).overload.matchedLongTerm.reductionMinutes, 0);
const original = stateStrategiesFor({ strategy: 'reduce-concurrency', concurrency: 2 });
assert.equal(Object.hasOwn(normalizeStateStrategies(original).matchedLongTerm, 'reductionMinutes'), false, 'legacy durations stay absent');

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-duration-'));
let now = Date.parse('2026-12-06T04:19:00Z'), backend = 'a', blocked = false, fail = null, failAfterWrite = false;
const rows = new Map(), writes = [], timers = [];
let timerCallback;
for (let i = 1; i <= 8; i++) rows.set(String(i), { id: String(i), email: `duration-${i}@example.test`, concurrency: i === 8 ? 1 : 10, enabled: true });
const settings = { windowMinutes: 15, threshold: 3, cooldownMinutes: 30, strategy: 'cooldown', stateStrategies: groups };
const options = { filePath: path.join(root, 'state.json'), now: () => now,
  getConfig: () => ({ baseUrl: backend, adminApiKey: 'fixture' }), backendIdentity: c => c.baseUrl,
  getSettings: () => settings, getValidity: () => '长效', isCountBlocked: () => blocked,
  getMonitoringSettings: () => ({ intervalMs: 60000, concurrency: 1 }),
  setTimer: (callback, delay) => { timerCallback = callback; timers.push(delay); return { unref() {} }; }, clearTimer() {},
  listAccounts: async () => {
    const mapping = new Map();
    for (const row of rows.values()) mapping.set(row.email, [...(mapping.get(row.email) || []), { ...row }]);
    return mapping;
  },
  request: async (_config, route, request = {}) => {
    const id = /accounts\/(\d+)$/.exec(route)?.[1]; assert(id, 'only concurrency requests expected');
    const row = rows.get(id);
    if (!request.method) return { data: { ...row } };
    const value = JSON.parse(request.body).concurrency;
    if (value < row.concurrency) {
      const data = JSON.parse(await fs.readFile(options.filePath));
      assert.equal(data.accounts[row.email].concurrencyRestoration.results[id].previous, row.concurrency, 'baseline must precede lower write');
    }
    if (fail === id && !failAfterWrite) throw Error('fixture write failed');
    row.concurrency = value; writes.push({ id, value });
    if (fail === id && failAfterWrite) throw Error('fixture lost response');
    return { data: {} };
  } };
let service;
const attach = async () => { service = new OverloadCooldown(options); await service.load(); service.getFingerprintStatus = () => 'match'; service.stopped = false; };
const refresh = async () => { await service.running; await service.refresh(); await service.running; };
const observe = async (id, ids = [id]) => {
  now++; const start = Math.floor(now / 900000) * 900000;
  await service.observeCounts(rows.get(id).email, { config: options.getConfig(), accountIds: ids, sampledAt: now, windowMinutes: 15,
    point: { start: new Date(start).toISOString(), end: new Date(start + 900000).toISOString(), count: 3 } }); await service.running;
};
try {
  await attach();
  for (const row of rows.values()) await service.setEnabled(row.email, true);
  for (const id of ['1', '2', '3', '4', '5', '8']) await observe(id);
  assert.equal(rows.get('1').concurrency, 2);
  assert.equal(service.snapshot(rows.get('8').email).concurrencyRestoration, null, 'already lower value must not create a restore');
  const deadline = service.snapshot(rows.get('1').email).concurrencyRestoration.results['1'].until;
  assert.equal(Date.parse(deadline) - Date.parse(service.snapshot(rows.get('1').email).concurrencyAdjustment.startedAt), 300000);
  assert(timers.some(delay => delay > 299000 && delay <= 300000), 'nearest expiry timer missing');
  now += 60000; await observe('1');
  assert.equal(service.snapshot(rows.get('1').email).concurrencyRestoration.results['1'].until, deadline, 'repeated counts must not extend duration');
  await service.manualConcurrencyOverride(rows.get('2').email, ['2'], async () => { rows.get('2').concurrency = 2; });
  rows.get('3').concurrency = 5; // External newer policy, detected by readback.
  await service.setEnabled(rows.get('4').email, false);
  await service.stop(); await attach();
  assert.equal(service.snapshot(rows.get('1').email).concurrencyRestoration.results['1'].until, deadline);
  now += 5 * 60000; backend = 'b'; await refresh();
  assert.equal(rows.get('1').concurrency, 2, 'backend switch must never restore against a different backend');
  backend = 'a'; blocked = true; await refresh();
  assert.equal(rows.get('1').concurrency, 2); assert(timers.at(-1) >= 60000, 'blocked expiry must retry at normal cadence');
  blocked = false; fail = '5'; failAfterWrite = true; await refresh();
  assert.equal(rows.get('1').concurrency, 10);
  assert.equal(rows.get('2').concurrency, 2, 'same-value manual edit wins');
  assert.equal(rows.get('3').concurrency, 5, 'external edit wins');
  assert.equal(rows.get('4').concurrency, 10, 'disabled feature still completes original timed restoration');
  assert.equal(service.snapshot(rows.get('3').email).concurrencyRestoration.results['3'].status, 'superseded');
  assert.equal(service.snapshot(rows.get('5').email).concurrencyRestoration.results['5'].status, 'pending');
  await service.stop(); await attach(); fail = null; await refresh();
  assert.equal(service.snapshot(rows.get('5').email).concurrencyRestoration.results['5'].status, 'restored');
  assert.equal(writes.filter(w => w.id === '5' && w.value === 10).length, 1, 'lost restore response must not repeat raise');
  const feedback = recentOperation({ createdAt: '2026-01-01', overloadAutoCooldown: service.snapshot(rows.get('1').email) });
  assert.equal(feedback.result, '已恢复');
  const before = writes.length; await observe('1'); assert.equal(writes.length, before, 'same bucket must not re-reduce after restore');

  // An uncertain reduction retains the original baseline across retries/restart.
  fail = '6'; failAfterWrite = true; await observe('6');
  assert.equal(rows.get('6').concurrency, 2);
  await service.stop(); await attach(); fail = null; await refresh();
  assert.equal(service.snapshot(rows.get('6').email).concurrencyRestoration.results['6'].previous, 10);
  assert.equal(writes.filter(w => w.id === '6' && w.value === 2).length, 1);
  now += 6 * 60000; await refresh(); assert.equal(rows.get('6').concurrency, 10);
  // A failed lower write retries before the deadline and still restores 10.
  fail = '7'; failAfterWrite = false; await observe('7');
  assert.equal(rows.get('7').concurrency, 10); fail = null; await refresh(); assert.equal(rows.get('7').concurrency, 2);
  now += 6 * 60000; await refresh(); assert.equal(rows.get('7').concurrency, 10);
  now += 15 * 60000; groups.matchedLongTerm.reductionMinutes = 43200; await observe('1');
  await refresh(); assert.equal(timers.at(-1), 2_147_483_647, 'long durations must not overflow the Node timer');
  groups.matchedLongTerm.reductionMinutes = 1;
  rows.set('9', { id: '9', email: 'multi@example.test', concurrency: 10, enabled: true });
  rows.set('10', { id: '10', email: 'multi@example.test', concurrency: 7, enabled: true });
  await service.setEnabled('multi@example.test', true); await observe('9', ['9', '10']);
  assert.deepEqual([rows.get('9').concurrency, rows.get('10').concurrency], [2, 2]);
  now += 2 * 60000; fail = '10'; failAfterWrite = false; await refresh();
  assert.equal(rows.get('9').concurrency, 10); assert.equal(rows.get('10').concurrency, 2);
  await service.stop(); await attach(); fail = null; await refresh();
  assert.equal(rows.get('10').concurrency, 7, 'each pool row restores its own baseline');
  assert.equal(writes.filter(w => w.id === '9' && w.value === 10).length, 1, 'partial restore must not repeat completed rows');

  // The scheduled callback restores at the deadline without another count sample.
  rows.set('11', { id: '11', email: 'timer@example.test', concurrency: 10, enabled: true });
  await service.setEnabled('timer@example.test', true); await observe('11'); await refresh();
  const exactDeadline = Date.parse(service.snapshot('timer@example.test').concurrencyRestoration.results['11'].until);
  now = exactDeadline - 1; await refresh();
  assert.equal(rows.get('11').concurrency, 2, 'must retain reduced concurrency before the deadline');
  now = exactDeadline; timerCallback(); await service.running;
  assert.equal(rows.get('11').concurrency, 10, 'timer callback must restore at the exact deadline without polling counts');
  assert.equal(service.snapshot('timer@example.test').concurrencyRestoration.results['11'].status, 'restored');
  console.log('OVERLOAD_DEADLINE_TIMER_PASS before-deadline=2; exact-deadline=10; status=restored; no new overload sample');
  console.log('OVERLOAD_DURATION_PASS validation/legacy; durable baseline/deadline; nearest timer; no extension; restart; restore retry/lost response; lower retry/lost response; manual/external precedence; backend isolation; blocked cadence; disable retains deadline; lower-only; old-bin guard; feedback');
} finally { await service?.stop(); await fs.rm(root, { recursive: true, force: true }); }

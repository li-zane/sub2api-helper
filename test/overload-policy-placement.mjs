import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultOverloadSettings, normalizeStateStrategies, resolveOverloadStrategy, stateStrategiesFor } from '../shared/overload-strategy.mjs';
import { draftToPolicy, policyToDraft, validatePolicyDraft, validateAndSerializeAllProfilePolicies } from '../web/src/fingerprint-pool-policy.mjs';
import { OverloadCooldown } from '../src/overload-cooldown.mjs';

const defaults = { strategy: 'reduce-concurrency', concurrency: 3, cooldownMinutes: 30 };
const groups = stateStrategiesFor(defaults);
groups.matchedLongTerm.concurrency = 4;
groups.mismatchedLongTerm = { enabled: true, strategy: 'cooldown', concurrency: 1, cooldownMinutes: 7 };
groups.matchedRotation.enabled = false;
groups.mismatchedRotation = { enabled: true, strategy: 'cooldown', concurrency: 1, cooldownMinutes: 11 };
assert.deepEqual(normalizeStateStrategies(groups), groups);
const settings = { ...defaults, stateStrategies: groups };
assert.equal(resolveOverloadStrategy(settings, 'match', '长效').concurrency, 4);
assert.equal(resolveOverloadStrategy(settings, 'mismatch', '长效').cooldownMinutes, 7);
assert.equal(resolveOverloadStrategy(settings, 'match', '轮转').strategy, 'skip');
assert.equal(resolveOverloadStrategy(settings, 'mismatch', '轮转').cooldownMinutes, 11);
assert.equal(resolveOverloadStrategy(settings, null, '长效').concurrency, 3);
assert.equal(resolveOverloadStrategy({ ...settings, strategy: 'cooldown' }, 'match', null).strategy, 'cooldown');
for (const patch of [{ enabled: 'yes' }, { strategy: 'other' }, { concurrency: 0 }, { cooldownMinutes: 0 }, { cooldownMinutes: true }, { cooldownMinutes: 43201 }]) {
  assert.throws(() => normalizeStateStrategies({ ...groups, matchedLongTerm: { ...groups.matchedLongTerm, ...patch } }));
}
const legacy = stateStrategiesFor({ stateConcurrencies: { matchedLongTerm: 6, mismatchedLongTerm: 1, matchedRotation: 8, mismatchedRotation: 2 }, stateEnabled: { matchedRotation: false } });
assert.equal(legacy.matchedLongTerm.concurrency, 6);
assert.equal(legacy.matchedRotation.enabled, false);
assert.equal(legacy.mismatchedRotation.strategy, 'reduce-concurrency');
const legacyDefaults = { cooldownMinutes: 360, rotating: false, stateConcurrencies: { matchedLongTerm: 4, mismatchedLongTerm: 1, matchedRotation: 4, mismatchedRotation: 1 }, stateEnabled: { matchedRotation: false } };
const fallback = defaultOverloadSettings(legacyDefaults);
assert.equal(resolveOverloadStrategy(fallback, 'mismatch', '轮转').strategy, 'cooldown');
assert.equal(fallback.rotating, undefined, 'retired type switch cannot block the displayed default');
assert.equal(resolveOverloadStrategy(defaultOverloadSettings({ ...legacyDefaults, strategy: 'cooldown' }), 'match', '长效').strategy, 'cooldown');
assert.equal(resolveOverloadStrategy(defaultOverloadSettings({ ...legacyDefaults, strategy: 'reduce-concurrency', concurrency: 3 }), 'match', '长效').concurrency, 3);
assert(Object.values(stateStrategiesFor(fallback)).every(rule => rule.enabled && rule.strategy === 'cooldown' && rule.cooldownMinutes === 360), 'unsaved PlanType editor must initialize from the current default');
assert.equal(legacyDefaults.stateEnabled.matchedRotation, false, 'resolving defaults must not rewrite saved legacy data');
assert.deepEqual(defaultOverloadSettings({ cooldownMinutes: 30, longTerm: false }), { cooldownMinutes: 30, longTerm: false }, 'standalone legacy type switches retain their API behavior');
assert.equal(resolveOverloadStrategy({ ...fallback, stateStrategies: groups }, 'match', '长效').concurrency, 4, 'saved PlanType rule wins');
console.log('OVERLOAD_DEFAULT_FALLBACK_PASS implicit/explicit cooldown; explicit reduction target; retired group switches; editor defaults; saved PlanType precedence; legacy data preserved');

const draft = policyToDraft({ overload: groups });
assert.deepEqual(draftToPolicy(draft).overload, groups);
draft.overload.mismatchedLongTerm.cooldownMinutes = '0';
assert.equal(validatePolicyDraft(draft).firstErrorField, 'overload.mismatchedLongTerm.cooldownMinutes');
const serialized = validateAndSerializeAllProfilePolicies({ profiles: [{ id: 'a' }, { id: 'b' }], availablePlanTypes: ['free'], draftsByProfileId: { b: { free: draft } } });
assert.equal(serialized.valid, false);
assert.equal(serialized.error.profileId, 'b', 'validation includes inactive profile');
draft.overload.mismatchedLongTerm.enabled = false;
assert.equal(validatePolicyDraft(draft).valid, true);
assert.equal(draftToPolicy(draft).overload.mismatchedLongTerm.cooldownMinutes, 60, 'invalid inactive field normalizes to valid dormant value');
assert.equal(draft.overload.mismatchedLongTerm.cooldownMinutes, '0', 'serialization leaves editing state intact');

// A failed reduction must not be replayed after its group changes to cooldown.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-placement-'));
let now = Date.parse('2026-12-06T04:19:00Z'), fail = true, concurrency = 10, enabled = true;
const email = 'fixture@example.test', config = { baseUrl: 'fixture', adminApiKey: 'fixture' };
const options = { filePath: path.join(root, 'state.json'), getConfig: () => config, backendIdentity: c => c.baseUrl,
  getSettings: () => ({ ...settings, threshold: 3, windowMinutes: 15 }), getValidity: () => '长效',
  now: () => now, setTimer: () => ({ unref() {} }), clearTimer() {},
  listAccounts: async () => new Map([[email, [{ id: '1', enabled }]]]),
  request: async (_config, route, request = {}) => {
    if (!request.method) return { data: { concurrency } };
    if (fail) throw Error('fixture transient failure');
    const body = JSON.parse(request.body);
    if (route.endsWith('/schedulable')) enabled = body.schedulable;
    else concurrency = body.concurrency;
    return { data: {} };
  } };
let service = new OverloadCooldown(options);
const attach = () => { service.stopped = false; service.getFingerprintStatus = () => 'match'; };
const observe = async () => {
  now++; const start = Math.floor(now / 900000) * 900000;
  await service.observeCounts(email, { config, accountIds: ['1'], sampledAt: now, windowMinutes: 15,
    point: { start: new Date(start).toISOString(), end: new Date(start + 900000).toISOString(), count: 3 } });
  await service.running;
};
try {
  attach(); await service.setEnabled(email, true); await observe();
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, 'pending');
  await service.stop();
  groups.matchedLongTerm = { enabled: true, strategy: 'cooldown', concurrency: 4, cooldownMinutes: 9 };
  fail = false; service = new OverloadCooldown(options); await service.load(); attach();
  await service.refresh(); await service.running;
  assert.equal(service.snapshot(email).concurrencyAdjustment.status, 'canceled');
  assert.equal(concurrency, 10);
  await observe();
  assert.equal(enabled, false);
  assert.equal(service.snapshot(email).operation.cooldownMinutes, 9);
  now += 10 * 60000; await service.refresh(); await service.running;
  assert.equal(enabled, true);
  assert.equal(service.snapshot(email).operation.status, 'completed');
  console.log('OVERLOAD_POLICY_PLACEMENT_PASS four independent actions; default fallback; disabled skip; legacy caps; validation across profiles; draft roundtrip; pending reduction canceled after strategy change/restart; group cooldown duration/resume');
} finally { await service.stop(); await fs.rm(root, { recursive: true, force: true }); }

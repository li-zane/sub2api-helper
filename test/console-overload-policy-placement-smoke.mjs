import './legacy-import-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OVERLOAD_MESSAGE } from '../src/overload-monitor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-fingerprint-http-'));
const fourStates = true;
const defaultFallback = process.argv.includes('--default-fallback');
const legacyCaps = { mismatchedLongTerm: 1, matchedLongTerm: 4, mismatchedRotation: 1, matchedRotation: 4 };
const accounts = (fourStates ? ['normal-long', 'degraded-long', 'normal-rotation', 'degraded-rotation', 'missing-type', 'unknown'] : ['normal', 'degraded', 'unknown']).map((name, index) => ({ id: index + 1, name: `${name}@example.test`, platform: 'openai', type: 'oauth', status: 'active', schedulable: true,
  concurrency: 10, priority: 9, extra: {}, group_ids: [], credentials: { email: `${name}@example.test`, plan_type: 'free', access_token: `fixture-${name}` } }));
let child, headers, logs = '', overloaded = false, samples = 0;
const writes = [];
const pool = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const url = new URL(req.url, 'http://fixture');
  res.setHeader('content-type', 'application/json');
  const send = data => res.end(JSON.stringify({ data }));
  if (url.pathname === '/responses') {
    samples++; const answer = req.headers.authorization?.startsWith('Bearer fixture-normal') ? '最终答案：21' : '最终答案：22';
    res.setHeader('content-type', 'text/event-stream');
    return res.end([{ type: 'response.output_text.delta', delta: answer }, { type: 'response.completed', response: {} }].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  }
  if (url.pathname === '/api/v1/admin/accounts') return send({ items: accounts, pages: 1, total: accounts.length });
  const account = accounts.find(account => url.pathname === `/api/v1/admin/accounts/${account.id}`);
  if (account) {
    if (req.method === 'PUT') {
      const body = JSON.parse(raw);
      assert(Object.keys(body).every(key => key === 'concurrency' || fourStates && key === 'notes'));
      if (Object.hasOwn(body, 'concurrency')) writes.push({ id: account.id, ...body });
      Object.assign(account, body);
    }
    return send(account);
  }
  if (url.pathname.includes('/schedulable')) { const id = Number(url.pathname.split('/')[5]); const row = accounts.find(a => a.id === id); assert(row); Object.assign(row, JSON.parse(raw)); writes.push({ id, schedulable: row.schedulable }); return send(row); }
  if (url.pathname.includes('/ops/upstream-errors')) {
    const created_at = new Date(Date.parse(url.searchParams.get('end_time')) - 1).toISOString();
    const rows = overloaded && url.searchParams.get('status_codes').split(',').includes('503')
      ? Array.from({ length: 3 }, (_, i) => ({ id: Number(url.searchParams.get('account_id')) * 10 + i, account_id: Number(url.searchParams.get('account_id')), status_code: 503, message: OVERLOAD_MESSAGE, created_at })) : [];
    return send({ items: rows, total: rows.length });
  }
  if (url.pathname.includes('/ops/requests')) return send({ items: [], total: 0 });
  return send([]);
});
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
await listen(pool); const slot = http.createServer(); await listen(slot); const port = slot.address().port; await new Promise(resolve => slot.close(resolve));
const base = `http://127.0.0.1:${port}`, poolUrl = `http://127.0.0.1:${pool.address().port}`;
const waitFor = async predicate => {
  for (const end = Date.now() + 20000; Date.now() < end;) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw Error('overload fingerprint fixture timeout\n' + logs);
};
async function start() {
  child = spawn(process.execPath, ['src/console-server.mjs', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_ENV: 'test', ONBOARDING_OUTPUT_ROOT: output, LOCALAPPDATA: output,
      SUB2API_MONITOR_ENABLED: '0', TOSUB2_FINGERPRINT_TEST_URL: poolUrl + '/responses' },
  });
  child.stdout.on('data', data => logs += data); child.stderr.on('data', data => logs += data);
  await waitFor(async () => { try { const data = await (await fetch(base + '/api/bootstrap')).json(); headers = { 'content-type': 'application/json', 'x-console-token': data.token }; return Boolean(data.token); } catch { return false; } });
}
async function stop() { if (child && child.exitCode === null) { const done = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM'); await done; } }
async function api(route, body, expected = 200) {
  const r = await fetch(base + route, { headers, method: body === undefined ? 'GET' : 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await r.json(); assert.equal(r.status, expected, JSON.stringify(data)); return data;
}
async function job(email) { return (await api('/api/jobs')).jobs.find(job => job.email === email); }
async function check(email, expected) {
  const current = await job(email); await api(`/api/jobs/${current.id}/model-fingerprint/check`, {}, 202);
  await waitFor(async () => { const state = (await job(email)).modelFingerprint; return state.phase === 'idle' && state.result?.status === expected; });
}
try {
  await start(); await api('/api/sub2api/settings', { config: { baseUrl: poolUrl, adminApiKey: 'fixture-key' } });
  await api('/api/sub2api/account-status?refresh=1');
  await api('/api/model-fingerprint/settings', { settings: { models: ['fixture-model'], enabledPlanTypes: [], candyRetries: 1, candyRetryDelaySeconds: 1, testSequence: { first: 'candy', fingerprint: 0, candy: 1 } } });
  for (const [index, account] of accounts.entries()) {
    const j = await job(account.name);
    if (index !== 4) await api(`/api/jobs/${j.id}/remark`, { remark: `[时效] ${index < 2 || index === 5 ? '长效' : '轮转'}。` });
  }
  await api('/api/task-settings', { overloadAutoCooldown: {
    ...(defaultFallback ? { stateConcurrencies: legacyCaps, rotating: false,
      stateEnabled: Object.fromEntries(Object.keys(legacyCaps).map(key => [key, true])) } : { strategy: 'reduce-concurrency' }),
    concurrency: 3, threshold: 3, cooldownMinutes: 30 } });
  const rule = (strategy, concurrency, cooldownMinutes, enabled = true) => ({ strategy, concurrency, cooldownMinutes, enabled });
  const groups = { matchedLongTerm: rule('reduce-concurrency', 4, 60), mismatchedLongTerm: rule('cooldown', 1, 7), matchedRotation: rule('reduce-concurrency', 8, 60, false), mismatchedRotation: rule('cooldown', 1, 11) };
  const defaultGroups = Object.fromEntries(Object.keys(groups).map(k => [k, rule('reduce-concurrency', 9, 60)]));
  const payload = { config: { baseUrl: poolUrl, adminApiKey: 'fixture-key' }, activeProfileId: 'default', planTypeBindings: { free: 'free-profile' },
    profiles: [{ id: 'default', name: 'Business Premium', fingerprintPoolPolicies: { free: { overload: defaultGroups }, self_serve_business_prolite: { overload: groups } } },
      { id: 'free-profile', name: 'Free', fingerprintPoolPolicies: defaultFallback ? {} : { free: { overload: groups } } }] };
  await api('/api/sub2api/settings', payload);
  const saved = await api('/api/sub2api/settings');
  if (!defaultFallback) assert.deepEqual(saved.profiles.find(p => p.id === 'free-profile').fingerprintPoolPolicies.free.overload, groups);
  await api('/api/sub2api/account-status?refresh=1');
  for (const account of accounts.slice(0, 5)) await check(account.name, account.name.startsWith('normal') ? 'match' : 'mismatch');
  if (defaultFallback) {
    for (const account of accounts) {
      const state = (await job(account.name)).overloadAutoCooldown;
      assert.equal(state.effectiveStrategy.strategy, 'cooldown', 'missing PlanType policy must use the displayed default cooldown despite legacy caps');
      assert.equal(state.settings.stateConcurrencies, undefined);
      assert.equal(state.settings.rotating, undefined, 'retired group settings must not disable default cooldown');
    }
    await api('/api/task-settings', { overloadAutoCooldown: { strategy: 'cooldown' } });
    overloaded = true;
    for (const account of accounts) { const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: true }); }
    await waitFor(() => accounts.every(a => !a.schedulable));
    assert(accounts.every(a => a.concurrency === 10), 'default cooldown must never reduce concurrency');
    const deadlines = [];
    for (const account of accounts) {
      const state = (await job(account.name)).overloadAutoCooldown;
      assert.equal(state.operation.cooldownMinutes, 30); assert.equal(state.concurrencyAdjustment, null);
      deadlines.push(state.coolingUntil);
    }
    await stop(); await start();
    for (const [i, account] of accounts.entries()) {
      const state = (await job(account.name)).overloadAutoCooldown;
      assert.equal(state.phase, 'cooling'); assert.equal(state.coolingUntil, deadlines[i]);
      const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: false });
    }
    await waitFor(() => accounts.every(a => a.schedulable));
    await api('/api/task-settings', { overloadAutoCooldown: { strategy: 'reduce-concurrency', concurrency: 3 } });
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.concurrency, 3, 'explicit default reduction must not reuse a legacy cap');
    const savedGroups = Object.fromEntries(Object.entries(groups).map(([key, rule]) => [key,
      key.endsWith('LongTerm') ? { ...rule, strategy: 'reduce-concurrency', concurrency: 4 } : { ...rule, enabled: false }]));
    payload.profiles[1].fingerprintPoolPolicies = { free: { overload: savedGroups } };
    await api('/api/sub2api/settings', payload);
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.concurrency, 4, 'saved PlanType rule still takes precedence');
    assert.equal((await job(accounts[2].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'skip', 'saved disabled group stays disabled');
    assert.equal(samples, 5, 'resolving defaults must not rerun inference');
    console.log('OVERLOAD_DEFAULT_FALLBACK_HTTP_PASS missing/explicit default=cooldown; retired caps/switches ignored; bound empty profile isolated; six accounts paused without concurrency writes; restart deadline; default reduction=3; explicit PlanType=4/off; no inference');
  } else {
  assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.concurrency, 4, 'bound profile wins over active default');
  const invalid = structuredClone(payload); invalid.profiles[1].fingerprintPoolPolicies.free.overload.mismatchedLongTerm.cooldownMinutes = 0;
  await api('/api/sub2api/settings', invalid, 400);
  overloaded = true;
  for (const account of accounts) { const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: true }); }
  await waitFor(() => accounts.map(a => a.concurrency).join() === '4,10,10,10,3,3' && !accounts[1].schedulable && !accounts[3].schedulable);
  assert.equal(accounts[0].schedulable, true); assert.equal(accounts[2].schedulable, true);
  for (const [i, minutes] of [[1, 7], [3, 11]]) {
    const state = (await job(accounts[i].name)).overloadAutoCooldown;
    assert.equal(state.operation.cooldownMinutes, minutes); assert.equal(state.effectiveStrategy.strategy, 'cooldown');
  }
  assert.equal((await job(accounts[2].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'skip');
  assert.equal((await job(accounts[4].name)).overloadAutoCooldown.effectiveStrategy.concurrency, 3);
  assert.equal((await job(accounts[5].name)).overloadAutoCooldown.effectiveStrategy.concurrency, 3);
  const before = writes.length; await stop(); await start();
  assert.deepEqual((await api('/api/sub2api/settings')).profiles.find(p => p.id === 'free-profile').fingerprintPoolPolicies.free.overload, groups);
  assert.equal((await job(accounts[1].name)).overloadAutoCooldown.operation.cooldownMinutes, 7);
  assert.equal((await job(accounts[2].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'skip');
  assert.equal(writes.length, before, 'restart preserves cooldown without repeating writes');
  assert.equal(samples, 5, 'restart never repeats fingerprint inference');
  console.log('OVERLOAD_POLICY_PLACEMENT_HTTP_PASS PlanType-bound profile; default=3; matched-long=4; degraded-long=cooldown7; matched-rotation=off; degraded-rotation=cooldown11; unknown=default; validation; durable restart; no repeated writes/inference');
  }
} finally { await stop(); pool.closeAllConnections(); await new Promise(resolve => pool.close(resolve)); await fs.rm(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }

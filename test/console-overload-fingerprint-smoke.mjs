import './legacy-import-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OVERLOAD_MESSAGE } from '../src/overload-monitor.mjs';
import { stateStrategiesFor } from '../shared/overload-strategy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = await fs.mkdtemp(path.join(os.tmpdir(), 'overload-fingerprint-http-'));
const fourStates = process.argv.includes('--four-states');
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
  if (url.pathname.includes('/schedulable')) { res.statusCode = 500; return send({ error: 'unexpected cooldown' }); }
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
  if (fourStates) {
    for (const [index, account] of accounts.entries()) {
      const j = await job(account.name);
      if (index !== 4) await api(`/api/jobs/${j.id}/remark`, { remark: `[时效] ${index < 2 || index === 5 ? '长效' : '轮转'}。` });
      if (index < 5) await check(account.name, account.name.startsWith('normal') ? 'match' : 'mismatch');
    }
    assert.deepEqual(accounts.map(account => account.concurrency), [10, 10, 10, 10, 10, 10]);
    const caps = { mismatchedLongTerm: 1, matchedLongTerm: 6, mismatchedRotation: 2, matchedRotation: 8 };
    await api('/api/task-settings', { overloadAutoCooldown: { stateConcurrencies: caps, strategy: "reduce-concurrency", concurrency: 3, threshold: 3, longTerm: false, rotating: false } });
    await api('/api/task-settings', { overloadAutoCooldown: { stateConcurrencies: { ...caps, matchedRotation: 0 } } }, 400);
    const groups = stateStrategiesFor({ stateConcurrencies: caps });
    const saveGroups = () => api('/api/sub2api/settings', { config: { baseUrl: poolUrl, adminApiKey: 'fixture-key',
      fingerprintPoolPolicies: { free: { overload: groups } } } });
    await saveGroups();
    overloaded = true;
    for (const account of accounts) { const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: true }); }
    await waitFor(() => accounts.map(a => a.concurrency).join() === '6,1,8,2,3,3');
    assert.deepEqual(accounts.map(account => account.concurrency), [6, 1, 8, 2, 3, 3]);
    assert(accounts.every(account => account.schedulable));
    for (const [i, stateKey] of ['matchedLongTerm', 'mismatchedLongTerm', 'matchedRotation', 'mismatchedRotation'].entries()) {
      assert.equal((await job(accounts[i].name)).overloadAutoCooldown.concurrencyAdjustment.stateKey, stateKey);
    }
    const normal = await job(accounts[0].name), degraded = await job(accounts[1].name);
    await api(`/api/jobs/${normal.id}/overload-auto-cooldown`, { enabled: true, strategyOverride: { stateConcurrencies: { ...caps, matchedLongTerm: 3 } } }, 400);
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.strategyOverride, null);
    // Turning off a group must block new modifications while other groups run.
    await api('/api/task-settings', { overloadAutoCooldown: { stateEnabled: { matchedLongTerm: false } } });
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'reduce-concurrency', 'retired global switch must not change a saved PlanType rule');
    groups.matchedLongTerm.enabled = false; await saveGroups();
    await api(`/api/sub2api/accounts/${normal.id}/concurrency`, { concurrency: 10 });
    await api('/api/task-settings', { overloadAutoCooldown: { stateConcurrencies: { matchedLongTerm: 5 } } });
    await api(`/api/jobs/${normal.id}/overload-auto-cooldown`, { enabled: true });
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'skip');
    assert.equal(accounts[0].concurrency, 10);
    await api('/api/task-settings', { overloadAutoCooldown: { stateEnabled: { matchedLongTerm: true } } });
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.strategy, 'skip');
    groups.matchedLongTerm = { ...groups.matchedLongTerm, enabled: true, concurrency: 5 }; await saveGroups();
    await waitFor(() => accounts[0].concurrency === 5);
    await api(`/api/jobs/${degraded.id}/overload-auto-cooldown`, { enabled: false });
    await api(`/api/sub2api/accounts/${degraded.id}/concurrency`, { concurrency: 10 });
    await api(`/api/jobs/${degraded.id}/remark`, { remark: '[时效] 轮转。' });
    await api(`/api/jobs/${degraded.id}/overload-auto-cooldown`, { enabled: true });
    await waitFor(() => accounts[1].concurrency === 2);
    await stop(); await start();
    assert.equal((await job(accounts[0].name)).overloadAutoCooldown.settings.stateStrategies.matchedLongTerm.enabled, true);
    assert.equal((await job(accounts[1].name)).overloadAutoCooldown.effectiveStrategy.stateKey, 'mismatchedRotation');
    console.log('OVERLOAD_FOUR_HTTP_PASS real verdicts + validity tags; independent caps 6/1/8/2; group off skips; group on applies; sparse patches; retired override rejected; type transition; validation; restart; no cooldown');
  } else {
  await check(accounts[0].name, 'match'); await check(accounts[1].name, 'mismatch');
  assert.equal(samples, 2); assert.deepEqual(accounts.map(account => account.concurrency), [10, 10, 10], 'detection alone must not trigger overload rules');
  const rules = { match: { strategy: 'reduce-concurrency', concurrency: 4 }, mismatch: { strategy: 'reduce-concurrency', concurrency: 1 }, unknown: { strategy: 'reduce-concurrency', concurrency: 3 } };
  await api('/api/task-settings', { overloadAutoCooldown: { strategy: 'by-fingerprint', fingerprintStrategies: rules, threshold: 3 } });
  await api('/api/task-settings', { overloadAutoCooldown: { fingerprintStrategies: { ...rules, mismatch: { strategy: 'reduce-concurrency', concurrency: 0 } } } }, 400);
  overloaded = true;
  for (const account of accounts) { const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: true }); }
  await waitFor(() => accounts[0].concurrency === 4 && accounts[1].concurrency === 1 && accounts[2].concurrency === 3);
  assert(accounts.every(account => account.schedulable));
  for (const [index, status] of ['match', 'mismatch', 'unknown'].entries()) {
    const state = (await job(accounts[index].name)).overloadAutoCooldown;
    assert.equal(state.effectiveStrategy.fingerprintStatus, status); assert.equal(state.concurrencyAdjustment.fingerprintStatus, status);
  }
  const normal = await job(accounts[0].name);
  await api(`/api/jobs/${normal.id}/overload-auto-cooldown`, { enabled: false });
  await api(`/api/sub2api/accounts/${normal.id}/concurrency`, { concurrency: 10 });
  const override = { ...rules, match: { strategy: 'reduce-concurrency', concurrency: 2 } };
  await api(`/api/jobs/${normal.id}/overload-auto-cooldown`, { enabled: true, strategyOverride: { strategy: 'by-fingerprint', fingerprintStrategies: override } });
  await waitFor(() => accounts[0].concurrency === 2);
  assert.equal((await job(accounts[1].name)).overloadAutoCooldown.settings.fingerprintStrategies.match.concurrency, 4);
  await stop(); await start();
  const restarted = (await job(accounts[0].name)).overloadAutoCooldown;
  assert.equal(restarted.strategyOverride.fingerprintStrategies.match.concurrency, 2);
  assert.equal(restarted.effectiveStrategy.fingerprintStatus, 'match');
  assert.equal(accounts[0].concurrency, 2); assert.equal(samples, 2, 'restart must not rerun model checks');
  // Invalidated detection signatures must select unknown, never reuse old match.
  await api('/api/model-fingerprint/settings', { settings: { models: ['different-model'] } });
  assert.equal((await job(accounts[0].name)).overloadAutoCooldown.effectiveStrategy.fingerprintStatus, 'unknown');
  console.log('OVERLOAD_FINGERPRINT_HTTP_PASS real detection match/mismatch + unknown; overload-only independent caps 4/1/3; API validation; no cooldown; account override=2; restart; stale-signature unknown; no repeated inference');
  }
} finally { await stop(); pool.closeAllConnections(); await new Promise(resolve => pool.close(resolve)); await fs.rm(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }

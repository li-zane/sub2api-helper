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
const accounts = (fourStates ? ['normal-long', 'degraded-long', 'normal-rotation', 'degraded-rotation', 'missing-type', 'unknown'] : ['normal', 'degraded', 'unknown']).map((name, index) => ({ id: index + 1, name: `${name}@example.test`, platform: 'openai', type: 'oauth', status: 'active', schedulable: true,
  concurrency: 10, priority: 9, extra: {}, group_ids: [], credentials: { email: `${name}@example.test`, plan_type: 'free', access_token: `fixture-${name}` } }));
let child, headers, logs = '', overloaded = false, samples = 0, dropRestore = true;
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
      if (account.id === 2 && body.concurrency === 10 && dropRestore) { dropRestore = false; return req.socket.destroy(); }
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
    if (index < 5) await api(`/api/jobs/${j.id}/remark`, { remark: `[时效] ${index < 2 || index === 4 ? '长效' : '轮转'}。` });
  }
  await api('/api/task-settings', { overloadAutoCooldown: { strategy: 'reduce-concurrency', concurrency: 3, threshold: 3 } });
  const rule = (concurrency, reductionMinutes) => ({ enabled: true, strategy: 'reduce-concurrency', concurrency, cooldownMinutes: 60, reductionMinutes });
  const groups = { matchedLongTerm: rule(4, 1), mismatchedLongTerm: rule(2, 2), matchedRotation: rule(8, 3), mismatchedRotation: rule(1, 4) };
  await api('/api/sub2api/settings', { config: { baseUrl: poolUrl, adminApiKey: 'fixture-key', fingerprintPoolPolicies: { free: { overload: groups } } } });
  const saved = await api('/api/sub2api/settings');
  assert.deepEqual(saved.profiles[0].fingerprintPoolPolicies.free.overload, groups);
  const invalid = structuredClone(groups); invalid.matchedLongTerm.reductionMinutes = -1;
  await api('/api/sub2api/settings', { config: { baseUrl: poolUrl, adminApiKey: 'fixture-key', fingerprintPoolPolicies: { free: { overload: invalid } } } }, 400);
  for (const account of accounts.slice(0, 5)) await check(account.name, account.name.startsWith('normal') ? 'match' : 'mismatch');
  overloaded = true;
  for (const account of accounts) { const j = await job(account.name); await api(`/api/jobs/${j.id}/overload-auto-cooldown`, { enabled: true }); }
  await waitFor(() => accounts.map(a => a.concurrency).join() === '4,2,8,1,2,3');
  const initial = await job(accounts[0].name);
  assert(initial.overloadAutoCooldown.concurrencyRestoration.results['1'].owner);
  assert.equal(initial.overloadAutoCooldown.concurrencyRestoration.results['1'].previous, 10);
  assert.equal(initial.overloadAutoCooldown.effectiveStrategy.reductionMinutes, 1);
  const manual = await job(accounts[2].name);
  await api(`/api/sub2api/accounts/${manual.id}/concurrency`, { concurrency: 8 });
  assert.equal((await job(accounts[2].name)).overloadAutoCooldown.concurrencyRestoration.results['3'].status, 'manual');
  accounts[3].concurrency = 5;
  await stop();
  const file = path.join(output, 'overload-cooldown.json'), state = JSON.parse(await fs.readFile(file));
  for (const entry of Object.values(state.accounts)) if (entry.concurrencyRestoration) {
    for (const r of Object.values(entry.concurrencyRestoration.results)) if (r.status === 'pending') r.until = new Date(Date.now() - 1000).toISOString();
  }
  await fs.writeFile(file, JSON.stringify(state));
  // Another policy took ownership of an identical numeric value; preserve it.
  const fpFile = path.join(output, 'model-fingerprint.json'), fp = JSON.parse(await fs.readFile(fpFile));
  fp.accounts[accounts[4].name].concurrencyOverrides['5'].pending = false;
  await fs.writeFile(fpFile, JSON.stringify(fp));
  await start();
  await waitFor(() => accounts[0].concurrency === 10 && accounts[1].concurrency === 10);
  await waitFor(async () => (await job(accounts[3].name)).overloadAutoCooldown.concurrencyRestoration.results['4'].status === 'superseded');
  assert.equal(accounts[2].concurrency, 8); assert.equal(accounts[3].concurrency, 5); assert.equal(accounts[4].concurrency, 2);
  assert.equal((await job(accounts[4].name)).overloadAutoCooldown.concurrencyRestoration.results['5'].status, 'superseded', 'same-value owner change wins');
  assert(['pending', 'restored'].includes((await job(accounts[1].name)).overloadAutoCooldown.concurrencyRestoration.results['2'].status), 'uncertain restore stays retryable or readback-confirmed');
  await stop(); await start();
  await waitFor(async () => (await job(accounts[1].name)).overloadAutoCooldown.concurrencyRestoration.results['2'].status === 'restored');
  assert.equal(writes.filter(w => w.id === 2 && w.concurrency === 10).length, 1, 'lost response should not repeat restore');
  assert.equal((await job(accounts[0].name)).overloadAutoCooldown.concurrencyRestoration.results['1'].status, 'restored');
  assert.equal(samples, 5, 'restoration never re-runs inference');
  assert(accounts.every(a => a.schedulable), 'reduction duration never cools or logs out accounts');
  console.log('OVERLOAD_DURATION_HTTP_PASS four per-PlanType durations; persistence/readback; validation; timed restoration after restart; lost restore response retry; same-value manual edit; different-value external edit; same-value policy ownership; old-bin guard; no cooldown/inference');
} finally { await stop(); pool.closeAllConnections(); await new Promise(resolve => pool.close(resolve)); await fs.rm(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }

import './legacy-import-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createConsoleApp } from '../src/console-app.mjs';
import { proxyBindingCounts } from '../src/proxy-binding-counts.mjs';
import { proxyManuallyBindable } from '../web/src/proxy-availability.mjs';
import { rankRotationExits } from '../src/proxy-rotation.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-binding-limits-'));
const ids = ['11111111-1111-4111-8111-000000000001', '11111111-1111-4111-8111-000000000002'];
const proxies = [
  { id: 1, ip_address: '198.51.100.1' }, { id: 2, ip_address: '198.51.100.1' },
  { id: 3, ip_address: '198.51.100.3' }, { id: 4, ip_address: '198.51.100.4', expires_at: 1 },
].map(p => ({ name: 'Node ' + p.id, host: p.ip_address, protocol: 'http', port: 8080, status: 'active', ...p }));
const row = (id, email, proxy_id) => ({ id, platform: 'openai', type: 'oauth', status: 'active', proxy_id,
  credentials: { email, access_token: 'fixture', refresh_token: 'fixture' }, extra: { email } });
const rows = [row(10, 'bound@example.test', 1), row(11, 'bound@example.test', 2), row(20, 'manual@example.test', 0)];
const writes = [];
let balance = 50, app;
const remote = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://fixture');
  let body = ''; for await (const chunk of req) body += chunk;
  let data = [];
  if (pathname.endsWith('/proxies/all')) data = proxies;
  else if (pathname.endsWith('/proxies')) data = { items: proxies, total: proxies.length };
  else if (pathname.endsWith('/accounts')) data = { items: rows, total: rows.length, pages: 1 };
  else {
    const account = /\/accounts\/(\d+)$/.exec(pathname), proxy = /\/proxies\/(\d+)$/.exec(pathname);
    if (account) {
      data = rows.find(r => r.id === Number(account[1]));
      if (req.method === 'PUT') { const patch = JSON.parse(body); writes.push(patch); Object.assign(data, patch); }
    } else if (proxy) {
      data = proxies.find(p => p.id === Number(proxy[1]));
      if (req.method === 'PUT') Object.assign(data, JSON.parse(body));
    }
  }
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data }));
});
await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve));
const config = { baseUrl: `http://127.0.0.1:${remote.address().port}`, adminApiKey: 'fixture' };
const environment = { ...process.env };
try {
  Object.assign(process.env, { SUB2API_MONITOR_ENABLED: '0', LOCALAPPDATA: root,
    TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(root, 'credentials'), TOSUB2_MAC_CREDENTIAL_ROOT: path.join(root, 'credentials'),
    TOSUB2_CREDENTIAL_KEY: 'ab'.repeat(32), ONBOARDING_PROTOCOL_SCRIPT: path.join(root, 'protocol.mjs') });
  await fs.writeFile(path.join(root, 'protocol.mjs'), 'setInterval(() => {}, 1000);');
  const webRoot = path.join(root, 'web'); await fs.mkdir(path.join(webRoot, 'dist'), { recursive: true });
  await fs.writeFile(path.join(webRoot, 'dist', 'index.html'), '<title>fixture</title>');
  for (const [i, email] of ['bound@example.test', 'manual@example.test'].entries()) {
    const dir = path.join(root, ids[i]); await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'job-meta.json'), JSON.stringify({ version: 1, email, status: 'completed',
      result_saved: true, assigned_proxy_id: i === 0 ? 1 : null, authorization_proxy_selected: true }));
    await fs.writeFile(path.join(dir, 'sub2api-import-oauth.json'), JSON.stringify({ type: 'sub2api-data',
      accounts: [rows.find(r => r.credentials.email === email)] }));
  }
  const start = async () => {
    app = createConsoleApp({ production: true, port: 0, outputRoot: root, webRoot,
      iproyalSource: async () => ({ identity: 'fixture', inventory: async () => proxies.map(p => ({ ip: p.ip_address, order: '900' })),
        bandwidth: async () => ({ gb_balance: balance, gb_limit: 100, gb_used: 100 - balance }) }) });
    const { urls: [base] } = await app.start();
    const { token } = await fetch(base + '/api/bootstrap').then(r => r.json());
    return async (route, body, method = body === undefined ? 'GET' : 'POST') => {
      const res = await fetch(base + route, { method, headers: { 'x-console-token': token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: res.status, ...await res.json() };
    };
  };
  let api = await start();
  assert.equal((await api('/api/sub2api/settings', { config })).status, 200);
  assert.equal((await api('/api/account-proxy-settings')).settings.maxAccountsPerIp, 1);
  const settings = maxAccountsPerIp => api('/api/account-proxy-settings', { proxyUrl: '', allowDirectFallback: false, maxAccountsPerIp });
  for (const value of [0, -1, 1.5, '2', null]) assert.equal((await settings(value)).status, 400);
  assert.equal((await api('/api/task-settings', { accountProxyMode: 'sub2api' })).status, 200);
  const route = `/api/jobs/${ids[1]}/proxy-binding`;
  const bind = (proxyId, force = false) => api(route, { proxyId, relogin: false, force });
  assert.equal((await bind(0)).status, 202, 'release the proxy allocated during the mode switch');
  assert.equal((await api('/api/jobs/batch', { text: 'overflow-a@example.test\noverflow-b@example.test' })).status, 409);
  assert.equal((await api('/api/jobs')).jobs.some(j => j.email.startsWith('overflow-')), false, 'failed batch creates no jobs');
  const first = await api('/api/jobs', { email: 'first@example.test' });
  assert.equal(first.status, 201); assert.equal(first.job.assignedProxyId, 3, 'default limit excludes both aliases of full IP');
  assert.equal((await api('/api/jobs', { email: 'full@example.test' })).status, 409);
  assert.equal((await settings(2)).status, 200);
  const next = await api('/api/jobs', { email: 'least@example.test' });
  assert.equal(next.status, 201); assert.equal(next.job.boundIps[0], '198.51.100.1', 'fewest bound accounts, then IP order');
  const concurrent = await Promise.all(['race-a', 'race-b'].map(name => api('/api/jobs', { email: name + '@example.test' })));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [201, 409], 'serialized reservations enforce the last slot');
  assert.equal((await api('/api/jobs/cancel-all', {})).status, 200);
  assert.equal((await bind(1)).status, 409, 'manual ordinary selection respects capacity');
  assert.equal((await api(route, { proxyId: 1, relogin: false, force: 'true' })).status, 400);
  assert.equal((await bind(1, true)).status, 202, 'manual force exceeds capacity');
  assert.equal(rows.find(r => r.id === 20).proxy_id, 1);
  assert(writes.every(patch => Object.keys(patch).join() === 'proxy_id'), 'binding-only preserves login credentials');
  assert.equal((await bind(0)).status, 202);
  rows[0].last_used_at = new Date().toISOString();
  assert.equal((await api('/api/task-settings', { proxyReuseCooldown: { enabled: true, days: 3 } })).status, 200);
  let options = await api('/api/sub2api/options', { config, includeInactiveProxies: true });
  let node = options.proxies.find(p => p.id === 1);
  assert.equal(node.bindingAccountCount, 2, 'pool aliases, local jobs and reservations count each owner once');
  assert.equal(node.reuseCooldown.paused, true); assert.equal(node.availableForBinding, false);
  assert.equal(node.availableForForcedBinding, true); assert.equal(proxyManuallyBindable(node, true), true);
  assert.equal((await bind(1)).status, 409);
  assert.equal((await bind(1, true)).status, 202, 'force bypasses capacity and request cooldown together');
  assert.equal((await bind(0)).status, 202);
  assert.equal((await bind(4, true)).status, 409, 'force rejects expired node');
  assert.equal((await api('/api/sub2api/proxies/1/allocation', { allocationPaused: true }, 'PUT')).status, 200);
  assert.equal((await bind(1, true)).status, 409, 'manual allocation pause remains effective');
  assert.equal((await api('/api/sub2api/proxies/1/allocation', { allocationPaused: false }, 'PUT')).status, 200);
  assert.equal((await api('/api/iproyal/patrol', { enabled: true, autoPause: false }, 'PUT')).status, 200);
  const settled = async () => { for (let n = 0; n < 200 && (await api('/api/iproyal/patrol')).running; n++) await new Promise(r => setTimeout(r, 10)); };
  await settled(); balance = 0; assert.equal((await api('/api/iproyal/patrol', {})).status, 202); await settled();
  options = await api('/api/sub2api/options', { config, includeInactiveProxies: true }); node = options.proxies.find(p => p.id === 1);
  assert.equal(node.iproyal.gb_balance, 0); assert.equal(node.availableForForcedBinding, false);
  assert.equal((await bind(1, true)).status, 409, 'force rejects zero balance even when auto-pause is disabled');
  assert.equal((await settings(1)).status, 200, 'lowering the limit preserves existing bindings');
  await app.stop(); api = await start();
  assert.equal((await api('/api/account-proxy-settings')).settings.maxAccountsPerIp, 1);
  assert.equal(rows.find(r => r.id === 10).proxy_id, 1, 'existing binding remains after limit reduction/restart');

  const counts = proxyBindingCounts({ proxies, rows, jobs: [{ email: 'bound@example.test', assignedProxyId: 2 },
    { email: 'deleted@example.test', assignedProxyId: 3, deleted: true }], reservations: new Map([
    ['bound@example.test', { backend: 'pool', proxyId: 1, expiresAt: Infinity }],
    ['stale@example.test', { backend: 'other', proxyId: 1, expiresAt: Infinity }],
  ]), backend: 'pool', emailOf: r => r.credentials.email, ipOf: p => p.ip_address });
  assert.equal(counts.get('198.51.100.1'), 1); assert.equal(counts.has('198.51.100.3'), false);
  const usageCooldown = { ...node, availableForForcedBinding: true, iproyal: { gb_balance: 5, usageCooldownPaused: true, autoAllocationPaused: true, balanceAllocationPaused: false } };
  assert.equal(proxyManuallyBindable(usageCooldown, true), true, 'usage cooldown can be forced');
  assert.equal(proxyManuallyBindable({ ...usageCooldown, iproyal: { ...usageCooldown.iproyal, gb_balance: 0 } }, true), false);
  const ranked = rankRotationExits({ proxies, currentIps: new Set(), occupiedIps: new Set(), activity: new Map(),
    bindingCounts: new Map([['198.51.100.1', 2], ['198.51.100.3', 1]]), ipOf: p => p.ip_address, available: p => p.id !== 4 });
  assert.deepEqual(ranked.map(p => p.id), [3, 1], 'rotation ranks actual binding counts');
  console.log('PROXY_BINDING_LIMITS_PASS default=1; validation; atomic batch; shared-IP cap; least-bound first; concurrent reservations; force capacity+cooldown; expiry/zero-balance/pause rejected; binding-only credentials; restart; dedupe; rotation ranking');
} finally {
  await app?.stop(); await new Promise(resolve => remote.close(resolve));
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

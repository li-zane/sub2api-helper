import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createConsoleApp } from '../src/console-app.mjs';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-settings-http-'));
let gateway = { openai_codex_user_agent: 'independent-old', site_name: 'retain' }, probes = 0, installs = 0;
const pool = http.createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/api/v1/admin/settings') {
    if (req.method === 'PUT') { let raw = ''; for await (const chunk of req) raw += chunk; gateway = JSON.parse(raw); }
    return res.end(JSON.stringify({ data: gateway }));
  }
  if (req.url.startsWith('/api/v1/admin/accounts?')) return res.end(JSON.stringify({ data: { items: [], total: 0, pages: 1 } }));
  return res.end(JSON.stringify({ data: [] }));
});
await new Promise(resolve => pool.listen(0, '127.0.0.1', resolve));
let app;
try {
  const web = path.join(root, 'web'); await fs.mkdir(path.join(web, 'dist'), { recursive: true });
  await fs.writeFile(path.join(web, 'dist/index.html'), '<title>CLI update fixture</title>');
  const runtime = { currentVersion: '0.165.0', latestVersion: '0.174.0', available: true, phase: 'idle' };
  const fake = { snapshot: async () => runtime, check: async () => runtime, update: async body => {
    assert.deepEqual(body, { version: '0.174.0' }); installs++; return { ...runtime, phase: 'downloading' };
  }, stop: async () => {}, running: null };
  app = createConsoleApp({ production: true, port: 0, outputRoot: path.join(root, 'state'), webRoot: web,
    cliUaProbe: async () => { probes++; throw Error('local CLI is unavailable'); }, cliRuntimeUpdates: fake });
  const { urls: [base] } = await app.start(), bootstrap = await (await fetch(base + '/api/bootstrap')).json();
  const headers = { 'x-console-token': bootstrap.token, 'content-type': 'application/json' };
  const api = async (route, body, expected = 200, extra = {}) => {
    const r = await fetch(base + route, { headers: { ...headers, ...extra }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
    const data = await r.json(); assert.equal(r.status, expected, JSON.stringify(data)); return data;
  };
  await api('/api/sub2api/settings', { config: { baseUrl: `http://127.0.0.1:${pool.address().port}`, adminApiKey: 'fixture' } });
  await api('/api/task-settings', { codexAuthMode: 'sub2api' });
  const read = await api('/api/codex-cli/ua/read', {}); assert.equal(probes, 0); assert.equal(read.matches, null);
  await api('/api/codex-cli/ua/gateway', { contextId: read.contextId, gatewayUserAgent: 'independent-old', userAgent: 'pool-custom/3' });
  assert.equal(gateway.openai_codex_user_agent, 'pool-custom/3'); assert.equal(gateway.site_name, 'retain');
  await api('/api/codex-cli/ua/gateway', { contextId: read.contextId, gatewayUserAgent: 'independent-old', userAgent: 'stale' }, 409);
  await api('/api/codex-cli/ua/gateway', { contextId: read.contextId, gatewayUserAgent: 'pool-custom/3', userAgent: 'other' }, 403, { 'sec-fetch-site': 'cross-site' });
  const unauthorized = await fetch(base + '/api/codex-cli/runtime'); assert.equal(unauthorized.status, 403);
  const updateUnauthorized = await fetch(base + '/api/codex-cli/runtime/update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); assert.equal(updateUnauthorized.status, 403);
  assert.equal((await api('/api/codex-cli/runtime')).currentVersion, '0.165.0');
  await api('/api/codex-cli/runtime/check', {}); await api('/api/codex-cli/runtime/update', { version: '0.174.0' }, 202);
  await api('/api/codex-cli/runtime/update', { version: '0.174.0' }, 403, { 'sec-fetch-site': 'cross-site' });
  assert.equal(installs, 1); assert.equal(gateway.openai_codex_user_agent, 'pool-custom/3', 'runtime update must not sync gateway UA');
  console.log('CLI_RUNTIME_HTTP_PASS authenticated read/check/update; cross-site rejection; Sub2API independent UA without Docker; preserve other settings; stale-UA conflict; update leaves gateway UA unchanged');
} finally { await app?.stop(); pool.closeAllConnections(); await new Promise(resolve => pool.close(resolve)); await fs.rm(root, { recursive: true, force: true }); }

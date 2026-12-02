import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ProxyDiagnostics } from '../src/proxy-diagnostics.mjs';

function seedCities(db, backend, nodes, cityOf = () => 'Seattle') {
  const records = new ProxyDiagnostics({ service: {} }); records.load(db);
  for (const proxy of nodes) {
    const url = new URL(`${proxy.protocol}://${proxy.host}:${proxy.port}`);
    url.username = proxy.username || ''; url.password = proxy.password || '';
    const node = { ...proxy, ipAddress: proxy.ip_address, url: url.toString() };
    records.save(backend, node, { checkedAt: new Date().toISOString(), status: 'ok', stable: true,
      exits: [{ ip: proxy.ip_address, countryCode: 'US', region: 'Washington', city: cityOf(proxy), riskScore: 10 }] });
  }
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-account-proxy-mode-"));
const output = path.join(temp, "output");
const port = await freePort();
const officialPort = await freePort();
const sub2Port = await freePort();
const base = `http://127.0.0.1:${port}`;
const sub2Url = `http://127.0.0.1:${sub2Port}`;
const accounts = [{
  id: 100,
  platform: "openai",
  type: "oauth",
  status: "active",
  proxy_id: 1,
  credentials: { email: "existing@example.com", access_token: "old" },
  extra: { email: "existing@example.com" },
}];
let nextAccountId = 200;
const accountUpdates = [];
const oauthRequests = [];
const protocolTrace = path.join(temp, "protocol-trace.jsonl");
const protocolWrapper = path.join(temp, "protocol-wrapper.mjs");
const failLogin = path.join(temp, "fail-login");
const pauseLogin = path.join(temp, "pause-login");
let rejectCredentialUpdates = false;
let rejectProxyUpdateAccountId = null;
let catalogOffline = false;
let consoleChild;
let consoleLogs = "";
let headers;

const proxies = [
  { id: 1, name: "Proxy A", protocol: "http", host: "proxy-a.invalid", port: 8080, username: "a", password: "secret-a", ip_address: "198.51.100.10", status: "active" },
  { id: 2, name: "Proxy A2", protocol: "http", host: "proxy-a2.invalid", port: 8080, username: "a2", password: "secret-a2", ip_address: "198.51.100.10", status: "active" },
  { id: 3, name: "Proxy B", protocol: "http", host: "proxy-b.invalid", port: 8080, username: "b", password: "secret-b", ip_address: "198.51.100.20", status: "active" },
];

const sub2 = http.createServer(async (req, res) => {
  const body = await readBody(req);
  const url = new URL(req.url || "/", sub2Url);
  res.setHeader("content-type", "application/json");
  if (catalogOffline && req.method === 'GET' && /^\/api\/v1\/admin\/(proxies|accounts)/.test(url.pathname))
    return send(res, 503, { message: 'fixture catalog offline' });
  const control = /^\/api\/v1\/admin\/accounts\/(\d+)\/(clear-error|schedulable)$/.exec(url.pathname);
  if (control) {
    const account = accounts.find(account => account.id === Number(control[1]));
    assert(account, 'pool control targeted a missing fixture account');
    if (control[2] === 'clear-error') { account.status = 'active'; account.error_message = ''; }
    else account.schedulable = JSON.parse(body || '{}').schedulable;
    return send(res, 200, { data: account });
  }
  if (url.pathname === "/api/v1/admin/proxies/all") return send(res, 200, proxies);
  if (url.pathname === "/api/v1/admin/proxies") return send(res, 200, { data: { items: proxies, total: proxies.length } });
  const proxyMatch = /^\/api\/v1\/admin\/proxies\/(\d+)$/.exec(url.pathname);
  if (proxyMatch) {
    const id = Number(proxyMatch[1]);
    const index = proxies.findIndex(proxy => proxy.id === id);
    if (index < 0) return send(res, 404, {});
    if (req.method === "DELETE") {
      if (accounts.some(account => account.proxy_id === id)) return send(res, 409, { code: "PROXY_IN_USE" });
      proxies.splice(index, 1);
      return send(res, 200, { code: 0, data: { message: "Proxy deleted successfully" } });
    }
    return send(res, 200, { data: proxies[index] });
  }
  if (url.pathname.startsWith("/api/v1/admin/groups/all")) return send(res, 200, []);
  if (url.pathname === "/api/v1/admin/accounts" && req.method === "GET") {
    return send(res, 200, { data: { items: accounts, total: accounts.length, page: 1, page_size: 100, pages: 1 } });
  }
  if (url.pathname === "/api/v1/admin/accounts/batch" && req.method === "POST") {
    const payload = JSON.parse(body || "{}");
    payload.accounts.forEach(account => accounts.push({ ...structuredClone(account), id: nextAccountId++ }));
    return send(res, 200, { success: payload.accounts.length, failed: 0 });
  }
  const accountMatch = /^\/api\/v1\/admin\/accounts\/(\d+)$/.exec(url.pathname);
  if (accountMatch && ["GET", "PUT"].includes(req.method)) {
    const id = Number(accountMatch[1]);
    const index = accounts.findIndex(account => account.id === id);
    if (index < 0) return send(res, 404, { message: "fixture account not found" });
    if (req.method === "GET") return send(res, 200, { data: accounts[index] });
    const update = JSON.parse(body || "{}");
    if (id === rejectProxyUpdateAccountId && Object.hasOwn(update, "proxy_id")) return send(res, 503, { message: "fixture proxy write failure" });
    if (rejectCredentialUpdates && update.credentials) return send(res, 503, { message: "fixture credential sync failure" });
    accountUpdates.push({ id, body: update });
    accounts[index] = { ...accounts[index], ...structuredClone(update) };
    return send(res, 200, { data: accounts[index] });
  }
  return send(res, 404, { message: `Unknown Sub2API route ${req.method} ${url.pathname}` });
});

const official = http.createServer(async (req, res) => {
  const body = await readBody(req);
  oauthRequests.push({ method: req.method, path: req.url, body });
  res.setHeader("content-type", "application/json");
  if (req.url === "/oauth/token") {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    return send(res, 200, { access_token: `header.${payload}.signature`, refresh_token: "rotated-refresh" });
  }
  if (req.url === "/backend-api/accounts/logout_all") return send(res, 200, { ok: true });
  return send(res, 200, { ok: true });
});

try {
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(protocolWrapper, `import fs from "node:fs/promises";
await fs.appendFile(${JSON.stringify(protocolTrace)}, JSON.stringify({ args: process.argv.slice(2), proxy: process.env.CHATGPT_PROXY_URL, fixed: process.env.CHATGPT_PROXY_FIXED, authMode: process.env.TOSUB2_CODEX_AUTH_MODE, oauthBase: process.env.TOSUB2_OAUTH_BASE_URL, oauthProxyId: process.env.TOSUB2_OAUTH_PROXY_ID }) + "\\n");
while (await fs.stat(${JSON.stringify(pauseLogin)}).then(() => true, () => false)) await new Promise(resolve => setTimeout(resolve, 30));
if (await fs.stat(${JSON.stringify(failLogin)}).then(() => true, () => false)) {
  console.log("[proxy-risk-retry] PROXY_CONNECTION_RETRY: fixture fixed proxy failed");
  await new Promise(resolve => setTimeout(resolve, 300));
  process.exitCode = 1;
} else { await import(${JSON.stringify(new URL("./mock-protocol-login.mjs", import.meta.url).href)}); }
`);
  await listen(sub2, sub2Port);
  await listen(official, officialPort);
  await startConsole();

  let response = await post("/api/sub2api/settings", {
    config: { baseUrl: sub2Url, adminApiKey: "fixture-key", groupIds: [] },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  response = await post("/api/task-settings", { accountProxyMode: "sub2api", maxAccountsPerIp: 100 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.settings.accountProxyMode, "sub2api");
  response = await post("/api/task-settings", { codexAuthMode: "sub2api" });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.settings.codexAuthMode, "sub2api");

  const setPolicy = (id,allocationPaused)=>fetch(base+"/api/sub2api/proxies/"+id+"/allocation",{method:"PUT",headers,body:JSON.stringify({allocationPaused,ipCostCny:2.00})});
  const held=accounts[0].proxy_id;
  for (const node of proxies) assert.equal((await setPolicy(node.id,true)).status,200);
  const none=await post("/api/jobs/batch",{text:"no-new-allocation@example.test"});assert.equal(none.status,409);
  assert.equal(accounts[0].proxy_id,held,"stopping allocation must not change remote bindings");
  for (const node of proxies) assert.equal((await setPolicy(node.id,false)).status,200);
  const created = await post("/api/jobs/batch", {
    text: "new-a@example.com\nnew-b@example.com",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const newJobs = created.body.jobs;
  await waitFor(async () => (await page()).jobs.filter((job) => newJobs.some((createdJob) => createdJob.id === job.id && job.status === "completed")).length === 2);
  const switchSelectionPage = await page();
  for (const job of switchSelectionPage.jobs) {
    const selected = switchSelectionPage.selection.find((item) => item.id === job.id);
    assert.equal(typeof selected?.canSwitchProxy, "boolean", "batch selection includes proxy-switch eligibility");
    assert.equal(selected.canSwitchProxy, job.canSwitchProxy, "batch and row proxy-switch eligibility agree");
  }
  assert(newJobs.every((job) => switchSelectionPage.selection.find((item) => item.id === job.id).canSwitchProxy), "balanced accounts can enable the switch-IP button");
  assert.deepEqual(newJobs.map((job) => job.assignedProxyId).sort(), [2, 3], "new accounts should balance by exit IP rather than proxy ID");
  let traces = await readTrace();
  for (const job of newJobs) {
    const trace = traces.find((item) => item.args.includes(job.email));
    assert.equal(new URL(trace.proxy).hostname, proxies.find((proxy) => proxy.id === job.assignedProxyId).host);
    assert.equal(trace.fixed, "1", "login must use the exact assigned proxy without rotation or direct fallback");
    assert.equal(trace.authMode, "sub2api");
    assert.equal(trace.oauthBase, sub2Url);
    assert.equal(Number(trace.oauthProxyId), job.assignedProxyId);
  }

  response = await post("/api/sub2api/upload", {
    ids: newJobs.map((job) => job.id),
    config: { baseUrl: sub2Url, adminApiKey: "fixture-key", groupIds: [] },
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const uploaded = new Map(accounts.filter((account) => ["new-a@example.com", "new-b@example.com"].includes(account.credentials?.email)).map((account) => [account.credentials.email, account.proxy_id]));
  assert.equal(uploaded.size, 2);
  assert.deepEqual([...uploaded.values()].sort(), [2, 3], "pool credentials should preserve each account's assigned proxy");
  const proxyOptions = await post("/api/sub2api/options", { config: { baseUrl: sub2Url, adminApiKey: "fixture-key", groupIds: [] } });
  assert.deepEqual(proxyOptions.body.proxies.map((proxy) => proxy.accountCount), [2, 2, 1],
    "distribution counts should aggregate accounts by shared exit IP");

  const target = newJobs.find((job) => job.email === "new-a@example.com");
  const originalProxyId = target.assignedProxyId;
  response = await post("/api/jobs/switch-proxy-batch", { ids: [target.id] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.started, 1);
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current?.status === "completed" && current.assignedProxyId !== originalProxyId && current.poolRefreshAction === null;
  });
  const updatedJob = (await page()).jobs.find((job) => job.id === target.id);
  assert.equal(updatedJob.lastOperationType, "relogin");
  assert.notEqual(accounts.find((account) => account.credentials?.email === target.email).proxy_id, originalProxyId);
  assert.ok(accountUpdates.some((item) => item.id === accounts.find((account) => account.credentials?.email === target.email).id
    && item.body.proxy_id === updatedJob.assignedProxyId), "proxy change and refreshed credentials must be written to the pool");
  assert.ok(oauthRequests.some((item) => item.path === "/backend-api/accounts/logout_all"), "switch IP should revoke all sessions first");

  const accountId = accounts.find((account) => account.credentials?.email === target.email).id;
  const oldUpdateCount = accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length;
  response = await post(`/api/jobs/${target.id}/regenerate`, {});
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current?.status === "completed" && current.attempt > updatedJob.attempt && current.poolRefreshAction === null;
  });
  const latestAccount = accounts.find((account) => account.id === accountId);
  assert.match(latestAccount.credentials.access_token, /^refreshed-access-/, "reauthorization should refresh Sub2API credentials");
  assert.equal(accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length, oldUpdateCount + 1);

  let before = (await page()).jobs.find((job) => job.id === target.id);
  response = await post(`/api/jobs/${target.id}/relogin`, {});
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current.status === "completed" && current.attempt > before.attempt && !current.poolRefreshAction;
  });
  assert.equal(accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length, oldUpdateCount + 2,
    "ordinary relogin must synchronize pool credentials exactly once");

  // A failed login must never publish credentials left over from an older run.
  await fs.writeFile(failLogin, "1");
  before = (await page()).jobs.find((job) => job.id === target.id);
  const traceCountBeforeFailure = (await readTrace()).length;
  response = await post(`/api/jobs/${target.id}/relogin`, {});
  assert.equal(response.status, 200);
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current.status === "completed" && current.attempt > before.attempt && current.poolRefreshError;
  });
  await delay(250);
  assert.equal(accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length, oldUpdateCount + 2);
  assert.equal((await readTrace()).length, traceCountBeforeFailure + 1, "fixed mode must not rotate/retry on another IP");
  await fs.unlink(failLogin);
  response = await post("/api/jobs/reauthorize-batch", { ids: [target.id] });
  assert.equal(response.status, 200);
  await waitFor(async () => !(await page()).jobs.find((job) => job.id === target.id).poolRefreshAction);

  // A completed authorization is persisted before a pool outage; restart retries only the upload.
  rejectCredentialUpdates = true;
  response = await post("/api/jobs/relogin-batch", { ids: [target.id] });
  assert.equal(response.status, 200);
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current.status === "completed" && current.poolRefreshReady && current.poolRefreshError;
  });
  await stopConsole();
  const traceCountBeforeRetry = (await readTrace()).length;
  rejectCredentialUpdates = false;
  await startConsole();
  await waitFor(async () => !(await page()).jobs.find((job) => job.id === target.id).poolRefreshAction);
  assert.equal((await readTrace()).length, traceCountBeforeRetry, "sync retry must not log in again");

  // Switching global mode and back must restore the saved account proxy URL.
  response = await post("/api/task-settings", { accountProxyMode: "global" });
  assert.equal(response.status, 200);
  response = await post("/api/task-settings", { accountProxyMode: "sub2api" });
  assert.equal(response.status, 200);

  response = await post("/api/task-settings", { accountProxyCooldownMinutes: 1 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.settings.accountProxyCooldownMinutes, 1);
  response = await post("/api/jobs/cooldown-batch", { ids: [target.id] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.started, 1);
  assert.equal(response.body.cooldownMinutes, 1);
  assert.equal(response.body.jobs[0].assignedProxyId, updatedJob.assignedProxyId, "cooldown must keep its assigned IP");
  assert.ok(response.body.jobs[0].poolRefreshDueAt);
  const cooling = response.body.jobs[0];
  const coolingTraceCount = (await readTrace()).length;
  const coolingUpdates = accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length;
  await delay(300);
  assert.equal((await readTrace()).length, coolingTraceCount, "cooldown must not log in before its due time");
  await stopConsole();
  const metadataPath = path.join(output, target.id, "job-meta.json");
  const metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
  assert.equal(metadata.pool_refresh_action, "cooldown");
  assert.equal(metadata.pool_refresh_ready, false);
  // Move only the persisted deadline to exercise the restart/expiry path without a minute-long sleep.
  metadata.pool_refresh_due_at = new Date(Date.now() - 1_000).toISOString();
  await fs.writeFile(metadataPath, JSON.stringify(metadata));
  await startConsole();
  await waitFor(async () => {
    const current = (await page()).jobs.find((job) => job.id === target.id);
    return current.status === "completed" && current.attempt > cooling.attempt && !current.poolRefreshAction;
  });
  assert.equal((await page()).jobs.find((job) => job.id === target.id).assignedProxyId, cooling.assignedProxyId);
  assert.equal(accountUpdates.filter((item) => item.id === accountId && item.body.credentials).length, coolingUpdates + 1);
  traces = await readTrace();
  assert.equal(traces.length, coolingTraceCount + 1, "expired cooldown must start exactly one login");
  assert.equal(new URL(traces.at(-1).proxy).hostname, proxies.find((proxy) => proxy.id === cooling.assignedProxyId).host);
  assert.equal(traces.at(-1).fixed, "1");

  const concurrent = await Promise.all(Array.from({ length: 8 }, (_, index) => post("/api/jobs", { email: `concurrent-${index}@example.com` })));
  concurrent.forEach((result) => assert.equal(result.status, 201, JSON.stringify(result.body)));
  const counts = new Map();
  for (const account of accounts) {
    const ip = proxies.find((proxy) => proxy.id === account.proxy_id)?.ip_address;
    if (ip) counts.set(ip, (counts.get(ip) || 0) + 1);
  }
  for (const result of concurrent) {
    const ip = proxies.find((proxy) => proxy.id === result.body.job.assignedProxyId).ip_address;
    counts.set(ip, (counts.get(ip) || 0) + 1);
  }
  assert.ok(Math.abs([...counts.values()][0] - [...counts.values()][1]) <= 1, "parallel imports must reserve balanced assignments");
  await waitFor(async () => (await page()).jobs.filter((job) => job.email.startsWith("concurrent-") && job.status === "completed").length === 8);

  const setting = JSON.parse(await fs.readFile(path.join(output, "task-settings.json"), "utf8"));
  assert.equal(setting.accountProxyCooldownMinutes, 1);
  assert.equal(setting.accountProxyMode, "sub2api", "proxy distribution mode should persist in global task settings");
  assert.equal(setting.codexAuthMode, "sub2api");
  assert.equal(traces.at(-1).authMode, "sub2api", "authorization source must persist after restart");

  const bound = (await page()).jobs.find(job => job.id === target.id);
  const bindingRoute = `/api/jobs/${target.id}/proxy-binding`;
  const historyRoute = `${base}/api/jobs/${target.id}/proxy-history`;
  assert.equal((await fetch(historyRoute)).status, 403, "history requires console authentication");
  const readIpHistory = async () => {
    const result = await fetch(historyRoute, { headers });
    assert.equal(result.status, 200);
    const { history } = await result.json();
    assert(history.every(item => Object.keys(item).every(key => ['ipAddress', 'lastRequestAt', 'nodes', 'quality', 'ipAddedAt', 'historicalAccountCount', 'iproyal'].includes(key))), 'history exposes only public proxy details');
    assert(!JSON.stringify(history).includes('secret-'), 'history omits proxy credentials');
    assert.equal(history.length, new Set(history.map(item => item.ipAddress)).size, "history deduplicates shared exits");
    return history;
  };
  const historyBeforeSwitch = await readIpHistory();
  assert(historyBeforeSwitch.some(item => item.ipAddress === bound.boundProxies[0].ipAddress));
  const invalid = await post(bindingRoute, { proxyId: -1 });
  assert.equal(invalid.status, 400, `ROW_IP_SWITCH_ROUTE actual=${invalid.status}`);
  const remoteBefore = accounts.find(account => account.id === accountId).proxy_id;
  const replacement = { id: 4, name: "Replacement", protocol: "http", host: "replacement.invalid", port: 8080, ip_address: "198.51.100.40", status: "active" };
  proxies.push(replacement);
  assert.equal((await post(bindingRoute, { proxyId: bound.assignedProxyId })).status, 409);
  assert.equal((await post(bindingRoute, { proxyId: 999 })).status, 409);
  const oldProxyUrl = `${base}/api/sub2api/proxies/${remoteBefore}`;
  const oldProxy = await (await fetch(oldProxyUrl, { headers })).json();
  await fs.writeFile(pauseLogin, "hold");
  try {
    response = await post(bindingRoute, { proxyId: replacement.id });
    assert.equal(response.status, 202, JSON.stringify(response.body));
    assert.equal(accounts.find(account => account.id === accountId).proxy_id, remoteBefore);
    const blockedDelete = await fetch(oldProxyUrl, { method: "DELETE", headers, body: JSON.stringify({ revision: oldProxy.revision }) });
    assert.equal(blockedDelete.status, 409);
    assert.match((await blockedDelete.json()).error, /等待原绑定账号重新登录/);
  } finally {
    await fs.unlink(pauseLogin);
  }
  await waitFor(async () => {
    const current = (await page()).jobs.find(job => job.id === target.id);
    return current?.status === "completed" && !current.poolRefreshAction && current.assignedProxyId === replacement.id;
  });
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, replacement.id);
  const replacementUrl = `${base}/api/sub2api/proxies/${replacement.id}`;
  const replacementEdit = await (await fetch(replacementUrl, { headers })).json();
  response = await post(bindingRoute, { proxyId: 0 });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  await waitFor(async () => {
    const current = (await page()).jobs.find(job => job.id === target.id);
    return current?.status === "completed" && !current.poolRefreshAction && current.assignedProxyId === null;
  });
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, 0);
  assert.equal((await readTrace()).at(-1).proxy, "");
  const removed = await fetch(replacementUrl, { method: "DELETE", headers, body: JSON.stringify({ revision: replacementEdit.revision }) });
  assert.equal(removed.status, 200, await removed.text());
  assert(!proxies.some(proxy => proxy.id === replacement.id));
  assert((await readIpHistory()).some(item => item.ipAddress === replacement.ip_address), "deleted proxy remains in account history");
  const detailRoute = `${historyRoute}?ip=${encodeURIComponent(replacement.ip_address)}`;
  assert.equal((await fetch(detailRoute)).status, 403, 'IP details require authentication');
  const detailWrites = accountUpdates.length;
  const detailLogins = (await readTrace()).length;
  const detailOauth = oauthRequests.length;
  catalogOffline = true;
  try {
    const detailResponse = await fetch(detailRoute, { headers });
    assert.equal(detailResponse.status, 200, 'saved details work with a deleted proxy and offline catalog');
    const detail = await detailResponse.json();
    assert.equal(detail.ipAddress, replacement.ip_address);
    assert.equal(detail.proxy.host, replacement.host);
    assert.equal(detail.proxy.protocol, replacement.protocol);
    assert.equal(detail.proxy.name, replacement.name);
    assert(detail.accounts.some(account => account.email === target.email), 'saved bindings are available in details');
    assert(Array.isArray(detail.periods));
    assert(!JSON.stringify(detail).includes('secret-'), 'details omit credentials');
    for (const query of ['&from=bad', '&offset=-1', '&from=2020-01-01&to=2026-01-01']) {
      assert.equal((await fetch(detailRoute + query, { headers })).status, 400, 'invalid history range rejected');
    }
    assert.equal((await fetch(`${historyRoute}?ip=203.0.113.250`, { headers })).status, 404, 'unknown history rejected');
  } finally { catalogOffline = false; }
  assert.equal(accountUpdates.length, detailWrites, 'reading historical details sends no pool mutations');
  assert.equal((await readTrace()).length, detailLogins);
  assert.equal(oauthRequests.length, detailOauth);
  console.log('ACCOUNT_IP_DETAIL_PASS auth; deleted proxy; offline catalog; saved metadata and periods; validation; read-only');
  console.log("ROW_IP_SWITCH_PASS exact-node direct-relogin pool-sync delete-blocked-until-relogin");

  const bindOnlyNode = { id: 5, name: "Binding only", protocol: "http", host: "bind-only.invalid", port: 8080, ip_address: "198.51.100.50", status: "active" };
  proxies.push(bindOnlyNode);
  const duplicate = { ...structuredClone(accounts.find(a => a.id === accountId)), id: nextAccountId++ };
  accounts.push(duplicate);
  const beforeBindingOnly = structuredClone(accounts.filter(a => [accountId, duplicate.id].includes(a.id)));
  const traceBeforeBindingOnly = (await readTrace()).length, logoutBeforeBindingOnly = oauthRequests.length;
  const attemptBeforeBindingOnly = (await page()).jobs.find(j => j.id === target.id).attempt;
  assert.equal((await post(bindingRoute, { proxyId: bindOnlyNode.id, relogin: 'false' })).status, 400);
  rejectProxyUpdateAccountId = duplicate.id;
  response = await post(bindingRoute, { proxyId: bindOnlyNode.id, relogin: false });
  assert.equal(response.status, 502, JSON.stringify(response.body));
  assert.equal((await page()).jobs.find(j => j.id === target.id).assignedProxyId, null, "failed remote write preserves local route");
  assert.deepEqual(accounts.filter(a => [accountId, duplicate.id].includes(a.id)), beforeBindingOnly, "partial remote write is compensated");
  rejectProxyUpdateAccountId = null;
  response = await post(bindingRoute, { proxyId: bindOnlyNode.id, relogin: false });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  assert.equal(response.body.job.assignedProxyId, bindOnlyNode.id);
  assert.equal(response.body.job.attempt, attemptBeforeBindingOnly, "binding-only must not log in");
  assert.equal((await readTrace()).length, traceBeforeBindingOnly);
  assert.equal(oauthRequests.length, logoutBeforeBindingOnly, "binding-only must not revoke sessions");
  for (const previous of beforeBindingOnly) {
    const actual = accounts.find(a => a.id === previous.id);
    assert.deepEqual(actual, { ...previous, proxy_id: bindOnlyNode.id }, "all matching rows change only proxy_id");
  }
  response = await post(bindingRoute, { proxyId: 0, relogin: false });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  assert.equal(response.body.job.assignedProxyId, null);
  for (const previous of beforeBindingOnly) assert.deepEqual(accounts.find(a => a.id === previous.id), { ...previous, proxy_id: 0 });
  assert.equal(response.body.job.attempt, attemptBeforeBindingOnly, 'direct binding retains current login');
  assert.equal((await readTrace()).length, traceBeforeBindingOnly);
  assert.equal(oauthRequests.length, logoutBeforeBindingOnly);
  response = await post(bindingRoute, { proxyId: bindOnlyNode.id, relogin: false });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  accounts.splice(accounts.findIndex(a => a.id === duplicate.id), 1);
  response = await post(`/api/jobs/${target.id}/regenerate`, {});
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await waitFor(async () => { const current = (await page()).jobs.find(j => j.id === target.id); return current.attempt > attemptBeforeBindingOnly && current.status === "completed" && !current.poolRefreshAction; });
  const nextRoute = (await readTrace()).at(-1);
  assert.equal(new URL(nextRoute.proxy).hostname, bindOnlyNode.host, "next helper request uses the newly bound proxy");
  assert.equal(Number(nextRoute.oauthProxyId), bindOnlyNode.id, "next OAuth request uses the newly bound proxy");
  await stopConsole(); await startConsole();
  assert.equal((await page()).jobs.find(j => j.id === target.id).assignedProxyId, bindOnlyNode.id, "binding-only persists across restart");
  assert.equal(accounts.find(a => a.id === accountId).proxy_id, bindOnlyNode.id);
  const historyAfterRestart = await readIpHistory();
  for (const ip of [replacement.ip_address, bindOnlyNode.ip_address, ...historyBeforeSwitch.map(item => item.ipAddress)]) {
    assert(historyAfterRestart.some(item => item.ipAddress === ip), "manual and binding-only history persists across restart: " + ip);
  }
  console.log("BINDING_ONLY_PASS all matching rows; credentials preserved; no logout/login; next helper/OAuth route; restart");

  // Seed a current detection and an already-due persisted deadline. The real
  // scheduler must select a free exit and mutate both routes after restart.
  const rotation = { enabled: true, intervalMinutes: 60, relogin: false, rotateMatched: false, rotateMismatched: true };
  assert.equal((await post('/api/task-settings', { proxyRotation: rotation })).status, 200);
  const rotationJob = (await page()).jobs.find(j => j.id === target.id);
  await stopConsole();
  const supplier = JSON.parse(await fs.readFile(path.join(output, 'sub2api-settings.json'), 'utf8'));
  const detector = JSON.parse(await fs.readFile(path.join(output, 'model-fingerprint.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return JSON.stringify({version:1,groupPolicyVersion:2,settings:{},accounts:{}});
  }));
  const backend = createHash('sha256').update(`${sub2Url}\0fixture-key`).digest('hex').slice(0,24);
  const signature = JSON.stringify({ models: rotationJob.modelFingerprint.models, minProbability: rotationJob.modelFingerprint.minProbability,
    planType: (rotationJob.planType || 'unknown').toLowerCase(), backend,
    routing: JSON.stringify({bindings:supplier.planTypeBindings || {},profiles:(supplier.profiles || []).map(p => [p.id,p.groupIds])}) });
  detector.accounts[target.email] = { result: { id: 'fixture-rotation', status: 'mismatch', checkedAt: new Date().toISOString(), signature, models: [] } };
  await fs.writeFile(path.join(output, 'model-fingerprint.json'), JSON.stringify(detector));
  const scheduleDb = new DatabaseSync(path.join(output, 'helper-operations.sqlite'));
  scheduleDb.prepare('INSERT OR REPLACE INTO proxy_rotation_due VALUES(?,?,?,?)').run(backend, createHash('sha256').update(target.email).digest('hex'), JSON.stringify(rotation), 0);
  for (const [id, ip] of [[6,'198.51.100.60'],[7,'198.51.100.70']]) {
    proxies.push({id,name:'Free '+id,protocol:'http',host:'free-'+id+'.invalid',port:8080,ip_address:ip,status:'active'});
  }
  for (const email of ['old-a','old-b']) scheduleDb.prepare('INSERT OR IGNORE INTO proxy_account_history VALUES(?,?,?,NULL)').run(backend, '198.51.100.60', email);
  seedCities(scheduleDb, backend, proxies);
  scheduleDb.close();
  const noLoginBeforeScheduled = (await readTrace()).length;
  await startConsole();
  await waitFor(async () => (await page()).jobs.find(j => j.id === target.id).assignedProxyId === 7);
  assert.equal(accounts.find(a => a.id === accountId).proxy_id, 7, 'scheduled rotation updates actual pool route');
  assert.equal((await readTrace()).length, noLoginBeforeScheduled, 'scheduled binding-only does not log in');
  assert.equal((await post('/api/task-settings', { proxyRotation: { enabled: false } })).status, 200);
  console.log('SCHEDULED_IP_ROTATION_PASS current mismatch filter; persisted due; free exit; history ordering; actual pool route; no relogin');
  const reloginRotation = {...rotation,relogin:true};
  assert.equal((await post('/api/task-settings', {proxyRotation:reloginRotation})).status, 200);
  await stopConsole();
  const reloginDb = new DatabaseSync(path.join(output, 'helper-operations.sqlite'));
  reloginDb.prepare('INSERT OR REPLACE INTO proxy_rotation_due VALUES(?,?,?,?)').run(backend, createHash('sha256').update(target.email).digest('hex'), JSON.stringify(reloginRotation), 0);
  proxies.push({id:8,name:'Relogin exit',protocol:'http',host:'relogin-exit.invalid',port:8080,ip_address:'198.51.100.80',status:'active'});
  seedCities(reloginDb, backend, proxies);
  reloginDb.close();
  const beforeScheduledRelogin = (await readTrace()).length;
  await startConsole();
  await waitFor(async () => { const current = (await page()).jobs.find(j => j.id === target.id); return current?.assignedProxyId === 8 && current.status === 'completed' && !current.poolRefreshAction && accounts.find(a => a.id === accountId).proxy_id === 8 && (await readTrace()).length > beforeScheduledRelogin; });
  assert.equal(accounts.find(a => a.id === accountId).proxy_id, 8);
  assert.equal((await readTrace()).length, beforeScheduledRelogin + 1, 'scheduled relogin starts exactly once');
  assert.equal(new URL((await readTrace()).at(-1).proxy).hostname, 'relogin-exit.invalid');
  assert.equal((await post('/api/task-settings', {proxyRotation:{enabled:false}})).status, 200);
  console.log('SCHEDULED_IP_RELOGIN_PASS new exit; logout; exactly one login; pool credentials and route synchronized');
  // Exercise the real scheduler with only cross-city alternatives, and wait for
  // its persisted retry deadline so an unchanged binding alone cannot false-pass.
  assert.equal((await post('/api/task-settings', { proxyRotation: rotation })).status, 200);
  await stopConsole();
  const noCityDb = new DatabaseSync(path.join(output, 'helper-operations.sqlite'));
  const rotationAccountKey = createHash('sha256').update(target.email).digest('hex');
  noCityDb.prepare('INSERT OR REPLACE INTO proxy_rotation_due VALUES(?,?,?,?)').run(backend, rotationAccountKey, JSON.stringify(rotation), 0);
  seedCities(noCityDb, backend, proxies, proxy => proxy.id === 8 ? 'Seattle' : 'Portland');
  noCityDb.close();
  const updatesBeforeNoCity = accountUpdates.filter(item => item.id === accountId).length;
  const loginsBeforeNoCity = (await readTrace()).length;
  await startConsole();
  const retryDb = new DatabaseSync(path.join(output, 'helper-operations.sqlite'), { readOnly: true });
  try {
    await waitFor(() => retryDb.prepare('SELECT due FROM proxy_rotation_due WHERE pool=? AND account=?').get(backend, rotationAccountKey)?.due > 0);
  } finally { retryDb.close(); }
  assert.equal((await page()).jobs.find(job => job.id === target.id).assignedProxyId, 8);
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, 8);
  assert.equal(accountUpdates.filter(item => item.id === accountId).length, updatesBeforeNoCity, 'no cross-city binding write');
  assert.equal((await readTrace()).length, loginsBeforeNoCity, 'no login when no same-city exit exists');
  assert.equal((await post('/api/task-settings', { proxyRotation: { enabled: false } })).status, 200);
  console.log('SCHEDULED_SAME_CITY_SKIP_PASS real scheduler scanned; no same-city candidate; local/pool route unchanged; no account write; no login');
  const finalHistory = await readIpHistory();
  for (const ip of ["198.51.100.70", "198.51.100.80"]) assert(finalHistory.some(item => item.ipAddress === ip), "automatic rotation history: " + ip);
  const otherJob = (await page()).jobs.find(job => job.email.startsWith("concurrent-"));
  const otherHistory = await (await fetch(`${base}/api/jobs/${otherJob.id}/proxy-history`, { headers })).json();
  assert(!otherHistory.history.some(item => [replacement.ip_address, bindOnlyNode.ip_address, "198.51.100.70", "198.51.100.80"].includes(item.ipAddress)), "account histories remain isolated");
  assert.equal((await fetch(`${base}/api/jobs/${otherJob.id}/proxy-history?ip=${replacement.ip_address}`, { headers })).status, 404, 'detail belongs to the selected account history');
  console.log('ACCOUNT_IP_HISTORY_PASS authenticated; shared-exit dedupe; manual and automatic switching; deleted proxy; restart; account isolation');

  // Request history gates both explicit binding and the real rotation worker.
  assert.equal((await post('/api/task-settings', {proxyReuseCooldown:{enabled:true,days:3,degradedExtraDays:2},proxyRotation:rotation})).status,200);
  await stopConsole();
  const reuseDb = new DatabaseSync(path.join(output,'helper-operations.sqlite'));
  const usedAt=Date.now();
  seedCities(reuseDb,backend,proxies);
  for(const node of proxies) reuseDb.prepare('INSERT OR REPLACE INTO proxy_account_history VALUES(?,?,?,?)').run(backend,node.ip_address,'reuse-fixture',usedAt);
  reuseDb.prepare('INSERT OR REPLACE INTO proxy_rotation_due VALUES(?,?,?,?)').run(backend,rotationAccountKey,JSON.stringify(rotation),0);
  reuseDb.close();
  const beforeReuseWrites=accountUpdates.length,beforeReuseLogins=(await readTrace()).length;
  await startConsole();
  const reuseRead=new DatabaseSync(path.join(output,'helper-operations.sqlite'),{readOnly:true});
  try { await waitFor(()=>reuseRead.prepare('SELECT due FROM proxy_rotation_due WHERE pool=? AND account=?').get(backend,rotationAccountKey)?.due>0); }
  finally { reuseRead.close(); }
  assert.equal((await page()).jobs.find(j=>j.id===target.id).assignedProxyId,8);
  assert.equal(accountUpdates.length,beforeReuseWrites,'cooling exits never cause automatic rebind');
  assert.equal((await readTrace()).length,beforeReuseLogins);
  let reuseOptions=await post('/api/sub2api/options',{config:{baseUrl:sub2Url,adminApiKey:'fixture-key'},includeInactiveProxies:true});
  assert(reuseOptions.body.proxies.every(p=>p.reuseCooldown.paused && !p.availableForBinding));
  response=await post(bindingRoute,{proxyId:7,relogin:false});
  assert.equal(response.status,409,JSON.stringify(response.body));
  assert.equal((await post('/api/task-settings',{proxyRotation:{enabled:false}})).status,200);
  response=await post('/api/jobs',{email:'reuse-blocked@example.com'});
  assert.equal(response.status,409,'new allocation rejected while all exits cool');
  assert.equal((await post('/api/task-settings',{proxyReuseCooldown:{enabled:false}})).status,200);
  response=await post(bindingRoute,{proxyId:7,relogin:false});
  assert.equal(response.status,202,JSON.stringify(response.body));
  assert.equal(response.body.job.assignedProxyId,7,'disabling restores candidate without re-login');
  assert.equal((await readTrace()).length,beforeReuseLogins);
  console.log('PROXY_REUSE_HTTP_PASS persisted cooldown; real scheduler skip; existing binding retained; manual rebind blocked; new allocation blocked; disable restores eligibility');
  assert.equal((await post('/api/task-settings', { proxyReuseCooldown: { enabled: true } })).status, 200);
  response = await post(bindingRoute, { proxyId: 8, relogin: true, force: true });
  assert.equal(response.status, 202, JSON.stringify(response.body));
  await waitFor(async () => { const current = (await page()).jobs.find(job => job.id === target.id);
    return current.assignedProxyId === 8 && current.status === 'completed' && !current.poolRefreshAction;
  });
  assert.equal((await readTrace()).length, beforeReuseLogins + 1, 'forced cooldown switch relogs exactly once');
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, 8);
  assert.equal((await post(bindingRoute, { proxyId: 7, relogin: false, force: true })).status, 202);
  assert.equal((await post('/api/task-settings', { proxyReuseCooldown: { enabled: false } })).status, 200);
  console.log('FORCED_IP_RELOGIN_PASS cooldown bypass; logout; exactly one login; pool route sync; forced binding-only restore');

  // Remote OAuth must also pin a matching global proxy, even when direct fallback is enabled.
  await fs.writeFile(failLogin, "1");
  const globalProxy = `http://b:secret-b@${proxies[2].host}:${proxies[2].port}`;
  response = await post("/api/account-proxy-settings", { proxyUrl: globalProxy, allowDirectFallback: true, mode: "global" });
  assert.equal(response.status, 200);
  const pinned = await post("/api/jobs", { email: "global-pinned@example.com" });
  assert.equal(pinned.status, 201);
  await waitFor(async () => (await page()).jobs.find((job) => job.id === pinned.body.job.id)?.status === "failed");
  const pinnedTraces = (await readTrace()).filter((item) => item.args.includes("global-pinned@example.com"));
  assert.equal(pinnedTraces.length, 1, "remote OAuth must not rotate or fall back from its pinned global proxy");
  assert.equal(pinnedTraces[0].fixed, "1");
  assert.equal(pinnedTraces[0].oauthProxyId, "3");
  assert.equal(new URL(pinnedTraces[0].proxy).hostname, proxies[2].host);
  await fs.unlink(failLogin);
  assert.equal((await post('/api/task-settings', { accountProxyMode: 'sub2api' })).status, 200);
  const deletionPreview = async id => {
    const r = await fetch(`${base}/api/sub2api/proxies/${id}?deletion=1`, { headers });
    assert.equal(r.status, 200); return r.json();
  };
  const deleteWithAccounts = async (id, preview, accountAction) => {
    const r = await fetch(`${base}/api/sub2api/proxies/${id}`, { method: 'DELETE', headers,
      body: JSON.stringify({ revision: preview.revision, accountsRevision: preview.deletion.revision, accountAction }) });
    return { status: r.status, body: await r.json() };
  };
  const removalNode = id => ({ id, name: `Deletion fixture ${id}`, protocol: 'http', host: `delete-${id}.invalid`,
    port: 8080, ip_address: `192.0.2.${id}`, status: 'active' });
  proxies.push(removalNode(90));
  assert.equal((await post(bindingRoute, { proxyId: 90, relogin: false })).status, 202);
  let preview = await deletionPreview(90);
  assert(preview.deletion.accounts.some(account => account.email === target.email));
  assert(preview.deletion.availableIpCount > 0);
  const extraReference = { id: 990, platform: 'anthropic', type: 'apikey', proxy_id: 90, status: 'active', schedulable: true, credentials: {} };
  accounts.push(extraReference);
  assert.equal((await deleteWithAccounts(90, preview, 'binding')).status, 409, 'new reference must require a fresh confirmation');
  accounts.splice(accounts.indexOf(extraReference), 1);
  preview = await deletionPreview(90);
  rejectProxyUpdateAccountId = accountId;
  const rejectedRemoval = await deleteWithAccounts(90, preview, 'binding');
  assert.notEqual(rejectedRemoval.status, 200);
  assert(proxies.some(node => node.id === 90), 'failed migration deleted old node');
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, 90, 'failed migration lost old binding');
  rejectProxyUpdateAccountId = null;
  const removalLogins = (await readTrace()).length;
  response = await deleteWithAccounts(90, await deletionPreview(90), 'binding');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert(response.body.accounts.every(account => account.proxyId && !account.paused));
  assert(!proxies.some(node => node.id === 90));
  assert.equal((await readTrace()).length, removalLogins, 'binding deletion logged in');
  assert.equal((await page()).jobs.find(job => job.id === target.id).assignedProxyId, accounts.find(account => account.id === accountId).proxy_id);
  console.log('PROXY_DELETE_MIGRATION_PASS preview; stale references; failed migration preserves proxy; local and pool bindings; no login');

  proxies.push(removalNode(91));
  assert.equal((await post(bindingRoute, { proxyId: 91, relogin: false })).status, 202);
  const beforeRemovalRelogin = (await readTrace()).length;
  response = await deleteWithAccounts(91, await deletionPreview(91), 'relogin');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  await waitFor(async () => (await readTrace()).length > beforeRemovalRelogin && (await page()).jobs.find(job => job.id === target.id)?.status === 'completed');
  assert.equal((await readTrace()).length, beforeRemovalRelogin + 1);
  assert(!proxies.some(node => node.id === 91));
  console.log('PROXY_DELETE_RELOGIN_PASS migrated pool first; old proxy removed; exactly one reauthorization');

  proxies.push(removalNode(92));
  assert.equal((await post(bindingRoute, { proxyId: 92, relogin: false })).status, 202);
  accounts.push({ ...extraReference, id: 992, proxy_id: 92 });
  for (const node of proxies) assert.equal((await setPolicy(node.id, true)).status, 200);
  preview = await deletionPreview(92);
  assert.equal(preview.deletion.availableIpCount, 0);
  response = await deleteWithAccounts(92, preview, 'binding');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert(response.body.accounts.every(account => account.paused && account.proxyId === null));
  assert(!proxies.some(node => node.id === 92));
  assert.equal(accounts.find(account => account.id === accountId).schedulable, false);
  assert.equal(accounts.find(account => account.id === accountId).proxy_id, 0);
  assert.equal(accounts.find(account => account.id === 992).schedulable, false);
  assert.equal(accounts.find(account => account.id === 992).proxy_id, 0);
  let pausedJob = (await page()).jobs.find(job => job.id === target.id);
  assert.equal(pausedJob.inspectionPaused, true);
  await stopConsole(); await startConsole();
  pausedJob = (await page()).jobs.find(job => job.id === target.id);
  assert.equal(pausedJob.inspectionPaused, true, 'pause lost after restart');
  assert.equal(pausedJob.sub2apiEnabled, false);
  assert.equal(pausedJob.assignedProxyId, null);
  console.log('PROXY_DELETE_NO_CAPACITY_PASS pauses persisted; pool disabled before unbinding; pool-only references; restart');

  for (const node of proxies) assert.equal((await setPolicy(node.id, false)).status, 200);
  proxies.push(removalNode(93));
  const otherRoute = `/api/jobs/${otherJob.id}/proxy-binding`;
  assert.equal((await post(otherRoute, { proxyId: 93, relogin: false })).status, 202);
  preview = await deletionPreview(93);
  assert(preview.deletion.availableIpCount > 0);
  response = await deleteWithAccounts(93, preview, 'pause');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert(response.body.accounts.every(account => account.paused));
  assert.equal((await page()).jobs.find(job => job.id === otherJob.id).inspectionPaused, true);
  console.log('PROXY_DELETE_EXPLICIT_PAUSE_PASS honors no-switch choice even with spare IPs');
  console.log("console account proxy mode smoke passed: exit-IP balancing, concurrent imports, fixed login route, IP switch, logout, reauthorization, failed-login freshness, sync retry, cooldown expiry and restart recovery");
} catch (error) {
  error.message += `\nConsole output:\n${consoleLogs}`;
  throw error;
} finally {
  await stopConsole();
  await close(sub2);
  await close(official);
  await fs.rm(temp, { recursive: true, force: true });
}

async function startConsole() {
  const port = Number(new URL(base).port);
  consoleChild = spawn(process.execPath, [path.join(root, "src", "console-server.mjs"), "--host", "127.0.0.1", "--port", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      ONBOARDING_OUTPUT_ROOT: output,
      ONBOARDING_PROTOCOL_SCRIPT: protocolWrapper,
      CHATGPT_BASE: `http://127.0.0.1:${officialPort}`,
      AUTH_BASE: `http://127.0.0.1:${officialPort}`,
      TOSUB2_SESSION_NATIVE_HTTP: "1",
      TOSUB2_TLS_PROFILE: "chrome142",
      LOCALAPPDATA: path.join(temp, "local"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  consoleChild.stdout.on("data", (chunk) => { consoleLogs = `${consoleLogs}${chunk}`.slice(-20_000); });
  consoleChild.stderr.on("data", (chunk) => { consoleLogs = `${consoleLogs}${chunk}`.slice(-20_000); });
  await waitFor(async () => {
    const response = await fetch(`${base}/api/bootstrap`).catch(() => null);
    if (!response?.ok) return false;
    const data = await response.json();
    headers = { "content-type": "application/json", "x-console-token": data.token };
    return true;
  });
}

async function stopConsole() {
  if (!consoleChild || consoleChild.exitCode !== null) return;
  const exited = new Promise((resolve) => consoleChild.once("exit", resolve));
  consoleChild.kill("SIGTERM");
  await Promise.race([exited, delay(4_000)]);
  if (consoleChild.exitCode === null) {
    consoleChild.kill("SIGKILL");
    await exited;
  }
}

async function post(route, body) {
  const response = await fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function page() {
  const response = await fetch(`${base}/api/jobs`, { headers });
  return response.json();
}

async function readTrace() {
  return (await fs.readFile(protocolTrace, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function waitFor(predicate) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(75);
  }
  throw new Error("Timed out waiting for account proxy behavior");
}

async function listen(server, port) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
}

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function send(res, status, value) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const authMode = process.argv.includes("--cli") ? "cli" : "sub2api";
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-plan-proxy-"));
const output = path.join(temp, "output");
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const tracePath = path.join(temp, "trace.jsonl");
const wrapper = path.join(temp, "protocol.mjs");
const planOverrides = path.join(temp, "plan-overrides.json");
const dynamic = "http://user-sid-12345678-t-20:fixture@dynamic.invalid:8080";
const accounts = [{ id: 1, platform: "openai", type: "oauth", status: "active", proxy_id: 1, credentials: { email: "existing@example.test", plan_type: "plus" } }];
const proxies = [
  { id: 1, name: "A", protocol: "http", host: "a.invalid", port: 8080, ip_address: "198.51.100.10", status: "active" },
  { id: 2, name: "A2", protocol: "http", host: "a2.invalid", port: 8080, ip_address: "198.51.100.10", status: "active" },
  { id: 3, name: "B", protocol: "http", host: "b.invalid", port: 8080, ip_address: "198.51.100.20", status: "active" },
];
const requests = [];
let proxiesAvailable = true;
const remote = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  const url = new URL(req.url, "http://fixture");
  requests.push({ path: url.pathname, body });
  if (url.pathname === "/api/v1/admin/proxies/all") return send(res, proxiesAvailable ? proxies : []);
  if (url.pathname.startsWith("/api/v1/admin/proxies/")) return send(res, { data: proxies.find((item) => item.id === Number(url.pathname.split("/").at(-1))) });
  if (url.pathname === "/api/v1/admin/groups/all") return send(res, []);
  if (url.pathname === "/api/v1/admin/accounts" && req.method === "GET") return send(res, { data: { items: accounts, total: accounts.length, pages: 1 } });
  if (url.pathname === "/api/v1/admin/accounts/batch" && req.method === "POST") {
    const created = [];
    for (const account of body.accounts) {
      const row = { ...account, id: 100 + accounts.length };
      accounts.push(row);
      created.push(row);
    }
    return send(res, { success: created.length, failed: 0, accounts: created });
  }
  if (/\/api\/v1\/admin\/accounts\/\d+$/.test(url.pathname)) {
    const account = accounts.find((item) => item.id === Number(url.pathname.split("/").at(-1)));
    if (!account) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "account not found" }));
    }
    if (req.method === "GET") return send(res, { data: account });
    if (["PUT", "PATCH"].includes(req.method)) {
      Object.assign(account, body);
      return send(res, { success: true, data: account });
    }
    res.writeHead(405, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "method not allowed" }));
  }
  return send(res, {});
});
let rejectSessionLogout = true;
const sessionUpstream = http.createServer(async (req, res) => {
  for await (const chunk of req) void chunk;
  res.setHeader("content-type", "application/json");
  if (req.url === "/oauth/token") {
    const claims = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    res.end(JSON.stringify({ access_token: `header.${claims}.signature`, refresh_token: "fixture-refresh" }));
  } else if (req.url === "/backend-api/accounts/logout_all" && !rejectSessionLogout) {
    res.end(JSON.stringify({ ok: true }));
  } else {
    res.statusCode = 503;
    res.end(JSON.stringify({ error: { message: "fixture logout rejected" } }));
  }
});
let child;
let headers;
let logs = "";
let poolBase;
let sessionBase;
const profiles = [
  { id: "default", name: "Balanced", proxyId: "balanced" },
  { id: "free", name: "Direct", proxyId: "direct" },
  { id: "pro", name: "Pinned", proxyId: "3" },
  { id: "keep", name: "Keep", proxyId: "" },
];
try {
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(wrapper, `import fs from "node:fs/promises";
import { seedWebSession } from ${JSON.stringify(new URL("./account-web-fixture.mjs", import.meta.url).href)};
const email = process.argv[process.argv.indexOf("--email") + 1];
const output = process.argv[process.argv.indexOf("--sub2api-out") + 1];
await fs.appendFile(${JSON.stringify(tracePath)}, JSON.stringify({ phase: "login", email, proxy: process.env.CHATGPT_PROXY_URL, fixed: process.env.CHATGPT_PROXY_FIXED }) + "\\n");
console.log("[1/5] Start ChatGPT web login");
console.log("Email OTP (r=resend, q=quit):");
process.stdin.resume();
await new Promise(resolve => process.stdin.once("data", resolve));
const overrides = JSON.parse(await fs.readFile(${JSON.stringify(planOverrides)}, "utf8").catch(() => "{}"));
const planType = overrides[email] || (email.startsWith("free") ? "free" : email.startsWith("pro") ? "pro" : email.startsWith("keep") ? "keep" : "plus");
const route = process.env.TOSUB2_PHASED_PROXY === "1" ? await new Promise((resolve, reject) => {
  process.once("message", message => message.error ? reject(new Error(message.error)) : resolve(message.route));
  process.send({ type: "codex-proxy-request", id: "fixture", planType, workspaceId: "workspace-personal" });
}) : { proxyUrl: process.env.CHATGPT_PROXY_URL || null, sub2ApiOAuth: { proxyId: Number(process.env.TOSUB2_OAUTH_PROXY_ID) || null } };
await fs.appendFile(${JSON.stringify(tracePath)}, JSON.stringify({ phase: "codex", email, route }) + "\\n");
await fs.writeFile(output, JSON.stringify({ type: "sub2api-data", accounts: [{ platform: "openai", type: "oauth", credentials: { email, plan_type: planType, access_token: "fixture", refresh_token: "fixture" }, extra: { email, plan_type: planType } }] }));
await seedWebSession(output);
console.log("[ok] Saved sub2api import: " + output);
process.disconnect(); process.stdin.destroy();
`);
  await new Promise((resolve) => remote.listen(0, "127.0.0.1", resolve));
  poolBase = `http://127.0.0.1:${remote.address().port}`;
  await new Promise((resolve) => sessionUpstream.listen(0, "127.0.0.1", resolve));
  sessionBase = `http://127.0.0.1:${sessionUpstream.address().port}`;
  await start();
  assert.equal((await post("/api/task-settings", { accountProxyMode: "plan" })).status, 409);
  await settings();
  assert.equal((await post("/api/task-settings", { accountProxyMode: "plan", codexAuthMode: authMode, maxAccountsPerIp: 100 })).status, 200);
  const unconfigured = (await post("/api/jobs", { email: "unconfigured@example.test" })).body.job;
  await waitFor(async () => (await job(unconfigured.id)).status === "failed");
  assert.match((await job(unconfigured.id)).lastError, /动态代理/);
  assert.equal((await post("/api/account-proxy-settings", { mode: "plan", proxyUrl: dynamic, allowDirectFallback: false })).status, 200);
  const imported = await post("/api/jobs/batch", { text: "plus-a@example.test\nplus-b@example.test\nfree-a@example.test\npro-a@example.test" });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const ids = imported.body.jobs.map((item) => item.id);
  await waitFor(async () => (await jobs()).filter((item) => ids.includes(item.id) && item.status === "email_otp").length === 4);
  for (const id of ids) assert.equal((await job(id)).assignedProxyId, null, "do not bind before web PlanType discovery");
  assert.equal((await post("/api/task-settings", { accountProxyMode: "global" })).status, 409, "active login prevents mode change");
  await Promise.all(ids.map((id) => post(`/api/jobs/${id}/input`, { action: "email_otp", value: "123456" })));
  await waitFor(async () => (await jobs()).filter((item) => ids.includes(item.id) && item.status === "completed").length === 4);
  let traces = await trace();
  const login = traces.filter((item) => item.phase === "login");
  assert.equal(login.length, 4);
  assert(login.every((item) => item.proxy === new URL(dynamic).href && item.fixed === "0"), `all web logins use dynamic proxy with rotation enabled: ${JSON.stringify(login)}`);
  const routes = traces.filter((item) => item.phase === "codex");
  assert(routes.every(item => item.route.codexAuthMode === authMode), "selected OAuth mode survives PlanType routing");
  assert.deepEqual(routes.filter((item) => item.email.startsWith("plus")).map((item) => item.route.sub2ApiOAuth.proxyId).sort(), [2, 3]);
  const dynamicProxyUrl = new URL(dynamic).href;
  const dynamicHost = new URL(dynamic).host;
  const dynamicSessionOf = (url) => {
    const parsed = new URL(url);
    return { host: parsed.host, session: (decodeURIComponent(parsed.username).match(/(?:^|-)sid-([A-Za-z0-9]+)(?=-|$)/) || [])[1] || null };
  };
  const freeRoute = routes.find((item) => item.email.startsWith("free")).route;
  const freeSession = dynamicSessionOf(freeRoute.proxyUrl);
  assert.equal(freeSession.host, dynamicHost, "a direct PlanType authorizes through the same dynamic proxy as its Web login");
  assert.match(freeSession.session || "", /^[a-f0-9]{8}$/, "the authorization phase pins a per-account session");
  assert.notEqual(freeSession.session, "12345678", "the shared configured session is never reused for an account");
  assert.equal(routes.find((item) => item.email.startsWith("pro")).route.sub2ApiOAuth.proxyId, 3);
  assert(routes.filter((item) => !item.email.startsWith("free")).every((item) => item.route.proxyUrl !== dynamicProxyUrl && item.route.proxyUrl !== freeRoute.proxyUrl), "a bound PlanType keeps its own proxy");
  const upload = await post("/api/sub2api/upload", { ids, config: { baseUrl: poolBase, adminApiKey: "fixture-key", proxyId: "balanced" } });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const created = accounts.filter((item) => ids.some((id) => imported.body.jobs.find((job) => job.id === id).email === item.credentials.email));
  assert.equal(created.length, 4);
  assert(!Object.hasOwn(created.find((item) => item.credentials.email.startsWith("free")), "proxy_id"), "direct create must omit zero FK; only updates send 0 to unbind");
  assert.equal(created.find((item) => item.credentials.email.startsWith("pro")).proxy_id, 3);
  assert(!JSON.stringify(requests).includes('"proxy_id":"balanced"'), "toSub2 marker never reaches Sub2API");
  let page = await jobs();
  const switchSelectionPage = await (await fetch(`${base}/api/jobs`, { headers })).json();
  for (const job of switchSelectionPage.jobs) {
    const selected = switchSelectionPage.selection.find((item) => item.id === job.id);
    assert.equal(typeof selected?.canSwitchProxy, "boolean", "PlanType batch selection includes proxy-switch eligibility");
    assert.equal(selected.canSwitchProxy, job.canSwitchProxy, "PlanType batch and row proxy-switch eligibility agree");
  }
  assert.equal(switchSelectionPage.selection.find((item) => item.email === "plus-a@example.test").canSwitchProxy, true, "balanced PlanType accounts can enable the switch-IP button");
  assert.equal(switchSelectionPage.selection.find((item) => item.email === "free-a@example.test").canSwitchProxy, true, "direct PlanType accounts can explicitly apply their configured direct route");
  assert.deepEqual(page.find((item) => item.email === "plus-a@example.test").boundIps, [proxies.find((proxy) => proxy.id === page.find((item) => item.email === "plus-a@example.test").assignedProxyId).ip_address]);
  const options = await post("/api/sub2api/options", { config: { baseUrl: poolBase, adminApiKey: "fixture-key" } });
  assert.deepEqual(options.body.proxies.map((proxy) => proxy.accountCount), [2, 2, 2], "both proxy modes count distinct accounts by shared exit IP");
  assert.equal(options.body.directAccountCount, 1, "direct accounts have a separate count");
  const namedProxy = proxies.find((proxy) => proxy.id === page.find((item) => item.email === "plus-a@example.test").assignedProxyId);
  namedProxy.name = "测试出口备注";
  await post("/api/sub2api/options", { config: { baseUrl: poolBase, adminApiKey: "fixture-key" } });
  const namedJob = (await jobs()).find((item) => item.email === "plus-a@example.test");
  // Diagnostics can complete between reads; this regression checks binding identity and names.
  const bindingIdentity = nodes => nodes.map(({ id, name, ipAddress }) => ({ id, name, ipAddress }));
  assert.deepEqual(bindingIdentity(namedJob.boundProxies), [{ id: namedProxy.id, name: "测试出口备注", ipAddress: namedProxy.ip_address }], "binding display follows the current Sub2API name");
  const statusNames = await (await fetch(`${base}/api/sub2api/account-status?refresh=1`, { headers })).json();
  assert.deepEqual(bindingIdentity(statusNames.accounts["plus-a@example.test"].boundProxies), bindingIdentity(namedJob.boundProxies), "status polling preserves current proxy names");
  assert.equal(JSON.stringify(page).includes("fixture-key"), false);
  const free = page.find((item) => item.email === "free-a@example.test");
  assert.equal(free.canSwitchProxy, true);
  assert.equal(free.boundProxyStatus, "direct");
  assert.deepEqual(free.boundProxies, [], "direct accounts never display a stale proxy name");
  const switchResult = await post("/api/jobs/switch-proxy-batch", { ids: [free.id] });
  assert.equal(switchResult.status, 200);
  assert.equal(switchResult.body.failed.length, 1, "direct targets are attempted, not rejected by an automatic-balancing restriction");
  const switchRequestsBefore = requests.length;
  const mixedSwitch = await post("/api/jobs/switch-proxy-batch", { ids: [page.find((item) => item.email === "plus-b@example.test").id, free.id] });
  assert.equal(mixedSwitch.status, 200);
  assert.equal(mixedSwitch.body.skipped, 0, "both balanced and direct plans support an explicit manual switch");
  assert.equal(mixedSwitch.body.failed.length, 2, "both targets reach the failing logout fixture");
  assert.deepEqual(mixedSwitch.body.failed.map((item) => item.email).sort(), ["free-a@example.test", "plus-b@example.test"]);
  assert.match(mixedSwitch.body.failed[0].error, /fixture logout rejected/);
  assert.equal((await job(free.id)).assignedProxyId, null);
  assert.equal(requests.slice(switchRequestsBefore).some((item) => JSON.stringify(item.body).includes(free.email)), false, "failed logout never updates the direct account in the pool");
  let preservedId = page.find((item) => item.email === "plus-a@example.test").assignedProxyId;
  let preservedProxy = proxies.find((item) => item.id === preservedId);
  profiles[0].proxyId = "direct";
  profiles[1].proxyId = "3";
  profiles[2].proxyId = "1";
  await settings();
  assert.equal(accounts.find((item) => item.credentials.email === "plus-a@example.test").proxy_id, preservedId, "profile edits never override the first binding");
  assert.equal(Number(accounts.find((item) => item.credentials.email === "free-a@example.test").proxy_id || 0), 0, "direct binding stays direct after profile edits");
  assert.equal(accounts.find((item) => item.credentials.email === "pro-a@example.test").proxy_id, 3, "pinned binding stays pinned after profile edits");
  await post("/api/account-proxy-settings", { mode: "plan", proxyUrl: "", allowDirectFallback: true });
  await stop(); await start();
  const saved = JSON.parse(await fs.readFile(path.join(output, "task-settings.json")));
  assert.equal(saved.accountProxyMode, "plan");
  assert.equal((await job(ids[0])).assignedProxyId, preservedId);
  assert.equal((await (await fetch(`${base}/api/sub2api/settings`, { headers })).json()).profiles.find((item) => item.id === "default").proxyId, "direct");
  // Profile edits are passive; relogin now applies the current plan, not a historical one.
  profiles[0].proxyId = "balanced"; profiles[1].proxyId = "direct"; profiles[2].proxyId = "3";
  await settings();
  assert.equal((await post("/api/jobs/relogin-batch", { ids: [ids[0]] })).status, 200);
  await waitFor(async () => (await job(ids[0])).status === "email_otp");
  await post(`/api/jobs/${ids[0]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(ids[0])).status === "completed" && !(await job(ids[0])).poolRefreshAction);
  assert.equal((await job(ids[0])).assignedProxyId, preservedId, "relogin retains balanced binding");
  traces = await trace();
  const repeatedLogin = traces.findLast((item) => item.phase === "login" && item.email === "plus-a@example.test");
  assert.equal(new URL(repeatedLogin.proxy).hostname, preservedProxy.host, "later web login uses the original binding without a global proxy");
  assert.equal(repeatedLogin.fixed, "1", "later web login never rotates or falls back");
  assert.equal(accounts.length, 5, "relogin updates existing account");
  const beforeImport = (await trace()).length;
  const reimport = await post("/api/jobs/batch", { text: "plus-a@example.test" });
  assert.equal(reimport.body.updated, 1);
  assert.equal((await job(ids[0])).assignedProxyId, preservedId, "reimport keeps the binding");
  assert.equal((await trace()).length, beforeImport, "reimport does not trigger another login");
  profiles[1].proxyId = preservedId === 3 ? "1" : "3";
  await settings();
  await fs.writeFile(planOverrides, JSON.stringify({ "plus-a@example.test": "free" }));
  await post(`/api/jobs/${ids[0]}/relogin`, {});
  await waitFor(async () => (await job(ids[0])).status === "email_otp");
  await post(`/api/jobs/${ids[0]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => !(await job(ids[0])).poolRefreshAction);
  assert.equal((await job(ids[0])).planType, "free");
  assert.equal((await job(ids[0])).assignedProxyId, Number(profiles[1].proxyId), "live subscription change applies the new plan binding");
  assert.equal(accounts.find((item) => item.credentials.email === "plus-a@example.test").proxy_id, Number(profiles[1].proxyId), "pool sync follows the newly verified plan binding");
  preservedId = (await job(ids[0])).assignedProxyId;
  preservedProxy = proxies.find(item => item.id === preservedId);
  const preservedIp = (await job(ids[0])).boundIps[0];
  for (const email of ["free-a@example.test", "pro-a@example.test"]) {
    const id = page.find((item) => item.email === email).id;
    await post(`/api/jobs/${id}/relogin`, {});
    await waitFor(async () => (await job(id)).status === "email_otp");
    await post(`/api/jobs/${id}/input`, { action: "email_otp", value: "123456" });
    await waitFor(async () => (await job(id)).status === "completed" && !(await job(id)).poolRefreshAction);
    const repeated = (await trace()).findLast((item) => item.email === email && item.phase === "login");
    assert.equal(repeated.fixed, "1");
    assert.equal(repeated.proxy, email.startsWith("free") ? (profiles[1].proxyId === "1" ? "http://a.invalid:8080/" : "http://b.invalid:8080/") : "http://b.invalid:8080/", "relogin applies the current fixed PlanType target");
  }
  profiles[1].proxyId = "balanced"; await settings();
  const beforeFailure = (await trace()).length;
  preservedProxy.status = "expired";
  await post(`/api/jobs/${ids[0]}/relogin`, {});
  await waitFor(async () => (await job(ids[0])).poolRefreshError);
  assert.equal((await trace()).length, beforeFailure, "expired binding stops before login without dynamic/direct fallback");
  assert.equal((await job(ids[0])).assignedProxyId, preservedId);
  preservedProxy.status = "active";
  preservedProxy.ip_address = "198.51.100.99";
  await post(`/api/jobs/${ids[0]}/relogin`, {});
  await waitFor(async () => (await job(ids[0])).poolRefreshError);
  assert.equal((await trace()).length, beforeFailure, "changed exit IP never silently replaces the binding");
  preservedProxy.ip_address = preservedIp;
  await post(`/api/jobs/${ids[0]}/relogin`, {});
  await waitFor(async () => (await job(ids[0])).status === "email_otp");
  await post(`/api/jobs/${ids[0]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => !(await job(ids[0])).poolRefreshAction);
  await post("/api/account-proxy-settings", { mode: "plan", proxyUrl: dynamic, allowDirectFallback: false });
  const keepResponse = await post("/api/jobs", { email: "keep-a@example.test" });
  const keepId = keepResponse.body.job.id;
  await waitFor(async () => (await job(keepId)).status === "email_otp");
  await post(`/api/jobs/${keepId}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(keepId)).status === "completed");
  assert.equal((await job(keepId)).boundProxyStatus, "direct", "local account with selected no-proxy route displays direct");
  traces = await trace();
  const keepRoute = traces.findLast((item) => item.email === "keep-a@example.test" && item.phase === "codex").route;
  const keepSession = dynamicSessionOf(keepRoute.proxyUrl);
  assert.equal(keepSession.host, dynamicHost, "a keep-original plan without a binding authorizes through the same dynamic proxy as its Web login");
  assert.match(keepSession.session || "", /^[a-f0-9]{8}$/);
  assert.notEqual(keepSession.session, freeSession.session, "two direct accounts must never share one exit session");
  profiles[0].proxyId = "direct";
  await settings();
  profiles[0].proxyId = "balanced";
  proxiesAvailable = false;
  const unavailable = await settings();
  assert.equal(unavailable.body.profileSync.failed, 0, "profile edit does not allocate proxies for existing bindings");
  proxiesAvailable = true;
  profiles[0].proxyId = "direct";
  await settings();
  profiles[0].proxyId = "balanced";
  await settings();
  // Regression: the subscription is Free and its current plan says direct,
  // but its persisted binding still points at the old paid-plan proxy.
  profiles[1].proxyId = "direct";
  await settings();
  assert.equal((await job(ids[0])).assignedProxyId, preservedId, "editing the plan alone never overrides the existing binding");
  assert.equal((await job(ids[0])).canSwitchProxy, true, "manual switch is not limited to automatic balanced allocation");
  const failedDirect = await post("/api/jobs/switch-proxy-batch", { ids: [ids[0]] });
  assert.equal(failedDirect.body.started, 0);
  assert.equal((await job(ids[0])).assignedProxyId, preservedId, "failed logout keeps the old binding");
  rejectSessionLogout = false;
  const appliedDirect = await post("/api/jobs/switch-proxy-batch", { ids: [ids[0]] });
  assert.equal(appliedDirect.body.started, 1, JSON.stringify(appliedDirect.body));
  await waitFor(async () => (await job(ids[0])).status === "email_otp");
  assert.equal((await trace()).findLast((item) => item.phase === "login" && item.email === "plus-a@example.test").proxy, new URL(dynamic).href, "applying a direct plan logs in through the Web-login dynamic proxy");
  await post(`/api/jobs/${ids[0]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(ids[0])).status === "completed" && !(await job(ids[0])).poolRefreshAction);
  assert.equal((await job(ids[0])).assignedProxyId, null);
  assert.equal((await job(ids[0])).boundProxyStatus, "direct");
  assert.equal(accounts.find((item) => item.credentials.email === "plus-a@example.test").proxy_id, 0, "pool proxy cleared after manual switch to direct");
  const directRoute = (await trace()).findLast((item) => item.phase === "codex" && item.email === "plus-a@example.test").route;
  const directSession = dynamicSessionOf(directRoute.proxyUrl);
  assert.equal(directSession.host, dynamicHost, "a direct plan authorizes through the same dynamic proxy as the Web login");
  assert.match(directSession.session || "", /^[a-f0-9]{8}$/, "the authorization phase pins a per-account session");
  assert.equal(directRoute.sub2ApiOAuth.proxyId, null, "the pool binding stays direct");
  await stop(); await start();
  await post(`/api/jobs/${ids[0]}/relogin`, {});
  await waitFor(async () => (await job(ids[0])).status === "email_otp");
  await post(`/api/jobs/${ids[0]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(ids[0])).status === "completed" && !(await job(ids[0])).poolRefreshAction);
  assert.equal((await job(ids[0])).assignedProxyId, null, "explicit direct binding survives restart and ordinary relogin");
  assert.equal((await trace()).findLast((item) => item.phase === "login" && item.email === "plus-a@example.test").proxy, new URL(dynamic).href, "an ordinary relogin of a direct plan keeps the Web-phase dynamic proxy");
  assert.equal(profiles[1].proxyId, "direct", "manual switch leaves the Free plan unchanged");
  profiles[2].proxyId = "1"; await settings();
  const fixedSwitch = await post("/api/jobs/switch-proxy-batch", { ids: [ids[3]] });
  assert.equal(fixedSwitch.body.started, 1);
  await waitFor(async () => (await job(ids[3])).status === "email_otp");
  await post(`/api/jobs/${ids[3]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(ids[3])).status === "completed" && !(await job(ids[3])).poolRefreshAction);
  assert.equal((await job(ids[3])).assignedProxyId, 1, "fixed plan switches to its specified node instead of balancing");
  const balancedBefore = (await job(ids[1])).boundIps[0];
  const balancedSwitch = await post("/api/jobs/switch-proxy-batch", { ids: [ids[1]] });
  assert.equal(balancedSwitch.body.started, 1);
  await waitFor(async () => (await job(ids[1])).status === "email_otp");
  await post(`/api/jobs/${ids[1]}/input`, { action: "email_otp", value: "123456" });
  await waitFor(async () => (await job(ids[1])).status === "completed" && !(await job(ids[1])).poolRefreshAction);
  assert.notEqual((await job(ids[1])).boundIps[0], balancedBefore, "balanced manual switch still chooses a different exit IP");
  console.log("PASS: first-login PlanType binding; later web login/OAuth reuse fixed IP after restart; matching balanced bindings stay stable; missing/changed IP stops without reassignment");
  console.log("PASS: manual Free switch clears historical proxy to direct, pool proxy_id=0, fixed-plan target, balanced different exit, failed-logout atomicity and restart persistence");
  if (process.argv.includes("--serve")) {
    await fs.writeFile(planOverrides, JSON.stringify({ "plus-b@example.test": "free" }));
    await post(`/api/jobs/${ids[1]}/relogin`, {});
    await waitFor(async () => (await job(ids[1])).status === "email_otp");
    await post(`/api/jobs/${ids[1]}/input`, { action: "email_otp", value: "123456" });
    await waitFor(async () => (await job(ids[1])).status === "completed" && !(await job(ids[1])).poolRefreshAction);
    assert.equal((await job(ids[1])).planType, "free");
    assert((await job(ids[1])).assignedProxyId > 0, "UI fixture reproduces Free/direct plan with a historical proxy binding");
    const fixture = { url: base, output, temp };
    await fs.writeFile(process.env.TOSUB2_BROWSER_FIXTURE_FILE || path.join(root, "tmp/plan-proxy-20261031/browser-fixture.json"), JSON.stringify(fixture));
    console.log(`UI_FIXTURE=${base}`);
    await new Promise((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
} catch (error) {
  error.message += `\n${logs}`;
  throw error;
} finally {
  await stop();
  remote.closeAllConnections();
  await new Promise((resolve) => remote.close(resolve));
  sessionUpstream.closeAllConnections();
  await new Promise((resolve) => sessionUpstream.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}
async function settings() { const response = await post("/api/sub2api/settings", { config: { baseUrl: poolBase, adminApiKey: "fixture-key", groupIds: [], proxyId: "balanced" }, profiles, activeProfileId: "default", planTypeBindings: { plus: "default", free: "free", pro: "pro", keep: "keep" } }); assert.equal(response.status, 200, JSON.stringify(response.body)); return response; }
async function start() {
  child = spawn(process.execPath, [path.join(root, "src/console-server.mjs"), "--host", "127.0.0.1", "--port", String(port)], { cwd: root, env: { ...process.env, ONBOARDING_OUTPUT_ROOT: output, ONBOARDING_PROTOCOL_SCRIPT: wrapper, LOCALAPPDATA: path.join(temp, "local"), TOSUB2_TLS_PROFILE: "chrome142", NODE_ENV: "test", TOSUB2_SESSION_NATIVE_HTTP: "1", CHATGPT_BASE: sessionBase, AUTH_BASE: sessionBase }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.on("data", (chunk) => { logs = `${logs}${chunk}`.slice(-12000); });
  child.stderr.on("data", (chunk) => { logs = `${logs}${chunk}`.slice(-12000); });
  await waitFor(async () => { const response = await fetch(`${base}/api/bootstrap`).catch(() => null); if (!response?.ok) return false; headers = { "content-type": "application/json", "x-console-token": (await response.json()).token }; return true; });
}
async function stop() { if (!child || child.exitCode !== null || child.signalCode !== null) return; const exited = new Promise((resolve) => child.once("exit", resolve)); child.kill("SIGTERM"); await exited; }
async function post(route, body) { const response = await fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; }
async function jobs() { return (await (await fetch(`${base}/api/jobs`, { headers })).json()).jobs; }
async function job(id) { return (await jobs()).find((item) => item.id === id); }
async function trace() { return (await fs.readFile(tracePath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse); }
async function waitFor(predicate) { const deadline = Date.now() + 25000; while (Date.now() < deadline) { if (await predicate()) return; await new Promise((resolve) => setTimeout(resolve, 80)); } throw new Error("Timed out waiting for phased proxy behavior"); }
function send(res, body) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }
function freePort() { return new Promise((resolve) => { const server = net.createServer(); server.listen(0, "127.0.0.1", () => { const port = server.address().port; server.close(() => resolve(port)); }); }); }

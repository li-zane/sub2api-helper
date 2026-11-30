import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { CookieJar } from "../src/protocol-login.mjs";
import { getAccountBrowserIdentity } from "../src/account-browser-identity.mjs";
import { writeAccountWebSession } from "../src/account-web-session.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-web-monitor-http-"));
const output = path.join(root, "output");
const id = "11111111-1111-4111-8111-000000000001";
const email = "monitored@example.test";
const pendingOAuth = process.argv.includes("--pending-oauth");
const failedRefresh = process.argv.includes("--failed-refresh") || pendingOAuth;
const deactivatedToken = process.argv.includes("--deactivated-token");
const stableOAuth = process.argv.includes("--stable-oauth") || deactivatedToken;
const authRecovery = process.argv.includes("--pool-auth-error");
const manualDisabled = process.argv.includes("--manual-disabled");
const cooling = process.argv.includes("--cooling");
const degradationCooling = process.argv.includes("--degradation-cooling");
const cooldownFile = path.join(output, degradationCooling ? 'degradation-cooldown.json' : 'overload-cooldown.json');
const retrySync = process.argv.includes("--sync-failure");
const samePlanSpace = process.argv.includes("--same-plan-space");
const scenario = process.argv.includes("--web-only") ? "web-only" : process.argv.includes("--binding-drift") ? "binding" : process.argv.includes("--workspace-lost") || (failedRefresh && !pendingOAuth) ? "workspace" : "expired";
const webOnly = scenario === "web-only";
const sharedSlots = process.argv.includes("--shared-slots");
const foregroundId = "22222222-2222-4222-8222-000000000002";
const initialPlan = scenario === "binding" || stableOAuth || samePlanSpace || pendingOAuth ? "free" : "business";
const dir = path.join(output, id);
const webFile = path.join(dir, "web-session.json");
const resultFile = path.join(dir, "sub2api-import-oauth.json");
const traceFile = path.join(root, "trace.json");
let authStatus = 200;
let holdAuth = false, unblockAuth;
const tokenFor = workspace => `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...(deactivatedToken ? { "https://api.openai.com/auth": { chatgpt_account_id: workspace } } : {}) })).toString("base64url")}.signature`;
const token = tokenFor("personal"), deadToken = tokenFor("old");
const remoteAccount = { id: 10, platform: "openai", type: "oauth", status: "active", proxy_id: 1, credentials: { email, plan_type: initialPlan, access_token: "old-Codex", refresh_token: "old-refresh" }, extra: {} };
const updates = [];
const recoveries = [];
let failClear = retrySync;
const pool = http.createServer(async (req, res) => {
  const chunks = []; for await (const b of req) chunks.push(b);
  const p = new URL(req.url, "http://fixture").pathname;
  res.setHeader("content-type", "application/json");
  if (p === "/api/v1/admin/proxies/all") return res.end(JSON.stringify({ data: [{ id: 1, name: "Old paid IP", protocol: "http", host: "old-proxy.test", port: 8080, ip_address: "198.51.100.1" }] }));
  if (p === "/api/v1/admin/proxies/1") return res.end(JSON.stringify({ data: { id: 1, protocol: "http", host: "old-proxy.test", port: 8080, ip_address: "198.51.100.1" } }));
  if (p === "/api/v1/admin/groups/all") return res.end(JSON.stringify({ data: [] }));
  if (p === "/api/v1/admin/accounts") return res.end(JSON.stringify({ data: { items: [remoteAccount], total: 1, pages: 1 } }));
  if (p === "/api/v1/admin/accounts/10" && req.method === "PUT") {
    const update = JSON.parse(Buffer.concat(chunks).toString()); updates.push(update); Object.assign(remoteAccount, update);
    return res.end(JSON.stringify({ data: remoteAccount }));
  }
  if (p === "/api/v1/admin/accounts/10/clear-error") {
    recoveries.push("clear-error"); remoteAccount.status = "active"; remoteAccount.error_message = "";
    if (failClear) { failClear = false; res.statusCode = 503; return res.end(JSON.stringify({ message: "partial cleanup failure" })); }
    return res.end(JSON.stringify({ data: remoteAccount }));
  }
  if (p === "/api/v1/admin/accounts/10/schedulable") {
    recoveries.push("schedulable"); Object.assign(remoteAccount, JSON.parse(Buffer.concat(chunks).toString()));
    return res.end(JSON.stringify({ data: remoteAccount }));
  }
  if (p === "/api/v1/admin/accounts/10") return res.end(JSON.stringify({ data: remoteAccount }));
  res.statusCode = 404; res.end("{}");
});
const requests = [];
const upstream = http.createServer((req, res) => {
  const p = new URL(req.url, "http://fixture").pathname;
  requests.push({ path: p, cookie: req.headers.cookie, device: req.headers["oai-device-id"], account: req.headers["chatgpt-account-id"] });
  res.setHeader("content-type", "application/json");
  if (p === "/api/auth/session") {
    const respond = () => {
      res.statusCode = authStatus;
      res.end(JSON.stringify(authStatus !== 200 ? { message: "temporary failure" } : deactivatedToken && req.headers.cookie?.includes("context-old") ? { user: { email }, accessToken: deadToken } : req.headers.cookie?.includes("renewed") ? { user: { email }, accessToken: token } : {}));
    };
    if (holdAuth) { unblockAuth = respond; return; }
    return respond();
  }
  if (p.endsWith("/accounts/check/v4-2023-04-27")) return res.end(JSON.stringify({ current_account_id: "personal", accounts: {
    old: { account: { account_id: "old", plan_type: "business", is_deactivated: true } },
    personal: { account: { account_id: "personal", structure: "personal", plan_type: "free", can_access_with_session: true } },
    ...(failedRefresh ? { personalAlias: { account: { account_id: "personal", structure: "personal", plan_type: "free", can_access_with_session: true } } } : {}),
  } }));
  if (p.endsWith("/accounts/sessions")) {
    if (deactivatedToken && req.headers.authorization === `Bearer ${deadToken}`) { res.statusCode=402;return res.end(JSON.stringify({error:{code:"deactivated_workspace",message:"Payment Required"}})); }
    return res.end(JSON.stringify({ devices: [{ session_id: "same-browser", display_name: "Persistent browser", is_current_device: true, last_signed_in_ip_address: "203.0.113.4" }] }));
  }
  res.statusCode = 404; res.end("{}");
});
await new Promise(r => pool.listen(0, "127.0.0.1", r));
await new Promise(r => upstream.listen(0, "127.0.0.1", r));
const poolUrl = `http://127.0.0.1:${pool.address().port}`;
const webUrl = `http://127.0.0.1:${upstream.address().port}`;
const wrapper = path.join(root, "protocol.mjs");
let child, exited, headers, base, logs = "";
const wait = async fn => {
  for (const deadline = Date.now() + 20_000; Date.now() < deadline;) { const value = await fn().catch(() => null); if (value) return value; if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error(logs); await new Promise(r => setTimeout(r, 50)); }
  const details = headers ? {
    logs: await api(`/api/jobs/${id}/logs`).catch(() => null),
    job: (await api('/api/jobs').catch(() => null))?.body.jobs?.find(job => job.id === id),
    monitor: await api('/api/web-session-monitor').catch(() => null),
  } : null;
  throw new Error("fixture timed out\n" + logs + "\n" + JSON.stringify(details));
};
async function start() {
  // Windows can allocate fetch-blocked ports (e.g. 6665) for listen(0).
  let port;
  do { const l = http.createServer(); await new Promise(r => l.listen(0, "127.0.0.1", r)); port = l.address().port; await new Promise(r => l.close(r)); } while (port <= 10080);
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [process.env.WEB_MONITOR_TEST_SERVER || "src/console-server.mjs", "--host", "127.0.0.1", "--port", String(port)], {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: output, LOCALAPPDATA: root, TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(root, "creds"), TOSUB2_MAC_CREDENTIAL_ROOT: path.join(root, "creds"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32), TOSUB2_SESSION_NATIVE_HTTP: "1", CHATGPT_BASE: webUrl, SUB2API_MONITOR_ENABLED: "0", ONBOARDING_PROTOCOL_SCRIPT: wrapper },
  });
  child.stdout.on("data", b => { logs += b; }); child.stderr.on("data", b => { logs += b; }); exited = new Promise(r => child.once("exit", r));
  const boot = await wait(async () => (await fetch(base + "/api/bootstrap")).json());
  headers = { "content-type": "application/json", "x-console-token": boot.token };
}
async function stop() { if (child?.exitCode === null) { child.kill("SIGTERM"); await exited; } }
async function api(route, body) {
  const res = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
}
try {
  await fs.mkdir(dir, { recursive: true });
  const identity = await getAccountBrowserIdentity(email, { root: path.join(output, "browser-identities") });
  const jar = new CookieJar(); jar.setFromResponse(webUrl, new Headers({ "set-cookie": `session=${deactivatedToken ? "context-old" : scenario === "expired" || webOnly ? "old" : "renewed"}; Path=/` }));
  await writeAccountWebSession(webFile, { email, identity, cookies: jar.toJSON(), web: { workspaceId: scenario === "binding" || deactivatedToken ? "personal" : "old" }, accessToken: null });
  if (stableOAuth || samePlanSpace || pendingOAuth) { remoteAccount.proxy_id = 0; remoteAccount.credentials.chatgpt_account_id = samePlanSpace ? "old-personal" : "personal"; }
  if (authRecovery) { remoteAccount.status = "error"; remoteAccount.schedulable = false; remoteAccount.error_message = "Token revoked (401)"; }
  if (cooling || degradationCooling) remoteAccount.schedulable = false;
  if (!webOnly) await fs.writeFile(resultFile, JSON.stringify({ type: "sub2api-data", accounts: [remoteAccount] }));
  const originalOAuth = !webOnly && await fs.readFile(resultFile, "utf8");
  await fs.writeFile(path.join(dir, "job-meta.json"), JSON.stringify({ version: 1, email, status: webOnly || failedRefresh ? "failed" : "completed", result_saved: !webOnly, plan_type: initialPlan, assigned_proxy_id: stableOAuth || samePlanSpace || pendingOAuth ? null : 1, authorization_proxy_selected: true, bound_ip: stableOAuth || samePlanSpace || pendingOAuth ? null : "198.51.100.1", created_at: "2026-11-01T00:00:00Z",
    ...(failedRefresh ? { pool_refresh_action: "relogin", pool_refresh_ready: false, pool_refresh_error: "WEB_PLAN_UNAVAILABLE: fixture failure" } : {}),
  }));
  if (failedRefresh) await fs.writeFile(path.join(output, "web-session-monitor.json"), JSON.stringify({ version: 1, accounts: { [email]: { status: "repairing", lastRepairAt: new Date(Date.now() - 61 * 60_000).toISOString(), nextCheckAt: new Date(0).toISOString() } } }));
  if (sharedSlots) {
    const fgDir = path.join(output, foregroundId); await fs.mkdir(fgDir);
    await fs.writeFile(path.join(fgDir, "job-meta.json"), JSON.stringify({ version: 1, email: "foreground@example.test", status: "completed", result_saved: true, plan_type: "business", assigned_proxy_id: 1, authorization_proxy_selected: true }));
    await fs.writeFile(path.join(fgDir, "sub2api-import-oauth.json"), JSON.stringify({ type: "sub2api-data", accounts: [{ ...remoteAccount, credentials: { ...remoteAccount.credentials, email: "foreground@example.test" } }] }));
  }
  await fs.writeFile(path.join(output, "task-settings.json"), JSON.stringify({ maxActiveJobs: 1, accountProxyMode: "plan", codexAuthMode: "local", accountProxyCooldownMinutes: 60 }));
  await fs.writeFile(path.join(output, "sub2api-settings.json"), JSON.stringify({ version: 2, config: { baseUrl: poolUrl, adminApiKey: "fixture" }, profiles: [{ id: "default", name: "Paid", proxyId: "1" }, { id: "free", name: "Free", proxyId: "direct" }], planTypeBindings: { business: "default", free: "free" }, activeProfileId: "default" }));
  if (cooling || degradationCooling) await fs.writeFile(cooldownFile, JSON.stringify({ version: 1, accounts: { [email]: {
    enabled: true, backend: crypto.createHash("sha256").update(poolUrl + "\0fixture").digest("hex").slice(0, 24),
    phase: "cooling", resumeAccountIds: ["10"], coolingUntil: new Date(Date.now() + 3600_000).toISOString(),
  } } }));
  await fs.writeFile(wrapper, `import fs from 'node:fs/promises';
if (process.env.TOSUB2_WEB_MONITOR_REPAIR !== '1') {
  console.log('Email OTP (r=resend, q=quit):'); process.stdin.resume();
  await new Promise(resolve => process.stdin.once('data', resolve)); process.exit(0);
}
const f = process.env.TOSUB2_WEB_SESSION_PATH;
const session = JSON.parse(await fs.readFile(f, 'utf8'));
const webOnly = process.argv.includes('--web-only');
await fs.appendFile(${JSON.stringify(path.join(root, "login-modes.txt"))}, webOnly ? 'web\\n' : 'codex\\n');
if (process.env.TOSUB2_WEB_MONITOR_REPAIR !== '1') throw Error('missing monitor context');
if (!webOnly && process.env.TOSUB2_PHASED_PROXY !== '1') throw Error('monitor must re-discover plan before OAuth');
const route = webOnly ? { proxyUrl: 'unchanged' } : await new Promise((resolve, reject) => { process.once('message', m => m.error ? reject(Error(m.error)) : resolve(m.route)); process.send({ type: 'codex-proxy-request', id: 'fixture', planType: 'free', workspaceId: 'personal' }); });
if (!webOnly && route.proxyUrl !== null) throw Error('Free must clear historical paid IP');
await fs.writeFile(${JSON.stringify(traceFile)}, JSON.stringify({ routeDirect: !route.proxyUrl, deviceId: session.identity.deviceId }));
session.cookies = session.cookies.map(c => c.name === 'session' ? { ...c, value: 'renewed' } : c); session.web = { workspaceId: 'personal' }; session.accessToken = ${JSON.stringify(token)}; session.validation = { status: 'valid', verifiedAt: new Date().toISOString() };
await fs.writeFile(f, JSON.stringify(session));
if (!webOnly) await fs.writeFile(${JSON.stringify(resultFile)}, JSON.stringify({ type: 'sub2api-data', accounts: [{ platform: 'openai', type: 'oauth', credentials: { email: ${JSON.stringify(email)}, plan_type: 'free', chatgpt_account_id: 'personal', access_token: 'new-Codex', refresh_token: 'new-refresh' }, extra: { plan_type: 'free' } }] }));
console.log('[ok] Saved web session: ' + f); if (!webOnly) console.log('[ok] Saved sub2api import: ' + ${JSON.stringify(resultFile)});
process.disconnect();
`);
  await start();
  if (deactivatedToken) {
    const failure = await api(`/api/jobs/${id}/sessions`);
    assert.equal(failure.status,409,"workspace failures return actionable JSON instead of gateway 502");
    assert.match(failure.body.error,/deactivated_workspace/);
  }
  if (manualDisabled) {
    assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: false })).status, 200);
    await stop(); await start(); // Manual intent must survive a helper restart.
  }
  assert.equal((await fetch(base + "/api/web-session-monitor")).status, 403);
  let state = await api("/api/web-session-monitor");
  assert.equal(state.status, 200, "WebSession monitor endpoint must exist");
  assert.equal(state.body.settings.enabled, false);
  assert.equal((await api("/api/task-settings", { webSessionMonitor: { enabled: true, intervalMinutes: 0 } })).status, 400);
  assert.equal((await api("/api/web-session-monitor/check", {})).status, 409);
  if (cooling || degradationCooling) {
    // Both the periodic scanner and its "check now" endpoint must honor a
    // persisted cooldown. Skipping keeps the account due for its next scan.
    authStatus = 503;
    await api('/api/task-settings', { webSessionMonitor: { enabled: true, autoRelogin: true, intervalMinutes: 15, retryMinutes: 60 } });
    for (let round = 0; round < 2; round++) {
      await api('/api/web-session-monitor/check', {});
      assert.equal(requests.length, 0, 'cooldown must pause automatic Web probes');
      assert.equal((await api('/api/web-session-monitor')).body.accounts[email], undefined, 'skipped checks must remain due');
      assert.equal(await fs.stat(traceFile).then(() => true, () => false), false, 'cooldown must not start automatic login');
      assert.equal(remoteAccount.schedulable, false, 'Web monitoring must preserve the pool pause');
      if (round === 0) { await stop(); await start(); }
    }
    // Advance the persisted deadline on an isolated fixture, then let the real
    // cooldown worker release its pause; no wall-clock cooldown wait is needed.
    await stop();
    const savedCooldown = JSON.parse(await fs.readFile(cooldownFile, 'utf8'));
    savedCooldown.accounts[email].coolingUntil = new Date(Date.now() - 1000).toISOString();
    await fs.writeFile(cooldownFile, JSON.stringify(savedCooldown));
    await start();
    await wait(async () => remoteAccount.schedulable === true);
    await wait(async () => {
      await api('/api/web-session-monitor/check', {});
      return (await api('/api/web-session-monitor')).body.accounts[email]?.status === 'check_failed';
    });
    assert(requests.some(request => request.path === '/api/auth/session'), 'Web checks resume after cooldown');
    assert.equal(await fs.stat(traceFile).then(() => true, () => false), false, 'transient failure after resume must not log in');
    await api('/api/task-settings', { webSessionMonitor: { enabled: false } });
    console.log(`WEB_COOLDOWN_PAUSE_HTTP_PASS kind=${degradationCooling ? 'degradation' : 'overload'}; no Web requests/login during cooldown; forced scan respects pause; restart preserves pause; due time unchanged; expiry restores pool and Web checks`);
  } else if (sharedSlots) {
    await api(`/api/jobs/${foregroundId}/web-login`, {});
    const fgId = foregroundId;
    await wait(async () => (await api("/api/jobs")).body.jobs.find(j => j.id === fgId)?.status === "email_otp");
    authStatus = 503;
    await api("/api/task-settings", { webSessionMonitor: { enabled: true, autoRelogin: true, intervalMinutes: 15, retryMinutes: 60 } });
    await api("/api/web-session-monitor/check", {});
    assert.equal(requests.length, 0, "a full foreground task pool must defer WebSession probes");
    assert.equal((await api("/api/web-session-monitor")).body.accounts[email], undefined, "a deferred probe must stay due");
    await api(`/api/jobs/${fgId}/cancel`, {});
    await wait(async () => (await api("/api/jobs")).body.stats.active === 0);
    holdAuth = true;
    const checking = api("/api/web-session-monitor/check", {});
    await wait(async () => typeof unblockAuth === "function");
    const stats = (await api("/api/jobs")).body.stats;
    assert.equal(stats.active, 1); assert.equal(stats.webSessionChecks, 1, "probe reserves and reports a shared active slot");
    await api(`/api/jobs/${foregroundId}/web-login`, {});
    const nextId = foregroundId;
    assert.equal((await api("/api/jobs")).body.jobs.find(j => j.id === nextId).status, "queued", "login must not exceed the shared limit while a probe holds the slot");
    holdAuth = false; unblockAuth();
    await checking;
    assert.equal(requests.filter(r => r.path === "/api/auth/session").length, 3, "one check plus at most two retries");
    await wait(async () => (await api("/api/jobs")).body.jobs.find(j => j.id === nextId).status === "email_otp");
    assert.equal((await api("/api/jobs")).body.stats.webSessionChecks, 0);
    await api(`/api/jobs/${nextId}/cancel`, {});
    await api("/api/task-settings", { webSessionMonitor: { enabled: false } });
    console.log("WEB_SHARED_SLOTS_HTTP_PASS foreground-full defers probe; probe holds/reports one shared slot across retries; queued login waits and resumes on release; max-three-attempts");
  } else {
  // 503 while refreshing a Web token must NOT initiate a login or alter binding.
  authStatus = 503;
  await api("/api/task-settings", { webSessionMonitor: { enabled: true, autoRelogin: true, intervalMinutes: 15, retryMinutes: 60 } });
  // A startup settings-triggered scan may still be finishing admission. Wait
  // for an actual probe rather than assuming its empty snapshot is a result.
  await wait(async () => {
    await api("/api/web-session-monitor/check", {});
    return (await api("/api/web-session-monitor")).body.accounts[email]?.status === "check_failed";
  });
  assert.equal((await api("/api/web-session-monitor")).body.accounts[email].status, "check_failed");
  assert.equal(await fs.stat(traceFile).then(() => true, () => false), false);
  assert.equal(remoteAccount.proxy_id, stableOAuth || samePlanSpace || pendingOAuth ? 0 : 1);
  authStatus = 200;
  const started = await api("/api/web-session-monitor/check", {});
  assert(started.body.accounts[email].lastRepairAt, "confirmed failure must enqueue recovery; a fast repair may already have advanced the snapshot");
  if (webOnly) await wait(async () => (await api(`/api/jobs/${id}/logs`)).body.logs?.includes("[web-login] Web 登录态已保存，"));
  else if (!stableOAuth && scenario !== "expired") await wait(async () => remoteAccount.proxy_id === 0 && remoteAccount.credentials.plan_type === "free");
  if (retrySync) {
    await wait(async () => {
      await api("/api/web-session-monitor/check", {});
      return (await api("/api/jobs")).body.jobs.find(j => j.id === id)?.poolRefreshError?.includes("partial cleanup failure");
    });
    assert(!recoveries.includes("schedulable"), "do not enable until cleanup succeeds");
    await stop();
    const metaFile = path.join(dir, "job-meta.json");
    const meta = JSON.parse(await fs.readFile(metaFile, "utf8"));
    assert(Object.values(meta.pool_refresh_recovery || {}).includes(true), "persist partial recovery intent");
    meta.pool_refresh_due_at = new Date(0).toISOString();
    await fs.writeFile(metaFile, JSON.stringify(meta));
    await start();
  }
  await wait(async () => {
    await api("/api/web-session-monitor/check", {});
    return (await api("/api/web-session-monitor")).body.accounts[email].status === "valid";
  });
  state = await api("/api/web-session-monitor");
  assert.equal(state.body.accounts[email].status, "valid");
  assert.equal(state.body.accounts[email].currentWorkspaceId, "personal");
  assert.equal(state.body.accounts[email].devices[0].displayName, "Persistent browser");
  assert.equal(state.body.accounts[email].devices[0].lastSignedInIp, "203.0.113.4");
  assert.equal(JSON.parse(await fs.readFile(traceFile, "utf8")).deviceId, identity.deviceId);
  assert.equal(JSON.parse(await fs.readFile(webFile, "utf8")).identity.deviceId, identity.deviceId);
  if (authRecovery) {
    await wait(async () => !(await api("/api/jobs")).body.jobs.find(j => j.id === id)?.poolRefreshAction);
    assert.equal(remoteAccount.status, "active");
    assert.equal(remoteAccount.error_message, "");
    assert.equal(remoteAccount.schedulable, !manualDisabled && !cooling);
    assert.equal(await fs.readFile(path.join(root, "login-modes.txt"), "utf8"), "web\ncodex\n", "sync retry must never repeat login");
  }
  if (webOnly) {
    assert.equal(await fs.stat(resultFile).then(() => true, () => false), false, "Web-only repair must not enroll in Codex");
    assert.equal(updates.length, 0); assert.equal(remoteAccount.proxy_id, 1);
  } else if (stableOAuth) {
    assert.equal(await fs.readFile(resultFile, "utf8"), originalOAuth, "Web expiry alone must preserve Codex credentials byte-for-byte");
    assert.equal(updates.length, 0, "Web expiry alone must not update the pool");
    assert.equal(await fs.readFile(path.join(root, "login-modes.txt"), "utf8"), "web\n");
  } else {
    assert(updates.some(u => u.proxy_id === 0 && u.credentials?.plan_type === "free"));
    if (scenario === "expired") assert.equal(await fs.readFile(path.join(root, "login-modes.txt"), "utf8"), "web\ncodex\n", "renew Web before authorizing changed workspace");
  }
  assert(requests.some(r => r.path.endsWith("/accounts/check/v4-2023-04-27") && !r.account), "workspace discovery is not scoped to the invalid old space");
  const snapshot = await fs.readFile(path.join(output, "web-session-monitor.json"), "utf8");
  for (const secret of [token, "new-Codex", "new-refresh", "session=renewed"]) assert(!snapshot.includes(secret));
  await stop(); await start();
  state = await api("/api/web-session-monitor"); assert.equal(state.body.settings.enabled, true);
  assert.equal(state.body.accounts[email].devices[0].displayName, "Persistent browser");
  const repairedAt = state.body.accounts[email].lastRepairAt;
  await api("/api/web-session-monitor/check", {});
  assert.equal((await api("/api/web-session-monitor")).body.accounts[email].lastRepairAt, repairedAt);
  await api("/api/task-settings", { webSessionMonitor: { enabled: false } });
  assert.equal((await api("/api/web-session-monitor/check", {})).status, 409);
  console.log(`WEB_SESSION_MONITOR_HTTP_PASS scenario=${deactivatedToken ? "deactivated-token" : stableOAuth ? "stable-oauth" : samePlanSpace ? "same-plan-space" : scenario}; auth/settings; 503 not expired; ${webOnly ? "Web-only renewal without Codex enrollment or pool mutation" : stableOAuth ? "Web renewal preserves OAuth bytes and pool" : "Web-first recovery -> verified workspace/binding -> OAuth -> pool sync"}; persistent device/workspaces; restart/cooldown; no secret snapshots${authRecovery ? `; auth-error-cleared; schedulable=${!manualDisabled && !cooling}; sync-retry=${retrySync}` : ""}`);
  }
} finally { await stop(); await Promise.all([new Promise(r => upstream.close(r)), new Promise(r => pool.close(r))]); await fs.rm(root, { recursive: true, force: true }); }

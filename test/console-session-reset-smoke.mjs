import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { seedWebSession } from "./account-web-fixture.mjs";

for (const scenario of (process.env.SESSION_RESET_SCENARIO ? [process.env.SESSION_RESET_SCENARIO] : ["degradation-start", "degradation-end", "degradation-logout-failure", "degradation-cancel", "degradation-manual-disable", "degradation-retry", "manual-proxy", "manual-direct", "automatic", "automatic-overdue", "automatic-logout-first", "logout-failure", "logout-retry", "oauth-failure", "proxy-changed", "sync-retry", "sync-cancel", "sync-cancel-running", "quota-resume", "queued", "automation-paused", "local-oauth", "oauth-retry", "oauth-retry-action", "banned", "batch-default", "batch-delay", "batch-direct", "batch-cancel", "batch-mixed", "manual-disabled", "manual-disable-during-reset", "single-delay", "manual-logout-failure", "pause-failure", "restore-failure", "multi-sync-failure", "multi-original-off", "multi-restore-failure", "legacy-delay", "expired-on-logout", "expired-automatic", "expired-before-reset", "expired-missing", "expired-recovery-failure", "expired-recovery-cancel", "expired-recovery-restart", "expired-cooldown-restart", "expired-still-unauthorized", "expired-route-changed", "expired-route-changed-restart"])) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-reset-http-")), email = "reset@example.test";
  const id = "11111111-1111-4111-8111-111111111111", dir = path.join(temp, id), trace = path.join(temp, "trace.jsonl");
  const automatic = ["automatic", "automatic-overdue", "automatic-logout-first", "logout-failure", "automation-paused", "expired-automatic"].includes(scenario), direct = ["manual-direct", "batch-direct"].includes(scenario);
  const batch = scenario.startsWith("batch-"), delayed = ["batch-delay", "batch-cancel", "single-delay", "legacy-delay", "automatic-logout-first"].includes(scenario);
  const multi = scenario.startsWith("multi-"), disabled = ["manual-disabled", "manual-disable-during-reset"].includes(scenario);
  const recoverWeb = scenario.startsWith('expired-'), degraded = scenario === 'expired-cooldown-restart';
  const degradationRelogin = scenario.startsWith('degradation-'), reloginAtStart = scenario === 'degradation-start';
  let failPause = scenario === "pause-failure", failRestore = ["restore-failure", "multi-restore-failure"].includes(scenario);
  let child, headers, logs = "", logouts = 0, updates = 0, creates = 0, failSync = ["sync-retry", "sync-cancel"].includes(scenario), cacheClears = 0;
  let webExpired = false, webProbes = 0;
  let failLogout = ["logout-failure", "manual-logout-failure", "degradation-logout-failure", "logout-retry"].includes(scenario);
  let releaseClear;
  const clearGate = scenario === 'sync-cancel-running' ? new Promise(resolve => { releaseClear = resolve; }) : null;
  const webAccessToken = `web.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.signature`;
  const mutations = [], row = { id: 7, platform: "openai", type: "oauth", name: email, status: "active", schedulable: !automatic && scenario !== "manual-disabled",
    proxy_id: direct ? 0 : 3, group_ids: [91], priority: 17, credentials: { email, access_token: "old", refresh_token: "old-refresh", plan_type: "plus", custom: "retain" } };
  const proxy = { id: 3, name: "Original", protocol: "http", host: "fixed.fixture", port: 8080, ip_address: "198.51.100.3", status: "active" };
  if (degraded || degradationRelogin) row.schedulable = false;
  if (scenario === 'quota-resume') row.extra = { codex_7d_used_percent: 100, codex_7d_reset_at: new Date(Date.now() + 86400000).toISOString(), auto_reset_credit_enabled: true };
  const second = { ...structuredClone(row), id: 8, schedulable: scenario !== "multi-original-off" };
  const rows = multi ? [row, second] : [row];
  let failSecondSync = scenario === "multi-sync-failure";
  const append = event => fs.appendFile(trace, JSON.stringify(event) + "\n");
  const json = (res, value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
  const official = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    if (req.url === "/mail") {
      await append({ phase: "mail-baseline" });
      return json(res, []);
    }
    if (recoverWeb && req.url === '/api/auth/session') return json(res, { user: { email }, accessToken: webAccessToken });
    if (scenario === "oauth-failure" && req.url === "/api/auth/session") {
      webProbes++;
      if (webExpired && !req.headers.cookie?.includes("fixture-web-renewed")) return json(res, {}, 401);
      return json(res, { user: { email }, accessToken: webAccessToken });
    }
    if (scenario === "oauth-failure" && req.url === "/backend-api/accounts/check/v4-2023-04-27") {
      return json(res, { current_account_id: "personal", accounts: { personal: {
        account: { account_id: "personal", structure: "personal", plan_type: "free", can_access_with_session: true },
      } } });
    }
    if (req.url === "/backend-api/accounts/logout_all") {
      assert(rows.every(a => a.schedulable === false), "logout ran while pool scheduling was still enabled");
      if (recoverWeb && (!req.headers.cookie?.includes('fixture-web-renewed') || scenario === 'expired-still-unauthorized')) {
        await append({ phase: 'logout-unauthorized' });
        return json(res, { error: 'fixture expired session' }, 401);
      }
      logouts++; await append({ phase: "logout" });
      const failed = failLogout;
      return json(res, failed ? { error: "fixture logout rejected" } : { ok: true }, failed ? 503 : 200);
    }
    return json(res, { error: "unexpected official request" }, 404);
  });
  const pool = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture"), chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (url.pathname === "/api/v1/admin/accounts") return json(res, { data: { items: rows, total: rows.length, pages: 1 } });
    if (url.pathname === "/api/v1/admin/proxies/all") return json(res, [proxy]);
    if (url.pathname === "/api/v1/admin/accounts/batch") { creates++; return json(res, {}); }
    if (url.pathname === '/api/v1/admin/accounts/7/clear-error') { cacheClears++; if (cacheClears === 1 && clearGate) await clearGate; return json(res, { data: row }); }
    const matching = /^\/api\/v1\/admin\/accounts\/(\d+)(\/schedulable)?$/.exec(url.pathname);
    const target = matching && rows.find(a => a.id === Number(matching[1]));
    if (target && matching[2]) {
      if (failPause && body.schedulable === false) return json(res, { message: "fixture pause failed" }, 503);
      target.schedulable = body.schedulable; mutations.push(target.schedulable); await append({ phase: "schedule", id: target.id, enabled: target.schedulable });
      if (failRestore && body.schedulable === true && (!multi || target.id === 8)) return json(res, { message: "fixture restore response lost" }, 503);
      return json(res, {});
    }
    if (target) {
      if (req.method === "PUT") {
        if (scenario === "banned" && Object.keys(body).length === 1 && body.proxy_id === 0) { row.proxy_id = 0; return json(res, { data: row }); }
        assert(!Object.hasOwn(body, "proxy_id"), "credential update changed binding");
        assert(!Object.hasOwn(body, "schedulable")); assert(!Object.hasOwn(body, "group_ids")); assert(!Object.hasOwn(body, "priority"));
        if (failSync || failSecondSync && target.id === 8) return json(res, { message: "fixture sync failed" }, 503);
        updates++; Object.assign(target, body); await append({ phase: "update", id: target.id });
      }
      return json(res, { data: target });
    }
    if (url.pathname.endsWith("/upstream-errors") || url.pathname.endsWith("/requests")) return json(res, { data: { items: [], total: 0 } });
    return json(res, []);
  });
  const listen = async server => {
    // Windows may allocate ephemeral ports that fetch rejects as unsafe.
    while (true) {
      await new Promise(r => server.listen(0, "127.0.0.1", r));
      const port = server.address().port;
      if (port > 10080) return port;
      await new Promise(r => server.close(r));
    }
  };
  const officialBase = `http://127.0.0.1:${await listen(official)}`, poolBase = `http://127.0.0.1:${await listen(pool)}`;
  const config = { baseUrl: poolBase, adminApiKey: "fixture" }, backend = crypto.createHash("sha256").update(poolBase + "\0fixture").digest("hex").slice(0, 24);
  const slot = http.createServer(), port = await listen(slot); await new Promise(r => slot.close(r)); const base = `http://127.0.0.1:${port}`;
  const gate = path.join(temp, "continue");
  // This fixture replaces the session transport's close method. Keep automatic
  // diagnostics independent so they never start a real, unclosable TLS worker.
  const probe = `import fs from 'node:fs/promises';
import {ProxyQualityService} from ${JSON.stringify(pathToFileURL(path.resolve('src/proxy-quality.mjs')).href)};
ProxyQualityService.prototype.check=async function(){return {checkedAt:new Date().toISOString(),status:'failed',stable:null,exits:[]};};
import {TlsFingerprintTransport} from ${JSON.stringify(pathToFileURL(path.resolve('src/tls-transport.mjs')).href)};
TlsFingerprintTransport.prototype.configure=async function(proxy){if(this.rotateProxySessions!==false)throw Error('logout transport must be pinned');this.configuredProxy=proxy;await fs.appendFile(${JSON.stringify(trace)},JSON.stringify({phase:'transport',proxy})+'\\n');};
TlsFingerprintTransport.prototype.fetch=async function(url,options){if(url.endsWith('/backend-api/accounts/logout_all'))await fs.appendFile(${JSON.stringify(trace)},JSON.stringify({phase:'logout-route',proxy:this.configuredProxy})+'\\n');return fetch(url,options);};
TlsFingerprintTransport.prototype.close=async function(){};`;
  const gateAudit = `
import fsSync from 'node:fs';
import assert from 'node:assert/strict';
import {WebSessionMonitor} from ${JSON.stringify(pathToFileURL(path.resolve('src/web-session-monitor.mjs')).href)};
import {OverloadMonitor} from ${JSON.stringify(pathToFileURL(path.resolve('src/overload-monitor.mjs')).href)};
import {OverloadCooldown} from ${JSON.stringify(pathToFileURL(path.resolve('src/overload-cooldown.mjs')).href)};
import {ModelFingerprintService} from ${JSON.stringify(pathToFileURL(path.resolve('src/model-fingerprint.mjs')).href)};
import {AccountSessionResets,sessionResetPending} from ${JSON.stringify(pathToFileURL(path.resolve('src/account-session-reset.mjs')).href)};
let resets;
const loadResets=AccountSessionResets.prototype.load;
AccountSessionResets.prototype.load=async function(...args){await loadResets.apply(this,args);resets=this;};
// Reset state becomes visible before its caller releases the login slot.
// Keep this interval observable so the cooling assertion exercises that race.
const saveReset=AccountSessionResets.prototype.save;
AccountSessionResets.prototype.save=async function(email,changes){
 const result=await saveReset.call(this,email,changes);
 if(changes?.status==='cooling')await new Promise(resolve=>setTimeout(resolve,200));
 return result;
};
for(const Klass of [WebSessionMonitor,OverloadMonitor,OverloadCooldown,ModelFingerprintService]){
 const start=Klass.prototype.start;
 Klass.prototype.start=async function(...args){
  const job=Array.from(await this.listJobs?.()||[]).find(j=>j.email===${JSON.stringify(email)});
  // Listing jobs can complete recovery. Check the current in-memory pause after
  // that await, rather than comparing against an earlier disk snapshot.
  const state=resets?.get(${JSON.stringify(email)});
  if(state?.poolPauseActive){
   const blocked=Klass===WebSessionMonitor?this.isBusy(job):this.isBlocked(${JSON.stringify(email)});
   if(Klass!==WebSessionMonitor || sessionResetPending(state)){
    assert.equal(blocked,true,Klass.name+' ignored the active reset or pool pause');
   } else if(${JSON.stringify(scenario)}==='oauth-failure'){
    assert.equal(blocked,false,'Web monitor still blocked by a finished OAuth failure after restart');
   }
   if(Klass===ModelFingerprintService){assert(this.isBlocked(${JSON.stringify(email)},{manual:true}));assert(!this.getContext().jobs.some(j=>j.email===${JSON.stringify(email)}));}
   fsSync.appendFileSync(${JSON.stringify(trace)},JSON.stringify({phase:'automation-gate',service:Klass.name,blocked})+'\\n');
  }
  return start.apply(this,args);
 };
}
`;
  const api = async (route, body) => { const r = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json() }; };
  const job = async () => (await api("/api/jobs")).data.jobs.find(j => j.id === id);
  const wait = async (fn, message) => { for (const until = Date.now() + 15000; Date.now() < until;) { if (await fn()) return; if (child?.exitCode != null) throw Error(logs); await new Promise(r => setTimeout(r, 30)); } throw Error(message + "\n" + logs + "\n" + JSON.stringify(await job())); };
  async function start() {
    child = spawn(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(probe + gateAudit), "src/console-server.mjs", "--host", "127.0.0.1", "--port", String(port)], {
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: temp,
        LOCALAPPDATA: temp, TOSUB2_CREDENTIAL_KEY: "ab".repeat(32), TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"),
        SUB2API_MONITOR_ENABLED: "0", CHATGPT_BASE: officialBase, AUTH_BASE: officialBase, SESSION_RESET_TRACE: trace,
        SESSION_RESET_GATE: gate, SESSION_RESET_FAIL_OAUTH: ["oauth-failure", "oauth-retry", "oauth-retry-action", "degradation-retry"].includes(scenario) && !(await fs.access(gate+".retry").then(()=>true,()=>false)) ? "1" : "0", TOSUB2_SESSION_NATIVE_HTTP: "0",
        SESSION_RESET_WEB_GATE: recoverWeb ? gate + '.web' : '', SESSION_RESET_FAIL_WEB: scenario === 'expired-recovery-failure' ? '1' : '0',
        ONBOARDING_PROTOCOL_SCRIPT: path.resolve("test/mock-session-reset-protocol.mjs") } });
    child.stdout.on("data", b => { logs += b; }); child.stderr.on("data", b => { logs += b; });
    await wait(async () => { try { const b = await fetch(base + "/api/bootstrap").then(r => r.json()); if (!b.token) return false; headers = { "x-console-token": b.token, "content-type": "application/json" }; return true; } catch { return false; } }, "startup");
  }
  async function stop() { if (child?.exitCode === null) { const done = new Promise(r => child.once("exit", r)); child.kill("SIGTERM"); await done; } }
  try {
    await fs.mkdir(dir); await fs.writeFile(trace, "");
    const output = path.join(dir, "sub2api-import-oauth.json");
    await fs.writeFile(output, JSON.stringify({ type: "sub2api-data", accounts: [{ credentials: { ...row.credentials } }] }));
    await seedWebSession(output);
    if (scenario === 'expired-missing') await fs.rm(path.join(dir, 'web-session.json'));
    if (scenario === 'expired-before-reset') {
      const file = path.join(dir, 'web-session.json'), session = JSON.parse(await fs.readFile(file, 'utf8'));
      session.validation = { status: 'expired' }; await fs.writeFile(file, JSON.stringify(session));
    }
    await fs.writeFile(path.join(dir, "job-meta.json"), JSON.stringify({ version: 1, email, status: scenario === "banned" ? "banned" : "completed", authorization_proxy_selected: true, assigned_proxy_id: direct ? null : 3,
      bound_ip: direct ? null : "198.51.100.3", last_auth_automated: true, last_auth_requirements: { emailOtp: true }, mail_api_url: officialBase + "/mail",
      ...(scenario === "automation-paused" ? { login_automation_pause: { reason: "mfa_failed", at: new Date().toISOString() } } : {}) }));
    const blockerId = "22222222-2222-4222-8222-222222222222";
    if (["queued", "batch-mixed"].includes(scenario)) {
      const blocker = path.join(temp, blockerId); await fs.mkdir(blocker);
      await fs.writeFile(path.join(blocker, "sub2api-import-oauth.json"), JSON.stringify({ type: "sub2api-data", accounts: [{ credentials: { email: "blocker@example.test", plan_type: "plus", access_token: "fixture", refresh_token: "fixture" } }] }));
      await fs.writeFile(path.join(blocker, "job-meta.json"), JSON.stringify({ version: 1, email: "blocker@example.test", status: "completed" }));
    }
    await fs.writeFile(path.join(temp, "task-settings.json"), JSON.stringify({ maxActiveJobs: 1, accountProxyMode: direct ? "global" : "plan", codexAuthMode: scenario === "local-oauth" ? "local" : "sub2api",
      overloadAutoCooldown: { windowMinutes: 15, threshold: 4, cooldownMinutes: 1, reauthorizeAfterCooldown: automatic }, monitoring: { overloadIntervalSeconds: 86400, accountStatusIntervalSeconds: 3600 } }));
    await fs.writeFile(path.join(temp, "sub2api-settings.json"), JSON.stringify({ version: 2, config: { ...config, proxyId: "direct" }, profiles: [{ id: "default", name: "Direct plan", proxyId: "direct", groupIds: [] }], activeProfileId: "default" }));
    if (degraded) await fs.writeFile(path.join(temp, 'degradation-cooldown.json'), JSON.stringify({ version: 1, accounts: {
      [email]: { enabled: true, backend, phase: 'cooling', resumeAccountIds: ['7'], coolingUntil: new Date(Date.now() + 86400000).toISOString(), cooldownMinutes: 720 },
    } }));
    if (automatic) await fs.writeFile(path.join(temp, "overload-cooldown.json"), JSON.stringify({ version: 1, accounts: { [email]: { enabled: true, backend, phase: "cooling", resumeAccountIds: ["7"], coolingUntil: new Date(Date.now() + (scenario === "automatic-overdue" ? -1000 : 1800)).toISOString(),
      ...(scenario === 'automatic-logout-first' ? {phase:'pausing',coolingUntil:null,logoutBeforeCooldown:true,cooldownMinutes:1,resetRequestId:'fixture-logout-first',
        operation:{id:'fixture-cooldown-operation',startedAt:new Date().toISOString(),until:null,cooldownMinutes:1,finishedAt:null}} : {}) } } }));
    if (degradationRelogin) await fs.writeFile(path.join(temp, 'degradation-cooldown.json'), JSON.stringify({ version: 1, accounts: {
      [email]: { enabled: true, backend, phase: 'cooling', resumeAccountIds: ['7'], coolingUntil: new Date(Date.now() + 3600000).toISOString(), cooldownMinutes: 60,
        reloginEnabled: true, reloginTiming: reloginAtStart ? 'start' : 'end', resetRequestId: 'fixture-degradation', cooldownCount: 1,
        operation: { id: 'round-1', startedAt: new Date().toISOString(), finishedAt: null } },
    } }));
    await start();
    if (degradationRelogin) {
      const expire = async () => {
        const file = path.join(temp, 'degradation-cooldown.json'), saved = JSON.parse(await fs.readFile(file, 'utf8'));
        saved.accounts[email].coolingUntil = new Date(Date.now() - 1000).toISOString();
        await fs.writeFile(file, JSON.stringify(saved));
      };
      if (!reloginAtStart) {
        const state = (await job()).degradationCooldown;
        assert.equal(state.paused, true); assert.equal(state.reloginTiming, 'end'); assert.equal(logouts, 0); assert.equal(updates, 0);
        await stop(); await expire(); await start();
      }
      if (scenario === 'degradation-logout-failure') {
        await wait(async () => (await job()).sessionReset?.status === 'failed', 'degradation reset failure not recorded');
        assert.equal(row.schedulable, false); assert.equal(logouts, 1); assert.equal(updates, 0);
        await stop(); await start(); assert.equal(row.schedulable, false); assert.equal(logouts, 1);
        console.log('DEGRADATION_RESET_HTTP_PASS logout failure stays paused across restart'); continue;
      }
      await wait(async () => (await fs.readFile(trace, 'utf8')).includes('"phase":"oauth"'), 'degradation reset never reached OAuth');
      assert.equal(logouts, 1); assert.equal(row.schedulable, false); assert.equal(updates, 0);
      assert.equal((await job()).sessionReset.source, 'degradation');
      const routeEvents = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(routeEvents.find(e => e.phase === 'logout-route').proxy, 'http://fixed.fixture:8080/');
      assert.equal(routeEvents.find(e => e.phase === 'web').proxy, 'http://fixed.fixture:8080/');
      if (scenario === 'degradation-cancel') {
        assert.equal((await api(`/api/jobs/${id}/cancel`, {})).status, 200);
        await stop(); await start(); assert.equal(row.schedulable, false); assert.equal(logouts, 1); assert.equal(updates, 0);
        assert.equal((await job()).sessionReset.status, 'failed');
        console.log('DEGRADATION_RESET_HTTP_PASS cancellation remains paused without duplicate logout'); continue;
      }
      if (scenario === 'degradation-manual-disable') assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: false })).status, 200);
      await fs.writeFile(gate, 'continue');
      if (scenario === 'degradation-retry') {
        // Windows kills the server immediately: its public failure can precede
        // the durable reset and enclosing pool-sync metadata writes.
        await wait(async () => {
          const current = await job();
          const saved = JSON.parse(await fs.readFile(path.join(temp, 'account-session-resets.json'), 'utf8')).accounts[email];
          const metadata = JSON.parse(await fs.readFile(path.join(dir, 'job-meta.json'), 'utf8'));
          return current.sessionReset?.status === 'failed' && saved?.status === 'failed'
            && current.canResetSessions && metadata.status === 'failed'
            && metadata.pool_refresh_action === current.poolRefreshAction
            && metadata.pool_refresh_error === current.poolRefreshError;
        }, 'degradation OAuth failure not durably recorded');
        assert.equal(row.schedulable, false); assert.equal(updates, 0);
        await stop(); await fs.writeFile(gate + '.retry', 'retry'); await fs.unlink(gate); await start();
        await wait(async () => (await job()).canResetSessions, 'restored failed reset did not become retryable');
        assert.equal((await api(`/api/jobs/${id}/session-reset`, {})).status, 202);
        await wait(async () => (await fs.readFile(trace, 'utf8')).match(/"phase":"oauth"/g)?.length === 2, 'manual retry never reached OAuth');
        assert.equal(logouts, 1, 'confirmed logout repeated on manual retry');
        await fs.writeFile(gate, 'continue');
      }
      // Windows terminates the child immediately. Wait for both durable reset
      // completion and the enclosing pool-sync metadata write before restart;
      // the public in-memory completion can precede these filesystem writes.
      await wait(async () => {
        const current = await job();
        const saved = JSON.parse(await fs.readFile(path.join(temp, 'account-session-resets.json'), 'utf8')).accounts[email];
        return current.sessionReset?.status === 'completed' && saved?.status === 'completed' && !current.poolRefreshAction;
      }, 'degradation session reset not durably completed');
      assert.equal(updates, 1); assert.equal(row.proxy_id, 3); assert.equal(row.credentials.access_token, 'reset-new-access');
      if (reloginAtStart) {
        assert.equal(row.schedulable, false, 'start re-login resumed before cooldown deadline');
        assert((await job()).degradationCooldown.reloginCompletedAt);
        await stop(); await start(); assert.equal(row.schedulable, false); assert.equal(logouts, 1);
        await stop(); await expire(); await start();
      }
      if (scenario === 'degradation-manual-disable') assert.equal(row.schedulable, false, 'manual disable lost to reset completion');
      else await wait(async () => row.schedulable && !(await job()).degradationCooldown.paused, 'completed re-login did not resume overdue cooling');
      await stop(); await start(); assert.equal(logouts, 1); assert.equal(updates, 1);
      assert.equal((await job()).degradationCooldown.cooldownCount, 1);
      console.log(`DEGRADATION_RESET_HTTP_PASS ${scenario}: pinned IP; pause through logout/login/sync; durable completion; no duplicate logout`); continue;
    }
    if (scenario !== "automatic-overdue") await api("/api/sub2api/account-status?refresh=1");
    if (scenario === "queued") {
      assert.equal((await api(`/api/jobs/${blockerId}/relogin`, {})).status, 200);
      await wait(async () => (await fs.readFile(trace, "utf8")).includes('"phase":"oauth"'), "blocker did not occupy slot");
      await fs.writeFile(trace, "");
    }
    const unauthorized = await fetch(base + `/api/jobs/${id}/session-reset`, { method: "POST", body: "{}" }); assert.equal(unauthorized.status, 403);
    if (batch) {
      assert.equal((await fetch(base + '/api/jobs/session-reset-batch', { method: 'POST', body: '{}' })).status, 403);
      for (const cooldownMinutes of [-1, 43201, 0.1, "1", null, true])
        assert.equal((await api('/api/jobs/session-reset-batch', { ids: [id], cooldownMinutes })).status, 400);
      assert.equal(logouts, 0, "invalid delay logged out devices");
    }
    if (scenario === "proxy-changed") proxy.ip_address = "198.51.100.99";
    if (!automatic) {
      for (const cooldownMinutes of [-1, 43201, 0.1, "1", null, true])
        assert.equal((await api(`/api/jobs/${id}/session-reset`, { cooldownMinutes })).status, 400);
      const started = batch ? await api('/api/jobs/session-reset-batch', { ids: scenario === 'batch-mixed' ? [id, blockerId] : [id],
        ...(delayed ? { cooldownMinutes: 1 } : {}) }) : await api(`/api/jobs/${id}/session-reset`, delayed ? { cooldownMinutes: 1 } : {});
      if (scenario === "pause-failure") {
        assert(started.status >= 400); assert.equal(logouts, 0); assert.equal(updates, 0);
        assert.equal((await job()).sessionReset.status, "failed");
        assert.equal((await job()).sessionReset.poolPaused, true);
        failPause = false;
        await api('/api/sub2api/account-status?refresh=1');
        assert.equal(row.schedulable, false, "status sync did not retry the failed pause");
        assert.equal((await api(`/api/jobs/${id}/session-reset`, {})).status, 202, "failed pause could not be retried");
      } else assert.equal(started.status, ["proxy-changed", "banned"].includes(scenario) ? 409 : 202, JSON.stringify(started.data));
      if (batch) {
        assert.equal(started.data.started, 1);
        assert.equal(started.data.cooldownMinutes, delayed ? 1 : 0);
        assert.equal(started.data.failed.length, scenario === 'batch-mixed' ? 1 : 0);
      }
      if (scenario === "queued") {
        assert.equal(row.schedulable, false, "shared queue did not immediately pause scheduling");
        assert.equal((await job()).status, "queued"); await new Promise(r => setTimeout(r, 120));
        assert.equal(logouts, 0, "logout happened outside shared queue slot");
        assert.equal((await api(`/api/jobs/${blockerId}/cancel`, {})).status, 200);
      }
    }
    if (recoverWeb) {
      await wait(async () => (await fs.readFile(trace, 'utf8')).includes('"phase":"web-only"'), 'expired Web session recovery never started');
      assert.equal(logouts, 0); assert.equal(updates, 0); assert.equal(row.schedulable, false);
      assert.equal(row.credentials.access_token, 'old');
      assert.equal((await api(`/api/jobs/${id}/session-reset`, {})).status, 409);
      if (scenario === 'expired-recovery-cancel') {
        await api(`/api/jobs/${id}/cancel`, {}); await stop(); await start();
        assert.equal((await job()).sessionReset.status, 'failed'); assert.equal((await job()).sessionReset.poolPaused, true);
        assert.equal((await job()).poolRefreshAction, null); assert.equal(logouts, 0); assert.equal(updates, 0);
        console.log('SESSION_RESET_WEB_RECOVERY_PASS canceled recovery stays paused after restart'); continue;
      }
      if (scenario.endsWith('restart')) {
        await stop();
        if (degraded) {
          const file = path.join(temp, 'degradation-cooldown.json'), state = JSON.parse(await fs.readFile(file, 'utf8'));
          state.accounts[email].coolingUntil = new Date(Date.now() - 1000).toISOString(); await fs.writeFile(file, JSON.stringify(state));
        }
        if (scenario === 'expired-route-changed-restart') proxy.ip_address = '198.51.100.99';
        await start();
        if (scenario === 'expired-route-changed-restart') {
          assert.equal((await job()).sessionReset.status, 'failed'); assert.equal((await job()).sessionReset.poolPaused, true);
          assert.equal(logouts, 0); assert.equal(updates, 0); assert.equal(row.schedulable, false);
          console.log('SESSION_RESET_WEB_RECOVERY_PASS changed route after restart stops recovery while service stays ready'); continue;
        }
        await wait(async () => (await fs.readFile(trace, 'utf8')).split('"phase":"web-only"').length === 3, 'Web recovery did not resume after restart');
        assert.equal(row.schedulable, false, 'expired degradation cooldown bypassed active recovery');
      }
      if (scenario === 'expired-route-changed') proxy.ip_address = '198.51.100.99';
      await fs.writeFile(gate + '.web', 'continue');
      if (['expired-recovery-failure', 'expired-still-unauthorized', 'expired-route-changed'].includes(scenario)) {
        // A public failure precedes durable reset and enclosing job writes.
        // Wait for both before Windows terminates the server for the restart.
        await wait(async () => {
          const current = await job();
          const saved = JSON.parse(await fs.readFile(path.join(temp, 'account-session-resets.json'), 'utf8')).accounts[email];
          const metadata = JSON.parse(await fs.readFile(path.join(dir, 'job-meta.json'), 'utf8'));
          return current.sessionReset?.status === 'failed' && saved?.status === 'failed'
            && !current.webLoginPending && metadata.status === 'failed'
            && metadata.pool_refresh_error === current.poolRefreshError;
        }, 'failed Web recovery not durably recorded');
        assert.equal(logouts, 0); assert.equal(updates, 0); assert.equal(row.credentials.access_token, 'old');
        assert.equal(row.schedulable, false); assert.equal((await job()).sessionReset.poolPaused, true);
        const events = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
        assert.equal(events.filter(e => e.phase === 'web-only').length, 1, 'unbounded Web recovery loop');
        assert(!events.some(e => e.phase === 'oauth'));
        await stop(); await start(); assert.equal((await job()).sessionReset.status, 'failed');
        console.log(`SESSION_RESET_WEB_RECOVERY_PASS ${scenario} stopped before OAuth; original credentials and pause retained`); continue;
      }
    }
    if (delayed) {
      await wait(async () => {
        const current = await job();
        return current.sessionReset?.status === 'cooling' && current.status === 'queued';
      }, 'delay did not finish entering cooling');
      assert.equal(logouts, 1); assert.equal(updates, 0);
      assert.equal(row.schedulable, false);
      assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: true })).status, 409);
      assert(!(await fs.readFile(trace, 'utf8')).includes('"phase":"web"'), 'login happened before delay');
      assert.equal((await api('/api/jobs')).data.stats.active, 0, 'delay occupies shared login slot');
      const due = (await job()).sessionReset.resumeAt;
      if (scenario === 'automatic-logout-first') {
        const reset = (await job()).sessionReset;
        assert.equal(reset.source, 'cooldown');
        const disk = JSON.parse(await fs.readFile(path.join(temp, 'account-session-resets.json'), 'utf8')).accounts[email];
        assert.equal(Date.parse(due) - Date.parse(disk.logoutCompletedAt), 60_000, 'cooldown did not start after confirmed logout');
        const cooling = JSON.parse(await fs.readFile(path.join(temp, 'overload-cooldown.json'), 'utf8')).accounts[email];
        assert.equal(cooling.coolingUntil, due); assert.equal(cooling.phase, 'cooling');
        assert.equal(cooling.operation.until, due, 'recent operation retained the pre-logout deadline');
        assert.equal(cooling.operation.coolingStartedAt, disk.logoutCompletedAt);
        assert.equal((await job()).overloadAutoCooldown.operation.status, 'cooling');
      }
      if (scenario === 'batch-cancel') {
        assert.equal((await api(`/api/jobs/${id}/cancel`, {})).status, 200);
        await stop(); await start();
        assert.equal((await job()).sessionReset.status, 'failed');
        assert.equal((await job()).status, 'canceled');
        assert.equal(logouts, 1); assert.equal(updates, 0); assert.equal(creates, 0);
        assert.equal(row.schedulable, false, "cancel resumed pool scheduling");
        assert.equal((await job()).sessionReset.poolPaused, true);
        assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: true })).status, 409);
        console.log('SESSION_RESET_HTTP_PASS batch-cancel cooling canceled durably without login/binding/update');
        continue;
      }
      await stop();
      if (scenario === "legacy-delay") {
        const file = path.join(temp, 'account-session-resets.json'), saved = JSON.parse(await fs.readFile(file, 'utf8'));
        delete saved.accounts[email].poolPauseActive; delete saved.accounts[email].resumeAccountIds;
        row.schedulable = true;
        await fs.writeFile(file, JSON.stringify(saved));
      }
      await start();
      assert.equal((await job()).sessionReset.status, 'cooling');
      assert.equal(row.schedulable, false, "restart failed to pause a legacy cooling account");
      await wait(async () => {
        const gates = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse).filter(e => e.phase === 'automation-gate');
        return new Set(gates.map(e => e.service)).size === 4;
      }, "restart did not verify all four automation gates");
      assert.equal((await job()).sessionReset.resumeAt, due); assert.equal(logouts, 1);
      await stop();
      const statePath = path.join(temp, 'account-session-resets.json'), saved = JSON.parse(await fs.readFile(statePath, 'utf8'));
      saved.accounts[email].resumeAt = new Date(Date.now() - 1000).toISOString();
      await fs.writeFile(statePath, JSON.stringify(saved)); await start();
    }
    if (["proxy-changed", "banned"].includes(scenario)) {
      assert.equal(logouts, 0); assert.equal(updates, 0); assert.equal(row.proxy_id, scenario === "banned" ? 0 : 3);
    } else if (scenario === "automation-paused") {
      await wait(async () => (await job()).sessionReset?.status === "failed", "automatic eligibility was not checked");
      assert.equal(logouts, 0); assert.equal(updates, 0); assert.equal(row.schedulable, false);
    } else if (["logout-failure", "manual-logout-failure", "logout-retry"].includes(scenario)) {
      await wait(async () => (await job()).sessionReset?.status === "failed", "logout failure state");
      assert.equal(logouts, 1); assert.equal(updates, 0); assert.equal(row.schedulable, false);
      assert(!((await fs.readFile(trace, "utf8")).includes('"phase":"web"')));
      assert(!((await fs.readFile(trace, "utf8")).includes('"phase":"web-only"')), 'unconfirmed provider failure started Web recovery');
      if (scenario === "logout-retry") {
        await wait(async () => {
          const current = await job();
          const saved = JSON.parse(await fs.readFile(path.join(temp, "account-session-resets.json"), "utf8")).accounts[email];
          const metadata = JSON.parse(await fs.readFile(path.join(dir, "job-meta.json"), "utf8"));
          return current.canResetSessions && saved.status === "failed" && metadata.status === "failed";
        }, "logout failure not durably retryable");
        await stop(); failLogout = false; await start();
        const retried = await api(`/api/jobs/${id}/retry`, {});
        assert.equal(retried.status, 200, "generic retry rejected a failed logout: " + JSON.stringify(retried.data));
        await wait(async () => (await fs.readFile(trace, "utf8")).includes('"phase":"oauth"'), "logout retry never reached OAuth");
        assert.equal(logouts, 2); assert.equal(updates, 0); assert.equal(row.schedulable, false);
        await fs.writeFile(gate, "continue");
        await wait(async () => (await job()).sessionReset?.status === "completed", "logout retry did not complete");
        assert.equal(updates, 1); assert.equal(row.schedulable, true); assert.equal(row.proxy_id, 3);
        assert.equal((await job()).sessionReset.poolPaused, false);
      }
    } else {
      await wait(async () => (await fs.readFile(trace, "utf8")).includes('"phase":"oauth"'), "OAuth never started");
      assert.equal(logouts, 1); assert.equal(updates, 0);
      assert.equal(row.schedulable, false, "manual reset did not pause pool before logout/OAuth");
      assert.equal((await api(`/api/jobs/${id}/session-reset`, {})).status, 409, "duplicate reset accepted");
      assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: true })).status, 409, "pool enabled before reset completed");
      if (scenario === "manual-disable-during-reset") assert.equal((await api(`/api/sub2api/accounts/${id}/schedulable`, { enabled: false })).status, 200);
      if (automatic) assert.equal(row.schedulable, false, "pool resumed before credentials updated");
      if (scenario === "oauth-failure") {
        await api("/api/task-settings", { webSessionMonitor: { enabled: true, autoRelogin: true } });
        assert.equal((await api("/api/web-session-monitor/check", {})).data.accounts[email], undefined, "Web probe overlapped the active reset");
        assert.equal(webProbes, 0);
      }
      const events = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse), web = events.find(e => e.phase === "web"), transport = events.find(e => e.phase === "logout-route");
      if (recoverWeb) {
        const repaired = events.find(e => e.phase === 'web-only');
        assert.equal(repaired.reused, false, 'recovery reused the rejected Web session');
        assert.equal(repaired.fixed, '1'); assert.equal(repaired.proxy, 'http://fixed.fixture:8080/'); assert.equal(repaired.phased, '0');
        assert(events.findIndex(e => e.phase === 'web-only') < events.findIndex(e => e.phase === 'logout'));
      }
      assert(events.findIndex(e => e.phase === "mail-baseline") >= 0
        && events.findIndex(e => e.phase === "mail-baseline") < events.findIndex(e => e.phase === "logout"), "old mailbox OTPs were not excluded before logout and fresh login");
      assert.equal(web.reused, false, "fresh reset reused pre-logout Web"); assert.equal(web.fixed, "1"); assert.equal(web.phased, "0");
      assert.equal(web.proxy, direct ? "" : "http://fixed.fixture:8080/"); assert.equal(transport.proxy, direct ? null : "http://fixed.fixture:8080/");
      assert.equal(web.mode, scenario === "local-oauth" ? "local" : "sub2api"); assert.equal(web.oauthProxyId, direct || scenario === "local-oauth" ? "" : "3");
      await fs.writeFile(gate, "continue");
      if (["oauth-failure", "oauth-retry", "oauth-retry-action"].includes(scenario)) {
        // A public failure can precede durable reset/pool metadata writes.
        // Restart only once the failed attempt has fully released its actions.
        await wait(async () => {
          const current = await job();
          const saved = JSON.parse(await fs.readFile(path.join(temp, 'account-session-resets.json'), 'utf8')).accounts[email];
          const metadata = JSON.parse(await fs.readFile(path.join(dir, 'job-meta.json'), 'utf8'));
          return current.sessionReset?.status === 'failed' && saved?.status === 'failed'
            && current.canResetSessions && metadata.status === 'failed'
            && metadata.pool_refresh_action === current.poolRefreshAction
            && metadata.pool_refresh_error === current.poolRefreshError;
        }, "OAuth failure not durably recorded");
        assert.equal(updates, 0); assert.equal(row.credentials.access_token, "old");
        assert.equal(row.schedulable, false); assert.equal((await job()).sessionReset.poolPaused, true);
        if (scenario === "oauth-failure") {
          const failed = await job();
          assert.equal(failed.canLoginWeb, true, "a finished Codex failure blocked Web actions");
          assert.equal(failed.webSessionAvailable, true, "Web session saved before OAuth was not recognized");
          assert.equal(failed.webLoginError, null);
          assert.equal(failed.planType, "plus");
          assert.equal(failed.poolRefreshFailure?.stage, "authorization");
          const logPath = `/api/jobs/${id}/logs?view=protocol`;
          const blockedSync = (await api(logPath)).data.entries.find(e => e.type === "pool_refresh");
          assert.equal(blockedSync.status, "failed");
          assert.equal(blockedSync.at, failed.poolRefreshFailure.at);
          const failureLog = (await api(`${logPath}&entry=${blockedSync.id}`)).data.content;
          assert.match(failureLog, /号池同步未执行.*fixture OAuth rejected/);
          const healthy = (await api("/api/web-session-monitor/check", {})).data.accounts[email];
          assert.equal(healthy?.status, "valid");
          assert.equal(healthy.planType, "free");
          const checked = await job();
          assert.equal(checked.planType, "free", "the account list kept the old Codex plan after a successful Web check");
          assert.equal(checked.sub2apiPlanType, "plus", "Web inspection changed the pool plan");
          const metadata = JSON.parse(await fs.readFile(path.join(dir, "job-meta.json"), "utf8"));
          assert.equal(metadata.plan_automation_plan_type, "plus", "the Web observation advanced the Codex automation plan");
          assert.equal(healthy.lastRepairAt, undefined, "Codex drift consumed the Web recovery cooldown");
          assert.equal((await api(`/api/jobs/${id}/web-session-check`, {})).status, 200);
          await wait(async () => (await job()).canLoginWeb, "manual Web check did not finish");
          assert.equal((await job()).webSessionCheckStatus, "success");
          const credentialsBefore = await fs.readFile(output, "utf8");
          await stop();
          webExpired = true;
          await start();
          assert.equal((await job()).planType, "free", "the Web plan was lost after restart");
          assert.deepEqual((await job()).poolRefreshFailure, failed.poolRefreshFailure);
          const expired = (await api("/api/web-session-monitor/check", {})).data.accounts[email];
          assert.equal(expired.repairReason, "expired");
          assert(expired.lastRepairAt, "Web expiry didn't enqueue an independent login after restart");
          await wait(async () => {
            const current = await job();
            return current.canLoginWeb && Boolean(current.webLoginCompletedAt);
          }, "independent Web login did not finish");
          const recovered = (await api("/api/web-session-monitor/check", {})).data.accounts[email];
          assert.equal(recovered.status, "valid");
          assert.equal((await job()).webSessionStatus, "valid");
          assert.deepEqual((await job()).sessionReset, failed.sessionReset);
          assert.equal((await job()).poolRefreshError, failed.poolRefreshError);
          assert.equal(await fs.readFile(output, "utf8"), credentialsBefore);
          assert.equal(logouts, 1);
          assert.equal(updates, 0);
          assert.deepEqual(mutations, [false]);
          const phases = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
          assert.equal(phases.filter(e => e.phase === "oauth").length, 1);
          assert.equal(phases.filter(e => e.phase === "web-only").length, 1);
          const webOnly = phases.find(e => e.phase === "web-only");
          assert.equal(webOnly.proxy, "http://fixed.fixture:8080/");
          assert.equal(webOnly.phased, "0", "Web recovery invoked the Codex binding step");
          assert.equal(row.proxy_id, 3);
        }
        if (["oauth-retry", "oauth-retry-action"].includes(scenario)) {
          const firstReset = JSON.parse(await fs.readFile(path.join(temp, "account-session-resets.json"), "utf8")).accounts[email];
          assert(firstReset.logoutCompletedAt, "the first logout was not recorded");
          assert.equal((await job()).webSessionAvailable, true, "the failed OAuth attempt did not leave a Web session");
          await stop();
          await fs.writeFile(gate+".retry", "retry");
          await fs.unlink(gate);
          await start();
          await wait(async () => (await job()).canResetSessions, 'restored OAuth failure did not become retryable');
          const retried = await api(`/api/jobs/${id}/${scenario === "oauth-retry-action" ? "retry" : "session-reset"}`, {});
          assert.equal(retried.status, scenario === "oauth-retry-action" ? 200 : 202, JSON.stringify({response:retried.data,job:await job()}));
          await wait(async () => (await fs.readFile(trace, "utf8")).match(/"phase":"oauth"/g)?.length === 2, "OAuth retry never started");
          assert.equal(logouts, 1, "retry repeated the already confirmed logout");
          assert.equal(row.schedulable, false, "retry resumed scheduling before OAuth verification");
          assert.equal(updates, 0, "retry updated pool credentials before OAuth verification");
          const retryReset = JSON.parse(await fs.readFile(path.join(temp, "account-session-resets.json"), "utf8")).accounts[email];
          assert.equal(retryReset.logoutCompletedAt, firstReset.logoutCompletedAt);
          await fs.writeFile(gate, "continue");
          await wait(async () => (await job()).sessionReset?.status === "completed", "manual OAuth retry failed");
          assert.equal(logouts, 1); assert.equal(updates, 1); assert.equal(row.proxy_id, 3);
          assert.equal(row.schedulable, true, "retry lost ownership of the original pause");
        }
      } else {
        if (scenario.startsWith('sync-cancel')) {
          await wait(async () => scenario === 'sync-cancel' ? Boolean((await job()).poolRefreshError) : cacheClears === 1, 'sync did not reach cancellation stage');
          assert.equal((await job()).canCancel, true, 'completed OAuth hid pending synchronization cancellation');
          const cancelStarted = Date.now();
          assert.equal((await api(`/api/jobs/${id}/cancel`, {})).status, 200);
          assert(Date.now() - cancelStarted < 5000, 'cancel waited for the blocked upstream request');
          releaseClear?.();
          const canceled = await job();
          assert.equal(canceled.status, 'canceled'); assert.equal(canceled.poolRefreshAction, null);
          assert.equal(canceled.poolRefreshReady, false); assert.equal(canceled.sessionReset.status, 'failed');
          assert.equal(canceled.canCancel, false); assert.equal(row.schedulable, false);
          const canceledOutput = await fs.readFile(output, 'utf8');
          await stop(); failSync = false; await start();
          assert.equal((await job()).poolRefreshAction, null, 'restart revived canceled sync');
          assert.equal(updates, scenario === 'sync-cancel' ? 0 : 1);
          assert.equal((await api(`/api/jobs/${id}/authorize`, {})).status, 200);
          await wait(async () => (await job()).sessionReset?.status === 'completed', 'saved credentials did not resume without new login');
          assert.equal(logouts, 1); assert.equal(updates, scenario === 'sync-cancel' ? 1 : 2); assert.equal(cacheClears, scenario === 'sync-cancel' ? 1 : 2);
          assert.equal(await fs.readFile(output, 'utf8'), canceledOutput, 'sync continuation repeated OAuth');
          assert.equal(row.schedulable, true);
          console.log('SESSION_RESET_HTTP_PASS sync-cancel durable cancellation, original pause, saved credentials continuation, no repeat OAuth');
          continue;
        }
        if (["sync-retry", "multi-sync-failure", "restore-failure", "multi-restore-failure"].includes(scenario)) {
          await wait(async () => Boolean((await job()).poolRefreshError), "sync failure was not surfaced");
          assert(rows.every(a => a.schedulable === false), "partial update or uncertain restore left an account enabled");
          const logPath = `/api/jobs/${id}/logs?view=protocol`;
          const logEntries = (await api(logPath)).data.entries;
          const runningLog = logEntries.find(e => e.type === "session_reset");
          assert.equal(runningLog.status, "running", "sync failure was reported as completed before credential update");
          const failedSync = logEntries.find(e => e.type === "pool_refresh");
          assert.equal(failedSync.status, "failed");
          assert.deepEqual((await job()).poolRefreshFailure, { at: failedSync.at, stage: "sync" });
          const failureLog = (await api(`${logPath}&entry=${failedSync.id}`)).data.content;
          assert.match(failureLog, /号池凭据同步失败.*(?:sync failed|restore response lost)/);
          await stop(); failSync = false; failSecondSync = false; failRestore = false; await start();
          await wait(async () => !(await job()).poolRefreshAction, "success did not clear the pending pool feedback");
          assert.equal((await job()).poolRefreshFailure, null);
          assert((await api(logPath)).data.entries.some(e => e.id === failedSync.id && e.status === "failed"), "success erased the failed attempt");
        }
        await wait(async () => (await job()).sessionReset?.status === "completed", "reset did not complete");
        if (scenario === 'quota-resume') assert.equal(cacheClears, 1, 'active OAuth account retained the stale runtime token');
        if (automatic) await wait(async () => row.schedulable, "cooldown did not resume after reset");
        if (scenario === 'automatic-logout-first') {
          await wait(async () => (await job()).overloadAutoCooldown.operation?.status === 'completed', 'recent operation did not record recovery');
          assert.equal((await job()).overloadAutoCooldown.operation.id, 'fixture-cooldown-operation');
        }
        const expectedUpdates = scenario === "multi-restore-failure" ? 4 : scenario === "restore-failure" ? 2 : scenario === "multi-sync-failure" ? 3 : multi ? 2 : 1;
        assert.equal(updates, expectedUpdates); assert.equal(row.credentials.access_token, "reset-new-access"); assert.equal(row.credentials.custom, "retain");
        if (degraded) await wait(async () => row.schedulable && !(await job()).degradationCooldown?.paused, 'finished recovery did not release overdue degradation cooldown');
        assert.equal(row.schedulable, !disabled, "original/manual disabled preference was not preserved");
        assert.equal((await job()).sessionReset.poolPaused, false);
        if (multi) assert.equal(second.schedulable, scenario !== "multi-original-off");
        const completedEvents = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
        const firstEnable = completedEvents.findIndex(e => e.phase === "schedule" && e.enabled);
        if (firstEnable >= 0) assert(completedEvents.slice(0, firstEnable).filter(e => e.phase === "update").length >= rows.length, "resumed before all duplicate rows were updated");
        assert.equal(row.proxy_id, direct ? 0 : 3); assert.deepEqual(row.group_ids, [91]); assert.equal(row.priority, 17); assert.equal(logouts, 1);
        await wait(async () => (await api(`/api/jobs/${id}/logs?view=protocol`)).data.entries
          .some(e => e.type === "session_reset" && e.status === "completed"), "completed reset is missing from protocol menu");
        if (scenario === 'batch-delay') {
          const entries = (await api(`/api/jobs/${id}/logs?view=protocol`)).data.entries;
          const entry = entries.find(item => item.type === 'session_reset');
          assert.equal(entries.filter(item => item.type === 'session_reset').length, 1);
          const detail = (await api(`/api/jobs/${id}/logs?view=protocol&entry=${entry.id}`)).data.content;
          assert(detail.includes('1/4') && detail.includes('2/4') && detail.includes('4/4'), 'restart split or truncated the session reset protocol log');
        }
        if (automatic) assert.deepEqual(mutations, [true]);
        await stop();
        if (scenario === "manual-proxy") {
          const metadataPath = path.join(dir, "job-meta.json"), metadata = JSON.parse(await fs.readFile(metadataPath, "utf8"));
          metadata.pool_refresh_action = "session-reset"; metadata.pool_refresh_ready = true;
          await fs.writeFile(metadataPath, JSON.stringify(metadata));
        }
        await start();
        if (scenario === "manual-proxy") await wait(async () => !(await job()).poolRefreshAction, "durable completed reset replayed old pending synchronization");
        assert.equal((await job()).sessionReset.status, "completed"); assert.equal(logouts, 1); assert.equal(updates, expectedUpdates);
      }
    }
    assert.equal(creates, 0);
    console.log(`SESSION_RESET_HTTP_PASS ${scenario} order/pinned-route/update-existing/no-duplicates verified`);
  } catch (error) {
    throw new Error(`Session reset scenario ${scenario} failed\n${logs}\n${await fs.readFile(trace, "utf8").catch(() => "")}`, { cause: error });
  } finally {
    releaseClear?.();
    await fs.writeFile(gate, "continue").catch(() => {}); await stop();
    official.closeAllConnections(); pool.closeAllConnections(); await Promise.all([new Promise(r => official.close(r)), new Promise(r => pool.close(r))]);
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

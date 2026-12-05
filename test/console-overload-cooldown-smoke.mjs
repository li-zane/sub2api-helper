import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { OVERLOAD_MESSAGE, RATE_LIMIT_MESSAGE } from "../src/overload-monitor.mjs";
import { recentOperation } from "../web/src/recent-operation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-cooldown-http-"));
const output = path.join(temp, "output");
const statePath = path.join(output, "overload-cooldown.json");
const email = "cooling@example.test";
const fingerprintScenario = process.argv.includes("--fingerprint");
const concurrencyScenario = process.argv.includes("--reduce-concurrency");
const records = [
  { id: 7, platform: "openai", type: "oauth", name: "冷却测试账号", status: "active", schedulable: true, proxy_id: 0, credentials: { email, plan_type: "plus" } },
  { id: 8, platform: "openai", type: "oauth", name: "原本停用账号", status: "active", schedulable: false, proxy_id: 0, credentials: { email: "manual@example.test", plan_type: "free" } },
];
if (concurrencyScenario) {
  records[0].concurrency = 10; records[1].concurrency = 9;
  records.push({ ...records[0], id: 9, concurrency: 2 });
}
let samples = 0, finishSample;
const sampleReady = new Promise(resolve => { finishSample = resolve; });
let releaseSample;
const sampleRelease = new Promise(resolve => { releaseSample = resolve; });
if (fingerprintScenario) records[0].credentials.access_token = "fixture-access";
const changes = [];
const concurrencyChanges = [];
const remote = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  const url = new URL(req.url, "http://fixture");
  res.setHeader("content-type", "application/json");
  if (fingerprintScenario && url.pathname === "/responses") {
    samples++;
    if (samples === 1) { res.statusCode = 503; return res.end(JSON.stringify({ error: { code: "server_is_overloaded", message: OVERLOAD_MESSAGE } })); }
    finishSample(); await sampleRelease;
    res.setHeader("content-type", "text/event-stream");
    return res.end('data: {"type":"response.completed","response":{"status":"completed","output":[{"content":[{"type":"output_text","text":"<final_answer>21</final_answer>"}]}],"usage":{"input_tokens":10,"output_tokens":20}}}\n\n');
  }
  if (fingerprintScenario && url.pathname === "/api/v1/admin/accounts/7") return res.end(JSON.stringify({data:records[0]}));
  const concurrencyRecord = concurrencyScenario && records.find(record => url.pathname === `/api/v1/admin/accounts/${record.id}`);
  if (concurrencyRecord) {
    if (req.method === "PUT") { assert.deepEqual(Object.keys(body), ["concurrency"]); concurrencyChanges.push({ id: concurrencyRecord.id, ...body }); Object.assign(concurrencyRecord, body); }
    return res.end(JSON.stringify({ data: concurrencyRecord }));
  }
  if (url.pathname === "/api/v1/admin/accounts") return res.end(JSON.stringify({ data: { items: records, total: records.length, pages: 1 } }));
  if (url.pathname === "/api/v1/admin/proxies/all" || url.pathname === "/api/v1/admin/groups/all") return res.end("[]");
  if (url.pathname.includes("/ops/requests")) return res.end('{"data":{"items":[],"total":0}}');
  if (url.pathname.includes("/ops/upstream-errors")) {
    // Anchor logs to the monitor's exclusive query end so CI can start
    // immediately after a 15-minute boundary without seeding the prior bucket.
    const timestamp = new Date(Date.parse(url.searchParams.get("end_time")) - 1).toISOString();
    const codes = url.searchParams.get("status_codes").split(",");
    const rows = url.searchParams.get("account_id") === "7"
      ? [503, 503, 429].filter(code => codes.includes(String(code))).map((code, index) => ({
        id: index + 1,
        account_id: 7,
        status_code: code,
        message: code === 429 ? RATE_LIMIT_MESSAGE : OVERLOAD_MESSAGE,
        created_at: timestamp,
      }))
      : [];
    return res.end(JSON.stringify({ data: { items: rows, total: rows.length } }));
  }
  const match = /\/accounts\/(\d+)\/schedulable$/.exec(url.pathname);
  if (match) {
    assert.equal(req.method, "POST");
    records.find(record => record.id === Number(match[1])).schedulable = body.schedulable;
    changes.push({ id: Number(match[1]), enabled: body.schedulable });
    return res.end("{}");
  }
  res.statusCode = 404; res.end("{}");
});
await listen(remote);
const config = { baseUrl: `http://127.0.0.1:${remote.address().port}`, adminApiKey: "fixture-key" };
const slot = http.createServer(); await listen(slot); const port = slot.address().port; await new Promise(resolve => slot.close(resolve));
const base = `http://127.0.0.1:${port}`;
let child;
let logs = "";
let headers;
let jobId;
try {
  await start();
  assert.equal((await get("/api/bootstrap")).features.overloadAutoCooldown, true);
  assert.equal((await post("/api/sub2api/settings", { config })).status, 200);
  await get("/api/sub2api/account-status?refresh=1");
  jobId = (await get("/api/jobs")).jobs.find(job => job.email === email).id;
  assert.equal((await job()).overloadAutoCooldown.enabled, false);
  const rule = { windowMinutes: 15, threshold: 3, cooldownMinutes: 30 };
  assert.equal((await post("/api/task-settings", { overloadAutoCooldown: rule })).status, 200);
  assert.equal((await post("/api/task-settings", { overloadAutoCooldown: { threshold: 0 } })).status, 400);
  assert.deepEqual((await get("/api/task-settings")).settings.overloadAutoCooldown, rule);
  for (const types of [{ longTerm: "false" }, { rotating: 1 }]) {
    assert.equal((await post("/api/task-settings", { overloadAutoCooldown: types })).status, 400);
  }
  if (concurrencyScenario) {
    const route = `/api/jobs/${jobId}/overload-auto-cooldown`;
    for (const invalid of [{ strategy: "bad" }, { concurrency: 0 }, { concurrency: null }]) {
      assert.equal((await post("/api/task-settings", { overloadAutoCooldown: invalid })).status, 400);
      assert.equal((await post(route, { enabled: false, strategyOverride: invalid })).status, 400);
    }
    assert.equal((await fetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: true, strategyOverride: { strategy: "reduce-concurrency", concurrency: 1 } }) })).status, 403);
    assert.equal((await post("/api/task-settings", { overloadAutoCooldown: { strategy: "reduce-concurrency", concurrency: 4 } })).status, 200);
    const before = await job();
    assert.equal((await post(route, { enabled: true })).status, 200);
    await waitFor(async () => (await job()).overloadAutoCooldown.concurrencyAdjustment?.status === "completed");
    assert.equal(records[0].concurrency, 4); assert.equal(records[2].concurrency, 2);
    assert(records[0].schedulable && records[2].schedulable); assert.equal(records[1].schedulable, false);
    assert.deepEqual(changes, []); assert.deepEqual(concurrencyChanges, [{ id: 7, concurrency: 4 }]);
    const reduced = await job(); assert.equal(reduced.status, before.status); assert.equal(reduced.assignedProxyId, before.assignedProxyId);
    assert.equal(reduced.overloadAutoCooldown.operation, null); assert.equal(recentOperation(reduced).label, "过载降并发");
    const adjustmentId = reduced.overloadAutoCooldown.concurrencyAdjustment.id;
    await stop(); await start();
    assert.equal((await job()).overloadAutoCooldown.concurrencyAdjustment.id, adjustmentId);
    await post(`/api/sub2api/accounts/${jobId}/concurrency`, { concurrency: 6 });
    await get("/api/sub2api/account-status?refresh=1");
    assert.equal(records[0].concurrency, 6); assert.equal(records[2].concurrency, 6);
    assert.equal((await post(route, { enabled: true, strategyOverride: { strategy: "cooldown", concurrency: 2 } })).status, 200);
    assert.equal((await job()).overloadAutoCooldown.settings.strategy, "cooldown");
    await post(route, { enabled: false, strategyOverride: null });
    assert.equal((await job()).overloadAutoCooldown.strategyOverride, null);
    assert.equal((await job()).overloadAutoCooldown.settings.strategy, "reduce-concurrency");
    console.log("OVERLOAD_CONCURRENCY_HTTP_PASS authenticated global/account strategy; validation; duplicate lower-only writes; no pause/login; restart; recent feedback; manual concurrency; override reset");
  } else {
  await post("/api/task-settings", { overloadAutoCooldown: { longTerm: false, rotating: true } });
  await post(`/api/jobs/${jobId}/remark`, { remark: "[时效] 长效。" });
  assert.deepEqual((await get("/api/task-settings")).settings.overloadAutoCooldown, { ...rule, longTerm: false, rotating: true });
  // No sample target is admitted for the disabled type, even when the account opts in.
  await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: true });
  assert.equal((await job()).overloadAutoCooldown.phase, "idle");
  assert.equal(records[0].schedulable, true);
  await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: false });
  await post(`/api/jobs/${jobId}/remark`, { remark: "[时效] 轮转。" });
  Object.assign(rule, { longTerm: false, rotating: true });
  assert.equal((await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: "yes" })).status, 400);
  assert.equal((await fetch(`${base}/api/jobs/${jobId}/overload-auto-cooldown`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"enabled":true}' })).status, 403);
  const before = await job();
  if (fingerprintScenario) assert.equal((await post("/api/model-fingerprint/settings", {settings:{models:["fixture"],candyRetries:1,candyRetryDelaySeconds:1,testSequence:{first:"candy",fingerprint:0,candy:1}}})).status,200);
  assert.equal((await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: true })).status, 200);
  await waitFor(async () => (await job()).overloadAutoCooldown.phase === "cooling");
  assert.equal(records[0].schedulable, false);
  assert.deepEqual(changes, [{ id: 7, enabled: false }]);
  const cooling = await job();
  assert((await get("/api/jobs?overload=overloaded")).jobs.some(row => row.id === jobId), "active overload-owned cooldown disappeared from overload filter");
  assert(!(await get("/api/jobs?overload=normal")).jobs.some(row => row.id === jobId), "active cooldown was classified as normal");
  const coolingOperation = cooling.overloadAutoCooldown.operation;
  assert.equal(coolingOperation.status, "cooling"); assert.equal(coolingOperation.until, cooling.overloadAutoCooldown.coolingUntil);
  assert.equal(coolingOperation.threshold, rule.threshold); assert.equal(coolingOperation.cooldownMinutes, rule.cooldownMinutes);
  assert.equal(recentOperation(cooling).label, "过载冷却"); assert.equal(recentOperation(cooling).result, "冷却中");
  assert.equal(cooling.overloadAutoCooldown.windowCount, 3);
  assert.equal(cooling.assignedProxyId, before.assignedProxyId);
  assert.equal(cooling.status, before.status, "pool pause does not restart account login");
  if (fingerprintScenario) {
    await get("/api/sub2api/account-status?refresh=1");
    const paused = await job(); assert.equal(paused.codexStatusEligible,false);assert.equal(paused.canCheckModelFingerprint,true,"helper cooldown should permit manual checks");
    assert.equal((await post(`/api/jobs/${jobId}/model-fingerprint/check`,{})).status,202);
    await waitFor(async()=>samples===2);await sampleReady;
    await get("/api/sub2api/account-status?refresh=1");
    assert.equal((await job()).modelFingerprint.phase,"running","status synchronization cancelled the manual cooling check");
    releaseSample(); await waitFor(async()=>{const j=await job();return j.modelFingerprint.phase==="idle"&&j.modelFingerprint.result?.status==="match";});
    const checked=await job();assert.equal(samples,2);assert.equal(records[0].schedulable,false);assert.equal(checked.overloadAutoCooldown.coolingUntil,cooling.overloadAutoCooldown.coolingUntil);assert.deepEqual(changes,[{id:7,enabled:false}]);
    const history=await get(`/api/jobs/${jobId}/model-fingerprint/history`);assert.equal(history.records.length,1);assert.equal(history.records[0].requestCount,2);
    const detail=await get(`/api/jobs/${jobId}/model-fingerprint/history?round=${history.records[0].id}`);assert.deepEqual(detail.record.models[0].requests.map(r=>r.status),["error","success"]);
    const disabled=(await get("/api/jobs")).jobs.find(j=>j.email==="manual@example.test");assert.equal(disabled.canCheckModelFingerprint,false);assert.equal((await post(`/api/jobs/${disabled.id}/model-fingerprint/check`,{})).status,409);
    console.log("COOLING_FINGERPRINT_HTTP_PASS manual=202 automatic=paused retry=503_to_pass requests=2 polling=preserved deadline=unchanged history=readable manual_disabled=409");
  }
  await stop(); await start();
  assert.equal((await job()).overloadAutoCooldown.enabled, false, "pool is cooling: effective control stays off while durable resume remains armed");
  assert.deepEqual((await get("/api/task-settings")).settings.overloadAutoCooldown, rule);
  assert.equal((await job()).overloadAutoCooldown.coolingUntil, cooling.overloadAutoCooldown.coolingUntil);
  assert.equal((await job()).overloadAutoCooldown.operation.id, coolingOperation.id);
  await stop();
  const disk = JSON.parse(await fs.readFile(statePath, "utf8"));
  disk.accounts[email].coolingUntil = new Date(Date.now() - 1000).toISOString();
  await fs.writeFile(statePath, JSON.stringify(disk));
  await start();
  await waitFor(async () => (await job()).overloadAutoCooldown.phase === "idle");
  assert.equal(records[0].schedulable, true, "expired cooldown restores after service restart");
  assert.equal(records[1].schedulable, false, "manual disabled account stays disabled");
  const resumed = await job();
  assert.equal(resumed.overloadAutoCooldown.operation.status, "completed"); assert.equal(resumed.overloadAutoCooldown.operation.id, coolingOperation.id);
  assert.equal(resumed.overloadAutoCooldown.operation.until, coolingOperation.until);
  assert.equal(recentOperation(resumed).result, "已恢复"); assert.equal(recentOperation(resumed).at, resumed.overloadAutoCooldown.operation.resumedAt);
  assert.equal((await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: false })).status, 200);
  assert.equal((await job()).overloadAutoCooldown.enabled, false);
  await stop(); await start();
  assert.deepEqual((await job()).overloadAutoCooldown.operation, resumed.overloadAutoCooldown.operation, "recovery operation was lost on restart");
  console.log("PASS: auto-cooldown HTTP auth/validation, saved task rule, per-account switch, threshold pool pause, unchanged login/binding, persisted restart deadline, overdue resume and originally-disabled preservation");
  if (process.argv.includes("--serve")) {
    const disk = JSON.parse(await fs.readFile(statePath, "utf8"));
    delete disk.accounts[email].lastResumedAt;
    await stop(); await fs.writeFile(statePath, JSON.stringify(disk)); await start();
    await post(`/api/jobs/${jobId}/overload-auto-cooldown`, { enabled: true });
    await post(`/api/jobs/${jobId}/overload-detection`, { enabled: true });
    await waitFor(async () => (await job()).overloadAutoCooldown.phase === "cooling");
    if (process.env.OVERLOAD_COOLDOWN_FIXTURE_FILE) await fs.writeFile(process.env.OVERLOAD_COOLDOWN_FIXTURE_FILE, JSON.stringify({ url: base, output, temp, jobId }));
    console.log(`UI_FIXTURE=${base}`);
    await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
  }
  }
} catch (error) { error.message += `\n${logs}`; throw error; }
finally { releaseSample(); await stop(); remote.closeAllConnections(); await new Promise(resolve => remote.close(resolve)); await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }

async function job() { return (await get("/api/jobs")).jobs.find(job => job.id === jobId); }
async function get(route) { return (await fetch(`${base}${route}`, { headers })).json(); }
async function post(route, body) { const r = await fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; }
function listen(server) { return new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); }
async function start() {
  child = spawn(process.execPath, [path.join(root, "src/console-server.mjs"), "--host", "127.0.0.1", "--port", String(port)], { cwd: root, windowsHide: true, env: { ...process.env, ONBOARDING_OUTPUT_ROOT: output, LOCALAPPDATA: temp, TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32), SUB2API_MONITOR_ENABLED: "false", ...(fingerprintScenario ? { NODE_ENV:"test", TOSUB2_FINGERPRINT_TEST_URL:config.baseUrl+"/responses" } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", chunk => { logs = `${logs}${chunk}`.slice(-10000); });
  child.stderr.on("data", chunk => { logs = `${logs}${chunk}`.slice(-10000); });
  await waitFor(async () => { const r = await fetch(`${base}/api/bootstrap`).catch(() => null); if (!r?.ok) return false; headers = { "x-console-token": (await r.json()).token, "content-type": "application/json" }; return true; });
}
async function stop() { if (child && child.exitCode === null) { const done = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await done; } }
async function waitFor(predicate) { const until = Date.now() + 20000; while (Date.now() < until) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 30)); } throw new Error("Timed out waiting for auto-cooldown fixture"); }

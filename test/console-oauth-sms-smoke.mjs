import { rankedFixtureReply } from "./smsbower-ranked-fixture.mjs";
import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
const project = path.resolve(import.meta.dirname, ".."), root = await fs.mkdtemp(path.join(os.tmpdir(), "helper-oauth-sms-"));
let helper, headers, base, logs = "", noStock = false, gets = 0, statuses = [], purchaseProviders = [], hold = null, releaseHold, waitNextNumberForSms = false, waitingSmsOrderId = null, denyNextCancellation = false, denyCancellationOrderId = null, stalledSmsRead = false;
const deniedCancellationIds = new Set();
const sms = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture"), action = url.searchParams.get("action");
  let metadata = rankedFixtureReply(url);
  if (metadata !== null && url.searchParams.has("serviceId")) {
    const catalog = JSON.parse(metadata), country = Object.values(catalog.services["247"].countries)[0];
    country.positions.two = { rank: { description: "gold" }, price: "0.42", count: 10, agent_ids: [3254], agent_prices: { 3254: "0.42" } };
    return res.end(JSON.stringify(catalog));
  }
  if (metadata !== null && url.searchParams.get("action") === "getPricesV3") {
    const prices = JSON.parse(metadata); prices["1001"].dr[3254] = { provider_id: 3254, price: "0.42", count: 10 };
    return res.end(JSON.stringify(prices));
  }
  if (metadata !== null) return res.end(metadata);
  assert(["fixture-sms-key", "fixture-sms-key-high-limit"].includes(url.searchParams.get("api_key")));
  if (action === "getNumber") {
    const n = ++gets; if (hold) { await hold; hold = null; }
    const providerId = url.searchParams.get("providerIds"); purchaseProviders.push(providerId);
    if (waitNextNumberForSms) { waitNextNumberForSms = false; waitingSmsOrderId = `fixture-${n}`; }
    if (denyNextCancellation) { denyNextCancellation = false; denyCancellationOrderId = `fixture-${n}`; }
    return res.end(noStock ? "NO_NUMBERS" : `ACCESS_NUMBER:fixture-${n}:1202555${String(n).padStart(4, "0")}`);
  }
  if (action === "getStatus") {
    const id = url.searchParams.get("id");
    if (deniedCancellationIds.has(id)) return res.end("STATUS_WAIT_CODE");
    if (id === waitingSmsOrderId && stalledSmsRead) { await new Promise(resolve => setTimeout(resolve, 1500)); return res.end("STATUS_OK:123456"); }
    return res.end(id === waitingSmsOrderId ? "STATUS_WAIT_CODE" : "STATUS_OK:654321");
  }
  if (action === "setStatus") {
    const record = { id: url.searchParams.get("id"), status: url.searchParams.get("status") }; statuses.push(record);
    if (record.status === "8") {
      if (record.id === denyCancellationOrderId) { denyCancellationOrderId = null; deniedCancellationIds.add(record.id); return res.end("EARLY_CANCEL_DENIED"); }
      deniedCancellationIds.delete(record.id);
      if (record.id === waitingSmsOrderId) waitingSmsOrderId = null;
    }
    return res.end("ACCESS_READY");
  }
  res.end("BAD_ACTION");
});
async function listen(s) { do { await new Promise(r => s.listen(0, "127.0.0.1", r)); if (s.address().port > 10080) return s.address().port; await new Promise(r => s.close(r)); } while (true); }
await listen(sms); const socket = http.createServer(), port = await listen(socket); await new Promise(r => socket.close(r)); base = `http://127.0.0.1:${port}`;
const wait = async fn => { const end = Date.now() + 15000; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await new Promise(r => setTimeout(r, 30)); } throw Error("fixture timeout\n" + logs); };
const api = async (route, body, method = "POST") => { const r = await fetch(base + route, { headers, ...(body === undefined ? {} : { method, body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json() }; };
const job = async id => (await api("/api/jobs")).data.jobs.find(j => j.id === id);
const phoneHistory = async id => (await api(`/api/jobs/${id}/logs?view=credentials`)).data.entries.filter(entry => entry.type === "phone");
const waitJob = (id, test) => wait(async () => { const j = await job(id); return j && test(j) ? j : null; });
const create = async prefix => { const r = await api("/api/jobs", { email: prefix + "@example.test" }); assert.equal(r.status, 201); return r.data.job.id; };
const settings = (autoAcquire, maxAutoNumbers = 3, maxFailuresPerPool = 10, apiKey = "fixture-sms-key") => api("/api/sms-provider-settings", { settings: { selectedProviderId: "smsbower", autoAcquire, maxAutoNumbers, maxFailuresPerPool, configs: { smsbower: { apiKey, service: "dr", country: "1001", maxPrice: "0.42" } } } });
async function start() {
  helper = spawn(process.execPath, [process.env.SMS_TEST_SERVER || "src/console-server.mjs", "--host", "127.0.0.1", "--port", String(port)], { cwd: project, windowsHide: true,
    env: { ...process.env, NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: root, LOCALAPPDATA: root, TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(root, "credentials"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32),
      ONBOARDING_PROTOCOL_SCRIPT: path.join(project, "test/mock-oauth-sms-protocol.mjs"), SMSBOWER_CATALOG_BASE: `http://127.0.0.1:${sms.address().port}/catalog`, SMSBOWER_API_BASE: `http://127.0.0.1:${sms.address().port}/handler_api.php`, SMS_POLL_INTERVAL_MS: "20", SMS_POLL_TIMEOUT_MS: "250", TOSUB2_SMS_CANCEL_RETRY_MS: "100", SUB2API_MONITOR_ENABLED: "0" }, stdio: ["ignore", "pipe", "pipe"] });
  helper.stdout.on("data", d => logs += d); helper.stderr.on("data", d => logs += d);
  const b = await wait(async () => { const r = await fetch(base + "/api/bootstrap"); return r.ok ? r.json() : null; }); headers = { "x-console-token": b.token, "content-type": "application/json" }; assert(!JSON.stringify(b).includes("fixture-sms-key"));
}
async function stop() { if (helper?.exitCode === null) { const done = new Promise(r => helper.once("exit", r)); helper.kill("SIGTERM"); await done; } }
try {
  await start(); assert.equal((await fetch(base + "/api/sms-provider-settings")).status, 403);
  assert.equal((await api("/api/sms-provider-settings")).data.settings.autoAcquire, false);
  const off = await create("auto-off"); await waitJob(off, j => j.status === "phone"); await new Promise(r => setTimeout(r, 100)); assert.equal(gets, 0);
  assert.equal((await settings(true)).status, 200);
  const done = await waitJob(off, j => j.status === "completed"); assert.equal(done.smsStatus, "completed"); assert.equal(gets, 1);
  const accepted = await phoneHistory(off); assert.equal(accepted.length, 1, "accepted output must create exactly one phone credential");
  const acceptedDetail = (await api(`/api/jobs/${off}/logs?view=credentials&entry=${accepted[0].id}`)).data.content;
  assert.equal(JSON.parse(acceptedDetail).after.phone, "+12025550001");
  assert.equal(JSON.parse(acceptedDetail).after.country, "1001");
  assert(statuses.some(s => s.status === "1") && statuses.some(s => s.status === "6"));
  assert.equal((await settings(true, 3, 1)).status, 200);
  const beforeCooldown = gets, rejected = await create("reject-once-cooldown");
  await waitJob(rejected, j => j.status === "completed");
  assert.deepEqual(purchaseProviders.slice(beforeCooldown, beforeCooldown + 2), ["3253", "3254"], "explicit provider rejection must route to the next provider");
  await stop(); await start();
  const beforeNextTask = gets, nextTask = await create("cooldown-next");
  await waitJob(nextTask, j => j.status === "completed");
  assert.deepEqual(purchaseProviders.slice(beforeNextTask), ["3254"], "durable provider cooldown must span completed accounts and service restart");
  await settings(true, 3, 10, "fixture-sms-key-high-limit");
  waitNextNumberForSms = true;
  const beforeTimeout = gets, timed = await create("poll-timeout-replace");
  try { await waitJob(timed, j => j.status === "completed"); }
  catch (error) { throw Error(`single-number-timeout id=${timed} job=${JSON.stringify(await job(timed))} apiLogs=${JSON.stringify((await api(`/api/jobs/${timed}/logs`)).data).slice(-3600)} ${error.message}`); }
  assert.equal(gets - beforeTimeout, 2, "single-number wait timeout must release and replace exactly once");
  assert.deepEqual(purchaseProviders.slice(beforeTimeout), ["3253", "3254"], "no-code timeout must prefer another pool immediately, before three quality samples");
  assert(statuses.some(s => s.id === `fixture-${beforeTimeout + 1}` && s.status === "8"), "timed-out paid order was not released before retry");
  assert.equal(timed && (await job(timed)).smsStatus, "completed");
  waitNextNumberForSms = true; stalledSmsRead = true;
  const beforeStall = gets, stalled = await create("stalled-code");
  await waitJob(stalled, j => j.status === "completed");
  assert.equal(gets - beforeStall, 2, "a stalled status request must obey the per-number deadline");
  assert.deepEqual(purchaseProviders.slice(beforeStall), ["3253", "3254"], "stalled read must defer the failed pool");
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal((await job(stalled)).status, "completed", "late code from the abandoned order must be ignored");
  stalledSmsRead = false;
  await settings(true, 3, 10);
  noStock = true;
  const no = await create("no-stock"); // Force a provider-level failure before acquiring any paid order.
  await waitJob(no, j => j.smsStatus === "error"); const count = gets; await new Promise(r => setTimeout(r, 200)); assert.equal(gets, count, "no-stock loop purchased repeatedly");
  await api(`/api/jobs/${no}/cancel`, {}); noStock = false;
  for (const prefix of ["reject-once", "partial-reject", "otp-risk"]) {
    const before = gets, id = await create(prefix);
    const result = await waitJob(id, j => j.status === "completed");
    assert.equal(result.smsStatus, "completed");
    assert.equal(gets - before, 2, prefix + " must automatically replace exactly one rejected number");
    assert.equal((await phoneHistory(id)).length, 1, "rejected numbers/code receipts must not create credentials");
  }
  const beforeReject = gets, reject = await create("reject-phone");
  await waitJob(reject, j => j.status === "failed" && /SMS_NUMBER_BUDGET_EXHAUSTED/.test(j.lastError || ""));
  assert.equal(gets - beforeReject, 3, "default limit must include the first purchased number");
  const rejectedCount = gets; await new Promise(r => setTimeout(r, 200)); assert.equal(gets, rejectedCount, "risk rejection exceeded paid limit"); await api(`/api/jobs/${reject}/cancel`, {});
  {
    // Throttling is an account/exit-IP verdict, so it is retried within the
    // configured number budget instead of ending the authorization.
    const before = gets, id = await create("rate-limit");
    await waitJob(id, j => j.status === "failed" && /SMS_NUMBER_BUDGET_EXHAUSTED/.test(j.lastError || ""));
    assert.equal(gets - before, 3, "throttled send must spend the configured number budget");
    await new Promise(r => setTimeout(r, 200)); assert.equal(gets - before, 3, "rate-limit exceeded paid limit");
    await api(`/api/jobs/${id}/cancel`, {});
  }
  {
    const before = gets, id = await create("wrong-otp");
    await waitJob(id, j => j.smsStatus === "error");
    await new Promise(r => setTimeout(r, 200)); assert.equal(gets - before, 1, "wrong-otp must not buy another number");
    await api(`/api/jobs/${id}/cancel`, {});
    assert.equal((await phoneHistory(id)).length, 0, "failed validation must not create a phone credential");
  }
  for (const prefix of ["suspicious-stop", "partial-suspicious-stop", "otp-suspicious-stop"]) {
    denyNextCancellation = true;
    const before = gets, id = await create(prefix);
    let limited;
    try { limited = await waitJob(id, j => j.status === "failed" && /SMS_NUMBER_BUDGET_EXHAUSTED/.test(j.lastError || "")); }
    catch (error) {
      const current = await job(id), history = await api(`/api/jobs/${id}/logs`);
      throw Error(`${prefix} finalJob=${JSON.stringify(current)} logs=${JSON.stringify(history.data.logs).slice(-1800)} ${error.message}`);
    }
    // A risk-control refusal keeps switching numbers until the budget instead of
    // ending the authorization after the first paid number.
    assert.equal(gets - before, 3, prefix + " must spend the configured number budget");
    assert.doesNotMatch(limited.prompt || "", /本次授权已结束/, prefix + " must report the budget, not the generic stop text");
    assert.equal(limited.status, "failed", prefix + " ends the attempt at the budget instead of idling until the SMS deadline");
    await new Promise(r => setTimeout(r, 200));
    assert.equal(gets - before, 3, prefix + " bought another number after the budget");
    await waitJob(id, j => j.smsPendingCancellationCount === 0);
    assert(statuses.filter(s => s.id === `fixture-${before + 1}` && s.status === "8").length >= 2, `${prefix} expected two cancellation attempts; before=${before} statuses=${JSON.stringify(statuses.slice(-12))}`);
    assert.equal(gets - before, 3, prefix + " cancellation retry cleared the number budget");
    assert.equal((await phoneHistory(id)).length, 0, "risk-rejected numbers must not create phone credentials");
    await api(`/api/jobs/${id}/cancel`, {});
  }
  assert.equal((await settings(true, 2)).status, 200);
  const beforeTwo = gets, two = await create("reject-phone-limit-two");
  await waitJob(two, j => j.status === "failed" && /上限 2 次/.test(j.prompt || "")); assert.equal(gets - beforeTwo, 2);
  await api(`/api/jobs/${two}/cancel`, {});
  assert.equal((await settings(true, 12, 10, "fixture-sms-key-high-limit")).status, 200);
  const beforeTwelve = gets, twelve = await create("reject-phone-limit-twelve");
  await waitJob(twelve, j => j.status === "failed" && /上限 12 次/.test(j.prompt || ""));
  assert.equal(gets - beforeTwelve, 12, "configured cap above ten must be enforced without truncation");
  await api(`/api/jobs/${twelve}/cancel`, {});
  await settings(true, 2);
  hold = new Promise(r => releaseHold = r);
  const stale = await create("stale-order"); await waitJob(stale, j => j.smsStatus === "requesting");
  const cancel = api(`/api/jobs/${stale}/cancel`, {}); // Cancellation does not need to wait for the supplier.
  await cancel; releaseHold(); await wait(async () => statuses.some(s => s.id === "fixture-" + gets && s.status === "8"));
  assert.equal((await job(stale)).status, "canceled");
  assert.equal((await phoneHistory(stale)).length, 0, "late/canceled order must not become a credential");
  await stop(); await start();
  assert.equal((await phoneHistory(off)).length, 1, "accepted phones must survive restart without duplicates");
  assert.equal((await api("/api/sms-provider-settings")).data.settings.autoAcquire, true, "saved server config did not survive restart");
  assert.equal((await api("/api/sms-provider-settings")).data.settings.maxAutoNumbers, 2);
  const restored = await create("after-restart"); await waitJob(restored, j => j.status === "completed");
  const bad = await api("/api/sms-provider-settings", { settings: { selectedProviderId: "smsbower", autoAcquire: "true", configs: {} } }); assert.equal(bad.status, 400);
  assert.equal((await api("/api/sms-provider-settings")).data.settings.autoAcquire, true, "invalid save corrupted working settings");
  assert(!logs.includes("fixture-sms-key"));
  console.log("OAUTH_SMS_CONSOLE_PASS opt-in automatic acquire/poll/submit/complete; number-scoped and account-level refusals both replace the number within the budget; durable cooldown across accounts; per-number timeout, cancellation and replacement; wrong-OTP/no-stock stop without buying; configurable limits/restart; invalid-save preservation; no stdout keys");
} finally { releaseHold?.(); await stop(); sms.closeAllConnections(); await new Promise(r => sms.close(r)); await fs.rm(root, { recursive: true, force: true }); }

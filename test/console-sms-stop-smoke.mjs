import "./legacy-import-fixture.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { rankedFixtureReply } from "./smsbower-ranked-fixture.mjs";
import { seedWebSession } from "./account-web-fixture.mjs";

// Upstream refusals must keep the 接码 flow running: risk control and throttling
// are account/exit-IP verdicts, so the console keeps switching numbers until the
// configured budget instead of ending the authorization after the first number.
// Only a dead account/session still stops the attempt.
const project = path.resolve(import.meta.dirname, ".."), root = await fs.mkdtemp(path.join(os.tmpdir(), "sms-stop-"));
let child, headers, logs = "", purchase = 0, cancelAttempts = 0, budget = 3;
const trace = path.join(root, "trace.jsonl");
const sms = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://fixture"), action = u.searchParams.get("action"), metadata = rankedFixtureReply(u);
  if (metadata !== null) return res.end(metadata);
  if (action === "getNumberV2") return res.end("BAD_ACTION");
  if (action === "getNumber") { const n = ++purchase; return res.end(`ACCESS_NUMBER:paid-${n}:1202555${String(n).padStart(4, "0")}`); }
  if (action === "setStatus") {
    if (u.searchParams.get("status") === "8") {
      cancelAttempts++;
      if (cancelAttempts === 1) return res.end("EARLY_CANCEL_DENIED");
    }
    return res.end("ACCESS_READY");
  }
  if (action === "getStatus") return res.end(u.searchParams.get("id") === "paid-1" ? "STATUS_WAIT_CODE" : "STATUS_OK:654321");
  res.end("BAD_ACTION");
});
const listen = async server => { for (;;) { await new Promise(r => server.listen(0, "127.0.0.1", r)); if (server.address().port > 10080) return server.address().port; await new Promise(r => server.close(r)); } };
await listen(sms); const socket = http.createServer(), port = await listen(socket); await new Promise(r => socket.close(r));
const base = `http://127.0.0.1:${port}`;
const wait = async fn => { for (const end = Date.now() + 20000; Date.now() < end;) { const value = await fn(); if (value) return value; await new Promise(r => setTimeout(r, 25)); } throw Error("SMS stop fixture timeout\n" + logs); };
const api = async (url, body) => { const response = await fetch(base + url, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) }); const data = await response.json(); assert(response.ok, JSON.stringify(data)); return data; };
const job = async id => (await api("/api/jobs")).jobs.find(j => j.id === id);
const create = async email => (await api("/api/jobs", { email })).job.id;
const dead = pid => { try { process.kill(pid, 0); return false; } catch (error) { if (error.code === "ESRCH") return true; throw error; } };
const smsSettings = (settings) => api("/api/sms-provider-settings", { settings: { selectedProviderId: "smsbower", configs: { smsbower: { apiKey: "fixture-sms-key", service: "dr", country: "1001", maxPrice: "0.42" } }, ...settings } });
const seededId = "11111111-1111-4111-8111-000000000001", seededDir = path.join(root, seededId), output = path.join(seededDir, "sub2api-import-oauth.json");
try {
  await fs.mkdir(seededDir);
  const credentials = JSON.stringify({ type: "sub2api-data", accounts: [{ type: "oauth", credentials: { email: "risk-cap-seeded@example.test", access_token: "original", refresh_token: "original-refresh", plan_type: "free" } }] });
  await fs.writeFile(output, credentials); await seedWebSession(output);
  const web = await fs.readFile(path.join(seededDir, "web-session.json"), "utf8");
  await fs.writeFile(path.join(seededDir, "job-meta.json"), JSON.stringify({ version: 1, email: "risk-cap-seeded@example.test", status: "completed", result_saved: true }));
  child = spawn(process.execPath, ["src/console-server.mjs", "--host", "127.0.0.1", "--port", String(port)], {
    cwd: project, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: root, LOCALAPPDATA: root,
      TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(root, "credentials"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32),
      ONBOARDING_PROTOCOL_SCRIPT: path.join(project, "test/mock-oauth-sms-protocol.mjs"), SMS_STOP_TRACE: trace,
      SMSBOWER_CATALOG_BASE: `http://127.0.0.1:${sms.address().port}/catalog`, SMSBOWER_API_BASE: `http://127.0.0.1:${sms.address().port}/sms`,
      SMS_POLL_INTERVAL_MS: "20", TOSUB2_SMS_CANCEL_RETRY_MS: "100", SUB2API_MONITOR_ENABLED: "0" },
  });
  child.stdout.on("data", data => logs += data); child.stderr.on("data", data => logs += data);
  const bootstrap = await wait(async () => fetch(base + "/api/bootstrap").then(r => r.ok ? r.json() : null).catch(() => null));
  headers = { "x-console-token": bootstrap.token, "content-type": "application/json" };
  await api("/api/task-settings", { maxActiveJobs: 1 });
  await smsSettings({ autoAcquire: true, maxAutoNumbers: budget });

  // 1. A risk-control refusal keeps buying numbers until the budget, and the
  //    authorization stays on the phone step with a clear cause.
  await api(`/api/jobs/${seededId}/relogin`, {});
  const limited = await wait(async () => { const j = await job(seededId); return j.status === "failed" && /^SMS_NUMBER_BUDGET_EXHAUSTED:/.test(j.lastError || "") && j; });
  assert.equal(purchase, budget, `risk refusals must spend the configured budget, purchased=${purchase}`);
  assert.match(limited.phoneError || "", /风控/);
  assert.match(limited.lastError || "", /风控/);
  assert.match(limited.prompt || "", /上限 3 次/);
  assert.doesNotMatch(limited.prompt || "", /本次授权已结束/, "the prompt must name the budget, not the generic stop text");
  await new Promise(r => setTimeout(r, 300));
  assert.equal(purchase, budget, "risk refusal purchased past the budget");
  // Every purchased number is released, including the first denied cancellation.
  await wait(async () => (await job(seededId)).smsPendingCancellationCount === 0);
  assert(cancelAttempts >= budget, `each rejected number must be cancelled, attempts=${cancelAttempts}`);
  assert.equal(await fs.readFile(output, "utf8"), credentials, "a refused number must not rewrite the OAuth export");
  assert.equal(await fs.readFile(path.join(seededDir, "web-session.json"), "utf8"), web, "a refused number must not rewrite the Web session");
  const operation = (await api(`/api/jobs/${seededId}/logs?view=protocol`)).entries.find(entry => entry.type === "relogin");
  const protocol = await api(`/api/jobs/${seededId}/logs?view=protocol&entry=${operation.id}`);
  assert.match(protocol.content, /\[sms-select\].*国家 Japan（ID 1001）；等级 gold；供应商 3253/);
  assert.match(protocol.content, /\[sms\] 上游拒绝属于账号\/出口 IP 级（风控或频率），本次授权继续换号/);
  assert.doesNotMatch(protocol.content, /\[sms-stop\] PHONE_RISK_REJECTED/, "risk refusal must not stop the 接码 flow");
  await api(`/api/jobs/${seededId}/cancel`, {});

  // 2. A dead account still ends the attempt (the only remaining stop reason).
  const off = await create("account-off@example.test");
  const stopped = await wait(async () => { const j = await job(off); return j.status === "failed" && j; });
  assert.match(stopped.lastError, /^PHONE_SEND_STOPPED:/);
  assert.equal(stopped.loginAutomationPause.reason, "phone_unverified");
  const processTrace = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  await wait(async () => dead(processTrace.find(item => item.email.startsWith("account-off")).pid));

  // 3. Manual mode keeps the input opportunity for a refused number.
  await smsSettings({ autoAcquire: false, maxAutoNumbers: budget });
  const manual = await create("risk-cap-manual@example.test");
  await wait(async () => (await job(manual)).status === "phone");
  await api(`/api/jobs/${manual}/input`, { action: "phone", value: "+12025550123" });
  await wait(async () => /风控/.test((await job(manual)).phoneError || ""));
  assert.equal((await job(manual)).status, "phone", "manual mode must keep the input opportunity");
  await api(`/api/jobs/${manual}/cancel`, {});
  console.log("SMS_RETRY_PASS risk/throttle keep switching to the budget; numbers refunded; OAuth/Web preserved; dead account still stops; manual input retained");
} finally {
  if (child?.exitCode === null) { const closed = new Promise(r => child.once("exit", r)); child.kill("SIGTERM"); await closed; }
  sms.closeAllConnections(); await new Promise(r => sms.close(r)); await fs.rm(root, { recursive: true, force: true });
}

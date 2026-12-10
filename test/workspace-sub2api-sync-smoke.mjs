import "./legacy-import-fixture.mjs";
import { seedWebSession } from "./account-web-fixture.mjs";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-workspace-sub2api-sync-"));
const jobId = crypto.randomUUID();
const organizationId = "f7f4cbea-48f8-4790-97f3-71ff6cbe0aa6";
const personalId = "9f527f90-aa3c-4844-b338-687815539aef";
const remoteId = 77;
const email = "workspace-sync@example.com";
const accessToken = `header.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.signature`;
const outputDir = path.join(outputRoot, jobId);
const outputPath = path.join(outputDir, "sub2api-import-oauth.json");
const metadataPath = path.join(outputDir, "job-meta.json");
await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(outputPath, `${JSON.stringify({
  type: "sub2api-data",
  accounts: [{
    name: `oauth---${email}`,
    account_id: organizationId,
    plan_type: "self_serve_business_usage_based",
    credentials: {
      email,
      access_token: accessToken,
      refresh_token: "mock-refresh",
      chatgpt_account_id: organizationId,
      plan_type: "self_serve_business_usage_based",
    },
    extra: {
      email,
      account_id: organizationId,
      chatgpt_account_id: organizationId,
      plan_type: "self_serve_business_usage_based",
    },
  }],
}, null, 2)}\n`);
await fs.writeFile(metadataPath, `${JSON.stringify({
  version: 1,
  email,
  status: "completed",
  prompt: "授权完成，可以下载导入文件",
  result_saved: true,
  plan_type: "self_serve_business_usage_based",
  created_at: new Date().toISOString(),
  completed_at: new Date().toISOString(),
  last_operation_type: "initial_authorization",
}, null, 2)}\n`);

const remoteAccount = {
  id: remoteId,
  name: `managed-${email}`,
  email,
  platform: "openai",
  type: "oauth",
  status: "active",
  plan_type: "self_serve_business_usage_based",
  schedulable: true,
  group_ids: [3],
  credentials: { email, chatgpt_account_id: organizationId, plan_type: "self_serve_business_usage_based", access_token: "old-token", usage_snapshot: "keep-me" },
  extra: { email, plan_type: "self_serve_business_usage_based", usage: { used: 7 } },
};
const duplicateRemoteAccount = {
  ...remoteAccount,
  id: 78,
  name: `legacy-${email}`,
  group_ids: [4],
  credentials: { ...remoteAccount.credentials, access_token: "old-token-duplicate", provider_field: "keep-duplicate" },
  extra: { ...remoteAccount.extra, usage: { used: 11 }, duplicate_marker: true },
};
const remoteAccounts = [remoteAccount, duplicateRemoteAccount];
const putRequests = [];
let batchRequests = 0;

await seedWebSession(outputPath);
const originalOAuth = await fs.readFile(outputPath, "utf8");
const trace = path.join(outputRoot, "trace.jsonl"), gate = path.join(outputRoot, "gate"), scenario = path.join(outputRoot, "scenario");
await fs.writeFile(scenario, "success");

const officialApi = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.method === "GET" && req.url === "/backend-api/accounts/check/v4-2023-04-27") {
    res.end(JSON.stringify({
      default_account_id: organizationId,
      accounts: [
        { id: organizationId, name: "RUITeam", structure: "workspace", plan_type: "self_serve_business_usage_based", can_access_with_session: true },
        { id: personalId, name: null, structure: "personal", plan_type: "free", can_access_with_session: true },
      ],
    }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});

const sub2api = http.createServer(async (req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.method === "GET" && req.url.startsWith("/api/v1/admin/accounts?")) {
    res.end(JSON.stringify({ data: { items: remoteAccounts, total: remoteAccounts.length, pages: 1 } }));
    return;
  }
  const updateMatch = /^\/api\/v1\/admin\/accounts\/(\d+)$/.exec(req.url || "");
  if (req.method === "GET" && updateMatch) {
    res.end(JSON.stringify({ data: remoteAccounts.find(account => account.id === Number(updateMatch[1])) }));
    return;
  }
  if (req.method === "PUT" && updateMatch) {
    const body = JSON.parse(await readBody(req));
    putRequests.push({ id: Number(updateMatch[1]), body });
    const target = remoteAccounts.find((account) => account.id === Number(updateMatch[1]));
    Object.assign(target, body);
    res.end(JSON.stringify({ data: target }));
    return;
  }
  if (req.method === "POST" && req.url === "/api/v1/admin/accounts/batch") batchRequests += 1;
  res.end(JSON.stringify({ success: 1, data: [remoteAccount] }));
});

await listen(officialApi);
await listen(sub2api);
const officialBase = `http://127.0.0.1:${officialApi.address().port}`;
const sub2apiBase = `http://127.0.0.1:${sub2api.address().port}`;
const consolePort = await findAvailablePort();
const uploadConfig = {
  baseUrl: sub2apiBase,
  adminApiKey: "test-admin-key",
  groupIds: [9],
  profiles: [
    { id: "default", name: "默认", groupIds: [9], accountNameTemplate: "managed-{email}", codexFingerprintMode: "session", wsMode: "off" },
    { id: "free-plan", name: "Free", groupIds: [11], accountNameTemplate: "free-{email}", codexFingerprintMode: "off", wsMode: "off" },
  ],
  activeProfileId: "default",
  planTypeBindings: { free: "free-plan" },
};
const launchConsole = () => spawn(process.execPath, [path.join(projectRoot, "src", "console-server.mjs"), "--host", "127.0.0.1", "--port", String(consolePort)], {
  cwd: projectRoot,
  env: { ...process.env, ONBOARDING_OUTPUT_ROOT: outputRoot,
    ONBOARDING_PROTOCOL_SCRIPT: path.join(projectRoot, "test/mock-workspace-switch-protocol.mjs"),
    WORKSPACE_SWITCH_TRACE: trace, WORKSPACE_SWITCH_GATE: gate, WORKSPACE_SWITCH_SCENARIO: scenario,
    WORKSPACE_SWITCH_STALE_ID: personalId, CHATGPT_BASE: officialBase, AUTH_BASE: officialBase, TOSUB2_SESSION_NATIVE_HTTP: "1", SUB2API_MONITOR_ENABLED: "0" },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
let logs = "";
let consoleProcess = launchConsole();
function captureLogs() {
  consoleProcess.stdout.setEncoding("utf8");
  consoleProcess.stderr.setEncoding("utf8");
  consoleProcess.stdout.on("data", (chunk) => { logs = `${logs}${chunk}`.slice(-20_000); });
  consoleProcess.stderr.on("data", (chunk) => { logs = `${logs}${chunk}`.slice(-20_000); });
}
captureLogs();

try {
  const bootstrap = await waitForJson(`http://127.0.0.1:${consolePort}/api/bootstrap`);
  let headers = { "x-console-token": bootstrap.token, "content-type": "application/json" };
  const settings = await fetch(`http://127.0.0.1:${consolePort}/api/sub2api/settings`, {
    method: "POST",
    headers,
    body: JSON.stringify({ config: uploadConfig }),
  });
  assert.equal(settings.status, 200, await settings.text());

  const switchResponse = await fetch(`http://127.0.0.1:${consolePort}/api/jobs/${jobId}/workspaces/switch`, {
    method: "POST",
    headers,
    body: JSON.stringify({ workspaceId: personalId }),
  });
  const switchText = await switchResponse.text();
  assert.equal(switchResponse.status, 200, `${switchText}\n${logs}`);
  const switched = JSON.parse(switchText);
  assert.equal(switched.sub2api.pending, true);
  assert.equal(switched.sub2api.updated, 0);
  assert.equal(putRequests.length, 0);
  assert.equal(await fs.readFile(outputPath, "utf8"), originalOAuth);
  const blockedUpload = await fetch(`http://127.0.0.1:${consolePort}/api/sub2api/upload`, {
    method: "POST", headers, body: JSON.stringify({ ids: [jobId], config: uploadConfig }),
  });
  assert.equal(blockedUpload.status, 409, await blockedUpload.text());
  await fs.writeFile(gate, "go");
  const getJob = async () => (await (await fetch(`http://127.0.0.1:${consolePort}/api/jobs`, { headers })).json()).jobs.find(j => j.id === jobId);
  const waitJob = async predicate => {
    for (const deadline = Date.now() + 15000; Date.now() < deadline;) {
      const j = await getJob(); if (predicate(j)) return j;
      await delay(50);
    }
    throw Error("workspace OAuth timeout\n" + logs);
  };
  const completed = await waitJob(j => j.status === "completed" && !j.workspaceOAuthPending && !j.poolRefreshAction);
  assert.equal(completed.workspaceOAuthPending, null);
  assert.equal(switched.job.planType, "free");
  assert.equal(completed.sub2apiPlanType, "free");
  assert.equal(putRequests.length, 2);
  assert.deepEqual(putRequests.map((request) => request.id), [remoteId, 78]);
  for (const request of putRequests) {
    assert.equal(request.body.credentials.chatgpt_account_id, personalId);
    assert.equal(request.body.credentials.plan_type, "free");
    assert.equal(request.body.plan_type, "free");
    assert.equal(request.body.extra.plan_type, "free");
    assert.equal(request.body.credentials.refresh_token, "new-workspace-refresh");
    assert.notEqual(request.body.credentials.access_token, accessToken);
    assert.equal(request.body.extra.workspace_id, personalId);
    assert.equal(request.body.extra.privacy_mode, "training_off");
    assert.equal(request.body.extra.codex_fingerprint_mode, "off");
    assert.equal(request.body.extra.openai_oauth_responses_websockets_v2_mode, "off");
    assert.deepEqual(request.body.group_ids, [11]);
    assert.equal(request.body.name, `free-${email}`);
  }
  assert.equal(putRequests.find((request) => request.id === remoteId).body.credentials.usage_snapshot, "keep-me");
  assert.deepEqual(putRequests.find((request) => request.id === remoteId).body.extra.usage, { used: 7 });
  assert.equal(putRequests.find((request) => request.id === 78).body.credentials.provider_field, "keep-duplicate");
  assert.deepEqual(putRequests.find((request) => request.id === 78).body.extra.usage, { used: 11 });

  const uploadResponse = await fetch(`http://127.0.0.1:${consolePort}/api/sub2api/upload`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ids: [jobId], config: uploadConfig }),
  });
  const uploadText = await uploadResponse.text();
  assert.equal(uploadResponse.status, 200, uploadText);
  const uploaded = JSON.parse(uploadText);
  assert.equal(uploaded.created, 0);
  assert.equal(uploaded.updated, 2);
  assert.deepEqual(uploaded.updatedAccountIds, [String(remoteId), "78"]);
  assert.equal(putRequests.length, 4, "uploading after a workspace switch must update, not duplicate");
  assert.deepEqual(putRequests.slice(2).map((request) => request.id), [remoteId, 78]);
  assert.equal(putRequests[2].body.extra.privacy_mode, "training_off");
  assert.equal(putRequests[3].body.extra.privacy_mode, "training_off");
  assert.equal(batchRequests, 0, "workspace switching must update the existing record, not batch upload");
  // Provider returns personal Free despite selecting Team: neither canonical nor pool changes.
  const beforeMismatch = await fs.readFile(outputPath, "utf8"), beforePool = JSON.stringify(remoteAccounts);
  await fs.writeFile(scenario, "mismatch");
  const teamSwitch = await fetch(`http://127.0.0.1:${consolePort}/api/jobs/${jobId}/workspaces/switch`, {
    method: "POST", headers, body: JSON.stringify({ workspaceId: organizationId }),
  });
  assert.equal(teamSwitch.status, 200, await teamSwitch.text());
  const failed = await waitJob(j => j.status === "failed");
  assert.match(failed.lastError, /WORKSPACE_OAUTH_MISMATCH/);
  assert.equal(failed.workspaceOAuthPending.workspaceId, organizationId);
  assert.equal(await fs.readFile(outputPath, "utf8"), beforeMismatch);
  assert.equal(JSON.stringify(remoteAccounts), beforePool);
  assert.equal(putRequests.length, 4);
  let operationLogs;
  for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
    operationLogs = await (await fetch(`http://127.0.0.1:${consolePort}/api/jobs/${jobId}/logs?view=protocol`, { headers })).json();
    if (operationLogs.entries.find(e => e.type === "workspace_switch").status === "failed") break;
    await delay(25);
  }
  assert.equal(operationLogs.entries.find(e => e.type === "workspace_switch").status, "failed");
  // Reload the persisted failure and target, then use the normal authorization entry.
  const stopped = new Promise(resolve => consoleProcess.once("exit", resolve));
  consoleProcess.kill("SIGTERM");
  await stopped;
  const persisted = JSON.parse(await fs.readFile(metadataPath, "utf8"));
  assert.equal(persisted.workspace_oauth_pending.workspaceId, organizationId);
  consoleProcess = launchConsole();
  captureLogs();
  const restarted = await waitForJson(`http://127.0.0.1:${consolePort}/api/bootstrap`);
  headers = { ...headers, "x-console-token": restarted.token };
  const restored = await getJob();
  assert.equal(restored.workspaceOAuthPending.workspaceId, organizationId);
  assert.equal(restored.canDownload, false);
  assert.equal(await fs.readFile(outputPath, "utf8"), beforeMismatch);
  // The ordinary authorize entry must bypass the still-valid personal refresh token.
  await fs.writeFile(scenario, "success");
  const retry = await fetch(`http://127.0.0.1:${consolePort}/api/jobs/${jobId}/authorize`, { method: "POST", headers, body: "{}" });
  assert.equal(retry.status, 200, await retry.text());
  const repaired = await waitJob(j => j.status === "completed" && !j.workspaceOAuthPending && !j.poolRefreshAction);
  assert.equal(repaired.planType, "self_serve_business_usage_based");
  assert.equal(putRequests.length, 6);
  assert.equal(batchRequests, 0);
  const events = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.map(e => e.mode), ["full", "full", "full"]);
  assert.equal(events[2].expectedWorkspaceId, organizationId);
  assert.equal(remoteAccounts[0].credentials.chatgpt_account_id, organizationId);
  assert.equal(remoteAccounts[1].credentials.chatgpt_account_id, organizationId);
  // A later ordinary refresh stays in Team; a drifting response cannot undo the switch.
  const refresh = () => fetch(`http://127.0.0.1:${consolePort}/api/jobs/${jobId}/authorize`, { method: "POST", headers, body: "{}" });
  assert.equal((await refresh()).status, 200);
  await waitJob(j => j.status === "completed" && !j.poolRefreshAction);
  const afterRefresh = JSON.parse(await fs.readFile(outputPath, "utf8"));
  assert.equal(afterRefresh.accounts[0].credentials.chatgpt_account_id, organizationId);
  const stableOAuth = await fs.readFile(outputPath, "utf8"), stablePool = JSON.stringify(remoteAccounts);
  await fs.writeFile(scenario, "mismatch");
  assert.equal((await refresh()).status, 200);
  const drift = await waitJob(j => j.status === "failed");
  assert.equal(drift.workspaceOAuthPending.workspaceId, organizationId);
  assert.equal(await fs.readFile(outputPath, "utf8"), stableOAuth);
  assert.equal(JSON.stringify(remoteAccounts), stablePool);
  const refreshEvents = (await fs.readFile(trace, "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(refreshEvents.slice(3).map(e => e.mode), ["refresh", "refresh"]);
  assert.equal((await fs.readdir(outputDir)).some(name => name.startsWith("workspace-oauth-")), false);
  console.log("WORKSPACE_POOL_OAUTH_PASS pending blocks stale upload; new OAuth updates all existing rows; mismatch preserves canonical and pool; restart retains target; full retry repairs Team; subsequent refresh drift rejected; no duplicates or candidate leftovers");
} catch (error) {
  error.message = `${error.message}\nConsole output:\n${logs}`;
  throw error;
} finally {
  consoleProcess.kill("SIGTERM");
  await Promise.race([new Promise((resolve) => consoleProcess.once("exit", resolve)), delay(2_000)]);
  await close(officialApi);
  await close(sub2api);
  await fs.rm(outputRoot, { recursive: true, force: true });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function waitForJson(url) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
    } catch {}
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const listener = http.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const port = listener.address().port;
      listener.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

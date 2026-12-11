import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { seedWebSession } from "./account-web-fixture.mjs";
const childPool = process.argv.includes("--child-pool");
const teamChild = process.argv.includes("--team-child") || childPool;
const parentId = "a9999999-1111-4000-8000-000000000002";

const root = path.resolve(import.meta.dirname, ".."), temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-upload-pipeline-"));
const trace = path.join(temp, "pipeline.trace");
const failedStage = process.argv.includes("--rotation-failure") ? "rotation" : process.argv.includes("--logout-failure") ? "logout" : null;
const deletedGroup = process.argv.includes("--deleted-group");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, headers, output = "", base, held = null, first = true, creates = 0, rows = [], nextId = 1, logouts = 0;
const json = (res, data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
const official = http.createServer(async (req, res) => {
  for await (const _ of req) {}
  if (req.method === "POST" && req.url === "/backend-api/accounts/logout_all") { logouts++; await fs.appendFile(trace, "logout\n"); return json(res, { ok: !failedStage }, failedStage === "logout" ? 500 : 200); }
  if (teamChild) {
    const u = new URL(req.url, "http://fixture");
    if (u.pathname.endsWith("/accounts/check/v4-2023-04-27")) return json(res, { accounts: [{ id: "team-fixture", name: "Fixture team", structure: "workspace", plan_type: "team", account_user_role: "account-owner" }] });
    if (u.pathname.endsWith("/users")) return json(res, { items: [{ id: "owner", email: "owner@example.test", role: "account-owner" }], total: 1 });
    if (u.pathname.endsWith("/invites")) return json(res, req.method === "GET" ? { items: [], total: 0 } : { errored_emails: [] });
    if (u.pathname.endsWith("/subscriptions")) return json(res, { total_seats: 5, available_seats: 4 });
  }
  return json(res, { error: "unexpected official fixture request" }, 404);
});
const pool = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://fixture"), chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  if (req.method === "GET" && url.pathname === "/api/v1/admin/accounts") return json(res, { data: { items: rows, pages: 1, total: rows.length } });
  if (req.method === "GET" && url.pathname === "/api/v1/admin/groups/all") return json(res, { data: [{ id: 1, name: "fixture", platform: "openai", status: "active" }] });
  if (req.method === "GET" && url.pathname === "/api/v1/admin/proxies/all") return json(res, { data: [] });
  if (req.method === "POST" && url.pathname === "/api/v1/admin/accounts/batch") {
    await fs.appendFile(trace, "upload\n");
    creates++;
    const commit = () => {
      const added = body.accounts.map(account => ({ ...account, id: nextId++, created_at: new Date().toISOString() }));
      rows.push(...added); return json(res, { data: { created: added.length, accounts: added } });
    };
    if (first) { first = false; held = commit; return; }
    return commit();
  }
  const id = /^\/api\/v1\/admin\/accounts\/(\d+)$/.exec(url.pathname);
  if (id) {
    const account = rows.find(row => row.id === Number(id[1]));
    if (!account) return json(res, { message: "not found" }, 404);
    if (req.method === "PUT") Object.assign(account, body);
    return json(res, { data: account });
  }
  return json(res, { message: "unexpected pool fixture request" }, 404);
});
async function listen(server) {
  while (true) { await new Promise(resolve => server.listen(0, "127.0.0.1", resolve)); const p = server.address().port; if (p > 10080) return p; await new Promise(resolve => server.close(resolve)); }
}
const officialUrl = `http://127.0.0.1:${await listen(official)}`, poolUrl = `http://127.0.0.1:${await listen(pool)}`;
const listener = http.createServer(), port = await listen(listener); await new Promise(resolve => listener.close(resolve)); base = `http://127.0.0.1:${port}`;
await fs.writeFile(path.join(temp, "task-settings.json"), JSON.stringify({ maxActiveJobs: 2, autoActions: { [teamChild ? "team" : "free"]: ["rotate-logout-reauthorize-upload", ...(deletedGroup || teamChild ? ["enable-overload-detection", "enable-overload-cooldown"] : [])] } }));
await fs.writeFile(path.join(temp, "sub2api-settings.json"), JSON.stringify({ version: 2, config: { baseUrl: poolUrl, adminApiKey: "fixture-admin-key", groupIds: deletedGroup ? [1, 35] : [1] },
  profiles: [{ id: "default", name: "fixture", groupIds: deletedGroup ? [1, 35] : [1] }], activeProfileId: "default" }));
const wait = async fn => { const end = Date.now() + 30000; while (Date.now() < end) { const result = await fn().catch(() => null); if (result) return result; if (child?.exitCode !== null && child?.exitCode !== undefined) throw Error("helper exited\n" + output); await pause(40); } throw Error("pipeline fixture timeout\n" + output + "\n" + JSON.stringify((await api("/api/jobs")).data.jobs.map(({status,prompt,autoTaskError,autoTaskActions})=>({status,prompt,autoTaskError,autoTaskActions}))) + "\n" + await fs.readFile(trace,"utf8").catch(()=>"")); };
async function api(route, body) { const r = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) }); return { status: r.status, data: await r.json() }; }
try {
  if (teamChild) {
    const directory = path.join(temp, parentId); await fs.mkdir(directory);
    const output = path.join(directory, "sub2api-import-oauth.json");
    await fs.writeFile(output, JSON.stringify({ accounts: [{ credentials: { email: "owner@example.test", access_token: "fixture", refresh_token: "fixture", chatgpt_account_id: "team-fixture", plan_type: "team" } }] }));
    await fs.writeFile(path.join(directory, "job-meta.json"), JSON.stringify({ email: "owner@example.test", status: "completed", result_saved: true, plan_type: "team", team_owner_workspace_ids: ["team-fixture"] }));
    await seedWebSession(output);
  }
  child = spawn(process.execPath, [process.env.UPLOAD_PIPELINE_TEST_SERVER || "src/console-server.mjs", "--host", "127.0.0.1", "--port", String(port)], { cwd: root, windowsHide: true,
    env: { ...process.env, NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: temp, ONBOARDING_PROTOCOL_SCRIPT: path.join(root, "test/mock-upload-pipeline-protocol.mjs"),
      PIPELINE_PLAN_TYPE: teamChild ? "team" : "free", PIPELINE_FAIL_ROTATION: failedStage === "rotation" ? "1" : "0", PIPELINE_TRACE: trace, LOCALAPPDATA: temp, TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"),
      TOSUB2_CREDENTIAL_KEY: "ab".repeat(32), SUB2API_MONITOR_ENABLED: "0", TOSUB2_SESSION_NATIVE_HTTP: "1", CHATGPT_BASE: officialUrl, AUTH_BASE: officialUrl },
    stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { output += data; });
  const b = await wait(async () => { const r = await fetch(base + "/api/bootstrap"); return r.ok ? r.json() : null; });
  headers = { "x-console-token": b.token, "content-type": "application/json" };
  let id;
  if (teamChild) {
    if (childPool) assert.equal((await api("/api/child-account-pool", { text: "pipeline@example.test----Fixture-Pass-123!----JBSWY3DPEHPK3PXP" })).data.added, 1);
    const accepted = await api(`/api/jobs/${parentId}/workspaces/invite`, { workspaceId: "team-fixture", mode: childPool ? "pool" : "quick", text: "pipeline@example.test----Fixture-Pass-123!----JBSWY3DPEHPK3PXP" });
    assert.equal(accepted.status, 202);
    id = await wait(async () => (await api("/api/jobs")).data.jobs.find(j => j.email === "pipeline@example.test")?.id);
  } else {
    const started = await api("/api/jobs", { email: "pipeline@example.test", password: "Fixture-Pass-123!", totpSecret: "JBSWY3DPEHPK3PXP" });
    assert.equal(started.status, 201); id = started.data.job.id;
  }
  const job = async () => (await api("/api/jobs")).data.jobs.find(job => job.id === id);
  if (failedStage) {
    await wait(async () => (await job())?.autoTaskStatus === "failed");
    assert.deepEqual((await fs.readFile(trace, "utf8")).trim().split("\n"), failedStage === "rotation" ? ["web", "rotate"] : ["web", "rotate", "logout"]);
    assert.equal(creates, 0); assert.equal(rows.length, 0);
    const logs = (await api(`/api/jobs/${id}/logs?view=protocol`)).data;
    const entry = logs.entries.find(e => e.type === (failedStage === "rotation" ? "replace_2fa" : "logout_all"));
    assert.equal(entry.status, "failed", "failed phase must be marked as failed in the protocol menu");
    console.log(`UPLOAD_PIPELINE_STOP_PASS ${failedStage} failure stops subsequent Web/OAuth/upload and preserves failed-phase log`);
  } else {
  await wait(async () => held !== null);
  assert.deepEqual((await fs.readFile(trace, "utf8")).trim().split("\n"), ["web", "rotate", "logout", "web", "oauth", "upload"], "security rotation must precede OAuth; logout must force a fresh Web login");
  assert.equal(logouts, 1, "rotation pipeline did not use logout/re-authorization path");
  if (process.argv.includes("--baseline")) {
    await wait(async () => creates >= 2); held(); held = null;
    await wait(async () => (await job())?.autoTaskStatus === "completed");
    assert.equal(rows.length, 2);
    console.log("UPLOAD_PIPELINE_BASELINE_REPRODUCED rotate-and-upload outer task raced login-completion pool refresh; two create requests/two rows");
    process.exitCode = 1;
  } else {
    await pause(1800);
    assert.equal(creates, 1, "rotation pipeline started a redundant second upload while the completion upload was pending");
    assert.equal((await job()).autoTaskStatus, "running", "pipeline reported completion before pool synchronization");
    held(); held = null;
    await wait(async () => (await job())?.autoTaskStatus === "completed");
    const final = await job(); assert.equal(final.poolRefreshAction, null); assert.equal(final.poolRefreshError, null);
    if (deletedGroup || teamChild) {
      assert.deepEqual(rows[0].group_ids, [1], 'deleted group reached account creation');
      assert.equal(final.overloadDetection.enabled, true, 'deleted group prevented the later overload action');
      assert.equal(final.overloadAutoCooldown.enabled, true, 'deleted group prevented the later cooldown action');
      console.log('DELETED_GROUP_PIPELINE_PASS upload=true overload_detection=true auto_cooldown=true');
    }
    if (teamChild) {
      assert.equal(final.teamOwnerEmail, "owner@example.test");
      assert.equal(final.teamPoolUploadStatus, "completed");
      if (childPool) {
        const inventory = (await api("/api/child-account-pool")).data;
        assert.equal(inventory.counts.used, 1); assert.equal(inventory.counts.reserved, 0);
        console.log("CHILD_POOL_UPLOAD_PASS preloaded child automatically authorized and uploaded; teamPoolUploadStatus=completed; exactly one remote pool row");
      }
      console.log("TEAM_CHILD_PRESET_PASS invited child executes team rotation/upload/detection/cooldown; owner email retained; one pool row");
    }
    assert.equal(creates, 1); assert.equal(rows.length, 1);
    const logs = (await api(`/api/jobs/${id}/logs?view=protocol`)).data;
    assert.deepEqual(logs.entries.filter(e => e.type !== "background").sort((a,b) => a.at.localeCompare(b.at)).map(e => [e.type,e.status]),
      [["initial_web_login","completed"],["replace_2fa","completed"],["logout_all","completed"],["relogin","completed"]]);
    console.log("UPLOAD_PIPELINE_HTTP_PASS automatic 2FA rotation/logout/re-authorization waited for the in-flight pool synchronization; exactly one upload/create and one row");
  }
  }
} finally {
  if (held) { held(); held = null; }
  if (child?.exitCode === null) { const done = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await done; }
  official.closeAllConnections?.(); pool.closeAllConnections?.(); await Promise.all([new Promise(resolve => official.close(resolve)), new Promise(resolve => pool.close(resolve))]);
  await fs.rm(temp, { recursive: true, force: true });
}

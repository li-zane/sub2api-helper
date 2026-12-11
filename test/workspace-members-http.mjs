import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { seedWebSession } from "./account-web-fixture.mjs";
import { isWorkspaceOwner } from "../shared/workspace-role.mjs";
import { workspaceMemberAutoActions } from "../src/workspace-members.mjs";

const root = path.resolve(import.meta.dirname, "..");
const serve = process.argv.includes("--serve");
const childPoolMode = process.argv.includes("--child-pool");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-team-members-"));
const id = "a9999999-1111-4000-8000-000000000001", workspaceId = "team-fixture";
const directory = path.join(temp, id), outputPath = path.join(directory, "sub2api-import-oauth.json");
await fs.mkdir(directory);
await fs.writeFile(outputPath, JSON.stringify({ accounts: [{ credentials: { email: "owner@example.test", chatgpt_account_id: "personal", access_token: "fixture-oauth", refresh_token: "fixture-refresh", plan_type: "team" } }] }));
await fs.writeFile(path.join(directory, "job-meta.json"), JSON.stringify({ email: "owner@example.test", status: "completed", result_saved: true, plan_type: "team", created_at: new Date().toISOString(), completed_at: new Date().toISOString() }));
await seedWebSession(outputPath);
const originalOAuth = await fs.readFile(outputPath, "utf8");
const owner = { id: "owner", email: "owner@example.test", role: "account-owner" };
const members = [owner, ...Array.from({ length: serve ? 1 : 101 }, (_, i) => ({ id: `user-${i}`, email: `member${i}@example.test`, role: "standard-user" }))];
const invites = [], requests = [];
let seatsFail = false, role = "account-owner";
const capacity = members.length + 3;
const upstream = http.createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString("utf8");
  const url = new URL(req.url, "http://fixture");
  requests.push({ method: req.method, path: url.pathname, accountId: req.headers["chatgpt-account-id"], body });
  res.setHeader("content-type", "application/json");
  const reply = data => res.end(JSON.stringify(data));
  if (url.pathname === "/backend-api/accounts/check/v4-2023-04-27") return reply({ accounts: [
    { id: workspaceId, structure: "workspace", name: "测试团队", plan_type: "team", account_user_role: role },
    { id: "personal", structure: "personal", name: "个人空间", plan_type: "free", account_user_role: "account-owner" },
    { id: "foreign", structure: "workspace", plan_type: "team", account_user_role: "standard-user" },
  ] });
  if (url.pathname === "/backend-api/subscriptions") {
    assert.equal(url.searchParams.get("account_id"), workspaceId);
    assert.equal(req.headers["chatgpt-account-id"], workspaceId);
    if (seatsFail) { res.statusCode = 503; return reply({ error: "fixture unavailable" }); }
    return reply({ seats_entitled: capacity, seats_in_use: members.length, seat_capacity: [{ type: "default", paid: capacity, available: capacity - members.length - invites.length }] });
  }
  const base = `/backend-api/accounts/${workspaceId}`;
  if (url.pathname.startsWith(base)) assert.equal(req.headers["chatgpt-account-id"], workspaceId);
  if (req.method === "GET" && [base + "/users", base + "/invites"].includes(url.pathname)) {
    const items = url.pathname.endsWith("/users") ? members : invites;
    const offset = Number(url.searchParams.get("offset"));
    return reply({ items: items.slice(offset, offset + 100), total: items.length, offset, limit: 100 });
  }
  if (req.method === "POST" && url.pathname === base + "/invites") {
    if (serve) await new Promise(resolve => setTimeout(resolve, 1800));
    const parsed = JSON.parse(body);
    assert.deepEqual(Object.keys(parsed).sort(), ["email_addresses", "resend_emails", "role"]);
    assert.equal(parsed.role, "standard-user");
    const email = parsed.email_addresses[0];
    if (email === "failure@example.test") return reply({ errored_emails: [email] });
    const invite = { id: `invite-${invites.length}`, email_address: email, role: "standard-user" }; invites.push(invite);
    return reply({ account_invites: [invite], errored_emails: [] });
  }
  if (req.method === "DELETE" && url.pathname.startsWith(base + "/users/")) {
    const memberId = url.pathname.split("/").at(-1);
    const index = members.findIndex(m => m.id === memberId); assert.ok(index > 0);
    members.splice(index, 1); res.statusCode = 204; return res.end();
  }
  if (url.pathname === "/backend-api/accounts/mfa_info") return reply({ totp_enabled: true });
  if (url.pathname === "/backend-api/accounts/change_password/eligibility") return reply({ eligible: true });
  res.statusCode = 404; reply({ error: "fixture route missing" });
});
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
Object.assign(process.env, { NODE_ENV: "test", LOCALAPPDATA: temp, ONBOARDING_OUTPUT_ROOT: temp,
  ONBOARDING_PROTOCOL_SCRIPT: path.join(root, "test/mock-import-initialization-protocol.mjs"), IMPORT_INIT_TRACE: path.join(temp, "trace.jsonl"),
  TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32),
  SUB2API_MONITOR_ENABLED: "0", TOSUB2_SESSION_NATIVE_HTTP: "1", CHATGPT_BASE: `http://127.0.0.1:${upstream.address().port}` });
const appModule = process.env.WORKSPACE_MEMBERS_APP || path.join(root, "src/console-app.mjs");
const { createConsoleApp } = await import(pathToFileURL(path.resolve(appModule)));
const app = createConsoleApp({ production: true, port: 0, outputRoot: temp });
try {
  const { urls } = await app.start(), base = urls[0];
  const bootstrap = await (await fetch(base + "/api/bootstrap")).json();
  const headers = { "x-console-token": bootstrap.token, "content-type": "application/json" };
  const api = async (route, body) => {
    const response = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const route = `/api/jobs/${id}/workspaces`;
  const invite = async body => {
    const accepted = await api(`${route}/invite`, body);
    if (accepted.status !== 202) return accepted;
    assert(!JSON.stringify(accepted.data).includes("Fixture-Password!"));
    for (let end = Date.now() + 20000; Date.now() < end;) {
      const task = (await api(`${route}/invite`)).data.task;
      if (!["running", "pending"].includes(task.status)) return { status: 200, data: task };
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error("background invitation timed out");
  };
  const listed = await api(route); assert.equal(listed.status, 200);
  if (serve) {
    console.log(`TEAM_MEMBERS_UI_URL=${base}`);
    await new Promise(resolve => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); process.stdin.once("data", resolve); });
  } else if (childPoolMode) {
    const stock = "/api/child-account-pool";
    const initial = await api(stock);
    if (process.argv.includes("--expect-baseline")) {
      assert.equal(initial.status, 404);
      console.log("CHILD_POOL_BASELINE status=404; child pool unavailable; existing workspace invitations retained");
    } else {
      assert.equal(initial.status, 200);
      assert.equal((await fetch(base + stock)).status, 403);
      assert.equal((await api(stock, { text: "invalid@example.test" })).status, 400);
      const line = email => `${email}----Fixture-Password!----JBSWY3DPEHPK3PXP`;
      const imported = await api(stock, { text: ["pool1@example.test", "pool2@example.test", "pool3@example.test", "pool4@example.test", "pool1@example.test"].map(line).join("\n") });
      assert.equal(imported.data.added, 4);
      assert.equal(imported.data.counts.available, 4);
      assert(!JSON.stringify(imported.data).includes("Fixture-Password!"));
      assert(!JSON.stringify(imported.data).includes("JBSWY3DPEHPK3PXP"));
      assert.equal((await api(stock, { text: line("POOL1@example.test") })).data.added, 0);
      const filled = await invite({ workspaceId, mode: "pool" });
      assert.equal(filled.data.status, "completed", JSON.stringify(filled.data));
      assert.equal(filled.data.total, 3); assert.equal(filled.data.imported, 3); assert.equal(filled.data.shortfall, 0);
      let snapshot = await api(`${route}/members?workspaceId=${workspaceId}`);
      assert.equal(snapshot.data.seats.available, 0);
      assert.equal((await api(stock)).data.counts.used, 3);
      const childJobs = (await api("/api/jobs")).data.jobs.filter(j => j.teamParentJobId === id);
      assert.equal(childJobs.length, 3);
      assert(childJobs.every(j => j.teamWorkspaceId === workspaceId && j.teamPoolUploadStatus));
      const full = await invite({ workspaceId, mode: "pool" });
      assert.equal(full.data.status, "failed");
      assert.equal((await api(stock)).data.counts.available, 1);
      await api(`${route}/remove-member`, { workspaceId, memberId: "user-0" });
      await api(`${route}/remove-member`, { workspaceId, memberId: "user-1" });
      const short = await invite({ workspaceId, mode: "pool" });
      assert.equal(short.data.total, 1); assert.equal(short.data.requested, 2); assert.equal(short.data.shortfall, 1);
      assert.equal(short.data.imported, 1);
      const empty = await invite({ workspaceId, mode: "pool" });
      assert.equal(empty.data.status, "failed");
      // Per-address failure keeps the account out of the local account list.
      await api(stock, { text: line("failure@example.test") });
      const failed = await invite({ workspaceId, mode: "pool" });
      assert.equal(failed.data.status, "partial"); assert.equal(failed.data.imported, 0);
      const failedStock = (await api(stock)).data.entries.find(e => e.email === "failure@example.test");
      assert.equal(failedStock.status, "failed");
      assert.equal((await api(stock + "/edit", { id: failedStock.id, action: "retry" })).data.counts.available, 1);
      assert.equal((await api(stock + "/edit", { id: failedStock.id, action: "delete" })).data.counts.available, 0);
      const usedId = (await api(stock)).data.entries[0].id;
      assert.equal((await api(stock + "/edit", { id: usedId, action: "delete" })).status, 409);
      const deadline = Date.now() + 20_000;
      let completed;
      do {
        completed = (await api("/api/jobs")).data.jobs.filter(j => j.teamParentJobId === id);
        if (completed.every(j => j.status === "completed" && j.autoTaskStatus === "failed")) break;
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (Date.now() < deadline);
      assert.equal(completed.length, 4);
      assert(completed.every(j => j.status === "completed"));
      assert(completed.every(j => JSON.stringify(j.autoTaskActions) === JSON.stringify(["authorize-codex", "upload"])));
      assert(completed.every(j => j.teamPoolUploadStatus === "failed" && /尚未配置 Sub2API/.test(j.teamPoolUploadError)));
      seatsFail = true;
      await api(stock, { text: line("seats@example.test") });
      assert.equal((await invite({ workspaceId, mode: "pool" })).data.status, "failed");
      assert.equal((await api(stock)).data.counts.available, 1);
      seatsFail = false; role = "account-admin";
      assert.equal((await invite({ workspaceId, mode: "pool" })).data.status, "failed");
      assert.equal((await api(stock)).data.counts.available, 1);
      const disk = JSON.parse(await fs.readFile(path.join(temp, "child-account-pool.json"), "utf8"));
      assert(disk.entries.filter(e => e.status === "used").every(e => !e.password && !e.totpSecret));
      console.log("CHILD_POOL_HTTP_PASS authenticated inventory; credential import; auto-fill; automatic child authorization/upload scheduling; full/empty pool; stock shortfall; partial failure; retry/delete; seats/owner checks; credential cleanup");
    }
  } else {
    assert.equal(isWorkspaceOwner({ structure: "personal", role: "account-owner" }), false);
    assert.equal(isWorkspaceOwner({ structure: "workspace", role: "teamowner" }), true);
    assert.deepEqual(workspaceMemberAutoActions(true), ["authorize-codex", "upload"]);
    assert.deepEqual(workspaceMemberAutoActions(false), []);
    assert.equal(listed.data.job.isMotherAccount, true);
    assert.deepEqual(listed.data.job.teamOwnerWorkspaceIds, [workspaceId]);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, "job-meta.json"), "utf8")).team_owner_workspace_ids, [workspaceId]);
    const snapshot = await api(`${route}/members?workspaceId=${workspaceId}`);
    assert.equal(snapshot.data.members.length, 102); assert.equal(snapshot.data.seats.available, 3);
    assert.equal((await api(`${route}/members?workspaceId=foreign`)).status, 403);
    const emailOnly = await invite({ workspaceId, mode: "emails", text: "mailonly@example.test\nmailonly@example.test" });
    assert.equal(emailOnly.data.invited, 1); assert.equal(emailOnly.data.imported, 0);
    assert.equal((await api("/api/jobs")).data.jobs.length, 1);
    assert.equal((await invite({ workspaceId, mode: "quick", text: "incomplete@example.test" })).status, 400);
    const quick = await invite({ workspaceId, mode: "quick", text: "child@example.test----Fixture-Password!----JBSWY3DPEHPK3PXP\nfailure@example.test----Fixture-Password!----JBSWY3DPEHPK3PXP" });
    assert.equal(quick.status, 200, JSON.stringify(quick.data));
    assert.equal(quick.data.invited, 1); assert.equal(quick.data.imported, 1);
    assert.equal(quick.data.results[1].invited, false);
    const jobs = (await api("/api/jobs")).data.jobs;
    assert.equal(jobs.filter(j => j.email === "child@example.test").length, 1);
    assert.equal(jobs.some(j => j.email === "failure@example.test"), false);
    assert.equal(jobs.find(j => j.email === "child@example.test").teamParentJobId, id);
    assert.equal(jobs.find(j => j.email === "child@example.test").teamOwnerEmail, "owner@example.test");
    const childId = jobs.find(j => j.email === "child@example.test").id;
    assert.ok((await api(`/api/jobs/${id}/logs?view=credentials`)).data.entries.some(e => e.type === "workspace_members"));
    let completedChild;
    for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
      const latest = await api("/api/jobs");
      completedChild = latest.data.jobs.find(j => j.email === "child@example.test");
      if (completedChild?.status === "completed" && completedChild.autoTaskStatus === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(completedChild?.status, "completed", "quick-import credentials automatically finish local OAuth authorization");
    const childSpaces = await api(`/api/jobs/${childId}/workspaces`);
    assert.equal(childSpaces.data.workspaces.workspaces.find(w => w.id === workspaceId).ownerEmail, "owner@example.test");
    assert.deepEqual(completedChild.autoTaskActions, ["authorize-codex", "upload"]);
    assert.equal(completedChild.teamPoolUploadStatus, "failed", "pool upload failure is reported, never falsely marked complete");
    assert.match(completedChild.teamPoolUploadError, /尚未配置 Sub2API/);
    const retry = await invite({ workspaceId, mode: "quick", text: "child@example.test----Fixture-Password!----JBSWY3DPEHPK3PXP" });
    assert.equal(retry.data.results[0].status, "already_invited");
    assert.equal((await api("/api/jobs")).data.jobs.length, 2);
    const before = invites.length;
    assert.equal((await invite({ workspaceId, mode: "emails", text: "over1@example.test\nover2@example.test" })).data.status, "failed");
    assert.equal(invites.length, before);
    assert.equal((await api(`${route}/remove-member`, { workspaceId, memberId: "owner" })).status, 409);
    assert.equal((await api(`${route}/remove-member`, { workspaceId, memberId: "user-0" })).data.removed, true);
    assert.equal(members.some(m => m.id === "user-0"), false);
    seatsFail = true;
    const degraded = await api(`${route}/members?workspaceId=${workspaceId}`);
    assert.equal(degraded.status, 200); assert.equal(degraded.data.seats.available, null); assert.ok(degraded.data.seatsError);
    assert.equal((await invite({ workspaceId, mode: "emails", text: "unknown@example.test" })).data.status, "failed");
    role = "standard-user";
    assert.equal((await api(`${route}/members?workspaceId=${workspaceId}`)).status, 403);
    assert.equal((await api(route)).data.job.isMotherAccount, false);
    assert.equal(await fs.readFile(outputPath, "utf8"), originalOAuth);
    assert.equal(JSON.parse(await fs.readFile(path.join(directory, "web-session.json"), "utf8")).web.workspaceId, "personal");
    assert.ok(requests.filter(r => r.path.includes(`/${workspaceId}/`) || r.path.endsWith("/subscriptions")).every(r => r.accountId === workspaceId));
    console.log("WORKSPACE_MEMBERS_HTTP_PASS owner roles; 102-member pagination; explicit workspace; seats; email-only; quick-import; partial failure; dedupe; capacity; removal; degraded seats; OAuth preserved");
  }
} finally { await app.stop(); await new Promise(resolve => upstream.close(resolve)); await fs.rm(temp, { recursive: true, force: true }); }

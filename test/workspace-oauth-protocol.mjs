import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { seedWebSession } from "./account-web-fixture.mjs";

const root = path.resolve(import.meta.dirname, "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-workspace-protocol-"));
const output = path.join(temp, "candidate.json"), webFile = path.join(temp, "web-session.json");
const email = "workspace-protocol@example.test", teamId = "team-selected", personalId = "personal-free";
const jwt = (id, plan) => `header.${Buffer.from(JSON.stringify({ email, sid: "oauth-session-not-workspace",
  exp: Math.floor(Date.now() / 1000) + 3600,
  "https://api.openai.com/auth": { chatgpt_account_id: id, chatgpt_plan_type: plan },
})).toString("base64url")}.signature`;
let base, callback, scenario = "success", calls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, base); calls.push(req.method + " " + url.pathname);
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const send = data => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(data)); };
  if (url.pathname === "/api/auth/session") return send({ accessToken: jwt(personalId, "free"), user: { email } });
  if (url.pathname === "/backend-api/accounts/check/v4-2023-04-27") return send({ default_account_id: personalId,
    accounts: scenario === "team-gone" ? [{ id: personalId, structure: "personal", plan_type: "free", can_access_with_session: true }]
      : [{ id: personalId, structure: "personal", plan_type: "free", can_access_with_session: true },
        { id: teamId, structure: "workspace", plan_type: "team", can_access_with_session: scenario !== "unavailable" }] });
  if (url.pathname === "/oauth/authorize") {
    const expected = scenario === "team-gone" ? personalId : teamId;
    assert.equal(url.searchParams.get("current_workspace_id"), expected);
    assert.equal(url.searchParams.get("allowed_workspace_id"), expected);
    callback = url.searchParams.get("redirect_uri") + "?code=fixture&state=" + url.searchParams.get("state");
    res.writeHead(302, { location: base + "/workspace" }); return res.end();
  }
  if (url.pathname === "/workspace") return res.end("<h1>Select your workspace</h1>");
  if (url.pathname === "/api/accounts/workspace/select") {
    assert.equal(JSON.parse(Buffer.concat(chunks)).workspace_id, scenario === "team-gone" ? personalId : teamId);
    return send({ continue_url: callback });
  }
  if (url.pathname === "/oauth/token") {
    const token = scenario === "mismatch" || scenario === "team-gone" ? jwt(personalId, "free") : jwt(teamId, "team");
    return send({ access_token: token, id_token: token, refresh_token: "new-workspace-refresh", expires_in: 3600 });
  }
  res.statusCode = 404; send({ error: "unexpected path" });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
base = `http://127.0.0.1:${server.address().port}`;
try {
  await fs.writeFile(output, JSON.stringify({ accounts: [{ credentials: { email, chatgpt_account_id: personalId } }] }));
  await seedWebSession(output, { filePath: webFile, accessToken: jwt(personalId, "free") });
  const run = (extraEnv = {}) => promisify(execFile)(process.execPath, ["src/protocol-login.mjs", "--email", email,
    "--chatgpt-base", base, "--auth-base", base, "--output-mode", "sub2api", "--sub2api-out", output,
    "--checkpoint", path.join(temp, "checkpoint.json")], {
    cwd: root, timeout: 20000, windowsHide: true, env: { ...process.env, NODE_ENV: "test",
      CHATGPT_PROXY_URL: "", TOSUB2_CODEX_AUTH_MODE: "local", TOSUB2_WEB_SESSION_PATH: webFile,
      TOSUB2_EXPECTED_WORKSPACE_ID: teamId, TOSUB2_EXPECTED_WORKSPACE_PLAN_TYPE: "team", ...extraEnv },
  });
  await run();
  const saved = JSON.parse(await fs.readFile(output, "utf8")).accounts[0];
  assert.equal(saved.credentials.chatgpt_account_id, teamId, "auth-session sid must not replace the verified workspace ID");
  assert.equal(saved.credentials.plan_type, "team");
  assert.equal(saved.extra.workspace_id, teamId);
  assert.equal(calls.filter(c => c === "POST /api/accounts/workspace/select").length, 1);
  assert(!calls.some(c => /password|email-otp|signin/.test(c)), "valid personal Web session can authorize selected Team");
  const original = await fs.readFile(output, "utf8");
  for (scenario of ["mismatch", "unavailable"]) {
    calls = [];
    await assert.rejects(run(), error => {
      assert.match(error.stdout + error.stderr, scenario === "mismatch" ? /WORKSPACE_OAUTH_MISMATCH/ : /WEB_PLAN_UNAVAILABLE/);
      return true;
    });
    assert.equal(await fs.readFile(output, "utf8"), original);
    if (scenario === "unavailable") assert(!calls.some(c => c.includes("/oauth/")));
  }
  // A team-child whose invited team space disappeared authorizes its personal
  // space instead of retrying the dead workspace on every attempt.
  scenario = "team-gone"; calls = [];
  const personalRun = await run({ TOSUB2_INVITED_WORKSPACE_ID: teamId });
  assert.match(personalRun.stdout, /\[workspace\] 团队空间/);
  const personal = JSON.parse(await fs.readFile(output, "utf8")).accounts[0];
  assert.equal(personal.credentials.chatgpt_account_id, personalId, "a dead team space must fall back to the personal workspace");
  assert.equal(personal.credentials.plan_type, "free");
  assert.equal(personal.extra.workspace_id, personalId);
  assert(calls.some(c => c.includes("/oauth/")), "the fallback must still finish the OAuth exchange");
  console.log("WORKSPACE_PROTOCOL_PASS personal Web session authorizes exact live Team; missing HTML list selected once; signed target normalized; mismatch and unavailable target preserve output; a disappeared team space falls back to the personal workspace");
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}

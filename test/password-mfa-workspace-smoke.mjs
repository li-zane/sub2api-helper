import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readCredentialHistory } from "../src/account-history.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-password-mfa-"));
const port = await findAvailablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const outputPath = path.join(tempRoot, "sub2api-import-oauth.json");
const checkpointPath = path.join(tempRoot, "login-checkpoint.json");
const emailOutputPath = path.join(tempRoot, "email-sub2api-import-oauth.json");
const emailCheckpointPath = path.join(tempRoot, "email-login-checkpoint.json");
const skipOutputPath = path.join(tempRoot, "skip-sub2api-import-oauth.json");
const skipCheckpointPath = path.join(tempRoot, "skip-login-checkpoint.json");
const directOutputPath = path.join(tempRoot, "direct-sub2api-import-oauth.json");
const directCheckpointPath = path.join(tempRoot, "direct-login-checkpoint.json");
const totpResultPath = path.join(tempRoot, "totp-setup-result.json");
const replaceTotpResultPath = path.join(tempRoot, "totp-replace-result.json");
const replaceFailureResultPath = path.join(tempRoot, "totp-replace-failure-result.json");
const mockServer = spawn(process.execPath, [
  path.join(projectRoot, "test", "mock-password-mfa-server.mjs"),
  String(port),
], {
  cwd: projectRoot,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

let serverLogs = "";
mockServer.stdout.setEncoding("utf8");
mockServer.stderr.setEncoding("utf8");
mockServer.stdout.on("data", (chunk) => { serverLogs = `${serverLogs}${chunk}`.slice(-20_000); });
mockServer.stderr.on("data", (chunk) => { serverLogs = `${serverLogs}${chunk}`.slice(-20_000); });
const serverExit = new Promise((resolve) => mockServer.once("exit", resolve));

try {
  await waitForServer();
  const login = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "mfa-test@example.com",
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--output-mode", "sub2api",
    "--sub2api-out", outputPath,
    "--checkpoint", checkpointPath,
    "--verbose",
  ], {
    TOSUB2_WEB_LOGIN_PROXY: JSON.stringify({ kind: "proxy", name: "Original login node", proxyId: "12" }),
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  });

  assert.equal(login.code, 0, processFailure(login));
  assert.match(login.output, /\[ok\] Password accepted/);
  assert.match(login.output, /\[ok\] 2FA verification accepted/);
  assert.match(login.output, /\[web\] Select ChatGPT login workspace/);
  assert.match(login.output, /Saved sub2api import/);

  const state = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(state.chatgptWorkspaceSelected, true);
  assert.equal(state.workspaceSelectionCount, 2);
  assert.equal(state.passwordVerifySentinelCount, 0, "test tokens should not call the legacy requirements endpoint");

  const exported = JSON.parse(await fs.readFile(outputPath, "utf8"));
  assert.equal(exported.type, "sub2api-data");
  assert.equal(exported.accounts?.[0]?.credentials?.email, "mfa-test@example.com");

  const loginProxy = JSON.parse(await fs.readFile(path.join(tempRoot, "mfa-test@example.com-web-session.json"), "utf8")).web.helperLoginProxy;
  assert.equal(loginProxy.name, "Original login node", "successful protocol login records its Helper proxy");
  assert.equal(loginProxy.proxyId, "12");
  assert(Number.isFinite(Date.parse(loginProxy.recordedAt)));
  const oauthBeforeWeb = await fs.readFile(outputPath, "utf8");
  const webOnly = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"), "--email", "mfa-test@example.com",
    "--chatgpt-base", baseUrl, "--auth-base", baseUrl, "--output-mode", "web", "--sub2api-out", outputPath,
    "--checkpoint", path.join(tempRoot, "web-login-checkpoint.json"),
  ], { TOSUB2_WEB_LOGIN_PROXY: JSON.stringify({ kind: "proxy", name: "Different current node" }), CHATGPT_LOGIN_PASSWORD: "local-test-password", CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP" });
  assert.equal(webOnly.code, 0, processFailure(webOnly));
  assert.match(webOnly.output, /Saved web session:/);
  assert.match(webOnly.output, /Reused saved Web session/);
  assert.doesNotMatch(webOnly.output, /Password accepted|2FA verification accepted/);
  assert.doesNotMatch(webOnly.output, /Start Codex OAuth|Saved sub2api import|Saved session data/);
  assert.equal(await fs.readFile(outputPath, "utf8"), oauthBeforeWeb);
  const webState = JSON.parse(await fs.readFile(path.join(tempRoot, "mfa-test@example.com-web-session.json"), "utf8"));
  assert.match(webState.accessToken, /^web\./);
  assert.deepEqual(webState.web.helperLoginProxy, loginProxy, "Web reuse must not replace original login proxy with the current route");
  const stateAfterWeb = await fetch(`${baseUrl}/__test/state`).then(response => response.json());
  assert.equal(stateAfterWeb.oauthAuthorizationCount, state.oauthAuthorizationCount, "Web login never visits the Codex authorization endpoint");
  assert.equal(stateAfterWeb.workspaceSelectionCount, state.workspaceSelectionCount);

  const reusedCodex = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"), "--email", "mfa-test@example.com",
    "--chatgpt-base", baseUrl, "--auth-base", baseUrl, "--output-mode", "sub2api", "--sub2api-out", outputPath,
    "--checkpoint", checkpointPath,
  ], { CHATGPT_LOGIN_PASSWORD: "local-test-password", CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP" });
  assert.equal(reusedCodex.code, 0, processFailure(reusedCodex));
  assert.match(reusedCodex.output, /Reused saved Web session/);
  assert.match(reusedCodex.output, /Start Codex OAuth flow/);
  assert.doesNotMatch(reusedCodex.output, /Password accepted|2FA verification accepted/);

  const emailLogin = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "email-mfa@example.com",
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--output-mode", "sub2api",
    "--sub2api-out", emailOutputPath,
    "--checkpoint", emailCheckpointPath,
    "--verbose",
  ], {
    CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  }, [{ pattern: /Email OTP \(r=resend/, value: "123456" }]);

  assert.equal(emailLogin.code, 0, processFailure(emailLogin));
  assert.match(emailLogin.output, /Email OTP page reached/);
  assert.match(emailLogin.output, /\[ok\] 2FA verification accepted/);
  assert.match(emailLogin.output, /\[web\] Select ChatGPT login workspace/);

  const stateAfterEmailLogin = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(stateAfterEmailLogin.chatgptWorkspaceSelected, true);
  assert.equal(stateAfterEmailLogin.workspaceSelectionCount, 5);

  const emailExport = JSON.parse(await fs.readFile(emailOutputPath, "utf8"));
  assert.equal(emailExport.accounts?.[0]?.credentials?.email, "email-mfa@example.com");

  const skipWorkspaceLogin = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "skip-workspace@example.com",
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--output-mode", "sub2api",
    "--sub2api-out", skipOutputPath,
    "--checkpoint", skipCheckpointPath,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  });

  assert.equal(skipWorkspaceLogin.code, 0, processFailure(skipWorkspaceLogin));
  assert.match(skipWorkspaceLogin.output, /\[web\] Workspace page did not include a selectable workspace; skipping selection\./);
  assert.match(skipWorkspaceLogin.output, /\[ok\] ChatGPT web session cookie received/);

  const stateAfterSkipWorkspace = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(stateAfterSkipWorkspace.chatgptLoginComplete, true);
  assert.equal(stateAfterSkipWorkspace.chatgptWorkspaceSelected, false);
  assert.equal(stateAfterSkipWorkspace.workspaceSelectionCount, 6);

  const skipExport = JSON.parse(await fs.readFile(skipOutputPath, "utf8"));
  assert.equal(skipExport.accounts?.[0]?.credentials?.email, "skip-workspace@example.com");

  const directCodexCallback = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "direct-codex-callback@example.com",
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--output-mode", "sub2api",
    "--sub2api-out", directOutputPath,
    "--checkpoint", directCheckpointPath,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP",
  });

  assert.equal(directCodexCallback.code, 0, processFailure(directCodexCallback));
  assert.match(directCodexCallback.output, /phone binding and workspace selection were not requested/);
  assert.doesNotMatch(directCodexCallback.output, /\[5\/5\] Select workspace/);

  const stateAfterDirectCallback = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(stateAfterDirectCallback.chatgptWorkspaceSelected, true);
  assert.equal(stateAfterDirectCallback.workspaceSelectionCount, 7);

  const directExport = JSON.parse(await fs.readFile(directOutputPath, "utf8"));
  assert.equal(directExport.accounts?.[0]?.credentials?.email, "direct-codex-callback@example.com");

  const setupTotp = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "setup-totp@example.com",
    "--setup-totp",
    "--totp-result", totpResultPath,
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
  });
  assert.equal(setupTotp.code, 0, processFailure(setupTotp));
  assert.match(setupTotp.output, /\[2fa-setup-ready\]/);
  assert.match(setupTotp.output, /Generated a current 6-digit activation code/);
  assert.doesNotMatch(setupTotp.output, /2FA setup OTP \(6 digits/);
  assert.match(setupTotp.output, /\[ok\] 2FA setup activated/);
  assert.match(setupTotp.output, /follow-up status check failed/);
  assert.doesNotMatch(setupTotp.output, /NB2W45DFOIZAQWER/);
  const setupResult = JSON.parse(await fs.readFile(totpResultPath, "utf8"));
  assert.equal(setupResult.secret, "NB2W45DFOIZAQWER");
  assert.equal(setupResult.activation_mode, "automatic");
  assert.equal(setupResult.activation_succeeded, true);

  const replaceTotp = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "replace-totp@example.com",
    "--replace-totp",
    "--totp-result", replaceTotpResultPath,
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "GEZDGNBVGY3TQOJQ",
  });
  assert.equal(replaceTotp.code, 0, processFailure(replaceTotp));
  assert.match(replaceTotp.output, /\[ok\] 2FA replacement activated/);
  const replaceState = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(replaceState.replacementTotpEnabled, true);
  assert.deepEqual(
    replaceState.replacementRequestLog.map((entry) => entry.operation),
    ["mfa_info", "disable", "mfa_info", "enroll", "activate", "mfa_info"],
  );
  assert.equal(replaceState.replacementRequestLog[1].factor_id, "replace-old-factor");
  assert.equal(replaceState.replacementRequestLog[3].factor_type, "totp");
  assert.equal(replaceState.replacementRequestLog[4].session_id, "replace-enroll-session");
  const replaceResult = JSON.parse(await fs.readFile(replaceTotpResultPath, "utf8"));
  assert.equal(replaceResult.operation, "replace_totp");
  assert.equal(replaceResult.previous_factor_id, "replace-old-factor");
  assert.equal(replaceResult.remote_disabled, false);
  assert.equal(replaceResult.activation_succeeded, true);
  assert.equal(replaceResult.confirmation_succeeded, true);
  assert.equal(replaceResult.secret, "MZXW6YTBON2GK3TB");
  assert.equal(replaceState.replacementRequestLog.at(-1).operation, "mfa_info");

  const replaceFailure = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "replace-totp-enroll-failure@example.com",
    "--replace-totp",
    "--totp-result", replaceFailureResultPath,
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "GEZDGNBVGY3TQOJQ",
  });
  assert.equal(replaceFailure.code, 1, processFailure(replaceFailure));
  assert.match(replaceFailure.output, /simulated replacement enrollment failure/);
  const replaceFailureState = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(replaceFailureState.replacementTotpEnabled, false);
  assert.deepEqual(
    replaceFailureState.replacementRequestLog.map((entry) => entry.operation),
    ["mfa_info", "disable", "mfa_info", "enroll"],
  );
  const replaceFailureResult = JSON.parse(await fs.readFile(replaceFailureResultPath, "utf8"));
  assert.equal(replaceFailureResult.operation, "replace_totp");
  assert.equal(replaceFailureResult.remote_disabled, true);
  assert.equal(replaceFailureResult.stage, "enroll_failed");

  const replaceRetry = await runNode([
    path.join(projectRoot, "src", "protocol-login.mjs"),
    "--email", "replace-totp-enroll-failure@example.com",
    "--replace-totp",
    "--totp-result", replaceFailureResultPath,
    "--chatgpt-base", baseUrl,
    "--auth-base", baseUrl,
    "--verbose",
  ], {
    CHATGPT_LOGIN_PASSWORD: "local-test-password",
    CHATGPT_TOTP_SECRET: "GEZDGNBVGY3TQOJQ",
  });
  assert.equal(replaceRetry.code, 0, processFailure(replaceRetry));
  assert.match(replaceRetry.output, /Resuming replacement after the previous factor was disabled/);
  const replaceRetryState = await fetch(`${baseUrl}/__test/state`).then((response) => response.json());
  assert.equal(replaceRetryState.replacementTotpEnabled, true);
  assert.deepEqual(
    replaceRetryState.replacementRequestLog.map((entry) => entry.operation),
    ["mfa_info", "disable", "mfa_info", "enroll", "mfa_info", "enroll", "activate", "mfa_info"],
  );
  const replaceRetryResult = JSON.parse(await fs.readFile(replaceFailureResultPath, "utf8"));
  assert.equal(replaceRetryResult.activation_succeeded, true);
  assert.equal(replaceRetryResult.confirmation_succeeded, true);
  const savedWebPath = path.join(tempRoot, "mfa-test@example.com-web-session.json");
  const savedWeb = JSON.parse(await fs.readFile(savedWebPath, "utf8"));
  for (const scenario of [
    { mode: "sub2api", status: 401, recover: true },
    { mode: "web", status: 401, recover: true },
    { mode: "sub2api", status: 401, recover: true, resume: true },
    { mode: "sub2api", status: 401, recover: false },
    { mode: "web", status: 401, recover: false },
    { mode: "sub2api", status: 403, recover: false },
    { mode: "sub2api", status: 503, recover: false },
    { mode: "web", status: 402, recover: true, workspaceError: true },
    { mode: "web", status: 402, recover: false, workspaceError: true },
    { mode: "web", status: 402, recover: false },
    { mode: "web", status: 200, recover: true, workspaceMismatch: true },
    { mode: "web", status: 200, recover: false, workspaceMismatch: true },
  ]) {
    // The public session endpoint succeeds while the authenticated endpoint
    // rejects its revoked token, matching the observed production failure.
    await fs.writeFile(savedWebPath, JSON.stringify(savedWeb));
    const fixtureResponse = await fetch(`${baseUrl}/__test/web-token-status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: scenario.status, recoverOnLogin: scenario.recover, workspaceError: scenario.workspaceError, workspaceMismatch: scenario.workspaceMismatch, email: "mfa-test@example.com" }) });
    assert.equal(fixtureResponse.status, 200);
    const before = await fetch(`${baseUrl}/__test/state`).then(r => r.json());
    const beforeOAuth = await fs.readFile(outputPath, "utf8");
    const revokedCheckpoint = path.join(tempRoot, "revoked-checkpoint.json");
    if (scenario.resume) await fs.writeFile(revokedCheckpoint, JSON.stringify({ version: 1, email: savedWeb.email, stage: "email_verified", cookies: savedWeb.cookies, web: savedWeb.web }));
    const result = await runNode([
      path.join(projectRoot, "src", "protocol-login.mjs"), "--email", "mfa-test@example.com",
      "--chatgpt-base", baseUrl, "--auth-base", baseUrl, "--output-mode", scenario.mode,
      "--sub2api-out", outputPath, "--checkpoint", revokedCheckpoint,
      ...(scenario.resume ? ["--resume-checkpoint", revokedCheckpoint] : []),
    ], { CHATGPT_LOGIN_PASSWORD: "local-test-password", CHATGPT_TOTP_SECRET: "JBSWY3DPEHPK3PXP" });
    const after = await fetch(`${baseUrl}/__test/state`).then(r => r.json());
    if (scenario.status === 401 || scenario.workspaceError || scenario.workspaceMismatch) {
      assert.equal(after.webSignInCount - before.webSignInCount, 1, "revoked Web credentials must perform exactly one real sign-in per rejected session");
      assert.match(result.output, /Password accepted/);
      assert.equal(result.code, scenario.recover ? 0 : 1, result.output);
      if (!scenario.recover) assert.match(result.output, /WEB_LOGIN_(?:TOKEN_REVOKED|WORKSPACE_UNAVAILABLE|WORKSPACE_MISMATCH)/);
    } else {
      assert.notEqual(result.code, 0);
      assert.equal(after.webSignInCount, before.webSignInCount, "403/5xx must not trigger account sign-in");
    }
    const afterWeb = JSON.parse(await fs.readFile(savedWebPath, "utf8"));
    if (scenario.workspaceMismatch && scenario.recover) {
      assert.equal(afterWeb.web.workspaceId,"workspace-personal");
      const claims=JSON.parse(Buffer.from(afterWeb.accessToken.split('.')[1],"base64url"));
      assert.equal(claims["https://api.openai.com/auth"].chatgpt_account_id,"workspace-personal","Web token must actually bind to the fallback space");
    }
    assert.deepEqual(afterWeb.identity, savedWeb.identity, "reauthentication preserves the persistent browser identity");
    if (scenario.mode === "web" || !scenario.recover) assert.equal(await fs.readFile(outputPath, "utf8"), beforeOAuth, "failed and Web-only recovery preserve existing OAuth output");
    if (scenario.mode === "web") assert.equal(after.oauthAuthorizationCount, before.oauthAuthorizationCount);
  }
  const history = await readCredentialHistory(tempRoot);
  assert(history.some(e => e.email === "replace-totp@example.com" && e.stage === "activation_pending"
    && e.before.totpSecret === "GEZDGNBVGY3TQOJQ" && e.after.secret === "MZXW6YTBON2GK3TB"));
  for (const [email, code] of [["replace-totp-business-rejected@example.com", "TOTP_REPLACE_DISABLE_REJECTED"], ["replace-totp-unconfirmed@example.com", "TOTP_REPLACE_DISABLE_UNCONFIRMED"]]) {
    const file = path.join(tempRoot, email + ".json");
    const result = await runNode([path.join(projectRoot, "src/protocol-login.mjs"), "--email", email, "--replace-totp", "--totp-result", file,
      "--chatgpt-base", baseUrl, "--auth-base", baseUrl], { CHATGPT_LOGIN_PASSWORD: "local-test-password", CHATGPT_TOTP_SECRET: "GEZDGNBVGY3TQOJQ" });
    assert.equal(result.code, 1); assert.match(result.output, new RegExp(code));
    const record = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(record.remote_disabled, false); assert.equal(Boolean(record.secret), false);
    const state = await fetch(`${baseUrl}/__test/state`).then(r => r.json());
    assert(!state.replacementRequestLog.some(e => e.operation === "enroll"), "enrollment followed an unconfirmed disable");
  }
  for (const email of ["replace-totp-200-no-success@example.com", "replace-totp-resume-disabling@example.com", "replace-totp-unknown-after-disable@example.com"]) {
    const file = path.join(tempRoot, email + ".json");
    if (email.includes("resume-disabling")) await fs.writeFile(file, JSON.stringify({ version: 1, operation: "replace_totp", stage: "disabling", remote_disabled: false, activation_succeeded: false, email }));
    const result = await runNode([path.join(projectRoot, "src/protocol-login.mjs"), "--email", email, "--replace-totp", "--totp-result", file,
      "--chatgpt-base", baseUrl, "--auth-base", baseUrl], { CHATGPT_LOGIN_PASSWORD: "local-test-password", CHATGPT_TOTP_SECRET: "GEZDGNBVGY3TQOJQ" });
    const state = await fetch(`${baseUrl}/__test/state`).then(r => r.json());
    const record = JSON.parse(await fs.readFile(file, "utf8"));
    if (email.includes("unknown-after")) {
      assert.equal(result.code, 1); assert.match(result.output, /TOTP_REPLACE_DISABLE_UNCONFIRMED/);
      assert.equal(record.remote_disabled, false); assert(!state.replacementRequestLog.some(e => e.operation === "enroll"));
    } else {
      assert.equal(result.code, 0, processFailure(result)); assert.equal(record.activation_succeeded, true);
      assert.equal(state.replacementRequestLog.filter(e => e.operation === "disable").length, email.includes("resume") ? 0 : 1);
      assert(state.replacementRequestLog.some(e => e.operation === "enroll"));
    }
  }
  console.log("TOTP_DISABLE_HTTP_PASS 200-empty response followed by confirmed disabled state continues enrollment; interrupted disabling marker resumes without second disable; unknown confirmation never enrolls");
  for (const email of ['replace-totp-delayed-status@example.com', 'replace-totp-lost-disable-response@example.com']) {
    const file = path.join(tempRoot, email + '.json');
    const result = await runNode([path.join(projectRoot, 'src/protocol-login.mjs'), '--email', email, '--replace-totp', '--totp-result', file,
      '--chatgpt-base', baseUrl, '--auth-base', baseUrl], { CHATGPT_LOGIN_PASSWORD: 'local-test-password', CHATGPT_TOTP_SECRET: 'GEZDGNBVGY3TQOJQ' });
    assert.equal(result.code, 0, processFailure(result));
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(record.activation_succeeded, true);
    const state = await fetch(`${baseUrl}/__test/state`).then(r => r.json());
    assert.equal(state.replacementRequestLog.filter(e => e.operation === 'disable').length, 1, 'disable must not be retried');
    assert.deepEqual(state.replacementRequestLog.map(e => e.operation), ['mfa_info', 'disable', 'mfa_info', 'mfa_info', 'mfa_info', 'enroll', 'activate', 'mfa_info']);
    assert.match(result.output, /Waiting for MFA disable confirmation/);
    assert.doesNotMatch(result.output, /MZXW6YTBON2GK3TB/);
  }
  console.log('TOTP_DISABLE_RECHECK_HTTP_PASS stale enabled state and transient read failure recover; lost disable response reconciles; exactly one disable per rotation; enrollment follows disabled proof; secrets absent from logs');
  console.log("TOTP_HISTORY_PROTOCOL_PASS durable old/new candidate; business-200 rejection; enabled-factor confirmation rejection; no false disabled/activation claims");
  console.log("REVOKED_WEB_LOGIN_PASS cached-200/workspace-401 -> real sign-in; Web-only; checkpoint; bounded retry; 403/503 stop; identity/OAuth preserved");
  console.log("WORKSPACE_TOKEN_LOGIN_PASS explicit-402 and mismatched-token -> real sign-in; personal fallback; actual token verified; bounded failure; generic-402 no reauth");
  console.log("password/email OTP + 2FA workspace smoke tests passed");
} catch (error) {
  error.message = `${error.message}\nMock server output:\n${serverLogs}`;
  throw error;
} finally {
  if (isRunning(mockServer)) mockServer.kill("SIGKILL");
  await Promise.race([serverExit, delay(2_000)]);
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function runNode(args, extraEnv, inputSteps = []) {
  const child = spawn(process.execPath, args, {
    cwd: projectRoot,
    env: {
      ...process.env,
      NODE_ENV: "test",
      TOSUB2_WEB_SESSION_PATH: path.join(tempRoot, `${args[args.indexOf("--email") + 1] || "fixture"}-web-session.json`),
      TOSUB2_TEST_SENTINEL_TOKEN: "mock-password-verify-challenge",
      TOSUB2_TEST_SENTINEL_SO_TOKEN: "mock-so-token",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  let stepIndex = 0;
  let interactionTail = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout = `${stdout}${chunk}`.slice(-40_000);
    interactionTail = `${interactionTail}${chunk}`.slice(-4_000);
    const step = inputSteps[stepIndex];
    if (step?.pattern.test(interactionTail)) {
      child.stdin.write(`${step.value}\n`);
      stepIndex += 1;
      interactionTail = "";
    }
  });
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-40_000); });
  if (inputSteps.length === 0) child.stdin.end();
  const result = await Promise.race([
    new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => resolve({ code: code ?? 1, signal }));
    }),
    delay(20_000).then(() => null),
  ]);
  if (!result) {
    child.kill("SIGKILL");
    throw new Error("password + 2FA protocol test timed out");
  }
  return { ...result, output: `${stdout}\n${stderr}` };
}

async function waitForServer() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (mockServer.exitCode !== null) throw new Error(`mock server exited with code ${mockServer.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.ok) return;
    } catch {}
    await delay(100);
  }
  throw new Error(`mock server did not start at ${baseUrl}`);
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function processFailure(result) {
  return `password + 2FA login failed with code ${result.code} and signal ${result.signal || "none"}:\n${result.output}`;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRunning(processHandle) {
  return processHandle.exitCode === null && processHandle.signalCode === null;
}

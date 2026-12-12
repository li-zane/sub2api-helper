#!/usr/bin/env node
import { confirmTotpDisable, confirmedTotpState } from "./totp-disable-confirmation.mjs";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  browserIdentityForTlsProfile,
  shouldUseTlsTransport,
  TlsFingerprintTransport,
} from "./tls-transport.mjs";
import { normalizeCodexAuthMode, generateSub2ApiOAuth, exchangeSub2ApiOAuth, refreshSub2ApiOAuth, sub2ApiOAuthIdentity } from "./sub2api-oauth.mjs";
import { runCliOAuth } from "./codex-cli-oauth.mjs";
import { getAccountBrowserIdentity } from "./account-browser-identity.mjs";
import { recordCredentialHistory, writePrivateJsonAtomic } from "./account-history.mjs";
import { recordWorkspaceHistory, recordAcceptedPhone } from "./credential-events.mjs";
import { readAccountWebSession, saveProtocolWebSession, normalizeHelperLoginProxy } from "./account-web-session.mjs";
import { uniqueWorkspaceAccounts, isUsableWorkspaceAccount, isTeamWorkspaceAccount, webTokenWorkspaceId, workspaceProviderCode, isDeactivatedWorkspaceError } from "./workspace-accounts.mjs";
import { workspaceSessionFromHtml } from "./auth-workspace-page.mjs";
import { assertWorkspaceOAuthIdentity } from "./workspace-oauth-identity.mjs";

const DEFAULT_CHATGPT_BASE = "https://chatgpt.com";
const DEFAULT_AUTH_BASE = "https://auth.openai.com";
const DEFAULT_CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const DEFAULT_CODEX_REDIRECT_URI = "http://127.0.0.1:1455/auth/callback";
const DEFAULT_CODEX_ORIGINATOR = "codex_cli_rs";
const CODEX_OAUTH_SCOPE = "openid profile email offline_access api.connectors.read api.connectors.invoke";
const DEFAULT_OUT = "tmp/chatgpt-protocol-session.json";
const DEFAULT_SUB2API_OUT = "tmp/sub2api-import-oauth.json";
const DEFAULT_TOTP_RESULT = "tmp/chatgpt-totp-setup.json";
const DEFAULT_PASSWORD_ADD_RESULT = "tmp/chatgpt-password-add-result.json";
const DEFAULT_TIMEOUT_MS = 30_000;
const PROFILE_MIN_AGE = 20;
const PROFILE_MAX_AGE = 50;
const PROFILE_FIRST_NAMES = [
  "Alex", "Avery", "Blake", "Cameron", "Casey", "Drew", "Emerson", "Hayden",
  "Jamie", "Jordan", "Logan", "Morgan", "Parker", "Quinn", "Reese", "Taylor",
];
const PROFILE_LAST_NAMES = [
  "Adams", "Baker", "Brooks", "Carter", "Clark", "Collins", "Cooper", "Evans",
  "Foster", "Gray", "Hall", "Hayes", "Morgan", "Perry", "Reed", "Walker",
];
const HAR_ADD_PHONE_COOKIE_NAMES = new Set([
  "oai-login-csrf_dev_3772291445",
  "oai-did",
  "rg_context",
  "iss_context",
  "oaicom-stable-id",
  "_cfuvid",
  "cf_clearance",
  "__cf_bm",
  "auth_provider",
  "login_session",
  "hydra_redirect",
  "oai-client-auth-session",
  "oai-client-auth-info",
  "usc_o1a21GmV3HrblEv81QfM5Rd2",
  "unified_session_manifest",
  "auth-session-minimized",
  "auth-session-minimized-client-checksum",
  "__cflb",
  "oai-sc",
  "_dd_s",
]);
function userAgentForTransport(transport) {
  return browserIdentityForTransport(transport).userAgent;
}

function browserIdentityForTransport(transport) {
  if (transport?.accountBrowserIdentity) return transport.accountBrowserIdentity.browser;
  return browserIdentityForTlsProfile(transport?.identityProfile || transport?.profile || "chrome146");
}

function browserHeadersForTransport(transport) {
  const identity = browserIdentityForTransport(transport);
  const headers = {
    "user-agent": identity.userAgent,
    "accept-language": identity.acceptLanguage,
  };
  if (!transport?.enabled) {
    headers["sec-ch-ua"] = identity.secChUa;
    headers["sec-ch-ua-mobile"] = identity.secChUaMobile;
    headers["sec-ch-ua-platform"] = identity.secChUaPlatform;
  }
  return headers;
}

function browserRequestContext(url, { referer, navigation = false } = {}) {
  const target = new URL(url);
  let source;
  try { source = referer ? new URL(referer) : null; } catch { source = null; }
  let site = "none";
  const headers = {};
  if (source && ["http:", "https:"].includes(source.protocol)) {
    const sameOrigin = source.origin === target.origin;
    const sameSite = source.protocol === target.protocol && (
      source.hostname === target.hostname || ["openai.com", "chatgpt.com"].some((domain) => (
        [source.hostname, target.hostname].every((host) => host === domain || host.endsWith(`.${domain}`))
      ))
    );
    site = sameOrigin ? "same-origin" : sameSite ? "same-site" : "cross-site";
    // Match strict-origin-when-cross-origin, including HTTPS downgrade protection.
    if (!(source.protocol === "https:" && target.protocol === "http:")) {
      source.username = "";
      source.password = "";
      source.hash = "";
      headers.referer = sameOrigin ? source.href : `${source.origin}/`;
    }
  }
  headers["sec-fetch-site"] = site;
  headers["sec-fetch-mode"] = navigation ? "navigate" : "cors";
  headers["sec-fetch-dest"] = navigation ? "document" : "empty";
  if (navigation) headers["upgrade-insecure-requests"] = "1";
  return headers;
}

class CookieJar {
  constructor(cookies = []) {
    this.cookies = Array.isArray(cookies)
      ? cookies.filter(isStoredCookie).map((cookie) => ({ ...cookie }))
      : [];
  }

  setFromResponse(url, headers) {
    for (const line of getSetCookie(headers)) {
      const cookie = parseSetCookie(line, url);
      if (!cookie) continue;
      const idx = this.cookies.findIndex(
        (item) =>
          item.name === cookie.name &&
          item.domain === cookie.domain &&
          item.path === cookie.path,
      );
      if (cookie.expires && cookie.expires <= Date.now()) {
        if (idx >= 0) this.cookies.splice(idx, 1);
        continue;
      }
      if (idx >= 0) this.cookies[idx] = cookie;
      else this.cookies.push(cookie);
    }
  }

  headerFor(url) {
    const target = new URL(url);
    const now = Date.now();
    this.cookies = this.cookies.filter((item) => !item.expires || item.expires > now);
    return this.cookies
      .filter((item) => cookieMatches(item, target))
      .map((item) => `${item.name}=${item.value}`)
      .join("; ");
  }

  namesFor(url) {
    const target = new URL(url);
    const now = Date.now();
    this.cookies = this.cookies.filter((item) => !item.expires || item.expires > now);
    return this.cookies
      .filter((item) => cookieMatches(item, target))
      .map((item) => item.name);
  }

  has(name) {
    return this.cookies.some((item) => item.name === name);
  }

  value(name, url = null) {
    const target = url ? new URL(url) : null;
    const found = this.cookies.find((item) => item.name === name && (!target || cookieMatches(item, target)));
    return found?.value || null;
  }

  merge(cookies) {
    for (const rawCookie of Array.isArray(cookies) ? cookies : []) {
      if (!isStoredCookie(rawCookie)) continue;
      const cookie = { ...rawCookie, domain: rawCookie.domain.replace(/^\./, "").toLowerCase() };
      const idx = this.cookies.findIndex(
        (item) => item.name === cookie.name && item.domain === cookie.domain && item.path === cookie.path,
      );
      if (cookie.expires && cookie.expires <= Date.now()) {
        if (idx >= 0) this.cookies.splice(idx, 1);
      } else if (idx >= 0) this.cookies[idx] = cookie;
      else this.cookies.push(cookie);
    }
  }

  toJSON() {
    return this.cookies;
  }

  static fromJSON(cookies) {
    return new CookieJar(cookies);
  }
}

class ProtocolClient {
  constructor(options = {}) {
    this.jar = options.jar || new CookieJar();
    this.verbose = Boolean(options.verbose);
    this.debugAuth = Boolean(options.debugAuth);
    this.transport = options.transport || null;
    this.browserIdentity = options.browserIdentity || this.transport?.accountBrowserIdentity || null;
    this.documentUrl = null;
  }

  async rawFetch(url, options = {}) {
    if (this.transport) return this.transport.fetch(url, { ...options, retryRiskControl: true });
    return fetch(url, options);
  }

  async request(method, url, options = {}) {
    const targetUrl = new URL(url);
    if (this.browserIdentity) {
      for (const cookie of this.jar.cookies) if (cookie.name === "oai-did") cookie.value = this.browserIdentity.deviceId;
      if (!this.jar.value("oai-did", url)) this.jar.merge([{
        name: "oai-did", value: this.browserIdentity.deviceId, domain: targetUrl.hostname,
        path: "/", hostOnly: true, secure: targetUrl.protocol === "https:",
      }]);
    }
    const headers = new Headers(options.headers || {});
    for (const [name, value] of Object.entries(browserHeadersForTransport(this.transport))) {
      headers.set(name, value);
    }
    if (options.userAgent) headers.set("user-agent", options.userAgent);
    if (this.browserIdentity) {
      const browser = this.browserIdentity.browser;
      headers.set("user-agent", browser.userAgent);
      headers.set("accept-language", browser.acceptLanguage);
      headers.set("sec-ch-ua", browser.secChUa);
      headers.set("sec-ch-ua-mobile", browser.secChUaMobile);
      headers.set("sec-ch-ua-platform", browser.secChUaPlatform);
      headers.set("oai-device-id", this.browserIdentity.deviceId);
      headers.set("oai-session-id", this.browserIdentity.sessionId);
    }

    if (!headers.has("accept")) {
      headers.set("accept", options.accept || "application/json, text/plain, */*");
    }
    const context = browserRequestContext(url, {
      referer: options.referer || this.documentUrl,
      navigation: Boolean(options.navigation),
    });
    for (const [name, value] of Object.entries(context)) headers.set(name, value);
    if (options.origin) headers.set("origin", options.origin);

    const cookie = this.jar.headerFor(url);
    if (cookie) headers.set("cookie", cookie);

    if (
      method !== "GET" &&
      (targetUrl.hostname === "auth.openai.com" || targetUrl.pathname.startsWith("/api/accounts/"))
    ) {
      headers.set("x-access-flow-invocation-id", crypto.randomUUID());
      headers.set("priority", "u=1, i");
      if (options.json) headers.set("accept", "application/json");
    }

    let body = options.body;
    if (options.json) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.json);
    } else if (options.form) {
      headers.set("content-type", "application/x-www-form-urlencoded");
      body = new URLSearchParams(options.form).toString();
    }

    if (this.verbose) {
      console.error(`> ${method} ${safeUrl(url)}`);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT_MS);
    let res;
    let text;
    try {
      res = await this.rawFetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
        timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
      });
      this.jar.setFromResponse(url, res.headers);
      this.jar.merge(res.headers.transportCookies);
      text = await res.text();
    } catch (error) {
      if (error?.name === "AbortError") {
        throw new Error(`${method} ${safeUrl(url)} timed out after ${options.timeoutMs || DEFAULT_TIMEOUT_MS}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }

    const location = res.headers.get("location");
    if (this.verbose) {
      const suffix = location ? ` -> ${safeUrl(new URL(location, url).toString())}` : "";
      console.error(`< ${method} ${safeUrl(url)} ${res.status}${suffix}`);
    }

    if (isRiskControlResponse(res, text)) {
      throw new Error(
        `PROXY_RISK_CONTROL: ${method} ${safeUrl(url)} returned HTTP ${res.status} with a security-check page`,
      );
    }

    return { res, text, location: location ? new URL(location, url).toString() : null, url };
  }

  async follow(url, options = {}) {
    let current = url;
    let last = null;
    const referer = options.referer || this.documentUrl;
    for (let i = 0; i < (options.maxRedirects || 12); i += 1) {
      if (options.allowedOrigin && new URL(current).origin !== options.allowedOrigin) {
        throw new Error("AUTH_REDIRECT_ORIGIN_INVALID: Password entry redirected outside the current authentication origin");
      }
      if (isLocalCallback(current)) return { finalUrl: current, last };
      last = await this.request("GET", current, {
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        referer,
        navigation: true,
      });
      if (last.res.status >= 400) assertOk(last, `GET ${current}`);
      if (![301, 302, 303, 307, 308].includes(last.res.status) || !last.location) {
        this.documentUrl = current;
        return { finalUrl: current, last };
      }
      current = last.location;
    }
    throw new Error(`Too many redirects from ${url}`);
  }

  async getJson(method, url, options = {}) {
    const result = await this.request(method, url, options);
    assertOk(result, `${method} ${url}`);
    try {
      return { data: JSON.parse(result.text), result };
    } catch {
      throw new Error(`Expected JSON from ${url}, got: ${result.text.slice(0, 160)}`);
    }
  }
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  let codexAuthMode = normalizeCodexAuthMode(process.env.TOSUB2_CODEX_AUTH_MODE);
  let sub2ApiOAuth = ["sub2api", "cli"].includes(codexAuthMode) ? {
    baseUrl: process.env.TOSUB2_OAUTH_BASE_URL,
    adminApiKey: process.env.TOSUB2_OAUTH_ADMIN_KEY,
    proxyId: process.env.TOSUB2_OAUTH_PROXY_ID || null,
  } : null;
  if (args.help) {
    printHelp();
    return;
  }

  const chatgptBase = trimSlash(args.chatgptBase || process.env.CHATGPT_BASE || DEFAULT_CHATGPT_BASE);
  const authBase = trimSlash(args.authBase || process.env.AUTH_BASE || DEFAULT_AUTH_BASE);
  const outputMode = args.outputMode || "both";
  if (!["both", "session", "sub2api", "web"].includes(outputMode)) {
    throw new Error("--output-mode must be one of: both, session, sub2api, web");
  }
  if (outputMode === "web") { args.webOnly = true; codexAuthMode = "local"; sub2ApiOAuth = null; }
  const outPath = path.resolve(args.out || DEFAULT_OUT);
  const sub2apiOutPath = path.resolve(args.sub2apiOut || DEFAULT_SUB2API_OUT);
  const webSessionPath = process.env.TOSUB2_WEB_SESSION_PATH || path.join(path.dirname(sub2apiOutPath), "web-session.json");
  const browserIdentityRoot = process.env.TOSUB2_BROWSER_IDENTITY_ROOT || path.join(path.dirname(sub2apiOutPath), "browser-identities");
  const cliOptions = () => ({ root: process.env.TOSUB2_CLI_PROFILE_ROOT || path.join(path.dirname(browserIdentityRoot), "codex-cli-profiles"),
    profileEmail: process.env.TOSUB2_CLI_PROFILE_EMAIL || args.email, gateway: sub2ApiOAuth,
    ...(!args.noSub2apiExport && outputMode !== "session" ? { exportPath: sub2apiOutPath } : {}),
    accountName: args.sub2apiName, concurrency: args.concurrency, priority: args.priority, rateMultiplier: args.rateMultiplier,
    proxyUrl: typeof transport.configuredProxy === "string" ? transport.configuredProxy : proxyTemplate,
    authBase, onProgress: message => console.log(`[codex-cli] ${message}`) });
  const accountBrowserIdentity = args.email && !args.refreshSub2api
    ? await getAccountBrowserIdentity(args.email, { root: browserIdentityRoot, profile: args.tlsProfile || process.env.TOSUB2_BROWSER_TLS_PROFILE }) : null;
  let proxyTemplate = normalizeProxyUrl(args.proxy || process.env.CHATGPT_PROXY_URL);
  let planProxyBound = false;
  const transport = new TlsFingerprintTransport({
    enabled: shouldUseTlsTransport({ chatgptBase, authBase, nativeHttp: args.nativeHttp }),
    profile:
      accountBrowserIdentity?.tlsProfile
      ||
      args.tlsProfile
      || process.env.TOSUB2_TLS_PROFILE
      || "chrome146",
    verbose: Boolean(args.verbose),
    pinnedProfile: Boolean(accountBrowserIdentity),
    maxProxySessionAttempts: process.env.CHATGPT_PROXY_MAX_ATTEMPTS || 10,
    rotateProxySessions: process.env.CHATGPT_PROXY_FIXED !== "1",
    sameProxyRiskRetryDelayMs: process.env.CHATGPT_SAME_PROXY_RISK_RETRY_DELAY_MS,
  });
  try { transport.helperLoginProxy = normalizeHelperLoginProxy(JSON.parse(process.env.TOSUB2_WEB_LOGIN_PROXY || "null")); }
  catch { transport.helperLoginProxy = null; }
  transport.accountBrowserIdentity = accountBrowserIdentity;
  transport.accountIdentityRoot = browserIdentityRoot;
  async function prepareLoginProxy(url) {
    if (planProxyBound) transport.rotateProxySessions = false;
    if (process.env.TOSUB2_PHASED_PROXY === "1" && process.connected) process.send({ type: "web-proxy-phase", fixed: planProxyBound || process.env.CHATGPT_PROXY_FIXED === "1" });
    try {
      await transport.prepareProxy(proxyTemplate, url);
    } catch (error) {
      if (proxyTemplate && !/PROXY_(RISK_CONTROL|CONNECTION_RETRY)/.test(error.message)) {
        throw new Error(`PROXY_RISK_CONTROL: ${error.message}`);
      }
      throw error;
    }
  }
  try {
    if (args.refreshSub2api) {
      // CLI environments are disposable. Refresh the exported credentials
      // through the configured gateway, without reviving an old CLI home.
      if (!sub2ApiOAuth) {
        if (proxyTemplate) await prepareLoginProxy(`${authBase}/`);
        else await transport.configure(null, { force: true });
      }
      const sourcePath = path.resolve(args.refreshSub2api);
      const targetPath = path.resolve(args.sub2apiOut || sourcePath);
      const refreshed = await refreshSub2apiOauthExport({
        authBase,
        sourcePath,
        targetPath,
        fallbackClientId: args.codexClientId || DEFAULT_CODEX_CLIENT_ID,
        transport,
        sub2ApiOAuth,
      });
      console.log(`[ok] Saved sub2api import: ${targetPath}`);
      console.log(`[ok] Refreshed OAuth account: ${refreshed.email || "<unknown>"}`);
      return;
    }
    await prepareLoginProxy(`${chatgptBase}/`);
    if (args.replacePassword) {
      await runPasswordReplacement({ args, transport, chatgptBase, authBase, webSessionPath });
      return;
    }
    if (args.addPassword) {
      const resultPath = path.resolve(args.passwordAddResult || DEFAULT_PASSWORD_ADD_RESULT);
      const newPassword = validateNewAccountPassword(process.env.CHATGPT_NEW_PASSWORD || "");
      const rl = readline.createInterface({ input, output });
      try {
        const checkpointPath = args.resumeCheckpoint ? path.resolve(args.resumeCheckpoint) : null;
        const { client, web, email } = await runSavedWebSecurityTask({
          args, transport, chatgptBase, authBase, webSessionPath, checkpointPath, rl,
          label: "password-add",
          loginMessage: "[1/4] Sign in to the existing account before adding a password",
          action: async ({ client, web, email }) => {
            console.log("[2/4] Start post-login add-password flow");
            await addChatgptPassword(client, {
              chatgptBase, authBase, email, rl,
              deviceId: client.browserIdentity?.deviceId || web?.deviceId,
              password: newPassword,
              previousPassword: process.env.CHATGPT_LOGIN_PASSWORD || "",
              resultPath,
            });
          },
        });
        if (checkpointPath) {
          const saveCheckpoint = createCheckpointWriter(checkpointPath, {
            client,
            email,
            chatgptBase,
            authBase,
            web,
          });
          await saveCheckpoint("email_verified", {});
          console.log("[checkpoint] Updated verified login state after adding the password.");
        }
        await saveSecurityTaskWebSession({ file: webSessionPath, client, web, email, chatgptBase, label: "password-add" });
      } finally {
        rl.close();
      }
      return;
    }
    if (args.setupTotp || args.replaceTotp) {
      const replaceExisting = Boolean(args.replaceTotp);
      const resultPath = path.resolve(args.totpResult || DEFAULT_TOTP_RESULT);
      const rl = readline.createInterface({ input, output });
      try {
        const checkpointPath = args.resumeCheckpoint ? path.resolve(args.resumeCheckpoint) : null;
        const { client, web, email } = await runSavedWebSecurityTask({
          args, transport, chatgptBase, authBase, webSessionPath, checkpointPath, rl,
          label: "2fa",
          loginMessage: "[1/3] Sign in to verify the account before setting 2FA",
          action: ({ client, web, email }) => setupChatgptTotp(client, {
            chatgptBase, email, rl,
            deviceId: client.browserIdentity?.deviceId || web?.deviceId,
            resultPath, replaceExisting,
          }),
        });
        console.log(
          hasChatgptSessionCookie(client, chatgptBase)
            ? "[ok] ChatGPT web session cookie received"
            : "[warn] ChatGPT session cookie not found; continue with auth cookies",
        );
        if (checkpointPath) {
          const saveCheckpoint = createCheckpointWriter(checkpointPath, {
            client,
            email,
            chatgptBase,
            authBase,
            web,
          });
          await saveCheckpoint("email_verified", {});
          console.log("[checkpoint] Updated verified login state after setting 2FA.");
        }
        await saveSecurityTaskWebSession({ file: webSessionPath, client, web, email, chatgptBase, label: "2fa" });
      } finally {
        rl.close();
      }
      return;
    }
    const rl = readline.createInterface({ input, output });
    const checkpointPath = path.resolve(args.checkpoint || args.resumeCheckpoint || `${sub2apiOutPath}.checkpoint.json`);
    try {
    let client = null;
    let email = args.email || "";
    let web = null;
    let codex = null;
    const codexOptions = {
      authBase,
      codexAuthMode,
      sub2ApiOAuth,
      cliOptions,
      expectedEmail: email,
      credentialHistoryRoot: path.dirname(sub2apiOutPath),
      credentialHistoryRunId: process.env.TOSUB2_LOGIN_RUN_ID || crypto.randomUUID(),
      password: process.env.CHATGPT_LOGIN_PASSWORD || "",
      totpSecret: process.env.CHATGPT_TOTP_SECRET || "",
      rl,
      phone: args.phone,
      codexClientId: args.codexClientId || DEFAULT_CODEX_CLIENT_ID,
      codexRedirectUri: args.codexRedirectUri || DEFAULT_CODEX_REDIRECT_URI,
      legacyCodexRedirectUri: args.codexRedirectUri,
      codexOriginator: args.codexOriginator,
      allowedWorkspaceIds: args.allowedWorkspaceIds,
      currentWorkspaceId: args.currentWorkspaceId,
      loginHint: args.codexLoginHint,
      connection: args.codexConnection,
      debugAuth: Boolean(args.debugAuth),
    };
    let checkpoint = null;
    let reauthenticationClient = null;
    // A team-child pin names the invited team space. Only that pin may fall back:
    // a team space can disappear, while an explicit workspace switch must never
    // be re-targeted silently.
    const invitedWorkspaceId = String(process.env.TOSUB2_INVITED_WORKSPACE_ID || "").trim();
    let expectedWorkspace = process.env.TOSUB2_EXPECTED_WORKSPACE_ID
      ? { workspaceId: process.env.TOSUB2_EXPECTED_WORKSPACE_ID, planType: process.env.TOSUB2_EXPECTED_WORKSPACE_PLAN_TYPE } : null;
    const teamChildPin = () => Boolean(expectedWorkspace && invitedWorkspaceId && invitedWorkspaceId === expectedWorkspace.workspaceId);

    async function selectCodexProxy() {
      const identity = await identifyWebPlan(client, { chatgptBase,
        web: expectedWorkspace ? { ...web, workspaceId: expectedWorkspace.workspaceId } : web,
        allowPersonalFallback: !expectedWorkspace || teamChildPin(), preferTeam: !expectedWorkspace, verifyTokenWorkspace: !expectedWorkspace,
        historyRoot: path.dirname(sub2apiOutPath), email });
      // Only a workspace that accounts/check proved usable may stand in for the
      // page's workspace list; the fallback target is verified the same way.
      let verifiedWorkspacePin = expectedWorkspace?.workspaceId || null;
      if (expectedWorkspace && identity.workspaceId !== expectedWorkspace.workspaceId) {
        if (!teamChildPin()) throw new Error("WORKSPACE_OAUTH_MISMATCH: 已选择的工作空间不再可用，已停止授权");
        // The invited team space is gone: authorize the account's own personal
        // space instead of retrying a workspace that no longer exists.
        console.log(`[workspace] 团队空间 ${mask(expectedWorkspace.workspaceId)} 已不可用，本次授权改用个人空间 ${mask(identity.workspaceId)}（${identity.planType || "未知"}）`);
        reportWorkspaceFallback({ from: expectedWorkspace.workspaceId, to: identity.workspaceId,
          planType: identity.planType || null, reason: identity.fallback?.reason || "unusable" });
        // Normalize the export against the space actually signed, not the dead team.
        expectedWorkspace = identity.planType ? { workspaceId: identity.workspaceId, planType: identity.planType } : null;
        verifiedWorkspacePin = identity.workspaceId || null;
      }
      web = { ...web, workspaceId: identity.workspaceId, planType: identity.planType };
      codexOptions.currentWorkspaceId = identity.workspaceId || undefined;
      codexOptions.verifiedWorkspaceId = verifiedWorkspacePin || undefined;
      codexOptions.allowedWorkspaceIds = identity.workspaceId ? [identity.workspaceId] : undefined;
      if (process.env.TOSUB2_PHASED_PROXY !== "1") return;
      const route = await requestCodexProxy(identity);
      proxyTemplate = route.proxyUrl || null;
      planProxyBound = true;
      codexAuthMode = route.codexAuthMode;
      sub2ApiOAuth = route.sub2ApiOAuth;
      codexOptions.codexAuthMode = codexAuthMode;
      codexOptions.sub2ApiOAuth = sub2ApiOAuth;
      // configure() creates a fresh transport session. ProtocolClient carries
      // the verified cookie jar across the explicit proxy boundary.
      transport.rotateProxySessions = false;
      transport.helperLoginProxy = normalizeHelperLoginProxy(route.helperLoginProxy);
      await transport.prepareProxy(route.proxyUrl, `${authBase}/`);
      console.log(`[proxy-phase] Codex authorization proxy selected for PlanType ${identity.planType}.`);
    }

    if (args.resumeCheckpoint) {
      try {
        checkpoint = await readProtocolCheckpoint(path.resolve(args.resumeCheckpoint));
      } catch (error) {
        if (error?.code !== "ENOENT") {
          console.log("[resume] Saved login checkpoint is unreadable; restarting email login.");
          await removeProtocolCheckpoint(checkpointPath);
        }
      }
    }
    if (checkpoint && (args.webOnly || args.email && checkpoint.email.trim().toLowerCase() !== email.trim().toLowerCase())) {
      if (!args.webOnly) console.log("[resume] Login email changed; starting a fresh login instead of resuming the old checkpoint.");
      checkpoint = null;
    }

    if (checkpoint && !args.webOnly) {
      email = checkpoint.email || email;
      client = new ProtocolClient({ verbose: args.verbose, jar: CookieJar.fromJSON(checkpoint.cookies), transport });
      web = checkpoint.web || null;
      const saveCheckpoint = createCheckpointWriter(checkpointPath, {
        client,
        email,
        chatgptBase,
        authBase,
        web,
      });
      console.log(`[resume] Continue saved login flow from ${checkpoint.stage}.`);
      try {
        await selectCodexProxy();
        codex = await resumeCodexOauth(client, { ...codexOptions, expectedEmail: email, saveCheckpoint }, checkpoint);
        // Keep the live workspace/plan selected above, not the checkpoint context.
      } catch (error) {
        if (isSecurityCheckRequiredError(error)) throw error;
        if (!isExpiredCheckpointError(error)) throw error;
        console.log("[auth-expired] Saved login state expired; restarting email login.");
        await removeProtocolCheckpoint(checkpointPath);
        reauthenticationClient = client;
        checkpoint = null;
          client = null;
          codex = null;
          transport.rotateProxySessions = process.env.CHATGPT_PROXY_FIXED !== "1";
          await prepareLoginProxy(`${chatgptBase}/`);
          }
    }

    let freshLoginRestartCount = 0;
    while (!checkpoint && !codex) {
      email = email || (await ask(rl, "Email: "));
      if (!email) throw new Error("Email is required");
      const previous = freshLoginRestartCount === 0 && !reauthenticationClient
        ? await reuseSavedWebLogin({ file: webSessionPath, email, transport, chatgptBase, verbose: args.verbose }) : null;
      client = previous?.client || reauthenticationClient || new ProtocolClient({ verbose: args.verbose, transport });
      if (previous?.reused) {
        web = previous.web;
        console.log("[web-session] Reused saved Web session; account login skipped.");
      } else {
        console.log("[1/5] Start ChatGPT web login");
        web = await loginChatgptWeb(client, {
          chatgptBase, authBase, email, rl,
          password: process.env.CHATGPT_LOGIN_PASSWORD || "",
          totpSecret: process.env.CHATGPT_TOTP_SECRET || "",
        });
      }
      console.log(
        hasChatgptSessionCookie(client, chatgptBase)
          ? "[ok] ChatGPT web session cookie received"
          : "[warn] ChatGPT session cookie not found; continue with auth cookies",
      );

      const saveCheckpoint = createCheckpointWriter(checkpointPath, {
        client,
        email,
        chatgptBase,
        authBase,
        web,
      });
      await saveCheckpoint("email_verified", {});
      console.log("[checkpoint] Saved verified email login state.");
      if (outputMode !== "web") await saveProtocolWebSession(webSessionPath, client, web);

      try {
        if (args.webOnly) {
          await selectCodexProxy();
        } else {
          console.log("[2/5] Start Codex OAuth flow");
          await selectCodexProxy();
          codex = await runCodexOauth(client, { ...codexOptions, expectedEmail: email, saveCheckpoint });
        }
      } catch (error) {
        if (isSecurityCheckRequiredError(error)) throw error;
        if (!isExpiredCheckpointError(error)) throw error;
        await removeProtocolCheckpoint(checkpointPath);
        if (freshLoginRestartCount >= 1) throw error;
        freshLoginRestartCount += 1;
        reauthenticationClient = client;
        console.log("[auth-expired] Newly verified login state was rejected; restarting email login once.");
        client = null;
        web = null;
        codex = null;
        transport.rotateProxySessions = process.env.CHATGPT_PROXY_FIXED !== "1";
        await prepareLoginProxy(`${chatgptBase}/`);
        continue;
      }
      break;
    }

    // The web login survives checkpoint cleanup and is separate from the Codex export.
    let webCredentials = {};
    if (outputMode === "web") {
      const { data: session } = await client.getJson("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/` });
      const sessionEmail = String(session?.user?.email || "").trim().toLowerCase();
      if (sessionEmail && sessionEmail !== email.trim().toLowerCase()) throw new Error("WEB_LOGIN_ACCOUNT_MISMATCH: Web 会话与当前账号不匹配");
      const accessToken = session?.accessToken || session?.access_token;
      if (!accessToken) throw new Error("WEB_LOGIN_SESSION_MISSING: Web 会话尚未建立，请重新登录");
      assertWebTokenWorkspace(accessToken, web?.workspaceId);
      webCredentials = { accessToken, expiresAt: session.expires || null };
    }
    await saveProtocolWebSession(webSessionPath, client, web, webCredentials);
    console.log(`[ok] Saved web session: ${webSessionPath}`);
    if (!["sub2api", "web"].includes(outputMode)) {
      await writeJsonAtomic(outPath, {
        generated_at: new Date().toISOString(),
        chatgpt_base: chatgptBase,
        auth_base: authBase,
        warning: "This file contains login cookies and OAuth data. Do not share it.",
        cookies: client.jar.toJSON(),
        web,
        codex,
      });
      console.log(`[ok] Saved session data: ${outPath}`);
    }

    if (codex?.callbackUrl) {
      console.log("[ok] Codex callback URL:");
      console.log(safeUrl(codex.callbackUrl));
    }
    if ((codex?.cliExport || codex?.callbackUrl && (codex?.codeVerifier || codex?.sub2ApiSessionId)) && !args.noSub2apiExport && outputMode !== "session") {
      console.log("[6/6] Convert OAuth callback to sub2api import");
      const sub2apiExport = await buildSub2apiOauthExport({
        authBase,
        callbackUrl: codex.callbackUrl,
        codeVerifier: codex.codeVerifier,
        clientId: codex.clientId || args.codexClientId || DEFAULT_CODEX_CLIENT_ID,
        redirectUri: codex.redirectUri || args.codexRedirectUri || DEFAULT_CODEX_REDIRECT_URI,
        expectedState: codex.state,
        accountName: args.sub2apiName,
        concurrency: args.concurrency,
        priority: args.priority,
        rateMultiplier: args.rateMultiplier,
        transport,
        sub2ApiOAuth: codex.provider === "sub2api" ? sub2ApiOAuth : null,
        oauth: codex,
      });
      if (expectedWorkspace) {
        assertWorkspaceOAuthIdentity(sub2apiExport.account, expectedWorkspace);
        // Use one consistent metadata representation only after validating the
        // newly issued token's signed workspace and plan claims.
        const account = sub2apiExport.account, credentials = account.credentials;
        credentials.plan_type = expectedWorkspace.planType;
        account.account_id = expectedWorkspace.workspaceId;
        account.plan_type = credentials.plan_type;
        credentials.account_id = expectedWorkspace.workspaceId;
        credentials.chatgpt_account_id = expectedWorkspace.workspaceId;
        account.extra = { ...account.extra, account_id: expectedWorkspace.workspaceId,
          chatgpt_account_id: expectedWorkspace.workspaceId, workspace_id: expectedWorkspace.workspaceId,
          plan_type: credentials.plan_type };
        sub2apiExport.data.accounts = [account];
        // CLI may have persisted the candidate before metadata reconciliation.
        delete sub2apiExport.persistedPath;
      }
      if (sub2apiExport.persistedPath !== sub2apiOutPath) await writeJsonAtomic(sub2apiOutPath, sub2apiExport.data);
      await removeProtocolCheckpoint(checkpointPath);
      console.log(`[ok] Saved sub2api import: ${sub2apiOutPath}`);
      console.log(`[ok] Account: ${sub2apiExport.account.name}`);
      console.log(`[ok] Email: ${sub2apiExport.account.credentials.email || "<unknown>"}`);
      console.log(`[ok] chatgpt_account_id: ${mask(sub2apiExport.account.credentials.chatgpt_account_id)}`);
      console.log(`[ok] chatgpt_user_id: ${mask(sub2apiExport.account.extra.chatgpt_user_id)}`);
      console.log("[note] sub2api import JSON contains access_token, refresh_token and id_token. Do not share it.");
    } else if (outputMode === "sub2api") {
      throw new Error("Cannot output only sub2api import without Codex OAuth. Remove --web-only and --no-sub2api-export.");
    } else if (args.webOnly) {
      await removeProtocolCheckpoint(checkpointPath);
    }
    } finally {
      rl.close();
    }
  } finally {
    await transport.close();
  }
}

async function addChatgptPassword(client, {
  chatgptBase,
  authBase,
  email,
  rl,
  deviceId,
  password,
  previousPassword = "",
  resultPath,
}) {
  let state = { version: 1, email, operation: "add_password", stage: "prepared", password,
    previous_password: previousPassword, activation_succeeded: false, confirmation_succeeded: false,
    prepared_at: new Date().toISOString() };
  const persist = async next => {
    state = { ...state, ...next };
    await recordCredentialHistory(path.dirname(resultPath), { type: "password", stage: state.stage, email,
      before: { password: previousPassword }, after: state });
    await writePrivateJsonAtomic(resultPath, state);
  };
  // Preserve both values before any upstream request, including a process kill
  // while waiting for verification or a lost password-submission response.
  await persist({});
  let submitted = false;
  try {
    const { data: csrf } = await client.getJson("GET", `${chatgptBase}/api/auth/csrf`, {
      referer: `${chatgptBase}/`,
    });
    if (!csrf.csrfToken) throw new Error("ADD_PASSWORD_CSRF_MISSING: ChatGPT did not return a CSRF token");

    const signinUrl = `${chatgptBase}/api/auth/signin/openai?${new URLSearchParams({
      connection: "password",
      login_hint: email,
      reauth: "password",
      post_login_add_password: "true",
      max_age: "0",
      "ext-oai-did": deviceId,
    })}`;
    const { data: signin } = await client.getJson("POST", signinUrl, {
      origin: chatgptBase,
      referer: `${chatgptBase}/`,
      form: {
        callbackUrl: `${chatgptBase}/`,
        csrfToken: csrf.csrfToken,
        json: "true",
      },
    });
    if (!signin.url) throw new Error("ADD_PASSWORD_AUTHORIZE_URL_MISSING: signin/openai did not return a URL");
    if (new URL(signin.url).origin !== new URL(authBase).origin) {
      throw new Error("ADD_PASSWORD_FLOW_INVALID: Reauthentication URL changed origin");
    }

    const authRequestStartedAt = new Date().toISOString();
    const authPage = await client.follow(signin.url, { referer: `${chatgptBase}/` });
    let passwordPageUrl = authPage.finalUrl;
    if (isEmailVerificationPage(authPage.finalUrl)) {
      console.log(`[email-otp-requested-at] ${authRequestStartedAt}`);
      console.log("[3/4] Add-password email verification reached. Enter code, or type r to resend.");
      const verified = await verifyAddPasswordEmailOtp(client, {
        authBase,
        rl,
        deviceId,
        referer: authPage.finalUrl,
      });
      passwordPageUrl = getContinueUrl(verified) || `${authBase}/reset-password/new-password`;
      passwordPageUrl = new URL(passwordPageUrl, authBase).href;
      if (!isNewPasswordPage(passwordPageUrl) || new URL(passwordPageUrl).origin !== new URL(authBase).origin) {
        throw new Error("ADD_PASSWORD_FLOW_INVALID: Email verification did not advance to the new-password page");
      }
      await client.follow(passwordPageUrl, { referer: authPage.finalUrl });
    } else if (!isNewPasswordPage(authPage.finalUrl)) {
      if (isAuthLoginPage(authPage.finalUrl)) {
        throw new Error("ADD_PASSWORD_LOGIN_REQUIRED: Saved login session has expired");
      }
      let pathname = authPage.finalUrl;
      try {
        pathname = new URL(authPage.finalUrl).pathname;
      } catch {}
      throw new Error(`ADD_PASSWORD_PAGE_INVALID: Expected email verification, received ${pathname}`);
    }
    if (new URL(passwordPageUrl).origin !== new URL(authBase).origin) {
      throw new Error("ADD_PASSWORD_FLOW_INVALID: New-password page changed origin");
    }

    console.log("[4/4] Submit the new account password");
    await persist({ stage: "submission_pending" });
    const sentinelHeaders = await createSentinelHeaders(client, {
      authBase,
      deviceId,
      flow: "password_reset",
    });
    submitted = true;
    const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/password/add", {
      password,
    }, {
      referer: passwordPageUrl,
      headers: sentinelHeaders,
    });
    if (!isPasswordMutationComplete(data, { chatgptBase, authBase })) {
      throw new Error("ADD_PASSWORD_RESULT_INVALID: Password submission did not complete the flow");
    }

    await persist({ stage: "confirmed", activation_succeeded: true, confirmation_succeeded: true,
      added_at: new Date().toISOString() });
    console.log("[ok] Account password added and saved securely");
    return state;
  } catch (error) {
    const reauthenticationRejected = !state.activation_succeeded && isRecentAuthenticationRequired(error);
    if (!state.activation_succeeded) await persist({ stage: submitted && !reauthenticationRejected ? "submission_unconfirmed" : "verification_failed" });
    if (submitted && !reauthenticationRejected) {
      throw new Error("ADD_PASSWORD_SUBMISSION_UNCONFIRMED: Password addition was submitted but final completion or persistence was not verified; original and candidate values are retained in private history");
    }
    let message = String(error?.message || "ADD_PASSWORD_FAILED");
    for (const secret of [password, previousPassword]) if (secret) message = message.replaceAll(secret, "<redacted>");
    throw Object.assign(new Error(message), { code: error?.code, remoteStatus: error?.remoteStatus, status: error?.status });
  }
}

function isPasswordMutationComplete(data, { chatgptBase, authBase }) {
  if (data?.error || data?.success === false) return false;
  const next = getContinueUrl(data);
  if (!next) return false;
  try {
    const target = new URL(next, authBase);
    return (target.origin === new URL(authBase).origin && target.pathname === "/reset-password/success")
      || (data?.page?.type === "external_url" && target.origin === new URL(chatgptBase).origin);
  } catch { return false; }
}

async function verifyAddPasswordEmailOtp(client, { authBase, rl, deviceId, referer }) {
  for (;;) {
    const emailCode = await askEmailOtp(rl, client, authBase);
    try {
      const sentinelHeaders = await createSentinelHeaders(client, {
        authBase,
        deviceId,
        flow: "email_otp_validate",
      });
      const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/email-otp/validate", {
        code: emailCode,
      }, {
        referer,
        headers: sentinelHeaders,
      });
      return data;
    } catch (error) {
      if (!isRejectedEmailOtpError(error)) throw error;
      console.log("[email-otp-rejected] 邮箱验证码错误，请重新输入，或输入 r 重新发送。");
    }
  }
}

function isRecentAuthenticationRequired(error) {
  return [401, 403].includes(Number(error?.status || error?.remoteStatus))
    && /\b(?:recent[_ -]auth(?:entication)?[_ -]required|reauth(?:entication)?[_ -]required|(?:user\s+)?must\s+re[- ]?authenticate)\b/i.test(
      `${error?.providerCode || ""} ${error?.message || ""}`,
    );
}

// Reuse valid Web credentials until the upstream explicitly requires recent
// authentication. Verify with the same browser once, then retry the operation;
// ambiguous mutation results and unrelated failures must never restart it.
async function runSavedWebSecurityTask({
  args, transport, chatgptBase, authBase, webSessionPath, checkpointPath, rl,
  label, loginMessage, action,
}) {
  async function readCheckpoint() {
    if (!checkpointPath) return null;
    try { return await readProtocolCheckpoint(checkpointPath); }
    catch (error) {
      if (error?.code !== "ENOENT") console.log(`[${label}] Saved login checkpoint cannot be reused: ${error.message}`);
      return null;
    }
  }
  let checkpoint = args.email ? null : await readCheckpoint();
  const email = args.email || checkpoint?.email || await ask(rl, "Email: ");
  if (!email) throw new Error("Email is required");
  let reauthenticationAttempted = false;
  async function runAction(login) {
    try {
      await action(login);
      return login;
    } catch (error) {
      if (!isRecentAuthenticationRequired(error) || reauthenticationAttempted) throw error;
      reauthenticationAttempted = true;
      console.log(`[${label}] Recent authentication required; verifying the account before one retry.`);
      const web = await loginChatgptWeb(login.client, { chatgptBase, authBase, email, rl,
        password: process.env.CHATGPT_LOGIN_PASSWORD || "", totpSecret: process.env.CHATGPT_TOTP_SECRET || "",
        forceReauthentication: true });
      const { data: session } = await login.client.getJson("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/` });
      const token = session?.accessToken || session?.access_token;
      if (String(session?.user?.email || "").trim().toLowerCase() !== email.trim().toLowerCase()
        || typeof token !== "string" || !token) {
        throw new Error("SECURITY_REAUTH_ACCOUNT_UNCONFIRMED: Reauthentication did not confirm the requested account");
      }
      const verified = { ...login, web };
      await action(verified);
      return verified;
    }
  }
  const previous = await reuseSavedWebLogin({ file: webSessionPath, email, transport, chatgptBase, verbose: args.verbose });
  if (previous?.reused) {
    console.log(`[${label}] Reused saved Web session; account login skipped.`);
    const login = { client: previous.client, web: previous.web, email };
    return runAction(login);
  }
  checkpoint ||= await readCheckpoint();
  let checkpointClient = null;
  if (checkpoint && checkpoint.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
    console.log(`[${label}] Login email changed; ignoring the old login checkpoint.`);
    checkpoint = null;
  }
  if (checkpoint) {
    checkpointClient = new ProtocolClient({ verbose: args.verbose, jar: CookieJar.fromJSON(checkpoint.cookies), transport });
    const login = { client: checkpointClient, web: checkpoint.web || null, email };
    console.log(`[${label}] Reusing verified login checkpoint from ${checkpoint.stage}.`);
    try {
      return await runAction(login);
    } catch (error) {
      if (reauthenticationAttempted || !isExpiredCheckpointError(error)) throw error;
      console.log(`[${label}] Saved login state expired; falling back to a fresh account login.`);
    }
  }
  const client = previous?.client || checkpointClient || new ProtocolClient({ verbose: args.verbose, transport });
  console.log(loginMessage);
  const web = await loginChatgptWeb(client, { chatgptBase, authBase, email, rl,
    password: process.env.CHATGPT_LOGIN_PASSWORD || "", totpSecret: process.env.CHATGPT_TOTP_SECRET || "" });
  const login = { client, web, email };
  return runAction(login);
}

// A successful password/2FA mutation does not guarantee that its resulting
// browser jar is still authenticated. Keep the retained file if proof fails;
// the mutation result and candidate credential were already saved durably.
async function saveSecurityTaskWebSession({ file, client, web, email, chatgptBase, label }) {
  let data;
  try {
    ({ data } = await client.getJson("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/` }));
    const token = data?.accessToken || data?.access_token;
    if (typeof token !== "string" || !token || String(data.user?.email || "").trim().toLowerCase() !== email.trim().toLowerCase()) {
      throw new Error("Web identity not confirmed");
    }
  } catch {
    console.log(`[${label}] Security task completed; retained Web credential file was not replaced by an unverified session.`);
    return;
  }
  await saveProtocolWebSession(file, client, web, { accessToken: data.accessToken || data.access_token, expiresAt: data.expires || null });
  console.log(`[ok] Saved web session: ${file}`);
}

async function runPasswordReplacement({ args, transport, chatgptBase, authBase, webSessionPath }) {
  const email = String(args.email || "").trim().toLowerCase();
  if (!email) throw new Error("PASSWORD_REPLACE_EMAIL_REQUIRED: An account email is required");
  const password = validateNewAccountPassword(process.env.CHATGPT_NEW_PASSWORD || "");
  const previousPassword = process.env.CHATGPT_LOGIN_PASSWORD || "";
  if (previousPassword && password === previousPassword) throw new Error("PASSWORD_REPLACE_REUSED: The replacement must differ from the saved password");
  const resultPath = path.resolve(args.passwordAddResult || DEFAULT_PASSWORD_ADD_RESULT);
  const rl = readline.createInterface({ input, output });
  try {
    const { client, web } = await runSavedWebSecurityTask({
      args, transport, chatgptBase, authBase, webSessionPath, checkpointPath: null, rl,
      label: "password-replace",
      loginMessage: "[password-replace] Verify the account before replacing its password.",
      action: ({ client, web }) => replaceChatgptPassword(client, { chatgptBase, authBase, email, rl,
        deviceId: client.browserIdentity?.deviceId || web?.deviceId, password, previousPassword,
        totpSecret: process.env.CHATGPT_TOTP_SECRET || "", resultPath }),
    });
    // Changing a password can affect browser sessions. A successful password
    // mutation must still be saved even if the new cookie jar cannot be read;
    // never replace the retained Web file with an unverified jar.
    try {
      const { data } = await client.getJson("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/` });
      const token = data.accessToken || data.access_token;
      if (String(data.user?.email || "").toLowerCase() !== email || typeof token !== "string" || !token) throw new Error("Web identity not confirmed");
      await saveProtocolWebSession(webSessionPath, client, web, { accessToken: token, expiresAt: data.expires || null });
      console.log(`[ok] Saved web session: ${webSessionPath}`);
    } catch {
      console.log("[password-replace] Password changed; retained Web credential file was not replaced by an unverified session.");
    }
  } finally { rl.close(); }
}

// Mirrors the official Settings password-reset entry and the auth new-password
// page: post_login_password_reset=true -> /api/accounts/password/reset.
// Reauthentication/MFA is honored; an existing Web session is not proof that
// this sensitive operation has already passed recent authentication.
async function replaceChatgptPassword(client, { chatgptBase, authBase, email, rl, deviceId, password,
  previousPassword = "", totpSecret = "", resultPath }) {
  let state = { version: 1, email, operation: "replace_password", stage: "prepared", password,
    previous_password: previousPassword, activation_succeeded: false, confirmation_succeeded: false,
    prepared_at: new Date().toISOString() };
  const persist = async next => {
    state = { ...state, ...next };
    await recordCredentialHistory(path.dirname(resultPath), { type: "password", stage: state.stage, email,
      before: { password: previousPassword }, after: state });
    await writePrivateJsonAtomic(resultPath, state);
  };
  await persist({});
  let submitted = false;
  try {
    const { data: csrf } = await client.getJson("GET", `${chatgptBase}/api/auth/csrf`, { referer: `${chatgptBase}/` });
    if (!csrf.csrfToken) throw new Error("PASSWORD_REPLACE_CSRF_MISSING: ChatGPT did not return a CSRF token");
    const signinUrl = `${chatgptBase}/api/auth/signin/openai?${new URLSearchParams({ connection: "password", login_hint: email,
      reauth: "password", post_login_password_reset: "true", max_age: "0", "ext-oai-did": deviceId || "" })}`;
    const { data: signin } = await client.getJson("POST", signinUrl, { origin: chatgptBase, referer: `${chatgptBase}/`,
      form: { callbackUrl: `${chatgptBase}/`, csrfToken: csrf.csrfToken, json: "true" } });
    if (!signin.url) throw new Error("PASSWORD_REPLACE_AUTHORIZE_URL_MISSING: No reauthentication URL was returned");
    if (new URL(signin.url).origin !== new URL(authBase).origin) throw new Error("PASSWORD_REPLACE_FLOW_INVALID: Reauthentication URL changed origin");
    let current = await client.follow(signin.url, { referer: `${chatgptBase}/` });
    let ready = false;
    for (let step = 0; step < 6; step++) {
      if (isNewPasswordPage(current.finalUrl)) { ready = true; break; }
      let payload;
      if (isPasswordLoginPage(current.finalUrl)) {
        console.log("[password-replace] Recent authentication requires the current account password.");
        payload = await verifyPassword(client, { authBase, rl, deviceId, password: previousPassword, referer: current.finalUrl });
      } else if (isEmailVerificationPage(current.finalUrl)) {
        console.log(`[email-otp-requested-at] ${new Date().toISOString()}`);
        console.log("[password-replace] Email verification reached before password replacement.");
        payload = await verifyAddPasswordEmailOtp(client, { authBase, rl, deviceId, referer: current.finalUrl });
      } else {
        throw new Error("PASSWORD_REPLACE_RECENT_AUTH_REQUIRED: Reauthentication did not reach the verified new-password page");
      }
      payload = await completeTotpMfaIfNeeded(client, { authBase, rl, deviceId, payload, totpSecret, referer: current.finalUrl });
      const next = getContinueUrl(payload);
      if (!next || new URL(next, authBase).origin !== new URL(authBase).origin) {
        throw new Error("PASSWORD_REPLACE_FLOW_INVALID: Verification did not return an account-authentication step");
      }
      current = await client.follow(new URL(next, authBase).href, { referer: current.finalUrl });
    }
    if (!ready || new URL(current.finalUrl).origin !== new URL(authBase).origin) {
      throw new Error("PASSWORD_REPLACE_FLOW_INVALID: Verified new-password page was not reached");
    }
    await persist({ stage: "submission_pending" });
    const sentinelHeaders = await createSentinelHeaders(client, { authBase, deviceId, flow: "password_reset" });
    submitted = true;
    const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/password/reset", { password }, {
      referer: current.finalUrl, headers: sentinelHeaders,
    });
    if (!isPasswordMutationComplete(data, { chatgptBase, authBase })) {
      throw new Error("PASSWORD_REPLACE_UNCONFIRMED: Password endpoint did not confirm flow completion");
    }
    const at = new Date().toISOString();
    await persist({ stage: "confirmed", activation_succeeded: true, confirmation_succeeded: true, changed_at: at, added_at: at });
    console.log("[ok] Account password changed and saved securely");
    return state;
  } catch (error) {
    // A lost response after submission is ambiguous, not evidence that the old
    // password still works. Keep both values without claiming activation.
    const reauthenticationRejected = !state.activation_succeeded && isRecentAuthenticationRequired(error);
    if (!state.activation_succeeded) await persist({ stage: submitted && !reauthenticationRejected ? "submission_unconfirmed" : "verification_failed" });
    if (submitted && !reauthenticationRejected) {
      // Do not surface a transport retry marker after a potentially accepted
      // credential mutation: a generic proxy restart could submit it twice.
      throw new Error("PASSWORD_REPLACE_SUBMISSION_UNCONFIRMED: Password change was submitted but final completion or persistence was not verified; original and candidate values are retained in private history");
    }
    let message = String(error?.message || "PASSWORD_REPLACE_FAILED");
    for (const secret of [password, previousPassword]) if (secret) message = message.replaceAll(secret, "<redacted>");
    throw Object.assign(new Error(message), { code: error?.code, remoteStatus: error?.remoteStatus, status: error?.status });
  }
}

async function createSentinelHeaders(client, { authBase, deviceId, flow }) {
  console.log(`[sentinel] Requesting a fresh security token for ${flow}.`);
  const tokens = await dynamicSentinelTokens(client, { authBase, deviceId, flow });
  return {
    "openai-sentinel-token": tokens.token,
    ...(tokens.soToken ? { "openai-sentinel-so-token": tokens.soToken } : {}),
  };
}

async function dynamicSentinelTokens(client, { authBase, deviceId, flow }) {
  if (process.env.NODE_ENV === "test" && process.env.TOSUB2_TEST_SENTINEL_TOKEN) {
    return {
      token: JSON.stringify({ p: "test-proof", t: null, c: process.env.TOSUB2_TEST_SENTINEL_TOKEN, id: deviceId, flow }),
      soToken: process.env.TOSUB2_TEST_SENTINEL_SO_TOKEN || null,
    };
  }
  if (!client.transport?.enabled || typeof client.transport.generateSentinelTokens !== "function") {
    throw new Error("动态 Sentinel 令牌需要启用 Python curl_cffi 传输层");
  }
  return client.transport.generateSentinelTokens({
    flow,
    deviceID: deviceId,
    pageUrl: sentinelPageUrl(authBase, flow),
    includeSessionObserver: true,
  });
}

function sentinelPageUrl(authBase, flow) {
  const pathname = {
    email_otp_validate: "/email-verification",
    oauth_create_account: "/about-you",
    password_reset: "/reset-password/new-password",
    password_verify: "/log-in/password",
    username_password_create: "/create-account/password",
  }[flow] || "/log-in";
  return `${authBase}${pathname}`;
}

function validateNewAccountPassword(value) {
  const password = String(value || "");
  if (password.length < 12 || password.length > 128) {
    throw new Error("CHATGPT_NEW_PASSWORD must contain 12 to 128 characters");
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    throw new Error("CHATGPT_NEW_PASSWORD must include uppercase, lowercase, number, and symbol characters");
  }
  return password;
}

function isNewPasswordPage(value) {
  try {
    return new URL(value).pathname === "/reset-password/new-password";
  } catch {
    return false;
  }
}

async function setupChatgptTotp(
  client,
  { chatgptBase, email, rl, deviceId, resultPath, replaceExisting = false },
) {
  console.log(replaceExisting ? "[2/4] Check current 2FA status before replacement" : "[2/3] Check current 2FA status");
  const enablePage = await client.follow(`${chatgptBase}/?action=enable&factor=totp`, {
    referer: `${chatgptBase}/`,
  });
  const accessToken = extractChatgptAccessToken(enablePage.last?.text || "");
  if (!accessToken) {
    throw new Error("TOTP_ACCESS_TOKEN_MISSING: Could not read the current ChatGPT access token");
  }

  const infoUrl = `${chatgptBase}/backend-api/accounts/mfa_info`;
  const mfaContext = { chatgptBase, accessToken, deviceId };
  const currentInfo = await getChatgptMfaInfo(client, infoUrl, mfaContext);
  const currentFactorId = getNativeTotpFactorId(currentInfo);
  const previousRotation = replaceExisting ? await readTotpRotationResult(resultPath) : null;
  const canResumeDisabledRotation = Boolean(
    replaceExisting
    && previousRotation?.operation === "replace_totp"
    && previousRotation?.activation_succeeded !== true
    && (
      previousRotation?.remote_disabled === true
      // The process can stop after the remote disable succeeds but before the
      // follow-up result write. In that window the durable marker is still
      // `stage=disabling`; mfa_info is the source of truth on the next run.
      || ["disabling", "disable_unconfirmed"].includes(previousRotation?.stage)
    )
    && confirmedTotpState(currentInfo) === false,
  );
  if (hasEnabledTotp(currentInfo) && !replaceExisting) {
    await writePrivateJson(resultPath, { version: 1, already_enabled: true, email });
    console.log("[2fa-already-enabled] This account already has TOTP 2FA enabled.");
    return;
  }
  if (replaceExisting && !hasEnabledTotp(currentInfo) && !canResumeDisabledRotation) {
    throw new Error("TOTP_REPLACE_NOT_ENABLED: The account does not have an enabled TOTP factor to replace");
  }
  if (replaceExisting && !canResumeDisabledRotation && !currentFactorId) {
    throw new Error("TOTP_REPLACE_FACTOR_MISSING: The current TOTP factor ID was not returned by mfa_info");
  }

  const operation = replaceExisting ? "replace_totp" : "setup_totp";
  let rotationState = {
    ...(canResumeDisabledRotation ? previousRotation : {}),
    version: 1,
    already_enabled: false,
    operation,
    activation_mode: "automatic",
    activation_succeeded: false,
    confirmation_succeeded: false,
    email,
  };

  if (replaceExisting && !canResumeDisabledRotation) {
    rotationState = {
      ...rotationState,
      previous_factor_id: currentFactorId,
      remote_disabled: false,
      stage: "disabling",
    };
    await writePrivateJson(resultPath, rotationState);
    console.log("[2/4] Disable the current TOTP factor");
    await confirmTotpDisable({
      disable: () => disableChatgptTotp(client, chatgptBase, mfaContext, currentFactorId),
      readInfo: () => getChatgptMfaInfo(client, infoUrl, mfaContext),
      onRetry: ({ attempt, total, delayMs }) => console.log(`[2fa] Waiting for MFA disable confirmation (check ${attempt}/${total}; retry in ${delayMs}ms).`),
      persist: async patch => {
        rotationState = { ...rotationState, ...patch };
        await writePrivateJson(resultPath, rotationState);
      },
    });
  } else if (canResumeDisabledRotation) {
    rotationState = {
      ...rotationState,
      remote_disabled: true,
      disabled_at: rotationState.disabled_at || new Date().toISOString(),
      stage: "disabled",
    };
    await writePrivateJson(resultPath, rotationState);
    console.log("[2fa] Resuming replacement after the previous factor was disabled.");
  }

  const enrollStep = replaceExisting ? "[3/4] Enroll a new TOTP factor" : "[2/3] Enroll a new TOTP factor";
  console.log(enrollStep);
  let enrollment;
  try {
    ({ data: enrollment } = await client.getJson(
      "POST",
      `${chatgptBase}/backend-api/accounts/mfa/enroll`,
      {
        headers: chatgptMfaHeaders(mfaContext, "/backend-api/accounts/mfa/enroll"),
        origin: chatgptBase,
        referer: `${chatgptBase}/`,
        json: { factor_type: "totp" },
      },
    ));
  } catch (error) {
    rotationState = { ...rotationState, stage: "enroll_failed", enrollment_error: String(error?.message || "") };
    await writePrivateJson(resultPath, rotationState);
    throw error;
  }
  const secret = normalizeEnrolledTotpSecret(enrollment?.secret);
  const sessionId = typeof enrollment?.session_id === "string" ? enrollment.session_id : "";
  if (!secret || !sessionId) {
    rotationState = { ...rotationState, stage: "enroll_invalid" };
    await writePrivateJson(resultPath, rotationState);
    throw new Error("TOTP_ENROLL_INVALID: The 2FA enrollment response did not include a valid key and session ID");
  }
  const otpauthUri = buildTotpUri(email, secret);
  rotationState = {
    ...rotationState,
    stage: "activation_pending",
    secret,
    otpauth_uri: otpauthUri,
  };
  await writePrivateJson(resultPath, rotationState);
  console.log("[2fa-setup-ready] 2FA key created; activating it automatically.");

  console.log(replaceExisting ? "[4/4] Activate and confirm the replacement TOTP factor" : "[3/3] Activate TOTP 2FA");
  let code = generateTotp(secret);
  let generatedFromSecret = true;
  console.log("[2fa] Generated a current 6-digit activation code from the new 2FA key.");
  for (;;) {
    try {
      const { data: activation } = await client.getJson(
        "POST",
        `${chatgptBase}/backend-api/accounts/mfa/user/activate_enrollment`,
        {
          headers: chatgptMfaHeaders(mfaContext, "/backend-api/accounts/mfa/user/activate_enrollment"),
          origin: chatgptBase,
          referer: `${chatgptBase}/`,
          json: { code, factor_type: "totp", session_id: sessionId },
        },
      );
      if (activation?.success === true) {
        rotationState = {
          ...rotationState,
          stage: "activated",
          activation_succeeded: true,
          ...(replaceExisting ? { remote_disabled: false } : {}),
          activated_at: new Date().toISOString(),
        };
        await writePrivateJson(resultPath, rotationState);
        break;
      }
      console.log(
        generatedFromSecret
          ? "[warn] The automatically generated 2FA setup code was rejected; enter a current code manually."
          : "[warn] 2FA setup code was rejected; enter a new code or type q to quit.",
      );
    } catch (error) {
      if (!/activate_enrollment failed with HTTP 400/i.test(String(error?.message || ""))) {
        rotationState = { ...rotationState, stage: "activation_failed", activation_error: String(error?.message || "") };
        await writePrivateJson(resultPath, rotationState);
        throw error;
      }
      console.log(
        generatedFromSecret
          ? "[warn] The automatically generated 2FA setup code was rejected; enter a current code manually."
          : "[warn] 2FA setup code was rejected; enter a new code or type q to quit.",
      );
    }
    generatedFromSecret = false;
    try {
      code = await askSetupTotpOtp(rl);
    } catch (error) {
      rotationState = { ...rotationState, stage: "activation_failed", activation_error: String(error?.message || "") };
      await writePrivateJson(resultPath, rotationState);
      throw error;
    }
  }
  try {
    const { data: confirmedInfo } = await getChatgptMfaInfo(client, infoUrl, mfaContext, { raw: true });
    const confirmed = hasEnabledTotp(confirmedInfo);
    rotationState = {
      ...rotationState,
      stage: confirmed ? "confirmed" : "confirmation_failed",
      confirmation_succeeded: confirmed,
      confirmed_at: confirmed ? new Date().toISOString() : undefined,
    };
    await writePrivateJson(resultPath, rotationState);
    if (!confirmed) {
      console.log("[warn] 2FA activation succeeded, but the follow-up status response did not confirm it.");
    }
  } catch (error) {
    rotationState = {
      ...rotationState,
      stage: "confirmation_failed",
      confirmation_error: String(error?.message || ""),
    };
    await writePrivateJson(resultPath, rotationState);
    console.log(`[warn] 2FA activation succeeded, but the follow-up status check failed: ${error.message}`);
  }
  console.log(replaceExisting ? "[ok] 2FA replacement activated" : "[ok] 2FA setup activated");
}

async function getChatgptMfaInfo(client, infoUrl, context, options = {}) {
  const result = await client.getJson("GET", infoUrl, {
    headers: chatgptMfaHeaders(context, "/backend-api/accounts/mfa_info"),
    referer: `${context.chatgptBase}/`,
  });
  return options.raw ? result : result.data;
}

async function disableChatgptTotp(client, chatgptBase, context, factorId) {
  const result = await client.request("POST", `${chatgptBase}/backend-api/accounts/mfa/user/disable_in_house`, {
    headers: chatgptMfaHeaders(context, "/backend-api/accounts/mfa/user/disable_in_house"),
    origin: chatgptBase,
    referer: `${chatgptBase}/`,
    json: { factor_id: factorId },
  });
  assertOk(result, "POST /backend-api/accounts/mfa/user/disable_in_house");
  let data;
  try { data = JSON.parse(result.text); } catch {}
  return { acknowledged: result.res.status === 204 || data?.success === true, rejected: data?.success === false };
}

function chatgptMfaHeaders({ chatgptBase, accessToken, deviceId }, targetPath) {
  return {
    authorization: `Bearer ${accessToken}`,
    "oai-device-id": deviceId,
    "oai-session-id": crypto.randomUUID(),
    "oai-language": "zh-CN",
    "x-openai-target-path": targetPath,
    "x-openai-target-route": targetPath,
    origin: chatgptBase,
  };
}

function extractChatgptAccessToken(html) {
  const sources = [String(html || ""), decodeHtml(String(html || ""))];
  for (const source of sources) {
    const match = /["']accessToken["']\s*:\s*"((?:\\.|[^"\\])+)"/.exec(source);
    if (!match) continue;
    try {
      const value = JSON.parse(`"${match[1]}"`);
      if (typeof value === "string" && value.length >= 20) return value;
    } catch {}
  }
  return null;
}

function normalizeEnrolledTotpSecret(value) {
  const normalized = String(value || "").toUpperCase().replace(/[\s=]/g, "");
  return /^[A-Z2-7]{16,128}$/.test(normalized) ? normalized : "";
}

function buildTotpUri(email, secret) {
  const label = encodeURIComponent(`OpenAI:${email}`);
  const query = new URLSearchParams({ secret, issuer: "OpenAI", algorithm: "SHA1", digits: "6", period: "30" });
  return `otpauth://totp/${label}?${query.toString()}`;
}

function hasEnabledTotp(info) {
  return Boolean(
    (info?.mfa_enabled_v2 === true || info?.mfa_enabled === true)
    && (
      (Array.isArray(info?.factors?.totp)
        && info.factors.totp.some((factor) => factor?.factor_type === "totp" || factor?.id))
      || typeof info?.native_default_factor_id === "string"
    ),
  );
}

function getNativeTotpFactorId(info) {
  const nativeId = typeof info?.native_default_factor_id === "string"
    ? info.native_default_factor_id.trim()
    : "";
  const factors = Array.isArray(info?.factors?.totp) ? info.factors.totp : [];
  const factorIds = factors
    .map((factor) => typeof factor?.id === "string" ? factor.id.trim() : "")
    .filter(Boolean);
  if (nativeId && (!factorIds.length || factorIds.includes(nativeId))) return nativeId;
  return factorIds[0] || "";
}

async function askSetupTotpOtp(rl) {
  for (;;) {
    const value = await ask(rl, "2FA setup OTP (6 digits, q=quit): ");
    if (value.toLowerCase() === "q") throw new Error("Stopped before 2FA setup activation");
    if (/^\d{6}$/.test(value)) return value;
    console.log("[warn] 2FA setup OTP should be exactly 6 digits.");
  }
}

async function reuseSavedWebLogin({ file, email, transport, chatgptBase, verbose = false }) {
  try { await fs.access(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const emailAliases = JSON.parse(process.env.TOSUB2_ACCOUNT_EMAIL_ALIASES || "[]");
  if (!Array.isArray(emailAliases) || emailAliases.some(value => typeof value !== "string")) throw new Error("Invalid account email aliases");
  const saved = await readAccountWebSession({ email, emailAliases, webSessionPath: file });
  // A local email edit preserves the old usable session. A new login uses the
  // edited address instead of presenting old cookies as proof of the new one.
  if (saved.email !== email.trim().toLowerCase()) return null;
  const identity = await getAccountBrowserIdentity(email, { root: transport?.accountIdentityRoot });
  if (JSON.stringify(saved.identity) !== JSON.stringify(identity)) throw new Error("WEB_LOGIN_IDENTITY_MISMATCH: 保存的会话与账号固定浏览器身份不匹配");
  const client = new ProtocolClient({ verbose, transport, jar: CookieJar.fromJSON(saved.cookies), browserIdentity: identity });
  if (saved.validation?.status === "expired") {
    console.log("[web-session] Saved Web session was already confirmed expired; continuing login with the same browser cookies.");
    return { client, reused: false };
  }
  const result = await client.request("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/`, timeoutMs: 30_000 });
  let failureData;
  try { failureData = JSON.parse(result.text); } catch {}
  if (isDeactivatedWorkspaceError({ remoteStatus: result.res.status, providerCode: workspaceProviderCode(failureData) })) {
    console.log("[web-session] Saved Web workspace is deactivated; continuing login with the same browser cookies.");
    return { client, reused: false };
  }
  if (result.res.status === 401) {
    console.log("[web-session] Saved Web session expired; continuing login with the same browser cookies.");
    return { client, reused: false };
  }
  assertOk(result, "Verify saved Web session");
  let data;
  try { data = JSON.parse(result.text); } catch { throw new Error("WEB_LOGIN_SESSION_INVALID: Web 会话校验响应无效，请稍后重试"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("WEB_LOGIN_SESSION_INVALID: Web 会话校验响应无效，请稍后重试");
  const token = data.accessToken || data.access_token;
  if (data.user?.email && String(data.user.email).trim().toLowerCase() !== email.trim().toLowerCase()) throw new Error("WEB_LOGIN_ACCOUNT_MISMATCH: Web 会话与当前账号不匹配");
  if (!token) {
    console.log("[web-session] Saved Web session expired; continuing login with the same browser cookies.");
    return { client, reused: false };
  }
  if (typeof token !== "string") throw new Error("WEB_LOGIN_SESSION_INVALID: Web 会话校验响应无效，请稍后重试");
  if (String(data.user?.email || "").trim().toLowerCase() !== email.trim().toLowerCase()) throw new Error("WEB_LOGIN_ACCOUNT_MISMATCH: Web 会话与当前账号不匹配");
  return { client, reused: true, web: { ...saved.web, deviceId: identity.deviceId } };
}

async function loginChatgptWeb(client, { chatgptBase, authBase, email, rl, password, totpSecret, forceReauthentication = false, requestedWorkspaceId = process.env.TOSUB2_INVITED_WORKSPACE_ID || null,
  emailOtpApiAvailable = process.env.TOSUB2_EMAIL_OTP_API_AVAILABLE === "1" }) {
  if (!client.browserIdentity) {
    client.browserIdentity = await getAccountBrowserIdentity(email, { root: client.transport?.accountIdentityRoot });
    if (client.transport) {
      client.transport.accountBrowserIdentity = client.browserIdentity;
      client.transport.pinnedProfile = true;
      client.transport.profile = client.browserIdentity.tlsProfile;
      await client.transport.configure(client.transport.configuredProxy || null, { force: true });
    }
  }
  await client.follow(`${chatgptBase}/`, { referer: `${chatgptBase}/` });
  await client.getJson("GET", `${chatgptBase}/api/auth/providers`, {
    referer: `${chatgptBase}/`,
  });

  const { data: csrf } = await client.getJson("GET", `${chatgptBase}/api/auth/csrf`, {
    referer: `${chatgptBase}/`,
  });
  if (!csrf.csrfToken) throw new Error("Missing csrfToken");
  if (!client.jar.has("__Host-next-auth.csrf-token")) {
    throw new Error("Missing __Host-next-auth.csrf-token cookie; open the ChatGPT home page first or retry.");
  }

  const deviceId = client.browserIdentity.deviceId;
  const authSessionLoggingId = crypto.randomUUID();
  const signinUrl =
    `${chatgptBase}/api/auth/signin/openai?` +
    new URLSearchParams({
      prompt: "login",
      "ext-oai-did": deviceId,
      auth_session_logging_id: authSessionLoggingId,
      screen_hint: "login_or_signup",
      login_hint: email,
      ...(forceReauthentication ? { max_age: "0", reauth: "password" } : {}),
    }).toString();

  const { data: signin } = await client.getJson("POST", signinUrl, {
    origin: chatgptBase,
    referer: `${chatgptBase}/`,
    form: {
      callbackUrl: `${chatgptBase}/`,
      csrfToken: csrf.csrfToken,
      json: "true",
    },
  });
  if (!signin.url) throw new Error("signin/openai did not return url");

  const authRequestStartedAt = new Date().toISOString();
  let authPage = await client.follow(signin.url, { referer: `${chatgptBase}/` });
  console.log(`[info] Auth page: ${safeUrl(authPage.finalUrl)}`);
  if (authPage.last?.text) {
    console.log(`[info] Page text: ${summarizeHtml(authPage.last.text)}`);
  }
  assertWebAuthPageNotChallenge(authPage);
  if (isEmailVerificationPage(authPage.finalUrl) && !emailOtpApiAvailable && password) {
    console.log("[web-password-fallback] 邮箱 OTP 未配置收码 API，且已有密码；沿用当前认证会话尝试密码入口 1/1。");
    const passwordPage = await client.follow(new URL("/log-in/password", authBase).href, {
      referer: authPage.finalUrl, allowedOrigin: new URL(authBase).origin,
    });
    assertWebAuthPageNotChallenge(passwordPage);
    if (isPasswordLoginPage(passwordPage.finalUrl)) {
      if (passwordPage.last?.res?.status !== 200 || !/<input\b[^>]*\btype\s*=\s*(?:"password"|'password'|password(?=\s|>))/i.test(passwordPage.last?.text || "")) {
        throw new Error("WEB_PASSWORD_FALLBACK_PAGE_UNCONFIRMED: Password entry did not return a confirmed password form");
      }
      console.log("[web-password-fallback] 已确认进入密码输入页，继续密码与 2FA 验证。");
    } else if (isEmailVerificationPage(passwordPage.finalUrl)) {
      console.log("[web-password-fallback] 上游仍要求邮箱验证；保留邮箱 OTP 步骤，不再重复切换。");
    } else {
      throw new Error("WEB_PASSWORD_FALLBACK_PAGE_UNSUPPORTED: Password entry did not return a password or email verification step");
    }
    authPage = passwordPage;
  }

  let authenticated;
  let loginMethod;
  let emailOtpRequestedAt = authRequestStartedAt;
  if (isPasswordLoginPage(authPage.finalUrl)) {
    loginMethod = "password";
    console.log("[3/5] Password login page reached.");
    emailOtpRequestedAt = new Date().toISOString();
    authenticated = await verifyPassword(client, {
      authBase,
      rl,
      deviceId,
      password,
      referer: authPage.finalUrl,
    });
  } else if (isEmailVerificationPage(authPage.finalUrl)) {
    loginMethod = "email_otp";
    console.log(`[email-otp-requested-at] ${authRequestStartedAt}`);
    console.log("[3/5] Email OTP page reached. Enter code, or type r to resend.");
    authenticated = await verifyEmailOtp(client, {
      authBase,
      rl,
      deviceId,
      referer: authPage.finalUrl,
    });
  } else if (isCompletedChatgptLoginPage(authPage.finalUrl, chatgptBase, client)) {
    loginMethod = "existing_session";
    authenticated = { continue_url: authPage.finalUrl };
    console.log("[3/5] Existing ChatGPT web session accepted.");
  } else if (isWorkspaceSelectionPayload({ continue_url: authPage.finalUrl })) {
    loginMethod = "existing_session";
    authenticated = await loadWorkspaceSelectionPage(client, { authBase,
      payload: { continue_url: authPage.finalUrl }, opened: authPage, requestedWorkspaceId });
    console.log("[3/5] Continue authenticated workspace selection.");
  } else {
    let pathname = authPage.finalUrl;
    try {
      pathname = new URL(authPage.finalUrl).pathname;
    } catch {}
    throw new Error(`UNEXPECTED_LOGIN_PAGE: Expected password or email verification, received ${pathname}`);
  }

  let emailVerificationHandled = loginMethod === "email_otp";
  // Selecting password is a login-method choice, not a way to dismiss an
  // additional email check imposed after password/TOTP verification.
  async function completeRequiredEmail(payload) {
    const next = getContinueUrl(payload);
    if (!next) return payload;
    const target = new URL(next, authBase);
    if (!isEmailVerificationPage(target.href)) return payload;
    if (target.origin !== new URL(authBase).origin) throw new Error("WEB_AUTH_ORIGIN_INVALID: Email verification origin does not match the active flow");
    if (emailVerificationHandled) throw new Error("WEB_AUTH_VERIFICATION_INCOMPLETE: Upstream still requires email verification after the submitted code");
    const page = await client.follow(target.href, { referer: authPage.finalUrl, allowedOrigin: new URL(authBase).origin });
    assertWebAuthPageNotChallenge(page);
    if (!isEmailVerificationPage(page.finalUrl)) throw new Error("WEB_AUTH_VERIFICATION_INCOMPLETE: Expected the required email verification page");
    console.log(`[email-otp-requested-at] ${emailOtpRequestedAt}`);
    console.log("[3/5] Email OTP page reached. Enter code, or type r to resend.");
    emailVerificationHandled = true;
    return verifyEmailOtp(client, { authBase, rl, deviceId, referer: page.finalUrl });
  }
  authenticated = await completeRequiredEmail(authenticated);
  const mfaRequired = isMfaChallengePayload(authenticated);
  if (mfaRequired) emailOtpRequestedAt = new Date().toISOString();
  authenticated = await completeTotpMfaIfNeeded(client, {
    authBase,
    rl,
    deviceId,
    payload: authenticated,
    totpSecret,
    referer: authPage.finalUrl,
  });
  authenticated = await completeRequiredEmail(authenticated);
  if (isMfaChallengePayload(authenticated)) throw new Error("WEB_AUTH_VERIFICATION_INCOMPLETE: Upstream still requires MFA verification");
  authenticated = await completeAccountProfileIfNeeded(client, {
    authBase,
    deviceId,
    payload: authenticated,
  });
  const selection = await selectChatgptLoginWorkspaceIfNeeded(client, {
    authBase,
    payload: authenticated, requestedWorkspaceId,
  });
  authenticated = selection.payload;
  const workspaceId = selection.workspaceId;
  const callback = await continueFlow(client, authenticated);
  return {
    deviceId,
    authSessionLoggingId,
    callbackUrl: callback?.finalUrl || null,
    workspaceId,
    emailVerified: true,
    loginMethod,
    mfaVerified: mfaRequired,
    ...(loginMethod !== "existing_session" && client.transport?.helperLoginProxy
      ? { helperLoginProxy: { ...client.transport.helperLoginProxy, recordedAt: new Date().toISOString() } } : {}),
  };
}

export async function selectChatgptLoginWorkspaceIfNeeded(client, { authBase, payload, requestedWorkspaceId = null }) {
  if (!isWorkspaceSelectionPayload(payload)) return { payload, workspaceId: null };
  if (!hasWorkspace(payload) && new URL(getContinueUrl(payload) || "/workspace", authBase).pathname === "/workspace") {
    payload = await loadWorkspaceSelectionPage(client, { authBase, payload, requestedWorkspaceId });
  }
  const available = uniqueWorkspaceAccounts({ accounts: payload?.["oai-client-auth-session"]?.workspaces }).filter(isUsableWorkspaceAccount);
  let candidates = requestedWorkspaceId ? available.filter(a => a.id === requestedWorkspaceId) : [...available.filter(isTeamWorkspaceAccount), ...available.filter(a => !isTeamWorkspaceAccount(a))];
  if (requestedWorkspaceId && !candidates.length) {
    // The invited team space can disappear after the invitation. Authorizing the
    // account's own personal space beats failing every login on a dead target.
    const personal = available.filter(a => a.structure === "personal" || a.kind === "personal");
    if (personal.length !== 1) throw new Error("WORKSPACE_TARGET_UNAVAILABLE: 邀请目标空间尚未确认可用，请核对邀请状态后重试");
    console.log(`[workspace] 邀请目标空间 ${mask(requestedWorkspaceId)} 不可用，本次登录改用个人空间 ${mask(personal[0].id)}`);
    reportWorkspaceFallback({ from: requestedWorkspaceId, to: personal[0].id, planType: null, reason: "missing" });
    candidates = personal;
  }
  if (!candidates.length) {
    console.log("[web] Workspace page did not include a selectable workspace; skipping selection.");
    return { payload, workspaceId: null };
  }
  const workspaceUrl = getContinueUrl(payload) || `${authBase}/workspace`;
  console.log("[web] Select ChatGPT login workspace");
  for (let index = 0; index < candidates.length; index++) {
    const workspaceId = candidates[index].id;
    try {
      const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/workspace/select", {
        workspace_id: workspaceId,
      }, { referer: workspaceUrl });
      return { payload: data, workspaceId };
    } catch (error) {
      // Only an explicit workspace rejection permits fallback. Network errors,
      // challenges, server errors and session 401 must not silently change space.
      const message = String(error?.message || "");
      const unavailable = /\bHTTP (?:400|402|403|404)\b/.test(message)
        && /deactivated_workspace|(?:workspace|account|organization)[_ -](?:deactivated|disabled|removed|deleted|not[_ -]found|unavailable|access[_ -]denied)|not[_ -](?:a[_ -])?member/i.test(message);
      if (!unavailable || index === candidates.length - 1) throw error;
      // Remember the explicit rejection for this client/login only. A stale
      // discovery response must not select the rejected team again after fallback.
      (client.unavailableLoginWorkspaceIds ||= new Set()).add(workspaceId);
    }
  }
}

async function loadWorkspaceSelectionPage(client, { authBase, payload, opened, verifiedWorkspaceId, requestedWorkspaceId }) {
  const target = new URL(getContinueUrl(payload) || "/workspace", authBase);
  if (target.origin !== new URL(authBase).origin) throw new Error("WORKSPACE_SELECTION_ORIGIN_INVALID: Workspace page origin does not match the active flow");
  if (hasWorkspace(payload)) return payload;
  let page = opened || await client.follow(target.href, { referer: target.href, allowedOrigin: target.origin });
  assertWebAuthPageNotChallenge(page);
  if (new URL(page.finalUrl).origin !== target.origin) throw new Error("WORKSPACE_SELECTION_ORIGIN_INVALID: Workspace page origin does not match the active flow");
  // The accounts API already proved this explicitly selected workspace usable.
  // Preserve page/challenge/origin checks even when its HTML omits the list.
  let session = workspaceSessionFromHtml(page.last?.text || "");
  for (let attempt = 0; !session && requestedWorkspaceId && attempt < 2; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    page = await client.follow(target.href, { referer: target.href, allowedOrigin: target.origin });
    assertWebAuthPageNotChallenge(page);
    if (new URL(page.finalUrl).origin !== target.origin) throw new Error("WORKSPACE_SELECTION_ORIGIN_INVALID: Workspace page origin does not match the active flow");
    session = workspaceSessionFromHtml(page.last?.text || "");
  }
  // This is a requested candidate, never proof of membership. The authenticated
  // selection endpoint must accept it, then identifyWebPlan verifies the result.
  session ||= (verifiedWorkspaceId || requestedWorkspaceId) ? { workspaces: [{ id: verifiedWorkspaceId || requestedWorkspaceId }] } : null;
  if (!session) throw new Error("WORKSPACE_SELECTION_UNAVAILABLE: Workspace page did not include selectable workspaces");
  return { ...payload, continue_url: page.finalUrl, page: { type: "workspace" }, "oai-client-auth-session": session };
}

async function verifyPassword(client, { authBase, rl, deviceId, password, referer }) {
  let nextPassword = password;
  for (;;) {
    const value = nextPassword || (await ask(rl, "Password (q=quit): "));
    nextPassword = "";
    if (!value || value.toLowerCase() === "q") throw new Error("Stopped before password validation");
    try {
      const sentinelHeaders = await createSentinelHeaders(client, {
        authBase,
        deviceId,
        flow: "password_verify",
      });
      const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/password/verify", {
        password: value,
      }, { referer, headers: sentinelHeaders });
      console.log("[ok] Password accepted");
      return data;
    } catch (error) {
      if (!isRejectedPasswordError(error)) throw error;
      console.log("[warn] Password was rejected. Enter it again, or q to quit.");
    }
  }
}

async function completeTotpMfaIfNeeded(client, { authBase, rl, deviceId, payload, totpSecret, referer }) {
  if (!isMfaChallengePayload(payload)) return payload;
  const factor = pickTotpFactor(payload);
  if (!factor?.id) throw new Error("2FA is required, but the response does not contain a TOTP factor ID");

  console.log("[mfa] TOTP 2FA challenge reached.");
  await authJsonStep(client, authBase, "POST", "/api/accounts/mfa/issue_challenge", {
    type: "totp",
    id: factor.id,
    force_fresh_challenge: false,
  }, { referer });

  let code;
  let generatedFromSecret = false;
  if (totpSecret) {
    code = generateTotp(totpSecret);
    generatedFromSecret = true;
    console.log("[mfa] Generated a 6-digit code from the configured 2FA key.");
  } else {
    code = await askTotpOtp(rl);
  }
  const challengeUrl = getContinueUrl(payload) || `${authBase}/mfa-challenge/${factor.id}`;
  for (;;) {
    try {
      const sentinelHeaders = await createSentinelHeaders(client, {
        authBase,
        deviceId,
        flow: "password_verify",
      });
      const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/mfa/verify", {
        type: "totp",
        id: factor.id,
        code,
      }, { referer: challengeUrl, headers: sentinelHeaders });
      console.log("[ok] 2FA verification accepted");
      return data;
    } catch (error) {
      if (!isRejectedTotpError(error)) throw error;
      console.log(
        generatedFromSecret
          ? "[warn] The code generated from the configured 2FA key was rejected; enter a current code manually."
          : "[warn] The 2FA code was rejected; enter a new code.",
      );
      generatedFromSecret = false;
      code = await askTotpOtp(rl);
    }
  }
}

function isRejectedPasswordError(error) {
  return /(?:invalid|incorrect|wrong)[_\s-]*password|password[_\s-]*(?:invalid|incorrect|wrong)/i.test(
    String(error?.message || ""),
  );
}

function isRejectedTotpError(error) {
  return /(?:invalid|incorrect|wrong)[_\s-]*(?:totp|otp|code)|(?:totp|otp|code)[_\s-]*(?:invalid|incorrect|wrong)/i.test(
    String(error?.message || ""),
  );
}

function isPasswordLoginPage(url) {
  try {
    return new URL(url).pathname === "/log-in/password";
  } catch {
    return false;
  }
}

function assertWebAuthPageNotChallenge(page) {
  const html = page.last?.text || "";
  const title = /<title[^>]*>(.*?)<\/title>/is.exec(html)?.[1] || "";
  const mitigated = page.last?.res?.headers?.get?.("cf-mitigated") || page.last?.res?.headers?.get?.("x-cf-mitigated") || "";
  if (/challenge/i.test(mitigated) || /just a moment|checking your browser|verify you are human/i.test(title)
    || /<form\b[^>]*\bid\s*=\s*["']challenge-form["']/i.test(html)) {
    throw new Error("WEB_AUTH_CHALLENGE_REQUIRED: Authentication returned a verification interstitial, not a password or email OTP form");
  }
}

function isEmailVerificationPage(url) {
  try {
    return new URL(url).pathname === "/email-verification";
  } catch {
    return false;
  }
}

function hasChatgptSessionCookie(client, chatgptBase) {
  const names = client.jar.namesFor(`${chatgptBase}/`);
  // NextAuth splits large session cookies into .0, .1, ... chunks. Their
  // presence only admits the callback; token/email/workspace checks still run.
  return names.includes("__Secure-next-auth.session-token") || names.includes("__Secure-next-auth.session-token.0");
}

function isCompletedChatgptLoginPage(url, chatgptBase, client) {
  try {
    const current = new URL(url);
    const expected = new URL(chatgptBase);
    return current.origin === expected.origin
      && current.pathname === "/"
      && hasChatgptSessionCookie(client, chatgptBase);
  } catch {
    return false;
  }
}

function isMfaChallengePayload(payload) {
  if (payload?.page?.type === "mfa_challenge") return true;
  try {
    return new URL(getContinueUrl(payload)).pathname.startsWith("/mfa-challenge/");
  } catch {
    return false;
  }
}

function isWorkspaceSelectionPayload(payload) {
  if (payload?.page?.type === "workspace") return true;
  try {
    return new URL(getContinueUrl(payload)).pathname === "/workspace";
  } catch {
    return false;
  }
}

function isAccountProfileRequired(payload) {
  if (payload?.page?.type === "about_you") return true;
  try {
    return new URL(getContinueUrl(payload)).pathname === "/about-you";
  } catch {
    return false;
  }
}

async function completeAccountProfileIfNeeded(client, { authBase, deviceId, payload }) {
  if (!isAccountProfileRequired(payload)) return payload;

  const profile = generateAccountProfile();
  const profileUrl = getContinueUrl(payload) || `${authBase}/about-you`;
  console.log(
    `[profile] Account profile is incomplete; generating a name and an age between ${PROFILE_MIN_AGE} and ${PROFILE_MAX_AGE}.`,
  );
  console.log("[sentinel] Requesting a fresh security token for account profile creation.");
  let sentinelHeaders;
  try {
    const tokens = await dynamicSentinelTokens(client, {
      authBase,
      deviceId,
      flow: "oauth_create_account",
    });
    sentinelHeaders = {
      "openai-sentinel-token": tokens.token,
      ...(tokens.soToken ? { "openai-sentinel-so-token": tokens.soToken } : {}),
    };
    console.log(`[sentinel] Dynamic SDK token ready${tokens.soToken ? " with Session Observer token" : " without Session Observer token"}.`);
  } catch (error) {
    throw new Error(
      `[profile-security-check-required] Could not generate the Sentinel security token: ${error.message}`,
    );
  }

  let data;
  try {
    ({ data } = await authJsonStep(
      client,
      authBase,
      "POST",
      "/api/accounts/create_account",
      profile,
      {
        referer: profileUrl,
        headers: sentinelHeaders,
      },
    ));
  } catch (error) {
    if (/registration_disallowed/i.test(String(error?.message || ""))) {
      throw new Error(
        "[profile-security-check-required] Account profile creation was rejected after Sentinel verification.",
      );
    }
    throw error;
  }
  if (isAccountProfileRequired(data)) {
    throw new Error("ACCOUNT_PROFILE_REQUIRED: Account profile submission did not advance the login flow.");
  }
  const continueUrl = getContinueUrl(data);
  let profileCompleted = data?.page?.type === "external_url";
  try {
    const target = new URL(continueUrl);
    const authHost = new URL(authBase).hostname;
    const expectedHost = authHost === "auth.openai.com" ? "chatgpt.com" : authHost;
    profileCompleted = profileCompleted
      && target.hostname === expectedHost
      && target.pathname === "/api/auth/callback/openai";
  } catch {
    profileCompleted = false;
  }
  if (!profileCompleted) {
    throw new Error("ACCOUNT_PROFILE_RESULT_INVALID: Profile submission did not return the ChatGPT callback.");
  }
  console.log("[ok] Account profile completed");
  return data;
}

function generateAccountProfile(now = new Date()) {
  const firstName = PROFILE_FIRST_NAMES[crypto.randomInt(PROFILE_FIRST_NAMES.length)];
  const lastName = PROFILE_LAST_NAMES[crypto.randomInt(PROFILE_LAST_NAMES.length)];
  return {
    name: `${firstName} ${lastName}`,
    birthdate: generateBirthdate(PROFILE_MIN_AGE, PROFILE_MAX_AGE, now),
  };
}

function generateBirthdate(minAge, maxAge, now) {
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const latest = new Date(todayUtc);
  latest.setUTCFullYear(latest.getUTCFullYear() - minAge);

  const earliest = new Date(todayUtc);
  earliest.setUTCFullYear(earliest.getUTCFullYear() - maxAge - 1);
  earliest.setUTCDate(earliest.getUTCDate() + 1);

  const dayMs = 24 * 60 * 60 * 1000;
  const dayCount = Math.floor((latest.getTime() - earliest.getTime()) / dayMs);
  const selected = new Date(earliest.getTime() + crypto.randomInt(dayCount + 1) * dayMs);
  return selected.toISOString().slice(0, 10);
}

function pickTotpFactor(payload) {
  const session = payload?.["oai-client-auth-session"] || {};
  const factors = [
    ...(Array.isArray(session.mfa_challenge_factors) ? session.mfa_challenge_factors : []),
    ...(Array.isArray(session.mfa_factors) ? session.mfa_factors : []),
  ];
  return factors.find((factor) => factor?.factor_type === "totp" && typeof factor.id === "string") || null;
}

async function askTotpOtp(rl) {
  for (;;) {
    const value = await ask(rl, "2FA OTP (6 digits, q=quit): ");
    if (value.toLowerCase() === "q") throw new Error("Stopped before 2FA validation");
    if (/^\d{6}$/.test(value)) return value;
    console.log("[warn] 2FA OTP should be exactly 6 digits.");
  }
}

function generateTotp(secret, timestamp = Date.now()) {
  const key = decodeBase32Secret(secret);
  const counter = BigInt(Math.floor(timestamp / 30_000));
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);
  const digest = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

function decodeBase32Secret(value) {
  const normalized = String(value || "").toUpperCase().replace(/[\s=]/g, "");
  if (!/^[A-Z2-7]{16,128}$/.test(normalized)) {
    throw new Error("2FA key must be a Base32 string containing only A-Z and 2-7");
  }
  let bits = "";
  for (const char of normalized) {
    const index = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(Number.parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

export async function identifyWebPlan(client, { chatgptBase, web = null, allowPersonalFallback = false, preferTeam = false, verifyTokenWorkspace = false, historyRoot, email }) {
  const { data: session } = await client.getJson("GET", `${chatgptBase}/api/auth/session`, { referer: `${chatgptBase}/` });
  const accessToken = session?.accessToken || session?.access_token;
  if (!accessToken) throw new Error("WEB_PLAN_UNAVAILABLE: 网页登录会话未返回访问令牌，请重新登录");
  let claims = {};
  try { claims = decodeJwtPayload(accessToken); } catch {}
  const tokenAccountId = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
  let payload;
  try {
    ({ data: payload } = await client.getJson("GET", `${chatgptBase}/backend-api/accounts/check/v4-2023-04-27`, {
      referer: `${chatgptBase}/`, headers: { authorization: `Bearer ${accessToken}` },
    }));
  } catch (error) {
    // /api/auth/session may keep returning a revoked token with HTTP 200.
    // A 401 from the authenticated workspace endpoint requires real sign-in.
    if (error.status === 401) throw new Error("WEB_LOGIN_TOKEN_REVOKED: Web 会话令牌已被拒绝，需要重新登录", { cause: error });
    if (isDeactivatedWorkspaceError(error)) throw new Error("WEB_LOGIN_WORKSPACE_UNAVAILABLE: Web 凭据绑定的空间已停用，需要重新登录", { cause: error });
    throw error;
  }
  if (historyRoot) await recordWorkspaceHistory(historyRoot, payload, email);
  const accounts = uniqueWorkspaceAccounts(payload).filter(a => !client.unavailableLoginWorkspaceIds?.has(a.id));
  const explicitId = web?.workspaceId || payload?.current_account_id;
  const currentId = explicitId || payload?.default_account_id || payload?.default_account || session?.account?.id
    || tokenAccountId;
  let selected = accounts.find((account) => (account.account_id || account.id) === currentId)
    || (!explicitId && accounts.length === 1 ? accounts[0] : null);
  const usable = isUsableWorkspaceAccount;
  if (preferTeam) {
    const teams = accounts.filter(a => usable(a) && isTeamWorkspaceAccount(a));
    selected = teams.find(a => a.id === currentId)
      || teams.find(a => a.id === tokenAccountId)
      || teams.sort((a, b) => a.id.localeCompare(b.id))[0]
      || selected;
  }
  let fallback = null;
  if (allowPersonalFallback && !usable(selected)) {
    const personal = accounts.filter(a => (a.structure === "personal" || a.kind === "personal") && usable(a));
    if (personal.length === 1) {
      const pinnedId = String(web?.workspaceId || "").trim();
      const reason = !pinnedId ? "unusable-selection"
        : accounts.some(a => (a.account_id || a.id) === pinnedId) ? "degraded" : "missing";
      fallback = { from: pinnedId || (currentId ? String(currentId) : null), to: personal[0].account_id || personal[0].id, reason };
      selected = personal[0];
    }
  }
  if (!usable(selected)) {
    throw new Error("WEB_PLAN_UNAVAILABLE: 未确认当前工作空间，已停止按 PlanType 选择代理");
  }
  const workspaceId = selected.account_id || selected.id;
  if (verifyTokenWorkspace) assertWebTokenWorkspace(accessToken, workspaceId);
  const planType = (tokenAccountId === workspaceId ? planTypeFromClaims(claims) : null)
    || normalizePlanType(selected.plan_type || selected.planType);
  if (!planType) throw new Error("WEB_PLAN_UNAVAILABLE: 当前工作空间未返回 PlanType");
  return { planType, workspaceId, ...(fallback ? { fallback } : {}) };
}

function assertWebTokenWorkspace(accessToken, workspaceId) {
  const tokenWorkspaceId = webTokenWorkspaceId(accessToken);
  if (tokenWorkspaceId && workspaceId && tokenWorkspaceId !== workspaceId) {
    throw new Error("WEB_LOGIN_WORKSPACE_MISMATCH: Web token 与选中空间不一致，需要重新登录后确认真实空间绑定");
  }
}

// The console owns the durable binding: report a workspace change so it can drop
// a dead team pin instead of pinning the same dead space on every attempt.
function reportWorkspaceFallback(fallback) {
  if (!fallback?.to) return;
  if (!process.connected || typeof process.send !== "function") return;
  try { process.send({ type: "workspace-fallback", ...fallback }, () => {}); } catch { /* telemetry must not interrupt login */ }
}

function requestCodexProxy(identity) {
  if (!process.send) throw new Error("CODEX_PROXY_CHANNEL: 分阶段代理需要由 toSub2 控制台启动");
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); process.off("message", onMessage); process.off("disconnect", onDisconnect); };
    const onDisconnect = () => { cleanup(); reject(new Error("CODEX_PROXY_CHANNEL: 控制台连接已断开")); };
    const onMessage = (message) => {
      if (message?.type !== "codex-proxy-response" || message.id !== id) return;
      cleanup();
      if (message.error) reject(new Error(`CODEX_PROXY_SELECTION: ${message.error}`));
      else resolve(message.route);
    };
    const timer = setTimeout(() => { cleanup(); reject(new Error("CODEX_PROXY_CHANNEL: 代理选择超时")); }, 120_000);
    process.on("message", onMessage);
    process.once("disconnect", onDisconnect);
    process.send({ type: "codex-proxy-request", id, ...identity }, (error) => { if (error) { cleanup(); reject(error); } });
  });
}

async function runCodexOauth(client, options) {
  if (options.codexAuthMode === "cli") {
    // The app-server owns PKCE and code exchange. Save only the reusable Web
    // checkpoint: an interrupted CLI process must start a fresh OAuth session.
    await options.saveCheckpoint?.("email_verified", {});
    const cliExport = await runCliOAuth({ ...(typeof options.cliOptions === "function" ? options.cliOptions() : options.cliOptions),
      expectedEmail: options.expectedEmail, workspaceId: options.currentWorkspaceId,
      authorize: (authUrl, session) => followCodexAuthorization(client,
        { ...options, codexRedirectUri: session.redirectUri, saveCheckpoint: undefined }, authUrl, session) });
    return { provider: "cli", cliExport };
  }
  if (options.codexAuthMode === "sub2api") {
    const oauth = await generateSub2ApiOAuth(options.sub2ApiOAuth, options);
    const { authUrl, ...session } = oauth;
    return followCodexAuthorization(client, { ...options, codexRedirectUri: oauth.redirectUri }, authUrl, session);
  }
  const codeVerifier = base64Url(crypto.randomBytes(48));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const state = base64Url(crypto.randomBytes(24));
  const parameters = new URLSearchParams({
    client_id: options.codexClientId,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    codex_cli_simplified_flow: "true",
    id_token_add_organizations: "true",
    redirect_uri: options.codexRedirectUri,
    response_type: "code",
    scope: CODEX_OAUTH_SCOPE,
    originator: process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE || options.codexOriginator || DEFAULT_CODEX_ORIGINATOR,
    state,
  });
  if (options.allowedWorkspaceIds?.length) {
    parameters.set("allowed_workspace_id", options.allowedWorkspaceIds.join(","));
  }
  if (options.currentWorkspaceId) {
    parameters.set("current_workspace_id", options.currentWorkspaceId);
    if (options.loginHint) parameters.set("login_hint", options.loginHint);
    if (options.connection) parameters.set("connection", options.connection);
  }
  const authUrl = `${options.authBase}/oauth/authorize?${parameters}`;

  return followCodexAuthorization(client, options, authUrl, { codeVerifier, state, redirectUri: options.codexRedirectUri });
}

async function followCodexAuthorization(client, options, authUrl, session) {
  const { state } = session;

  const requestedAt = new Date().toISOString();
  const authorized = await client.follow(authUrl);
  if (isLocalCallback(authorized.finalUrl)) {
    validateCodexCallback(authorized.finalUrl, { redirectUri: options.codexRedirectUri, expectedState: state });
    const result = { ...session, callbackUrl: authorized.finalUrl, state, redirectUri: options.codexRedirectUri };
    await options.saveCheckpoint?.("callback_ready", { oauth: result });
    return result;
  }
  if (isPhoneBindingUrl(authorized.finalUrl) && new URL(authorized.finalUrl).origin === new URL(options.authBase).origin) {
    return continueSelectedCodexAuthorization(client, options,
      { page: { type: "add_phone" }, continue_url: authorized.finalUrl },
      { ...session, state, redirectUri: options.codexRedirectUri });
  }
  if (isWorkspaceSelectionPayload({ continue_url: authorized.finalUrl })) {
    const current = await loadWorkspaceSelectionPage(client, { authBase: options.authBase,
      payload: { continue_url: authorized.finalUrl }, opened: authorized,
      verifiedWorkspaceId: options.verifiedWorkspaceId === options.currentWorkspaceId ? options.verifiedWorkspaceId : null });
    return continueSelectedCodexAuthorization(client, options, current, { ...session, state, redirectUri: options.codexRedirectUri });
  }

  if (isAuthLoginPage(authorized.finalUrl)) {
    const current = await continueCodexLogin(client, options, session, { url: authorized.finalUrl, emailOtpRequestedAt: requestedAt });
    return continueSelectedCodexAuthorization(client, options, current, { ...session, state, redirectUri: options.codexRedirectUri });
  }
  const html = authorized.last?.text || "";
  const sessionId = extractFirstSessionId(html);
  if (!sessionId) {
    throw new Error(
      "CODEX_AUTH_PAGE_UNSUPPORTED: Codex 授权页未返回可选账号；Web 会话状态保持不变，请检查授权反馈。",
    );
  }
  if (options.debugAuth || client.verbose) {
    console.log(`[debug] selected account session_id: ${maskSessionId(sessionId)}`);
  }

  const { data: selected } = await authJsonStep(client, options.authBase, "POST", "/api/accounts/session/select", {
    session_id: sessionId,
  }, { referer: `${options.authBase}/choose-an-account` });
  const addPhoneUrl = getContinueUrl(selected);
  const oauth = { ...session, state, sessionId, addPhoneUrl, redirectUri: options.codexRedirectUri };
  if (options.debugAuth) {
    logAuthSnapshot(client, "session/select", `${options.authBase}/api/accounts/session/select`, HAR_ADD_PHONE_COOKIE_NAMES);
    console.log(`[debug] session/select continue_url: ${addPhoneUrl || "<none>"}`);
  }

  return continueSelectedCodexAuthorization(client, options, selected, oauth);
}

async function continueSelectedCodexAuthorization(client, options, initial, oauth) {
  let current = initial;
  const next = getContinueUrl(current);
  if (isAuthLoginPage(next) || isEmailOtpSendPayload(current)) {
    current = await continueCodexLogin(client, options, oauth, { url: next, payload: current });
  }
  if (isWorkspaceSelectionPayload(current)) current = await loadWorkspaceSelectionPage(client, {
    authBase: options.authBase, payload: current,
    verifiedWorkspaceId: options.verifiedWorkspaceId === options.currentWorkspaceId ? options.verifiedWorkspaceId : null });
  if (isPhoneBindingRequired(current)) {
    oauth = { ...oauth, addPhoneUrl: getContinueUrl(current) || `${options.authBase}/add-phone` };
    await options.saveCheckpoint?.("phone_required", { oauth });
    current = await bindPhoneIfNeeded(client, { ...options, checkpointOauth: oauth }, current, oauth.addPhoneUrl);
  } else if (hasWorkspace(current)) {
    console.log("[4/5] Existing workspace/session selected; phone binding was not requested");
  } else if (isLocalCallback(getContinueUrl(current))) {
    console.log("[4/5] Account selected; phone binding and workspace selection were not requested");
  } else {
    throw unexpectedSessionSelectionError(current);
  }

  await options.saveCheckpoint?.("oauth_continue", { oauth: { ...oauth, current } });
  return finishCodexOauth(client, options, current, oauth);
}

// ChatGPT Web and the OAuth authorization server have independent login state.
// Complete the latter in its original state/PKCE context instead of discarding
// a verified Web session and starting a second ChatGPT login.
async function continueCodexLogin(client, options, oauth, login) {
  console.log("[codex-auth-login] Codex requires its own sign-in; preserving the saved Web session.");
  let current = login.payload || null;
  let url = login.url;
  let emailOtpRequestedAt = login.emailOtpRequestedAt || new Date().toISOString();
  let emailSent = false;
  const authOrigin = new URL(options.authBase).origin;
  for (let step = 0; step < 8; step++) {
    const target = new URL(url, options.authBase);
    if (isLocalCallback(target.href)) {
      validateCodexCallback(target.href, { redirectUri: options.codexRedirectUri, expectedState: oauth.state });
      return { continue_url: target.href };
    }
    if (target.origin !== authOrigin) throw new Error("CODEX_AUTH_ORIGIN_INVALID: Codex 验证页面来源不匹配");
    if (current && (isPhoneBindingRequired(current) || hasWorkspace(current) || isWorkspaceSelectionPayload(current))) return current;
    await options.saveCheckpoint?.("oauth_login", { oauth: { ...oauth, login: { url: target.href, payload: current, emailOtpRequestedAt } } });
    const stepStartedAt = new Date().toISOString();
    try {
      if (isEmailOtpSendPayload(current)) {
        if (emailSent) throw new Error("CODEX_AUTH_VERIFICATION_INCOMPLETE: Email verification did not advance after sending the code");
        const method = String(current.method || "GET").toUpperCase();
        if (target.pathname !== "/api/accounts/email-otp/send" || !["GET", "POST"].includes(method)) throw new Error("CODEX_AUTH_EMAIL_SEND_INVALID: Unrecognized email verification request");
        ({ data: current } = await client.getJson(method, target.href, { origin: options.authBase, referer: `${options.authBase}/choose-an-account`, ...(method === "POST" ? { json: {} } : {}) }));
        emailSent = true;
      } else if (target.pathname === "/log-in" || target.pathname === "/log-in-or-create-account") {
        if (!options.expectedEmail) throw new Error("CODEX_AUTH_EMAIL_REQUIRED: Codex 登录缺少账号邮箱");
        const headers = await createSentinelHeaders(client, { authBase: options.authBase, deviceId: client.browserIdentity?.deviceId || client.jar.value("oai-did", options.authBase), flow: "authorize_continue" });
        ({ data: current } = await authJsonStep(client, options.authBase, "POST", "/api/accounts/authorize/continue", {
          username: { kind: "email", value: options.expectedEmail },
        }, { referer: target.href, headers }));
      } else if (isPasswordLoginPage(target.href)) {
        console.log("[3/5] Password login page reached.");
        current = await verifyPassword(client, { authBase: options.authBase, rl: options.rl,
          deviceId: client.browserIdentity?.deviceId, password: options.password, referer: target.href });
      } else if (isEmailVerificationPage(target.href)) {
        console.log(`[email-otp-requested-at] ${emailOtpRequestedAt}`);
        console.log("[3/5] Email OTP page reached. Enter code, or type r to resend.");
        current = await verifyEmailOtp(client, { authBase: options.authBase, rl: options.rl,
          deviceId: client.browserIdentity?.deviceId, referer: target.href });
      } else if (!isMfaChallengePayload(current)) {
        throw new Error(`CODEX_AUTH_PAGE_UNSUPPORTED: Codex 登录需要处理 ${target.pathname}；Web 会话状态保持不变`);
      }
      current = await completeTotpMfaIfNeeded(client, { authBase: options.authBase, rl: options.rl,
        deviceId: client.browserIdentity?.deviceId, payload: current, totpSecret: options.totpSecret, referer: target.href });
      if (!isEmailVerificationPage(target.href)) emailOtpRequestedAt = stepStartedAt;
    } catch (error) {
      if (/invalid_state|invalid_auth_step|no longer valid|session.+(?:invalid|expired)/i.test(error.message || "")) {
        // The next explicit retry should generate a new OAuth state, not
        // resume an already-rejected one or discard the separate Web login.
        await options.saveCheckpoint?.("email_verified", {});
        throw new Error("CODEX_AUTH_RESTART_REQUIRED: 本次 Codex 授权上下文已失效，请重新开始授权；这不表示 Web 会话失效");
      }
      throw error;
    }
    url = getContinueUrl(current);
    if (!url) throw new Error("CODEX_AUTH_CONTINUATION_MISSING: Codex 验证未返回下一步；Web 会话状态保持不变");
    // Do not send credentials to a continuation merely because the provider
    // returned it: validate the origin before both navigation and submission.
    const next = new URL(url, options.authBase);
    if (!isLocalCallback(next.href) && next.origin !== authOrigin) throw new Error("CODEX_AUTH_ORIGIN_INVALID: Codex 下一步页面来源不匹配");
    url = next.href;
    if (isPhoneBindingRequired(current) || hasWorkspace(current) || isWorkspaceSelectionPayload(current) || isEmailOtpSendPayload(current) || isLocalCallback(url)) continue;
    const opened = await client.follow(url, { referer: target.href });
    url = opened.finalUrl;
    if (new URL(url).origin !== authOrigin && !isLocalCallback(url)) throw new Error("CODEX_AUTH_ORIGIN_INVALID: Codex 验证跳转来源不匹配");
    const selectedSessionId = extractFirstSessionId(opened.last?.text || "");
    if (selectedSessionId && /\/(?:choose-an-account|choose-account)$/.test(new URL(url).pathname)) {
      const selected = await authJsonStep(client, options.authBase, "POST", "/api/accounts/session/select", { session_id: selectedSessionId }, { referer: url });
      current = selected.data;
      url = getContinueUrl(current);
      if (!url) throw new Error("CODEX_AUTH_CONTINUATION_MISSING: Codex 账号选择未返回下一步");
    }
  }
  throw new Error("CODEX_AUTH_STEP_LIMIT: Codex 验证步骤重复，已停止自动重试；Web 会话状态保持不变");
}

function isEmailOtpSendPayload(payload) {
  if (payload?.page?.type === "email_otp_send") return true;
  try { return new URL(getContinueUrl(payload)).pathname === "/api/accounts/email-otp/send"; }
  catch { return false; }
}

async function resumeCodexOauth(client, options, checkpoint) {
  if (options.codexAuthMode === "cli" || checkpoint.oauth?.provider === "cli") return runCodexOauth(client, options);
  if (checkpoint.stage === "email_verified") {
    console.log("[resume] Email login is still available; starting Codex OAuth without a new email code.");
    return runCodexOauth(client, options);
  }

  const oauth = checkpoint.oauth || {};
  const remote = oauth.provider === "sub2api";
  if ((options.codexAuthMode === "sub2api") !== remote
    || (remote && oauth.sub2ApiBackend !== sub2ApiOAuthIdentity(options.sub2ApiOAuth))) {
    console.log("[resume] OAuth provider or backend changed; starting a new authorization with the saved login session.");
    return runCodexOauth(client, options);
  }
  if ((!remote && !oauth.codeVerifier) || (remote && !oauth.sub2ApiSessionId) || !oauth.state) throw new Error("CHECKPOINT_INVALID: missing OAuth session state");
  // Before redirectUri was recorded, the protocol's fixed default was localhost.
  if (!oauth.redirectUri) {
    oauth.redirectUri = isLocalCallback(oauth.callbackUrl)
      ? new URL(oauth.callbackUrl).origin + new URL(oauth.callbackUrl).pathname
      : options.legacyCodexRedirectUri || "http://localhost:1455/auth/callback";
  }
  if (checkpoint.stage === "oauth_login" && oauth.login) {
    const { login, ...session } = oauth;
    const resumedOptions = { ...options, codexRedirectUri: oauth.redirectUri };
    const current = await continueCodexLogin(client, resumedOptions, session, login);
    return continueSelectedCodexAuthorization(client, resumedOptions, current, session);
  }
  if (checkpoint.stage === "callback_ready" && oauth.callbackUrl) {
    const redirectUri = oauth.redirectUri;
    validateCodexCallback(oauth.callbackUrl, { redirectUri, expectedState: oauth.state });
    return {
      ...oauth,
      callbackUrl: oauth.callbackUrl,
      ...(oauth.codeVerifier ? { codeVerifier: oauth.codeVerifier } : {}),
      state: oauth.state,
      redirectUri,
      workspaceId: oauth.workspaceId || null,
    };
  }

  if (checkpoint.stage === "oauth_continue" && oauth.current) {
    return finishCodexOauth(client, options, oauth.current, oauth);
  }

  if (["phone_required", "phone_otp"].includes(checkpoint.stage)) {
    if (!isPhoneBindingUrl(oauth.addPhoneUrl)) {
      throw new Error("SESSION_SELECTION_INVALID: saved phone checkpoint does not point to an add-phone page");
    }
    console.log("[resume] Email verification already completed; continuing phone binding.");
    const current = await bindPhoneIfNeeded(
      client,
      {
        ...options,
        checkpointOauth: oauth,
        resumePhone: checkpoint.stage === "phone_otp"
          ? { phone: oauth.phone, phoneReferer: oauth.phoneReferer }
          : null,
      },
      null,
      oauth.addPhoneUrl,
    );
    await options.saveCheckpoint?.("oauth_continue", { oauth: { ...oauth, current, phone: null, phoneReferer: null } });
    return finishCodexOauth(client, options, current, oauth);
  }

  throw new Error(`CHECKPOINT_INVALID: unsupported stage ${checkpoint.stage || "unknown"}`);
}

async function finishCodexOauth(client, options, initial, oauth) {
  let current = initial;

  // An already-issued callback has completed authorization; its workspace was
  // constrained in the authorize URL and must not be selected a second time.
  const workspaceId = isLocalCallback(getContinueUrl(current)) ? null : options.currentWorkspaceId || pickWorkspaceId(current);
  if (workspaceId) {
    console.log("[5/5] Select workspace");
    const consentUrl = getContinueUrl(current);
    const consentReferer = consentUrl || `${options.authBase}/sign-in-with-chatgpt/codex/consent`;
    const selectedWorkspace = await authJsonStep(client, options.authBase, "POST", "/api/accounts/workspace/select", {
      workspace_id: workspaceId,
    }, { referer: consentReferer });
    current = selectedWorkspace.data;
  }

  const continued = await continueFlow(client, current);
  const result = {
    ...oauth,
    callbackUrl: continued?.finalUrl || current?.continue_url || null,
    ...(oauth.codeVerifier ? { codeVerifier: oauth.codeVerifier } : {}),
    state: oauth.state,
    redirectUri: oauth.redirectUri || options.codexRedirectUri,
    workspaceId: workspaceId || null,
  };
  validateCodexCallback(result.callbackUrl, { redirectUri: result.redirectUri, expectedState: result.state });
  await options.saveCheckpoint?.("callback_ready", { oauth: result });
  return result;
}

async function bindPhoneIfNeeded(client, options, current, addPhoneUrl) {
  console.log("[4/5] Phone binding is required");
  const addPhonePageUrl = addPhoneUrl || `${options.authBase}/add-phone`;
  const addPhoneReferer = await prepareAddPhonePage(client, addPhonePageUrl);
  if (options.debugAuth) {
    console.log(`[debug] add-phone referer: ${addPhoneReferer}`);
    logAuthSnapshot(client, "before add-phone/send", `${options.authBase}/api/accounts/add-phone/send`, HAR_ADD_PHONE_COOKIE_NAMES);
    const sessionKeys = Object.keys(current?.["oai-client-auth-session"] || {});
    console.log(`[debug] session keys: ${sessionKeys.join(", ")}`);
  }

  let nextPhone = options.phone || "";
  let resumePhone = options.resumePhone || null;
  for (;;) {
    let phone;
    let phoneReferer;
    if (resumePhone?.phone && resumePhone?.phoneReferer) {
      phone = resumePhone.phone;
      phoneReferer = resumePhone.phoneReferer;
      resumePhone = null;
      console.log(`[resume] Continue waiting for the SMS sent to ${phone}.`);
    } else {
      phone = nextPhone || (await ask(options.rl, "Phone number, E.164 format (p=quit): "));
      nextPhone = "";
      if (!phone || phone.toLowerCase() === "p" || phone.toLowerCase() === "q") {
        throw new Error("Stopped before phone binding");
      }

      const sent = await trySendPhoneOtp(client, options.authBase, phone, addPhoneReferer);
      if (!sent.ok) {
        if (isInvalidPhoneAuthorizationStepError(sent.message)) {
          throw new Error(sent.message);
        }
        console.log(`[warn] Could not send SMS to ${phone}: ${sent.message}`);
        console.log("[info] Enter another phone number, or q to quit.");
        continue;
      }
      const phoneUrl = getContinueUrl(sent.data);
      phoneReferer = phoneUrl || `${options.authBase}/phone-verification`;
      await options.saveCheckpoint?.("phone_otp", {
        oauth: { ...options.checkpointOauth, phone, phoneReferer },
      });
    }
    for (;;) {
      const phoneCode = await ask(options.rl, "Phone OTP (r=resend, p=change phone, q=quit): ");
      const lower = phoneCode.toLowerCase();
      if (lower === "q") throw new Error("Stopped before phone OTP validation");
      if (lower === "p") {
        console.log("[info] Change phone number.");
        await options.saveCheckpoint?.("phone_required", { oauth: options.checkpointOauth });
        break;
      }
      if (lower === "r") {
        const resent = await trySendPhoneOtp(client, options.authBase, phone, addPhoneReferer);
        if (resent.ok) {
          console.log("[ok] SMS resend request accepted.");
        } else {
          console.log(`[warn] SMS resend failed: ${resent.message}`);
          console.log("[info] Use p to change phone number, or q to quit.");
        }
        continue;
      }
      if (!/^\d{4,8}$/.test(phoneCode)) {
        console.log("[warn] Phone OTP should be digits, or type r/p/q.");
        continue;
      }

      const validated = await tryValidatePhoneOtp(client, options.authBase, phoneCode, phoneReferer);
      if (validated.ok) {
        if (options.credentialHistoryRoot || process.env.TOSUB2_CREDENTIAL_HISTORY_ROOT) await recordAcceptedPhone(options.credentialHistoryRoot || process.env.TOSUB2_CREDENTIAL_HISTORY_ROOT, {
          phone, email: options.expectedEmail, runId: options.credentialHistoryRunId || process.env.TOSUB2_LOGIN_RUN_ID,
        });
        console.log("[ok] Phone OTP validated");
        return validated.data;
      }
      if (isExpiredCheckpointError(new Error(validated.message))) {
        throw new Error(validated.message);
      }

      console.log(`[warn] Phone OTP validation failed: ${validated.message}`);
      console.log("[info] Enter another code, r to resend, p to change phone, or q to quit.");
    }
  }
}

async function trySendPhoneOtp(client, authBase, phone, referer) {
  const primary = await postAddPhoneSend(client, authBase, phone, referer, {
    phone_number: phone,
    channel: "sms",
  });
  if (primary.ok) return primary;

  if (shouldRetryAddPhoneWithoutChannel(primary.message)) {
    const fallback = await postAddPhoneSend(client, authBase, phone, referer, {
      phone_number: phone,
    });
    if (fallback.ok) {
      console.log("[info] add-phone/send accepted without channel field.");
      return fallback;
    }
    return {
      ok: false,
      message: `${primary.message}; fallback without channel also failed: ${fallback.message}`,
    };
  }

  return primary;
}

async function postAddPhoneSend(client, authBase, phone, referer, payload) {
  try {
    const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/add-phone/send", payload, { referer });
    return { ok: true, data };
  } catch (error) {
    if (isProxyRiskControlError(error)) throw error;
    return { ok: false, message: error.message };
  }
}

async function tryValidatePhoneOtp(client, authBase, code, referer) {
  try {
    const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/phone-otp/validate", {
      code,
    }, { referer });
    return { ok: true, data };
  } catch (error) {
    if (isProxyRiskControlError(error)) throw error;
    return { ok: false, message: error.message };
  }
}

async function authJsonStep(client, authBase, method, pathname, body, options = {}) {
  return client.getJson(method, `${authBase}${pathname}`, {
    origin: authBase,
    referer: options.referer || `${authBase}/`,
    headers: options.headers,
    json: body,
  });
}

async function prepareAddPhonePage(client, addPhoneUrl) {
  const opened = await client.follow(addPhoneUrl, { referer: addPhoneUrl });
  return opened.finalUrl || addPhoneUrl;
}

async function buildSub2apiOauthExport({
  authBase,
  callbackUrl,
  codeVerifier,
  clientId,
  redirectUri,
  expectedState,
  accountName,
  concurrency,
  priority,
  rateMultiplier,
  transport,
  sub2ApiOAuth,
  oauth,
}) {
  if (oauth?.provider === "cli" && oauth.cliExport) {
    const result = structuredClone(oauth.cliExport);
    if (accountName) result.account.name = accountName;
    if (concurrency) result.account.concurrency = Number(concurrency);
    if (priority) result.account.priority = Number(priority);
    if (rateMultiplier) result.account.rate_multiplier = Number(rateMultiplier);
    result.data.accounts = [result.account];
    return result;
  }
  const code = validateCodexCallback(callbackUrl, { redirectUri, expectedState });

  const tokenSet = sub2ApiOAuth ? await exchangeSub2ApiOAuth(sub2ApiOAuth, oauth, code) : await exchangeOAuthCode({
    authBase,
    clientId,
    code,
    codeVerifier,
    redirectUri,
    transport,
  });

  const claims = tokenSet.id_token ? decodeJwtPayload(tokenSet.id_token) : {};
  const authClaims = claims["https://api.openai.com/auth"] || {};
  const planType = tokenSet.plan_type || planTypeFromClaims(claims) || planTypeFromJwt(tokenSet.access_token);
  const email = tokenSet.email || claims.email || "";
  if (sub2ApiOAuth && !email) throw new Error("SUB2API_OAUTH_RESPONSE: 号池凭据缺少邮箱，已停止保存");
  if (sub2ApiOAuth && oauth.expectedEmail && email.toLowerCase() !== oauth.expectedEmail.toLowerCase()) {
    throw new Error("SUB2API_OAUTH_ACCOUNT: 返回的凭据与登录账号邮箱不一致");
  }
  const chatgptAccountId = sub2ApiOAuth
    ? tokenSet.chatgpt_account_id || authClaims.chatgpt_account_id || claims.sid || ""
    : claims.sid || "";
  const chatgptUserId = sub2ApiOAuth
    ? tokenSet.chatgpt_user_id || authClaims.chatgpt_user_id || authClaims.user_id || claims.sub || ""
    : authClaims.user_id || claims.sub || "";
  const account = {
    name: accountName || buildAccountName(email),
    platform: "openai",
    type: "oauth",
    credentials: {
      access_token: tokenSet.access_token,
      chatgpt_account_id: chatgptAccountId,
      email,
      id_token: tokenSet.id_token,
      refresh_token: tokenSet.refresh_token,
      ...(sub2ApiOAuth ? { client_id: tokenSet.client_id || clientId,
        ...(tokenSet.expires_at ? { expires_at: tokenSet.expires_at } : {}) } : {}),
      ...(planType ? { plan_type: planType } : {}),
    },
    extra: {
      account_id: chatgptAccountId,
      chatgpt_account_id: chatgptAccountId,
      chatgpt_user_id: chatgptUserId,
      client_id: tokenSet.client_id || clientId,
      email,
      ...(planType ? { plan_type: planType } : {}),
      openai_long_context_billing_enabled: false,
      openai_oauth_responses_websockets_v2_enabled: false,
      openai_oauth_responses_websockets_v2_mode: "off",
      privacy_mode: tokenSet.privacy_mode || "training_set_failed",
      ...(tokenSet.organization_id ? { organization_id: tokenSet.organization_id } : {}),
    },
    concurrency: Number(concurrency || 10),
    priority: Number(priority || 1),
    rate_multiplier: Number(rateMultiplier || 1),
    auto_pause_on_expired: true,
  };

  return {
    account,
    data: {
      type: "sub2api-data",
      version: 1,
      exported_at: new Date().toISOString(),
      proxies: [],
      accounts: [account],
    },
  };
}

function validateCodexCallback(callbackUrl, { redirectUri, expectedState }) {
  const callback = new URL(callbackUrl);
  const expected = new URL(redirectUri);
  if (callback.origin !== expected.origin || callback.pathname !== expected.pathname
      || callback.username || callback.password || callback.hash) {
    throw new Error("OAUTH_CALLBACK_INVALID: Unexpected OAuth callback endpoint.");
  }
  const states = callback.searchParams.getAll("state");
  const actual = Buffer.from(states[0] || "");
  const wanted = Buffer.from(expectedState || "");
  if (states.length !== 1 || !wanted.length || actual.length !== wanted.length
      || !crypto.timingSafeEqual(actual, wanted)) {
    throw new Error("OAUTH_STATE_MISMATCH: OAuth callback state did not match this login.");
  }
  if (callback.searchParams.has("error")) {
    throw new Error("OAUTH_AUTHORIZATION_REJECTED: Authorization was not granted.");
  }
  const codes = callback.searchParams.getAll("code");
  if (codes.length !== 1 || !codes[0]) throw new Error("OAUTH_CODE_MISSING: Missing OAuth authorization code.");
  return codes[0];
}

async function postOAuthToken(authBase, transport, body) {
  const options = {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
      "user-agent": "toSub2",
    },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    timeoutMs: DEFAULT_TIMEOUT_MS,
    requestKind: "oauth",
    retryRiskControl: false,
  };
  // A one-time authorization code or rotated refresh token must never be replayed.
  const response = transport
    ? await transport.fetch(`${authBase}/oauth/token`, options)
    : await fetch(`${authBase}/oauth/token`, options);
  if (response.status >= 300 && response.status < 400) {
    throw new Error("OAUTH_TOKEN_REDIRECT: Token endpoint redirects are not allowed.");
  }
  return response;
}

async function exchangeOAuthCode({ authBase, clientId, code, codeVerifier, redirectUri, transport }) {
  const res = await postOAuthToken(authBase, transport, new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  }));
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Token endpoint returned non-JSON HTTP ${res.status}: ${text.slice(0, 180)}`);
  }
  if (!res.ok) {
    const message = data?.error_description || data?.error || JSON.stringify(data).slice(0, 180);
    throw new Error(`Token exchange failed with HTTP ${res.status}: ${message}`);
  }
  for (const key of ["access_token", "refresh_token", "id_token"]) {
    if (!data[key]) throw new Error(`Token response missing ${key}.`);
  }
  return data;
}

async function refreshSub2apiOauthExport({ authBase, sourcePath, targetPath, fallbackClientId, transport, sub2ApiOAuth }) {
  let data;
  try {
    data = JSON.parse(await fs.readFile(sourcePath, "utf8"));
  } catch (error) {
    throw new Error(`REFRESH_TOKEN_INVALID: 无法读取原 sub2api 文件：${error.message}`);
  }
  const account = data?.accounts?.[0];
  const credentials = account?.credentials;
  const refreshToken = credentials?.refresh_token;
  const clientId = credentials?.client_id || account?.extra?.client_id || fallbackClientId;
  if (data?.type !== "sub2api-data" || !account || !refreshToken) {
    throw new Error("REFRESH_TOKEN_INVALID: 原文件缺少 OAuth 账号或 refresh_token");
  }

  const tokenSet = sub2ApiOAuth ? await refreshSub2ApiOAuth(sub2ApiOAuth, refreshToken, clientId)
    : await refreshOAuthToken({ authBase, clientId, refreshToken, transport });
  if (sub2ApiOAuth && tokenSet.email && credentials.email && tokenSet.email.toLowerCase() !== credentials.email.toLowerCase()) {
    throw new Error("SUB2API_OAUTH_ACCOUNT: 刷新响应的邮箱与账号不一致");
  }
  credentials.access_token = tokenSet.access_token;
  credentials.refresh_token = tokenSet.refresh_token || refreshToken;
  if (tokenSet.id_token) credentials.id_token = tokenSet.id_token;
  if (sub2ApiOAuth) {
    const accountId = tokenSet.chatgpt_account_id || credentials.chatgpt_account_id || "";
    const userId = tokenSet.chatgpt_user_id || account.extra?.chatgpt_user_id || "";
    if (accountId) credentials.chatgpt_account_id = accountId;
    if (tokenSet.email) credentials.email = tokenSet.email;
    if (tokenSet.expires_at) credentials.expires_at = tokenSet.expires_at;
    credentials.client_id = tokenSet.client_id || clientId;
    if (tokenSet.plan_type) credentials.plan_type = tokenSet.plan_type;
    account.extra = { ...account.extra, account_id: accountId, chatgpt_account_id: accountId,
      chatgpt_user_id: userId, client_id: credentials.client_id, email: credentials.email,
      ...(tokenSet.plan_type ? { plan_type: tokenSet.plan_type } : {}),
      ...(tokenSet.privacy_mode ? { privacy_mode: tokenSet.privacy_mode } : {}),
      ...(tokenSet.organization_id ? { organization_id: tokenSet.organization_id } : {}) };
    if (credentials.email) account.name = buildAccountName(credentials.email);
  }

  if (credentials.id_token && (!sub2ApiOAuth || tokenSet.id_token)) {
    try {
      const claims = decodeJwtPayload(credentials.id_token);
      const authClaims = claims["https://api.openai.com/auth"] || {};
      const planType = tokenSet.plan_type || planTypeFromClaims(claims) || planTypeFromJwt(credentials.access_token);
      const accountId = sub2ApiOAuth
        ? tokenSet.chatgpt_account_id || authClaims.chatgpt_account_id || claims.sid || credentials.chatgpt_account_id || ""
        : claims.sid || credentials.chatgpt_account_id || "";
      const userId = sub2ApiOAuth
        ? tokenSet.chatgpt_user_id || authClaims.chatgpt_user_id || authClaims.user_id || claims.sub || account?.extra?.chatgpt_user_id || ""
        : authClaims.user_id || claims.sub || account?.extra?.chatgpt_user_id || "";
      const email = tokenSet.email || claims.email || credentials.email || account?.extra?.email || "";
      credentials.chatgpt_account_id = accountId;
      credentials.email = email;
      account.extra = {
        ...(account.extra || {}),
        account_id: accountId,
        chatgpt_account_id: accountId,
        chatgpt_user_id: userId,
        client_id: tokenSet.client_id || clientId,
        email,
        ...(planType ? { plan_type: planType } : {}),
      };
      if (planType) credentials.plan_type = planType;
      if (email) account.name = buildAccountName(email);
    } catch {
      // Keep the existing account metadata if the provider omits or changes the ID token format.
    }
  }

  data.type = "sub2api-data";
  data.version = 1;
  data.exported_at = new Date().toISOString();
  if (!Array.isArray(data.proxies)) data.proxies = [];
  await writeJsonAtomic(targetPath, data);
  return { email: credentials.email || "" };
}

async function refreshOAuthToken({ authBase, clientId, refreshToken, transport }) {
  const res = await postOAuthToken(authBase, transport, {
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: refreshToken,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`OAUTH_REFRESH_RESPONSE: OAuth 刷新接口返回非 JSON，HTTP ${res.status}`);
  }
  if (!res.ok) {
    const code = typeof data?.error === "string" ? data.error : data?.error?.code || data?.code;
    const invalid = [400, 401, 403].includes(res.status) && /^(invalid_grant|refresh_token_(expired|reused|invalidated))$/i.test(code || "");
    throw new Error(`${invalid ? "REFRESH_TOKEN_INVALID" : "OAUTH_REFRESH_REQUEST"}: OAuth 刷新失败，HTTP ${res.status}`);
  }
  if (!data.access_token) throw new Error("OAUTH_REFRESH_RESPONSE: OAuth 刷新响应缺少 access_token");
  return data;
}

async function askEmailOtp(rl, client, authBase) {
  for (;;) {
    const value = await ask(rl, "Email OTP (r=resend, q=quit): ");
    if (value.toLowerCase() === "q") throw new Error("Stopped before email OTP validation");
    if (value.toLowerCase() === "r") {
      console.log("[info] Resending email OTP...");
      await resendEmailOtp(client, authBase);
      console.log("[ok] Resend request accepted. Check inbox and spam folder.");
      continue;
    }
    if (/^\d{6}$/.test(value)) return value;
    console.log("[warn] Email OTP should be 6 digits, or type r to resend.");
  }
}

async function verifyEmailOtp(client, { authBase, rl, deviceId, referer }) {
  for (;;) {
    const emailCode = await askEmailOtp(rl, client, authBase);
    try {
      const sentinelHeaders = await createSentinelHeaders(client, {
        authBase,
        deviceId,
        flow: "email_otp_validate",
      });
      const { data } = await authJsonStep(client, authBase, "POST", "/api/accounts/email-otp/validate", {
        code: emailCode,
      }, { referer, headers: sentinelHeaders });
      return data;
    } catch (error) {
      if (!isRejectedEmailOtpError(error)) throw error;
      console.log("[email-otp-rejected] 邮箱验证码错误，请重新输入，或输入 r 重新发送。");
    }
  }
}

function isRejectedEmailOtpError(error) {
  return /wrong_email_otp_code|wrong code|invalid (?:email )?(?:otp )?code|incorrect (?:email )?(?:otp )?code/i.test(
    String(error?.message || ""),
  );
}

async function resendEmailOtp(client, authBase) {
  const requestStartedAt = new Date().toISOString();
  const result = await client.request("POST", `${authBase}/api/accounts/email-otp/resend`, {
    origin: authBase,
    referer: `${authBase}/email-verification`,
    headers: {
      accept: "application/json, text/plain, */*",
    },
    json: {},
  });
  if (result.res.status === 429) {
    throw new Error("Too many email OTP resend attempts. Wait a while before retrying.");
  }
  assertOk(result, `POST ${authBase}/api/accounts/email-otp/resend`);
  console.log(`[email-otp-requested-at] ${requestStartedAt}`);
}

async function continueFlow(client, payload) {
  const url = payload?.continue_url || payload?.page?.payload?.url;
  if (!url) return null;
  if (isLocalCallback(url)) return { finalUrl: url, last: null };
  return client.follow(url);
}

function getContinueUrl(payload) {
  return payload?.continue_url || payload?.page?.payload?.url || null;
}

function logAuthSnapshot(client, label, url, expectedNames) {
  const actualNames = new Set(client.jar.namesFor(url));
  const actualSorted = [...actualNames].sort();
  const missing = [...expectedNames].filter((name) => !actualNames.has(name)).sort();
  const extra = actualSorted.filter((name) => !expectedNames.has(name)).sort();
  console.log(`[debug] ${label} cookie names: ${actualSorted.join(", ")}`);
  console.log(`[debug] ${label} missing vs HAR: ${missing.length ? missing.join(", ") : "<none>"}`);
  console.log(`[debug] ${label} extra vs HAR: ${extra.length ? extra.join(", ") : "<none>"}`);
  console.log(`[debug] ${label} target: ${url}`);
}

function extractFirstSessionId(html) {
  const text = decodeHtml(html);
  return (
    /"session_id"\s*:\s*"(us_[^"]+)"/.exec(text)?.[1] ||
    /session_id\\",\\"(us_[^"\\]+)/.exec(text)?.[1] ||
    /name="session_id"[^>]+value="(us_[^"]+)"/.exec(text)?.[1] ||
    /value="(us_[^"]+)"[^>]+name="session_id"/.exec(text)?.[1] ||
    /\bus_[A-Za-z0-9_-]{10,}\b/.exec(text)?.[0] ||
    null
  );
}

function maskSessionId(value) {
  if (!value || value.length <= 10) return "<redacted>";
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
}

function mask(value) {
  if (!value) return "<none>";
  if (value.length <= 12) return "<redacted>";
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function decodeJwtPayload(jwt) {
  const [, payload] = String(jwt).split(".");
  if (!payload) throw new Error("Invalid id_token JWT.");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function planTypeFromClaims(claims) {
  const authClaims = claims?.["https://api.openai.com/auth"];
  return normalizePlanType(
    authClaims?.plan_type
      || claims?.plan_type
      || authClaims?.chatgpt_plan_type
      || claims?.["https://api.openai.com/auth.chatgpt_plan_type"]
      || claims?.chatgpt_plan_type,
  );
}

function planTypeFromJwt(jwt) {
  if (!jwt) return "";
  try {
    return planTypeFromClaims(decodeJwtPayload(jwt));
  } catch {
    return "";
  }
}

function normalizePlanType(value) {
  const text = String(value || "").trim();
  return text.length > 0 && text.length <= 128 ? text : "";
}

function buildAccountName(email) {
  return email ? `oauth---${email}` : `oauth---${new Date().toISOString()}`;
}

export function pickWorkspaceId(payload) {
  const workspaces = uniqueWorkspaceAccounts({ accounts: payload?.["oai-client-auth-session"]?.workspaces }).filter(isUsableWorkspaceAccount);
  if (!Array.isArray(workspaces) || workspaces.length === 0) return null;
  const organization = workspaces.find(isTeamWorkspaceAccount);
  const firstAvailable = workspaces.find((item) => item?.id);
  return (organization || firstAvailable)?.id || null;
}

function hasWorkspace(payload) {
  const workspaces = payload?.["oai-client-auth-session"]?.workspaces;
  return Array.isArray(workspaces) && workspaces.length > 0;
}

function isPhoneBindingRequired(payload) {
  return payload?.page?.type === "add_phone" || isPhoneBindingUrl(getContinueUrl(payload));
}

function isPhoneBindingUrl(value) {
  try {
    return new URL(value).pathname === "/add-phone";
  } catch {
    return false;
  }
}

function unexpectedSessionSelectionError(payload) {
  let continuePath = "<none>";
  try {
    continuePath = new URL(getContinueUrl(payload)).pathname;
  } catch {}
  const pageType = payload?.page?.type || "<none>";
  return new Error(
    `SESSION_SELECTION_INVALID: session/select returned page=${pageType}, continue_path=${continuePath}; ` +
      "the selected account session is not ready for Codex authorization",
  );
}

function assertOk(result, label) {
  const { res, text } = result;
  if (res.status >= 200 && res.status < 300) return;
  const body = text.replace(/\s+/g, " ").slice(0, 220);
  const error = new Error(`${label} failed with HTTP ${res.status}: ${body}`);
  error.status = res.status;
  try { error.providerCode = workspaceProviderCode(JSON.parse(text)); } catch {}
  throw error;
}

function isRiskControlResponse(res, text) {
  const mitigated = res?.headers?.get?.("cf-mitigated") || res?.headers?.get?.("x-cf-mitigated");
  if (mitigated && /challenge/i.test(mitigated)) return true;
  const contentType = String(res?.headers?.get?.("content-type") || "");
  const body = String(text || "");
  const challengePage = /Just a moment|cdn-cgi|challenge-platform|cf-challenge/i.test(body);
  if (res?.status === 403) return /text\/html/i.test(contentType) || challengePage;
  const htmlPage = /text\/html/i.test(contentType) || /<(?:!doctype\s+html|html|head|body)\b/i.test(body);
  return [400, 409].includes(Number(res?.status)) && htmlPage && challengePage;
}

function getSetCookie(headers) {
  if (Array.isArray(headers.rawSetCookie)) return headers.rawSetCookie;
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const combined = headers.get("set-cookie");
  if (!combined) return [];
  return combined.split(/,(?=\s*[^;,=\s]+=)/g).map((item) => item.trim());
}

function parseSetCookie(line, requestUrl) {
  const target = new URL(requestUrl);
  const parts = line.split(";").map((part) => part.trim());
  const [nameValue, ...attrs] = parts;
  const splitAt = nameValue.indexOf("=");
  if (splitAt <= 0) return null;
  const cookie = {
    name: nameValue.slice(0, splitAt),
    value: nameValue.slice(splitAt + 1),
    domain: target.hostname,
    hostOnly: true,
    path: "/",
    secure: false,
    expires: null,
  };
  for (const attr of attrs) {
    const [rawKey, ...rawValue] = attr.split("=");
    const key = rawKey.toLowerCase();
    const value = rawValue.join("=");
    if (key === "domain" && value) {
      const domain = value.replace(/^\./, "").toLowerCase();
      if (target.hostname !== domain && !target.hostname.endsWith(`.${domain}`)) return null;
      cookie.domain = domain;
      cookie.hostOnly = false;
    }
    if (key === "path" && value) cookie.path = value;
    if (key === "secure") cookie.secure = true;
    if (key === "expires" && value) {
      const expires = Date.parse(value);
      if (!Number.isNaN(expires)) cookie.expires = expires;
    }
    if (key === "max-age" && value) {
      const seconds = Number(value);
      if (Number.isFinite(seconds)) cookie.expires = Date.now() + seconds * 1000;
    }
  }
  return cookie;
}

function cookieMatches(cookie, target) {
  const domain = cookie.domain.toLowerCase();
  const host = target.hostname.toLowerCase();
  const domainOk = host === domain || (!cookie.hostOnly && host.endsWith(`.${domain}`));
  const cookiePath = cookie.path || "/";
  const pathOk = target.pathname === cookiePath || (
    target.pathname.startsWith(cookiePath) && (cookiePath.endsWith("/") || target.pathname[cookiePath.length] === "/")
  );
  const secureOk = !cookie.secure || target.protocol === "https:";
  return domainOk && pathOk && secureOk;
}

function isStoredCookie(cookie) {
  return Boolean(
    cookie &&
    typeof cookie === "object" &&
    typeof cookie.name === "string" &&
    typeof cookie.value === "string" &&
    typeof cookie.domain === "string" &&
    (!cookie.expires || Number.isFinite(Number(cookie.expires))),
  );
}

function createCheckpointWriter(checkpointPath, context) {
  return async (stage, payload = {}) => {
    const data = {
      version: 1,
      stage,
      updated_at: new Date().toISOString(),
      email: context.email,
      chatgpt_base: context.chatgptBase,
      auth_base: context.authBase,
      warning: "This file contains login cookies and OAuth state. Do not share it.",
      cookies: context.client.jar.toJSON(),
      web: context.web || null,
      ...payload,
    };
    await writePrivateJson(checkpointPath, data);
  };
}

async function readProtocolCheckpoint(checkpointPath) {
  const data = JSON.parse(await fs.readFile(checkpointPath, "utf8"));
  if (
    data?.version !== 1 ||
    typeof data.stage !== "string" ||
    typeof data.email !== "string" ||
    !Array.isArray(data.cookies)
  ) {
    throw new Error("CHECKPOINT_INVALID: malformed login checkpoint");
  }
  return data;
}

async function writePrivateJson(filePath, data) {
  if (["replace_totp", "setup_totp"].includes(data.operation)) {
    await recordCredentialHistory(path.dirname(filePath), { type: "2fa", stage: data.stage,
      email: data.email, before: { totpSecret: process.env.CHATGPT_TOTP_SECRET || "" }, after: data });
  }
  await writePrivateJsonAtomic(filePath, data);
}

async function readTotpRotationResult(filePath) {
  try {
    const data = JSON.parse(await fs.readFile(filePath, "utf8"));
    return data && data.version === 1 ? data : null;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(filePath, data, options = {}) {
  if (data?.type === "sub2api-data" && Array.isArray(data.accounts)) {
    let previous = null;
    try { previous = JSON.parse(await fs.readFile(filePath, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    await recordCredentialHistory(path.dirname(filePath), { type: "codex_oauth", stage: "prepared",
      email: data.accounts[0]?.credentials?.email, before: previous, after: data });
    await writePrivateJsonAtomic(filePath, data);
    return;
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(
      tempPath,
      `${JSON.stringify(data, null, 2)}\n`,
      options.mode ? { mode: options.mode } : undefined,
    );
    JSON.parse(await fs.readFile(tempPath, "utf8"));
    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function removeProtocolCheckpoint(checkpointPath) {
  try {
    await fs.unlink(checkpointPath);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function isExpiredCheckpointError(error) {
  if (/^SESSION_SELECTION_INVALID:/.test(String(error?.message || ""))) return false;
  return /WEB_LOGIN_TOKEN_REVOKED|WEB_LOGIN_WORKSPACE_(?:UNAVAILABLE|MISMATCH)|CHECKPOINT_INVALID|TOTP_ACCESS_TOKEN_MISSING|invalid_state|no longer valid|session.+(?:invalid|expired)|expired.+session/i.test(
    String(error?.message || ""),
  );
}

function shouldRetryAddPhoneWithoutChannel(message) {
  const text = String(message || "");
  return (
    text.includes("/api/accounts/add-phone/send") &&
    /HTTP (400|409)/i.test(text) &&
    /channel|invalid_state|no longer valid|session/i.test(text)
  );
}

function isInvalidPhoneAuthorizationStepError(message) {
  const text = String(message || "");
  return (
    text.includes("/api/accounts/add-phone/send")
    && /(?:invalid_auth_step|Invalid authorization step)/i.test(text)
  );
}

function securityCheckRequiredError() {
  return new Error(
    "[security-check-required] Phone binding was rejected because the browser security-check state is missing. " +
      "The verified email checkpoint was kept, but repeating email login will not fix this response.",
  );
}

function isSecurityCheckRequiredError(error) {
  return String(error?.message || "").includes("[security-check-required]");
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "--help" || item === "-h") args.help = true;
    else if (item === "--verbose" || item === "-v") args.verbose = true;
    else if (item === "--debug-auth") args.debugAuth = true;
    else if (item === "--web-only") args.webOnly = true;
    else if (item === "--setup-totp") args.setupTotp = true;
    else if (item === "--replace-totp") args.replaceTotp = true;
    else if (item === "--add-password") args.addPassword = true;
    else if (item === "--replace-password") args.replacePassword = true;
    else if (item.startsWith("--password-add-result=")) args.passwordAddResult = item.slice("--password-add-result=".length);
    else if (item === "--password-add-result") args.passwordAddResult = argv[++i];
    else if (item.startsWith("--totp-result=")) args.totpResult = item.slice("--totp-result=".length);
    else if (item === "--totp-result") args.totpResult = argv[++i];
    else if (item.startsWith("--email=")) args.email = item.slice("--email=".length);
    else if (item === "--email") args.email = argv[++i];
    else if (item.startsWith("--phone=")) args.phone = item.slice("--phone=".length);
    else if (item === "--phone") args.phone = argv[++i];
    else if (item.startsWith("--out=")) args.out = item.slice("--out=".length);
    else if (item === "--out") args.out = argv[++i];
    else if (item.startsWith("--sub2api-out=")) args.sub2apiOut = item.slice("--sub2api-out=".length);
    else if (item === "--sub2api-out") args.sub2apiOut = argv[++i];
    else if (item.startsWith("--output-mode=")) args.outputMode = item.slice("--output-mode=".length);
    else if (item === "--output-mode") args.outputMode = argv[++i];
    else if (item === "--no-sub2api-export") args.noSub2apiExport = true;
    else if (item.startsWith("--refresh-sub2api=")) args.refreshSub2api = item.slice("--refresh-sub2api=".length);
    else if (item === "--refresh-sub2api") args.refreshSub2api = argv[++i];
    else if (item.startsWith("--checkpoint=")) args.checkpoint = item.slice("--checkpoint=".length);
    else if (item === "--checkpoint") args.checkpoint = argv[++i];
    else if (item.startsWith("--resume-checkpoint=")) args.resumeCheckpoint = item.slice("--resume-checkpoint=".length);
    else if (item === "--resume-checkpoint") args.resumeCheckpoint = argv[++i];
    else if (item.startsWith("--sub2api-name=")) args.sub2apiName = item.slice("--sub2api-name=".length);
    else if (item === "--sub2api-name") args.sub2apiName = argv[++i];
    else if (item.startsWith("--concurrency=")) args.concurrency = item.slice("--concurrency=".length);
    else if (item === "--concurrency") args.concurrency = argv[++i];
    else if (item.startsWith("--priority=")) args.priority = item.slice("--priority=".length);
    else if (item === "--priority") args.priority = argv[++i];
    else if (item.startsWith("--rate-multiplier=")) args.rateMultiplier = item.slice("--rate-multiplier=".length);
    else if (item === "--rate-multiplier") args.rateMultiplier = argv[++i];
    else if (item.startsWith("--proxy=")) args.proxy = item.slice("--proxy=".length);
    else if (item === "--proxy") args.proxy = argv[++i];
    else if (item.startsWith("--tls-profile=")) args.tlsProfile = item.slice("--tls-profile=".length);
    else if (item === "--tls-profile") args.tlsProfile = argv[++i];
    else if (item === "--native-http") args.nativeHttp = true;
    else if (item.startsWith("--chatgpt-base=")) args.chatgptBase = item.slice("--chatgpt-base=".length);
    else if (item === "--chatgpt-base") args.chatgptBase = argv[++i];
    else if (item.startsWith("--auth-base=")) args.authBase = item.slice("--auth-base=".length);
    else if (item === "--auth-base") args.authBase = argv[++i];
    else if (item.startsWith("--codex-client-id=")) args.codexClientId = item.slice("--codex-client-id=".length);
    else if (item === "--codex-client-id") args.codexClientId = argv[++i];
    else if (item.startsWith("--codex-redirect-uri=")) {
      args.codexRedirectUri = item.slice("--codex-redirect-uri=".length);
    } else if (item === "--codex-redirect-uri") args.codexRedirectUri = argv[++i];
    else if (item.startsWith("--codex-originator=")) args.codexOriginator = item.slice("--codex-originator=".length);
    else if (item === "--codex-originator") args.codexOriginator = argv[++i];
    else if (item.startsWith("--allowed-workspace-ids=")) args.allowedWorkspaceIds = item.slice("--allowed-workspace-ids=".length).split(",").filter(Boolean);
    else if (item === "--allowed-workspace-ids") args.allowedWorkspaceIds = String(argv[++i] || "").split(",").filter(Boolean);
    else if (item.startsWith("--current-workspace-id=")) args.currentWorkspaceId = item.slice("--current-workspace-id=".length);
    else if (item === "--current-workspace-id") args.currentWorkspaceId = argv[++i];
    else if (item.startsWith("--codex-login-hint=")) args.codexLoginHint = item.slice("--codex-login-hint=".length);
    else if (item === "--codex-login-hint") args.codexLoginHint = argv[++i];
    else if (item.startsWith("--codex-connection=")) args.codexConnection = item.slice("--codex-connection=".length);
    else if (item === "--codex-connection") args.codexConnection = argv[++i];
    else throw new Error(`Unknown argument: ${item}`);
  }
  return args;
}

async function ask(rl, prompt) {
  return (await rl.question(prompt)).trim();
}

function trimSlash(value) {
  return value.replace(/\/+$/, "");
}

function normalizeProxyUrl(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("账号代理必须是完整的 http://、https://、socks5:// 或 socks5h:// 地址");
  }
  if (!["http:", "https:", "socks5:", "socks5h:"].includes(parsed.protocol) || !parsed.hostname) {
    throw new Error("账号代理只支持 http、https、socks5 和 socks5h 协议");
  }
  return parsed.toString();
}

function base64Url(buffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    for (const key of parsed.searchParams.keys()) {
      if (/code|token|state|csrf|nonce|otp|email|phone|login_hint|challenge/i.test(key)) {
        parsed.searchParams.set(key, "<redacted>");
      }
    }
    return parsed.toString();
  } catch {
    return String(url);
  }
}

function summarizeHtml(html) {
  const title = /<title[^>]*>(.*?)<\/title>/is.exec(html)?.[1];
  const heading = /<h1[^>]*>.*?<span[^>]*>(.*?)<\/span>.*?<\/h1>/is.exec(html)?.[1];
  const text = decodeHtml((heading || title || "").replace(/<[^>]*>/g, "").trim());
  if (text) return text;
  if (/cdn-cgi|challenge-platform|cf-challenge/i.test(html)) return "Cloudflare challenge page";
  if (/sentinel/i.test(html)) return "Sentinel challenge page";
  return "HTML page";
}

function decodeHtml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function isLocalCallback(url) {
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      parsed.pathname === "/auth/callback"
    );
  } catch {
    return false;
  }
}

function isAuthLoginPage(value) {
  try {
    return ["/log-in", "/log-in/password", "/log-in-or-create-account", "/email-verification"].includes(new URL(value).pathname);
  } catch {
    return false;
  }
}

function printHelp() {
  console.log(`Usage:
  node src/protocol-login.mjs [options]

Options:
  --email <email>                 Email address. If omitted, prompt manually.
  --phone <phone>                 Phone number in E.164 format. If omitted, prompt when needed.
  --web-only                      Only complete ChatGPT web login, skip Codex OAuth.
  --setup-totp                    Sign in and set up TOTP 2FA; skip Codex OAuth.
  --replace-totp                  Disable the current TOTP factor, enroll a new one, and activate it.
  --totp-result <file>            Private 2FA setup result. Default: ${DEFAULT_TOTP_RESULT}
  --add-password                  Sign in and add a password to a passwordless account.
  --replace-password              Reauthenticate and replace the account password; skip Codex OAuth.
  --password-add-result <file>    Private add-password result. Default: ${DEFAULT_PASSWORD_ADD_RESULT}
  --out <file>                    Output JSON path. Default: ${DEFAULT_OUT}
  --sub2api-out <file>            sub2api import JSON path. Default: ${DEFAULT_SUB2API_OUT}
  --output-mode <mode>            both, session, sub2api, or web (Web login only). Default: both
  --no-sub2api-export             Do not exchange OAuth code or write sub2api import JSON.
  --refresh-sub2api <file>        Refresh an existing sub2api OAuth file without email login.
  --checkpoint <file>             Save resumable login state after email verification.
  --resume-checkpoint <file>      Resume a saved login state before requesting a new email code.
  --sub2api-name <name>           Account name in sub2api. Default: oauth---<email>
  --concurrency <number>          sub2api concurrency. Default: 10
  --priority <number>             sub2api priority. Default: 1
  --rate-multiplier <number>      sub2api rate_multiplier. Default: 1
  --proxy <url>                   Account proxy; supports http, socks5 and socks5h.
  --tls-profile <name>            curl_cffi browser profile. Default: chrome146; use auto to enable probing
  --native-http                   Disable the Python TLS fingerprint transport.
  --chatgpt-base <url>            Default: ${DEFAULT_CHATGPT_BASE}
  --auth-base <url>               Default: ${DEFAULT_AUTH_BASE}
  --codex-client-id <id>          Default: ${DEFAULT_CODEX_CLIENT_ID}
  --codex-redirect-uri <url>      Default: ${DEFAULT_CODEX_REDIRECT_URI}
  --codex-originator <name>       Default: ${DEFAULT_CODEX_ORIGINATOR}; CODEX_INTERNAL_ORIGINATOR_OVERRIDE takes precedence.
  --allowed-workspace-ids <ids>   Optional comma-separated workspace allowlist.
  --current-workspace-id <id>     Optional workspace login context.
  --codex-login-hint <email>      Optional login hint when current workspace is set.
  --codex-connection <name>       Optional connection when current workspace is set.
  --verbose                       Print HTTP request status lines.
  --debug-auth                    Print auth cookie/page state diagnostics.

Notes:
  Set CHATGPT_LOGIN_PASSWORD for password login, CHATGPT_TOTP_SECRET for automatic
  6-digit TOTP generation, and CHATGPT_NEW_PASSWORD for --add-password. These values
  are read from the environment and are not logged.
  With a saved password and no email OTP API, Web login tries the password entry
  once if the upstream first selects email verification. Set
  TOSUB2_EMAIL_OTP_API_AVAILABLE=1 when an external mail-code provider is available.
  Existing phone-bound accounts are supported. If session/select returns workspaces,
  the script skips add-phone/send and goes directly to workspace selection.
  OAuth code can only be exchanged once; rerun login if token exchange fails with invalid_grant.
`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run().catch((error) => {
  if (isProxyRiskControlError(error)) {
    console.error(`[proxy-risk-retry] ${String(error.message || "Proxy security check").slice(0, 320)}`);
  } else {
    console.error(`[error] ${error.message}`);
  }
  process.exitCode = 1;
});

export {
  CookieJar, ProtocolClient, browserRequestContext, loginChatgptWeb, reuseSavedWebLogin, runCodexOauth, resumeCodexOauth,
  validateCodexCallback, exchangeOAuthCode, refreshOAuthToken,
  buildSub2apiOauthExport, refreshSub2apiOauthExport,
  addChatgptPassword, replaceChatgptPassword,
  DEFAULT_CODEX_CLIENT_ID, DEFAULT_CODEX_REDIRECT_URI, CODEX_OAUTH_SCOPE,
};

function isProxyRiskControlError(error) {
  return /PROXY_RISK_CONTROL|PROXY_CONNECTION_RETRY/i.test(String(error?.message || ""));
}

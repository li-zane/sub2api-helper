import { overloadFilterValue, fingerprintFilterValue } from "../web/src/codex-status-filter.mjs";
import { createSmsPoolPolicy, restoreSmsPoolPolicy, normalizeSmsPoolRoute, excludedSmsPools, recordSmsPoolFailure, deferSmsPool, DEFAULT_SMS_POOL_FAILURE_LIMIT } from "./sms-pool-policy.mjs";
import { ACCOUNT_SCOPED_PHONE_REFUSAL, blamesSmsPool, friendlyPhoneError, friendlyPhoneOtpError, isTerminalPhoneRejection, shouldReplaceRejectedOtp } from "./sms-phone-policy.mjs";
import { generateAccountPassword } from "./account-password.mjs";
import { appendAccountLogResult, beginAccountLogOperation, finishAccountLogOperation, restoreAccountLogOperation, readAccountLogEntries, markAccountLogSms } from "./account-log-entries.mjs";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { proxyReuseCooldown } from '../shared/proxy-reuse-settings.mjs';
import { onProxyRequestUsed, proxyRouteKey } from './proxy-request-usage.mjs';
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { createDirectPublicIpReader } from "./direct-public-ip.mjs";
import { createStaticFrontend } from "./static-frontend.mjs";
import { createCredentialStore } from "./credential-store.mjs";
import { createCliUaSettings } from "./codex-cli-ua.mjs";
import { createCliRuntimeUpdates } from "./codex-cli-update.mjs";
import { normalizeStateStrategies, defaultOverloadSettings } from "../shared/overload-strategy.mjs";
import { AccountLoginEmails, normalizeLoginEmail } from "./account-login-email.mjs";
import { readAccountWebSession, writeAccountWebSession, webSessionPathForJob, inspectAccountWebSession, publicWebCredentialSync } from "./account-web-session.mjs";
import { appendTimestampedAccountLog, hydrateAccountLog, readAccountLog, recordCredentialHistory, readCredentialHistory, writePrivateJsonAtomic } from "./account-history.mjs";
import { recordAcceptedPhone, phoneOrderDetails } from "./credential-events.mjs";
import { normalizeSecurityState, mergeSecurityState, publicSecurityState } from "./account-security.mjs";
import { PoolUploadLocks, uniquePoolUploadAccounts } from "./pool-upload-lock.mjs";
import { PoolUploadIntents } from "./pool-upload-intents.mjs";
import { workspaceOwnerFields, isWorkspaceOwner } from "../shared/workspace-role.mjs";
import { readWorkspaceMembers, inviteWorkspaceMember, removeWorkspaceMember, workspaceMemberAutoActions } from "./workspace-members.mjs";
import { poolCreateAccount, poolBatchResult } from "./pool-batch-result.mjs";
import { Sub2ApiGroupReferences, isMissingPoolGroup } from "./sub2api-group-references.mjs";
import {
  listAccountSessions,
  revokeAccountSession,
  revokeAllAccountSessions,
  listAccountWorkspaces,
  probeAccountWebSession,
  readAccountSecurityState,
  switchAccountWorkspace,
  accountWorkspaceAvailabilityLabel,
  isAccountWorkspaceAvailable,
} from "./account-sessions.mjs";
import {
  fetchMailboxOtpCandidates,
  filterMailboxOtpCandidatesByRequestTime,
  validateMailApiUrl,
} from "./mail-otp.mjs";
import { createSmsProvider, publicSmsProviderDefinitions, readSmsProviderBalance } from "./sms-providers.mjs";
import { loadSmsSettings, saveSmsSettings } from "./sms-settings.mjs";
import { oauthErrorMessage } from "./oauth-errors.mjs";
import { hasJobTotpKey, isReauthorizationComplete, isTotpRotationComplete, postAuthorizationRecoveryActions } from "./task-auto-state.mjs";
import { DirectTlsProfileProbe, proxySessionWithId, proxySupportsSessionRotation } from "./tls-transport.mjs";
import { OverloadMonitor } from "./overload-monitor.mjs";
import { ProxyQualityService } from "./proxy-quality.mjs";
import { ProxyDiagnostics, confirmedExit } from "./proxy-diagnostics.mjs";
import { normalizeResetCredits, createResetCreditsReader } from "./sub2api-reset-credits.mjs";
import { DEFAULT_MONITORING } from "../web/src/monitor-settings.mjs";
import { IMPORT_FINGERPRINT_ACTION, isRedundantTaskUpload, isRedundantTaskAuthorization } from "../web/src/task-auto-actions.mjs";
import { LoginTimeouts } from "./login-timeout.mjs";
import { authOutputStages } from "./auth-output-stage.mjs";
import { accountRateLimit } from "./account-rate-limit.mjs";
import { assertWorkspaceOAuthIdentity } from "./workspace-oauth-identity.mjs";
import { usageRestricted } from "../web/src/codex-eligibility.mjs";
import { smsOrderLog, smsSelectionLog } from "./sms-order-cost.mjs";
import { SmsExpenses } from "./sms-expenses.mjs";
import { WorkspaceInvitations } from "./workspace-invitations.mjs";
import { ChildAccountPool } from "./child-account-pool.mjs";
import { SmsCancellations } from "./sms-cancellations.mjs";
import { SmsPoolHealth, smsPoolHealthScope } from "./sms-pool-health.mjs";
import { createProjectUpdates } from "./project-updates.mjs";
import { OperationsBook, beijingDay, cents } from "./operations-book.mjs";
import { sampleLedger } from "./operations-finance.mjs";
import { createChatCatalog } from "./chat-upstream-catalog.mjs";
import { AccountTestChat } from "./account-test-chat.mjs";
import { releaseDispatchPaused, drainRequestKind } from "./release-drain.mjs";
import { legacyCodexEmailGate } from "./codex-email-gate.mjs";
import { displayLoginStatus, normalizeLoginAutomationPause, loginAutomationBlocked, loginAutomationPauseMessage } from "./login-automation-pause.mjs";
import { limitPoolRequests } from "./pool-network.mjs";
import { createUsageTotalsReader, combineUsageTotals, mergeUsageTotals } from "./sub2api-usage-totals.mjs";
import { UsageSnapshots, usageSnapshotKey } from "./usage-snapshots.mjs";
import { SubscriptionHistory } from "./subscription-history.mjs";
import { createSubscriptionHistorySync } from "./subscription-history-sync.mjs";
import { normalizeAccountCost, restoredAccountCost } from "../shared/account-pricing.mjs";
import { prepareBatchAccountDetails } from "../shared/batch-account-details.mjs";
import { TAG_OPTION_KEYS, readAccountTags, patchAccountTags, writeAccountTags } from "../shared/account-tags.mjs";
import { DEFAULT_FINGERPRINT_POOL_POLICY, FINGERPRINT_POOL_FIELDS, FINGERPRINT_POOL_TIERS, fingerprintPoolNumber, fingerprintPoolTierValues, isLegacyFingerprintConcurrency } from "../shared/fingerprint-pool-policy.mjs";
import { createAccountTagCatalog } from "./account-tag-catalog.mjs";
import { OverloadCooldown } from "./overload-cooldown.mjs";
import { DegradationCooldown } from "./degradation-cooldown.mjs";
import { ModelFingerprintService } from "./model-fingerprint.mjs";
import { createFingerprintSampler, createFingerprintAccountReader, fingerprintFailure } from "./model-fingerprint-request.mjs";
import { WebSessionMonitor } from "./web-session-monitor.mjs";
import { JobStore } from "./job-store.mjs";
import { createConsoleLifecycle } from "./console-lifecycle.mjs";
import { createConsoleHttpServer, closeConsoleHttpServer, listenConsoleHttpServer } from "./console-http.mjs";
import { createConsoleReadRoutes } from "./console-read-routes.mjs";
import { createConsoleSettings, createConsoleSettingsRoutes, TASK_AUTO_ACTIONS, TASK_AUTO_ACTION_LABELS } from "./console-settings.mjs";
import { createJobListService } from "./job-list-service.mjs";
import { accountHealth } from "./account-health.mjs";
import { AccountSessionResets, sessionResetPending, sessionResetBlocksAutomation, resetCredentialUpdate, normalizeSessionResetDelay } from "./account-session-reset.mjs";
import { createProxyImporter, listAllSub2ApiProxies } from "./sub2api-proxy-create.mjs";
import { createProxyEditor, proxyExpiryTime } from "./sub2api-proxy-edit.mjs";
import { addressOf, createIproyalPatrol, dashboardSource } from "./iproyal-patrol.mjs";
import { boundIpStatus } from "../shared/bound-ip-filter.mjs";
import { poolAccountError } from "../web/src/pool-account-error.mjs";
import { ProxyRotation, rankRotationExits, rebindPoolProxies, rotationCityKey } from "./proxy-rotation.mjs";
import { proxyRemovalAccounts, proxyRemovalRevision, moveProxyRemovalAccount } from "./proxy-removal.mjs";
import { proxyBindingCounts } from "./proxy-binding-counts.mjs";
import { proxyUsageExhausted } from "../shared/proxy-binding-settings.mjs";

export function createConsoleApp(options = {}) {
  options = { host: "127.0.0.1", port: 4399, ...options };
  const production = options.production ?? (process.env.NODE_ENV === "production");
  if (!options.host || options.host.startsWith("--")) throw new Error("--host must be a valid hostname or IP address");
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535 || (options.port === 0 && !production)) {
    throw new Error("Invalid console port");
  }

  const DEFAULT_TLS_PROFILE = "chrome146";
  const MAX_BATCH_JOBS = 500;
  const TASK_AUTO_PIPELINE_TIMEOUT_MS = 15 * 60_000;
  const TASK_AUTO_POLL_INTERVAL_MS = 900;
  const MAX_PROXY_RISK_RETRIES = 10;
  const MAX_PROXY_CONNECTION_FAILURES = 20;
  const PROXY_CONNECTION_RETRY_BASE_MS = Math.max(1, Number(process.env.PROXY_CONNECTION_RETRY_BASE_MS || 1_000));
  const PROXY_CONNECTION_RETRY_MAX_MS = 15_000;
  const PAGE_SIZE = 20;
  const importSub2ApiProxies = createProxyImporter({ request: requestSub2Api });
  const sub2ApiProxyEditor = createProxyEditor({ request: requestSub2Api });
  const SUB2API_ACCOUNT_STATUS_CACHE_TTL_MS = readDurationEnv("SUB2API_ACCOUNT_STATUS_CACHE_TTL_MS", 15_000, 1_000);
  const JOB_META_FILENAME = "job-meta.json";
  const LOGIN_CHECKPOINT_FILENAME = "login-checkpoint.json";
  const TOTP_SETUP_RESULT_FILENAME = "totp-setup-result.json";
  const PASSWORD_ADD_RESULT_FILENAME = "password-add-result.json";
  const SUB2API_SETTINGS_FILENAME = "sub2api-settings.json";
  const SUB2API_MONITOR_FILENAME = "sub2api-monitor.json";
  const PLAN_TYPE_MAPPING_FILENAME = "plan-type-mapping.json";
  const SUB2API_WS_MODES = new Set(["off", "ctx_pool", "passthrough", "http_bridge"]);
  // Profile proxy value meaning "explicitly no proxy".
  const SUB2API_PROXY_DIRECT = "direct";
  const SUB2API_PROXY_BALANCED = "balanced";
  const SUB2API_PROFILE_FIELDS = [
    "groupIds",
    "proxyId",
    "concurrency",
    "loadFactor",
    "priority",
    "importDatePriority",
    "fingerprintPoolPolicies",
    "accountNameTemplate",
    "modelWhitelist",
    "codexFingerprintMode",
    "autoResetCreditEnabled",
    "autoResetCredit5hThresholdPercent",
    "autoResetCredit7dThresholdPercent",
    "wsMode",
  ];
  const SUB2API_TARGET_GROUP_PLATFORMS = ["openai", "composite"];
  const SUB2API_ACCOUNT_NAME_TEMPLATE_KEYS = new Set([
    "email",
    "planType",
    "planType_disp",
    "plan_type",
    "accountId",
    "account_id",
    "id",
    "name",
  ]);
  const SUB2API_AUTO_REPAIR_COOLDOWN_MS = readDurationEnv("SUB2API_AUTO_REPAIR_COOLDOWN_MS", 5 * 60_000, 0);
  const monitoringDefaults = {
    ...DEFAULT_MONITORING,
    accountStatusIntervalSeconds: SUB2API_ACCOUNT_STATUS_CACHE_TTL_MS / 1000,
    poolRepairRetrySeconds: SUB2API_AUTO_REPAIR_COOLDOWN_MS / 1000,
  };
  const loginTimeouts = new LoginTimeouts({
    getMinutes: () => consoleSettings.current.loginTimeoutMinutes,
    getSmsMinutes: () => consoleSettings.current.smsTimeoutMinutes,
    minuteMs: process.env.NODE_ENV === "test" && Number(process.env.TOSUB2_LOGIN_TIMEOUT_MINUTE_MS) > 0
      ? Number(process.env.TOSUB2_LOGIN_TIMEOUT_MINUTE_MS) : 60_000,
    onTimeout: (job, entry) => { void expireLogin(job, entry).catch(error => {
      appendJobLog(job, `[login-timeout] 超时收尾失败：${error.message}\n`);
      scheduleQueuedJobs();
    }); },
  });
  const poolUploadLocks = new PoolUploadLocks();
  const sub2ApiGroupReferences = new Sub2ApiGroupReferences({ request: requestSub2Api, onCatalog: pruneDeletedSub2ApiGroupReferences });
  let accountDataSyncTimers = [], accountDataSyncGeneration = 0;
  const accountDataSyncOperations = new Set();
  const MAIL_POLL_INTERVAL_MS = 2_500;
  const MAIL_POLL_TIMEOUT_MS = 10 * 60_000;
  const MAX_MAIL_REQUEST_BODY_BYTES = 64 * 1024;
  const MAX_MAIL_REQUEST_HEADERS = 64;
  const FORBIDDEN_MAIL_REQUEST_HEADERS = new Set([
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]);
  const SMS_POLL_INTERVAL_MS = readDurationEnv("SMS_POLL_INTERVAL_MS", readDurationEnv("LUBAN_SMS_POLL_INTERVAL_MS", 3_000, 1), 1);
  const SMS_POLL_TIMEOUT_MS = readDurationEnv("SMS_POLL_TIMEOUT_MS", readDurationEnv("LUBAN_SMS_POLL_TIMEOUT_MS", 120_000, 1), 1);
  const SMS_FINALIZATION_RESERVE_MS = process.env.NODE_ENV === "test" && Number(process.env.TOSUB2_LOGIN_TIMEOUT_MINUTE_MS) > 0
    ? Math.max(1, Number(process.env.TOSUB2_LOGIN_TIMEOUT_MINUTE_MS) / 2) : 30_000;
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const TOOL_ROOT = path.resolve(__dirname, "..");
  const WEB_ROOT = options.webRoot ?? path.join(TOOL_ROOT, "web");
  const PROTOCOL_SCRIPT = path.resolve(process.env.ONBOARDING_PROTOCOL_SCRIPT || path.join(__dirname, "protocol-login.mjs"));
  const WORKSPACE_ROOT = TOOL_ROOT;
  const OUTPUT_ROOT = path.resolve(
    options.outputRoot || process.env.ONBOARDING_OUTPUT_ROOT || path.join(WORKSPACE_ROOT, "tmp", "chatgpt-onboarding-console"),
  );
  const projectUpdates=options.projectUpdates || createProjectUpdates();
  const iproyal = createIproyalPatrol({
    root: OUTPUT_ROOT,
    source: options.iproyalSource ?? (() => dashboardSource(process.env.IPROYAL_CREDENTIALS_FILE)),
    target: () => sub2ApiSettingsConfig?.adminApiKey
      ? { key: monitorBackendIdentity(sub2ApiSettingsConfig), config: sub2ApiSettingsConfig } : null,
    canRun: () => !shuttingDown && !dispatchPaused(),
    list: async ({config}) => {
      const nodes = normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api, config));
      for (const node of nodes) book.seeIp(poolKey(config), proxyIpKey(node), node.created_at || node.createdAt);
      return nodes;
    },
    rename: async ({config}, node, name) => {
      await sub2ApiProxyEditor.renameForInventory(config, node, name, addressOf);
      sub2ApiProxyStateCache.delete(`${monitorBackendIdentity(config)}:${node.id}`);
      invalidateSub2ApiAccountStatusCache();
    },
    syncCost: async ({config}, node, ipCostCny) => {
      const change = accountProxyAssignmentPromise.catch(() => {}).then(() =>
        book.savePolicy(poolKey(config), node.id, proxyIpKey(node), node.created_at || node.createdAt, { ipCostCny }));
      accountProxyAssignmentPromise = change;
      await change;
    },
    syncExpiry: async ({config}, node, expiresAt) => {
      await sub2ApiProxyEditor.syncExpiryForInventory(config, node, expiresAt, addressOf);
      sub2ApiProxyStateCache.delete(`${monitorBackendIdentity(config)}:${node.id}`);
      invalidateSub2ApiAccountStatusCache();
    },
  });
  const accountTagCatalog = createAccountTagCatalog(path.join(OUTPUT_ROOT, "account-tag-options.json"));
  const cliUaSettings = createCliUaSettings({ root: path.join(OUTPUT_ROOT, "codex-cli-profiles"),
    getConfig: () => sub2ApiSettingsConfig, getAuthMode: () => consoleSettings.current.codexAuthMode,
    ...(options.cliUaProbe ? { probe: options.cliUaProbe } : {}) });
  const cliRuntimeUpdates = options.cliRuntimeUpdates || createCliRuntimeUpdates({ root: path.join(OUTPUT_ROOT, "codex-cli-profiles"), onUpdated: () => cliUaSettings.invalidate() });
  const book = new OperationsBook(path.join(OUTPUT_ROOT, "helper-operations.sqlite"));
  let proxyObservationSequence = 0;
  const poolKey = config => String(config?.baseUrl || "").trim().replace(/\/+$/, "");
  function proxyReuseState(config, proxyOrId) {
    const backend = monitorBackendIdentity(config);
    const proxy = typeof proxyOrId === 'object' ? proxyOrId
      : publicProxyCatalog.backend === backend ? publicProxyCatalog.proxies.get(Number(proxyOrId)) : null;
    const ip = proxy && (proxy.detectedIpAddress || proxyHistoryIp(config, proxy));
    const settings = consoleSettings.current.proxyReuseCooldown;
    if (!ip && settings.enabled) return { ...proxyReuseCooldown(settings), paused: true, reason: 'unknown-ip' };
    return proxyReuseCooldown(settings, ip ? book.proxyActivity.reuse.read(backend, ip) : {});
  }
  const allocationBlocked = (config, proxyOrId, reuseState = null) => {
    const id = typeof proxyOrId === 'object' ? proxyOrId?.id : proxyOrId;
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) return false;
    return book.isBlocked(poolKey(config), id) || iproyal.isBlocked(monitorBackendIdentity(config), id) || (reuseState || proxyReuseState(config, proxyOrId)).paused;
  };
  function proxyBindingUnavailable(config, proxy, { force = false } = {}) {
    if (!proxy?.url || isSub2ApiProxyExpired(proxy)) return true;
    const usage = iproyal.lookup(monitorBackendIdentity(config), addressOf(proxy));
    if (Date.parse(usage?.expiresAt) <= Date.now() || proxyUsageExhausted({ iproyal: usage })) return true;
    if (book.isBlocked(poolKey(config), proxy.id)) return true;
    return !force && allocationBlocked(config, proxy);
  }
  function bindingCounts(config, proxies, rows, exclude = new Set()) {
    return proxyBindingCounts({ proxies, rows: rows.filter(row => !sub2ApiPermanentAccountFailure(row)),
      jobs: jobs.values(), reservations: accountProxyReservations, backend: monitorBackendIdentity(config),
      emailOf: sub2ApiAccountEmail, ipOf: proxyIpKey, exclude, blocked: accountAutomationBlocked });
  }
  const inspectionPaused = email => book.paused(accountLoginEmails.key(email));
  let financeWork, financeTimer;
  function refreshFinance(settle=false) {
    if (financeWork) return financeWork;
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    financeWork = sampleLedger({book,config,settle,namespace:poolKey(config),rate:consoleSettings.current.poolPriceMultiplier,
      listing:c=>listSub2ApiAccounts(c,{withMeta:true}),proxies:async c=>normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api,c)),
      jobs:()=>jobs.values(),emailOf:sub2ApiAccountEmail,ipOf:proxyIpKey,request:requestSub2Api}).finally(()=>{financeWork=null;});
    return financeWork;
  }
  function scheduleFinance() {
    if(shuttingDown)return;
    const dayEnd=Date.parse(book.today()+"T23:59:55+08:00");
    const delay=Math.max(5000,Math.min(300000, dayEnd>Date.now()?dayEnd-Date.now():15000));
    financeTimer=setTimeout(async()=>{
      try { if(!shuttingDown && !dispatchPaused() && sub2ApiSettingsConfig?.adminApiKey)await refreshFinance(true); }
      catch { /* Keep the last dated snapshot; retry next tick. */ }
      finally { scheduleFinance(); }
    },delay);
    financeTimer.unref?.();
  }
  const consoleSettings = createConsoleSettings({
    file: path.join(OUTPUT_ROOT, "task-settings.json"),
    monitoringDefaults, envLimit: process.env.TOSUB2_MAX_ACTIVE_JOBS,
    normalizeProxyUrl, normalizePlanType, getFingerprint: () => modelFingerprint.settings,
    saveFingerprint: settings => modelFingerprint.saveSettings(settings, { applyRuntime: false }),
    applyFingerprintSettings: () => modelFingerprint.applySavedSettings(),
    hasSub2ApiConfig: () => Boolean(sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey),
    prepareProxyChange: prepareAccountProxyModeChange, applyProxyChange: applyAccountProxyModeChange,
    taskRuntimeSteps: taskSettingsRuntimeSteps,
  });
  const publicTaskSettings = consoleSettings.publicSettings;
  const handleSettingsRoute = createConsoleSettingsRoutes({ settings: consoleSettings, readJson, sendJson, httpError });
  const profileProxyWrites = new Set(), proxyBindingPoolIds = new Set();
  const requestProfileSync = limitPoolRequests((config, endpoint, options = {}) => {
    const accountId = /^\/api\/v1\/admin\/accounts\/(\d+)(?:\/|$)/.exec(endpoint)?.[1];
    if (accountId && sessionResetPoolIdPaused(accountId, config)) throw httpError(409, "一键重登期间暂停套餐与分组同步");
    const writesProxy = options.method === "PUT" && Object.hasOwn(JSON.parse(options.body || "{}"), "proxy_id");
    if (writesProxy && degradationCooldown.ownsPoolPause(accountId, config)) throw httpError(409, "降智冷却期间保持原 IP 绑定");
    if (writesProxy && proxyBindingPoolIds.has(`${monitorBackendIdentity(config)}:${accountId}`)) throw httpError(409, "IP 换绑期间暂停代理同步");
    const work = requestSub2Api(config, endpoint, options);
    if (writesProxy) {
      profileProxyWrites.add(work);
      void work.finally(() => profileProxyWrites.delete(work)).catch(() => {});
    }
    return work;
  }, () => consoleSettings.current.monitoringSettings.profileSyncConcurrency);
  const SUB2API_MONITOR_PATH = path.join(OUTPUT_ROOT, SUB2API_MONITOR_FILENAME);
  const SUB2API_SETTINGS_PATH = path.join(OUTPUT_ROOT, SUB2API_SETTINGS_FILENAME);
  const PLAN_TYPE_MAPPING_PATH = path.join(OUTPUT_ROOT, PLAN_TYPE_MAPPING_FILENAME);
  const SMS_SETTINGS_PATH = path.join(OUTPUT_ROOT, "sms-provider-settings.json");
  let smsProviderSettingsState;
  const poolUploadIntents = new PoolUploadIntents({ filePath: path.join(OUTPUT_ROOT, "pool-upload-intents.json") });
  const credentialStore = createCredentialStore();
  const proxyQualityService = options.proxyQualityService || new ProxyQualityService({
    exitUrl: process.env.TOSUB2_PROXY_EXIT_CHECK_URL,
    chatgptUrl: process.env.NODE_ENV === "test" ? process.env.TOSUB2_PROXY_CHATGPT_CHECK_URL : undefined,
    profile: process.env.TOSUB2_TLS_PROFILE || DEFAULT_TLS_PROFILE,
    timeoutMs: process.env.NODE_ENV === "test" ? process.env.TOSUB2_PROXY_CHECK_TIMEOUT_MS : undefined,
  });
  const proxyDiagnostics = new ProxyDiagnostics({ service: proxyQualityService,
    canRun: () => !shuttingDown && !dispatchPaused(),
    onResult: (pool, proxy, result) => {
      if (pool !== monitorBackendIdentity(sub2ApiSettingsConfig)) return;
      const ip = confirmedExit(result)?.ip || proxy.ipAddress;
      for (const job of jobs.values()) {
        if (!job.deleted && Number(job.assignedProxyId) === proxy.id && job.proxyUrl === proxy.url) {
          book.proxyActivity.noteBinding(pool, ip, accountLoginEmails.key(job.email));
        }
      }
    },
  });
  const consoleToken = crypto.randomBytes(24).toString("base64url");
  const jobs = new JobStore();
  const accountLoginEmails = new AccountLoginEmails(path.join(OUTPUT_ROOT, "account-login-emails.json"));
  function registerJob(id, job) {
    Object.defineProperty(job, "loginEmail", { enumerable: true, get: () => accountLoginEmails.email(job.email) });
    Object.defineProperty(job, "emailAliases", { enumerable: true, get: () => accountLoginEmails.emails(job.email) });
    if (job.codexEmailGate === undefined) job.codexEmailGate = [...jobs.forAccount(job.email)].find(j => !j.deleted && j.codexEmailGate)?.codexEmailGate;
    jobs.set(id, job);
    historySync.invalidate();
  }
  const smsCancellations = new SmsCancellations({
    filePath: path.join(OUTPUT_ROOT, "sms-cancellations.json"),
    retryMs: process.env.NODE_ENV === "test" ? Number(process.env.TOSUB2_SMS_CANCEL_RETRY_MS || 30_000) : 30_000,
    getClient: providerId => {
      const config = smsProviderSettingsState.settings.configs[providerId];
      return config ? createSmsProvider(providerId, config, { lubanApiBase: process.env.LUBAN_SMS_API_BASE, smsBowerApiBase: process.env.SMSBOWER_API_BASE, smsBowerCatalogBase: process.env.SMSBOWER_CATALOG_BASE, acquireCustomSmsEntry }) : null;
    },
    onEvent: (record, success, receipt) => {
      if (success && receipt?.refunded) smsExpenses.settle(record.providerId, record.requestId, "refunded");
      if (success && receipt?.charged) smsExpenses.settle(record.providerId, record.requestId, "charged");
      const current = jobs.get(record.jobId);
      if (success && current?.smsAwaitingCancellation && smsCancellations.count(record.jobId) === 0) {
        current.smsAwaitingCancellation = false; current.smsAutoStopped = false;
        setImmediate(() => maybeAcquireAutomaticSms(current));
      }
      const job = jobs.get(record.jobId);
      if (job && !job.deleted) { appendJobLog(job, success ? `[sms] 订单 ${JSON.stringify(record.requestId)} ${receipt?.charged ? "已收码扣费，取消流程已收尾" : receipt?.refunded ? "已取消并退款" : "已结束（平台未确认退款）"}。\n` : `[sms] 订单 ${JSON.stringify(record.requestId)} 取消待重试，记录已保留。\n`); touch(job); }
    },
  });
  const automationBlockWrites = new Map();
  const automationBlockRunning = new Set();
  const customSmsPoolPositions = new Map();
  const emailJobLocks = new Map();
  const smsCostWrites = new Map();
  const smsExpenses = new SmsExpenses(book, email => queueSmsCostSync(email));
  const smsPoolHealth = new SmsPoolHealth(path.join(OUTPUT_ROOT, "sms-pool-health.json"));
  const childAccountPool = new ChildAccountPool(path.join(OUTPUT_ROOT, "child-account-pool.json"));
  const workspaceInvitations = new WorkspaceInvitations({
    directory: path.join(OUTPUT_ROOT, "workspace-invitations"), execute: runWorkspaceInvitation,
    onChange: async task => {
      if (task.mode === "pool" && ["completed", "partial", "failed"].includes(task.status)) await childAccountPool.settle(task);
      const parent = jobs.get(task.jobId);
      if (!parent || parent.deleted) return;
      parent.workspaceInvitation = task; touch(parent); await saveJobMetadata(parent);
      if (["completed", "partial", "failed"].includes(task.status)) {
        const content = `[workspace-members] 空间 ${task.workspaceName || task.workspaceId}；邀请 ${task.invited}/${task.total}；快捷导入 ${task.imported}。${task.error || ""}\n${task.results.map(r => `${r.email}：${r.error || (r.imported ? "已导入，继续执行 team 预设" : r.status || "已邀请")}`).join("\n")}\n`;
        appendAccountLogResult(parent, "workspace_invite", task.status === "completed" ? "completed" : "failed", task.finishedAt, content);
        await recordCredentialHistory(path.dirname(parent.outputPath), { type: "workspace_members", stage: task.status,
          email: parent.email, after: { workspaceId: task.workspaceId, workspaceName: task.workspaceName, ownerEmail: task.ownerEmail, results: task.results } }, { key: `workspace-invite:${task.id}` });
      }
    },
  });
  let outputSyncPromise = null;
  let lastOutputSyncAt = 0;
  const dispatchPaused = options.releaseDispatchPaused || releaseDispatchPaused;
  let admittedWrites = 0, startupDispatchTimer, dispatchStarted = false;
  let shuttingDown = false;
  let queueSchedulingPaused = true;
  let activeWebSessionChecks = 0;
  const activeWebSessionCheckAccounts = new Map();
  let accountProxyAssignmentPromise = Promise.resolve();
  const accountProxyReservations = new Map();
  const proxyRotation = new ProxyRotation({
    getSettings: () => consoleSettings.current.proxyRotation,
    canRun: () => !shuttingDown && !dispatchPaused() && ["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)
      && Boolean(sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey),
    getAccounts: () => ({ pool: monitorBackendIdentity(sub2ApiSettingsConfig), accounts: listUniqueJobs().filter(j => !j.deleted && j.resultSaved) }),
    eligible: rotationEligible,
    rotate: (job, settings, current) => withEmailJobLock(job.email, () => switchJobProxyBinding(job, null, { automatic: true, relogin: settings.relogin, current })),
    onError: (error, job) => {
      if (job && !job.deleted) { appendJobLog(job, `[proxy-rotation] 轮换失败，稍后重试：${error.message}\n`); touch(job); }
      else console.error("[proxy-rotation] 到期任务扫描失败");
    },
  });
  const poolRefreshTimers = new Map();
  const poolRefreshOperations = new Set();
  const accountSecurityChecks = new Set();
  const pendingCodexBlocks = new Set();
  const pausedCodexChecks = new Map();
  const manualWebSessionChecks = new Map();
  const manualWebSessionCheckOperations = new Set();
  let drainingWebSessionChecks = false;
  let shutdownPromise = null;
  let sub2ApiSettingsConfig = null;
  let sub2ApiMonitorConfig = null;
  // Upload profiles share the global Sub2API connection and monitor switch.
  // The selected profile only carries account-pool/upload behavior.
  let sub2ApiProfiles = new Map();
  let sub2ApiPlanTypeBindings = {};
  let sub2ApiActiveProfileId = "default";
  let planTypeLabelMapping = {};
  let planTypeLabelMappingConfigured = false;
  let sub2ApiRecoveryPending = null;
  let sub2ApiRecoverySnapshot = null;
  let sub2ApiMonitorPromise = null;
  let sub2ApiAccountStatusPromise = null;
  const usageSnapshots = new UsageSnapshots(path.join(OUTPUT_ROOT, "usage-snapshots.json"));
  const subscriptionHistory = new SubscriptionHistory(path.join(OUTPUT_ROOT, "subscription-history.json"));
  const historySync = createSubscriptionHistorySync({
    history: subscriptionHistory, listJobs: listUniqueJobs, readCredentialHistory,
    getPlanType: getJobPlanType, isAccountBlocked: accountAutomationBlocked,
    getUserCost: job => getSub2ApiAccountStatusForJob(job).usage?.totals?.userCost,
    accountEmail: sub2ApiAccountEmail,
  });
  const ensureSubscriptionHistoryFresh = historySync.ensureFresh;
  function refreshSubscriptionHistory() {
    historySync.invalidate();
    return historySync.ensureFresh();
  }
  const readUsageTotals = createUsageTotalsReader({
    getSettings: () => ({ ttlMs: consoleSettings.current.monitoringSettings.usageTotalsIntervalSeconds * 1000, concurrency: consoleSettings.current.monitoringSettings.usageTotalsConcurrency }),
    isBlocked: id => sessionResetPoolIdPaused(id) || [...sub2ApiAccountStatusCache.accounts].some(([email, account]) => account.accountIds?.map(String).includes(String(id)) && (inspectionPaused(email) || accountAutomationBlocked(email))),
    request: (...args) => shuttingDown
    ? Promise.reject(new Error("Service is shutting down")) : requestSub2Api(...args) });
  const readResetCredits = createResetCreditsReader({
    getSettings: () => ({ ttlMs: consoleSettings.current.monitoringSettings.resetCreditsIntervalSeconds * 1000, concurrency: consoleSettings.current.monitoringSettings.resetCreditsConcurrency }),
    isBlocked: id => sessionResetPoolIdPaused(id) || [...sub2ApiAccountStatusCache.accounts].some(([email, account]) => account.accountIds?.map(String).includes(String(id)) && (inspectionPaused(email) || accountAutomationBlocked(email))),
    normalize: payload => normalizeSub2ApiUsagePayload(payload, { resetCreditsRefreshed: true }),
    onAuthorizationFailure: (config, id) => {
      // Provider reads can hold the email lock. Queue recovery without awaiting
      // that lock from inside the read itself.
      void recoverQuotaAuthorization(config, id).catch(error => console.warn('[quota] 授权恢复失败：' + error.message));
      return Promise.resolve();
    },
    request: (...args) => shuttingDown
      ? Promise.reject(new Error("Service is shutting down")) : requestSub2Api(...args),
  });
  let sub2ApiAccountStatusCache = {
    backend: null,
    fetchedAt: null,
    accounts: new Map(),
  };
  let publicProxyCatalog = { backend: null, proxies: new Map() };
  // Complete inventory for bound-IP filters; active-only lookups must not
  // erase expired/disabled nodes from this snapshot.
  let boundProxyCatalog = { backend: null, fetchedAt: 0, proxies: new Map() };
  let boundProxyCatalogPromise = null;
  const stopProxyUsage = onProxyRequestUsed(({route}) => {
    if (shuttingDown || !sub2ApiSettingsConfig) return;
    for (const job of jobs.values()) {
      if (!job.deleted && !job.proxyFallbackActive && job.assignedProxyId && job.boundIp && route === proxyRouteKey(job.proxyUrl)) {
        const proxy = publicProxyCatalog.backend === monitorBackendIdentity(sub2ApiSettingsConfig) ? publicProxyCatalog.proxies.get(Number(job.assignedProxyId)) : null;
        book.proxyActivity.noteUse(monitorBackendIdentity(sub2ApiSettingsConfig), proxy?.detectedIpAddress || job.boundIp, accountLoginEmails.key(job.email));
      }
    }
  });
  let mailRequestConfig = { method: "GET", url: null, headers: {} };
  const sub2ApiRequestControllers = new Set();
  const sub2ApiRequestPromises = new Set();
  const sub2ApiAutoRepairPromises = new Set();
  const directTlsProfileProbe = new DirectTlsProfileProbe({
    explicitProfile: process.env.TOSUB2_TLS_PROFILE,
    validationUrl: `${String(process.env.CHATGPT_BASE || "https://chatgpt.com").replace(/\/$/, "")}/`,
  });
  const directPublicIp = createDirectPublicIpReader();

  const sub2ApiMonitorState = {
    running: false,
    lastCheckAt: null,
    nextCheckAt: null,
    lastError: null,
    lastResult: null,
    planTypes: Object.create(null),
    planTypesBackend: null,
  };

  const importDayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });

  const webSessionMonitor = new WebSessionMonitor({
    dispatchPaused,
    filePath: path.join(OUTPUT_ROOT, "web-session-monitor.json"),
    getSettings: () => consoleSettings.current.webSessionMonitorSettings,
    listJobs: async () => {
      // Resolve pool bans before missing-session recovery can enqueue a login at startup.
      await loadSub2ApiAccountStatus();
      return listUniqueJobs();
    },
    isBusy: job => inspectionPaused(job.email) || overloadCooldown.isPaused(job.email) || degradationCooldown.isPaused(job.email) || shuttingDown || !canLoginWeb(job, { maintenance: true }) || job.status === "canceled" || Boolean(job.webSessionMaintenancePause),
    hasSession: async job => {
      try { await fs.access(webSessionPathForJob(job)); return true; }
      catch (error) { return error.code !== "ENOENT"; } // Permissions/I/O errors must reach the probe, not trigger a login.
    },
    restoreMissingSession: job => !job.webSessionMaintenancePause && ((job.resultSaved && !job.poolOnly) || Boolean(job.webLoginCompletedAt)),
    withSlot: withWebSessionCheckSlot,
    probe: async job => {
      let snapshot;
      try { snapshot = await probeAccountWebSession(job); }
      catch (error) {
        if (isPermanentAccountFailure(error.message)) {
          markAutoRepairBlocked(job, error.message);
          await automationBlockWrites.get(job.email.toLowerCase());
        }
        throw error;
      }
      await reconcilePlanAutomations(job, snapshot.planType, { observedOnWeb: true });
      if (snapshot.workspaceRoles) Object.assign(job, workspaceOwnerFields(snapshot.workspaceRoles));
      if (snapshot.securityState) job.securityState = mergeSecurityState(job.securityState, snapshot.securityState);
      await saveJobMetadata(job);
      if (!job.resultSaved && snapshot.planType) {
        job.workspacePlanType = snapshot.planType;
        if (snapshot.repairReason === "plan_changed") snapshot.repairReason = null;
        await saveJobMetadata(job);
      }
      if (sessionResetAutomationPaused(job.email)) {
        // The pool pause survives a failed reset. Only Web failures can trigger
        // repair while it is held, so OAuth drift does not start a Web cooldown.
        if (!webSessionNeedsLogin(snapshot.repairReason)) snapshot.repairReason = null;
        return snapshot;
      }
      if (job.resultSaved && !snapshot.repairReason && consoleSettings.current.accountProxyMode === "plan" && snapshot.planType) {
        const target = jobSub2ApiProxyConfig(job, snapshot.planType)?.proxyId;
        const fixedId = normalizeStoredProxyId(target);
        if ((target === SUB2API_PROXY_DIRECT && (job.assignedProxyId || job.proxyUrl))
          || (fixedId && fixedId !== normalizeStoredProxyId(job.assignedProxyId))
          || (target === SUB2API_PROXY_BALANCED && !normalizeStoredProxyId(job.assignedProxyId))) snapshot.repairReason = "binding_changed";
      }
      if (job.resultSaved && !snapshot.repairReason && job.poolRefreshAction && !job.poolRefreshReady && job.poolRefreshError) {
        snapshot.repairReason = "authorization_pending";
      }
      return snapshot;
    },
    lock: (job, fn) => withEmailJobLock(job.email, fn),
    repair: async (job, { reason }) => {
      if (dispatchPaused() || inspectionPaused(job.email) || overloadCooldown.isPaused(job.email) || degradationCooldown.isPaused(job.email)) return false;
      const webOnly = !job.resultSaved || webSessionNeedsLogin(reason);
      if (!webOnly && sessionResetAutomationPaused(job.email)) return false;
      if (automaticLoginBlocked(job, webOnly ? "web" : "oauth")) return false;
      if (webOnly) {
        job.webSessionMonitorRepair = true;
        await startWebLogin(job, { maintenance: true });
      } else await forceReloginJob(job, {}, { webSessionMonitorRepair: true, poolRefreshAction: "relogin" });
      appendJobLog(job, webOnly ? "[web-session-monitor] 先独立恢复 Web 登录态；恢复后复查空间与绑定，保留现有 Codex 凭据。\n"
        : "[web-session-monitor] 已确认 Web 会话或空间/PlanType 变化，进入共享登录队列；完成后更新授权与号池绑定。\n");
      await saveJobMetadata(job);
      return true;
    },
  });

  const overloadMonitor = new OverloadMonitor({
    dispatchPaused,
    getWindowMinutes: () => consoleSettings.current.overloadAutoCooldownSettings.windowMinutes,
    getAdditionalTargets: () => overloadCooldown.countTargets(),
    onOverloadCounts: (email, sample) => overloadCooldown.observeCounts(email, sample),
    getMonitoringSettings: () => ({ intervalMs: consoleSettings.current.monitoringSettings.overloadIntervalSeconds * 1000, concurrency: consoleSettings.current.monitoringSettings.overloadConcurrency }),
    isBlocked: email=>inspectionPaused(email) || codexChecksBlocked(email),
    filePath: path.join(OUTPUT_ROOT, "overload-monitor.json"),
    getConfig: () => sub2ApiSettingsConfig || sub2ApiMonitorConfig,
    backendIdentity: monitorBackendIdentity,
    request: requestSub2Api,
    listAccounts: async (config) => {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("Sub2API 账号列表不完整，过载统计未完成");
      const mapping = new Map();
      const limited = new Set(listing.accounts.filter(a => accountRateLimit(a).limited || usageRestricted(normalizeSub2ApiUsage(a))).map(sub2ApiAccountEmail));
      for (const account of listing.accounts) {
        const email = sub2ApiAccountEmail(account);
        const id = normalizeSub2ApiAccountId(account.id);
        if (!email || !id || (account.platform && account.platform !== "openai") || sub2ApiAccountSchedulable(account) !== true || limited.has(email)) continue;
        mapping.set(email, [...new Set([...(mapping.get(email) || []), id])]);
      }
      return mapping;
    },
  });

  const overloadCooldown = new OverloadCooldown({
    dispatchPaused,
    getValidity: email => { const job = findJobByEmail(email); return readAccountTags(job?.remark || "", job?.accountTagsCleared).validity; },
    onResume: (email, event) => modelFingerprint.markOverloadResume(email, event),
    getMonitoringSettings: () => ({ intervalMs: consoleSettings.current.monitoringSettings.overloadIntervalSeconds * 1000, concurrency: consoleSettings.current.monitoringSettings.overloadCooldownConcurrency }),
    isBlocked: email => accountAutomationBlocked(email) || sessionResetAutomationPaused(email),
    isCountBlocked: email=>inspectionPaused(email) || degradationCooldown.isPaused(email) || codexChecksBlocked(email),
    filePath: path.join(OUTPUT_ROOT, "overload-cooldown.json"),
    getConfig: () => sub2ApiSettingsConfig || sub2ApiMonitorConfig,
    backendIdentity: monitorBackendIdentity,
    getSettings: email => {
      const defaults = defaultOverloadSettings(consoleSettings.current.overloadAutoCooldownSettings);
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      const job = findJobByEmail(email);
      const type = normalizePlanType(job && getJobPlanType(job) || "unknown").toLowerCase();
      const binding = resolveSub2ApiProfileBinding(type);
      const policies = binding ? sub2ApiProfiles.get(binding)?.fingerprintPoolPolicies : config?.fingerprintPoolPolicies;
      const groups = policies?.[type]?.overload;
      // Unconfigured PlanTypes use the displayed default action. Only saved
      // per-PlanType groups override it; retired global groups never do.
      const settings = groups ? { ...defaults, stateStrategies: groups } : defaults;
      return inspectionPaused(email) || [...jobs.forAccount(accountLoginEmails.key(email))].some(j => !j.deleted && j.codexEmailGate?.required)
        ? { ...settings, reauthorizeAfterCooldown: false } : settings;
    },
    request: requestSub2Api,
    onChange: invalidateSub2ApiAccountStatusCache,
    onNeedCounts: () => { overloadMonitor.trigger(); wakeOverloadResumeChecks(); },
    afterPause: prepareCooldownSessionReset,
    beforeResume: prepareCooldownSessionReset,
    listAccounts: async config => {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("Sub2API 账号列表不完整，自动冷却检查未完成");
      const mapping = new Map();
      const limited = new Set(listing.accounts.filter(a => accountRateLimit(a).limited || usageRestricted(normalizeSub2ApiUsage(a))).map(sub2ApiAccountEmail));
      for (const account of listing.accounts) {
        const email = sub2ApiAccountEmail(account);
        const id = normalizeSub2ApiAccountId(account.id);
        if (!email || !id || (account.platform && account.platform !== "openai")) continue;
        mapping.set(email, [...(mapping.get(email) || []), { id, enabled: sub2ApiAccountSchedulable(account) === true, canCount: !limited.has(email) }]);
      }
      return mapping;
    },
  });

  overloadCooldown.reduceConcurrency = reducePoolConcurrency;
  const concurrencyOwner = (email, id) => {
    const entry = modelFingerprint.accounts.get(email.toLowerCase());
    return JSON.stringify({ override: entry?.concurrencyOverrides?.[id], manual: entry?.concurrencyManualEdits?.[id] });
  };
  overloadCooldown.restoreConcurrency = (email, config, id, intent, prepare) => modelFingerprint.manualConcurrency(email, async recordEdit => {
    const response = await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`);
    const account = response?.data || response, current = account?.concurrency;
    const assertCurrent = () => {
      if (dispatchPaused() || overloadCooldown.isBlocked(email) || overloadCooldown.isCountBlocked(email)
        || monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig)) throw Error('恢复并发状态已变化，等待重试');
    };
    assertCurrent();
    if (sub2ApiAccountSchedulable(account) !== true || accountRateLimit(account).limited || usageRestricted(normalizeSub2ApiUsage(account))) throw Error('账号暂不可恢复并发，等待重试');
    if (!Number.isInteger(current) || current < 0 || current > 10000) throw Error('号池账号并发值不可用，等待重试');
    if (current === intent.previous) return { status: 'restored' };
    if (current !== intent.value || concurrencyOwner(email, id) !== intent.owner) return { status: 'superseded' };
    await recordEdit(id);
    await prepare({ owner: concurrencyOwner(email, id) });
    assertCurrent();
    await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ concurrency: intent.previous }) });
    invalidateSub2ApiAccountStatusCache();
    return { status: 'restored' };
  }, { planType: getJobPlanType(findJobByEmail(email)), backend: monitorBackendIdentity(config), value: intent.previous, config });
  overloadCooldown.getFingerprintStatus = email => {
    const job = findJobByEmail(email);
    return modelFingerprint.groupResult(email, getJobPlanType(job) || "unknown")?.status;
  };

  async function reducePoolConcurrency(email, config, id, concurrency, responsePolicy, prepare = async () => {}, prior) {
    return modelFingerprint.manualConcurrency(email, async recordEdit => {
      const response = await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`);
      const account = response?.data || response, previous = account?.concurrency;
      if (monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig)) throw Error("Sub2API 后端已变化，降并发操作等待原后端");
      if (dispatchPaused() || overloadCooldown.isBlocked(email) || overloadCooldown.isCountBlocked(email)) throw Error("账号过载处理已暂停，等待重试");
      if (responsePolicy && JSON.stringify(overloadCooldown.responseFor(email)) !== JSON.stringify(responsePolicy)) throw Error("降智状态或过载策略已变化，等待重新判断");
      if (sub2ApiAccountSchedulable(account) !== true || accountRateLimit(account).limited || usageRestricted(normalizeSub2ApiUsage(account))) return { skipped: true };
      if (!Number.isInteger(previous) || previous < 0 || previous > 10000) throw Error("号池账号并发值不可用，等待重试");
      if (prior && (previous !== prior.previous && previous !== prior.value || concurrencyOwner(email, id) !== prior.owner)) return { skipped: true };
      const value = Math.min(previous, concurrency);
      if (value !== previous) {
        await recordEdit(id);
        await prepare({ previous, value, owner: concurrencyOwner(email, id) });
        if (dispatchPaused() || overloadCooldown.isBlocked(email) || overloadCooldown.isCountBlocked(email)
          || monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig)) throw Error('账号过载处理已暂停，等待重试');
        if (responsePolicy && JSON.stringify(overloadCooldown.responseFor(email)) !== JSON.stringify(responsePolicy)) throw Error("降智状态或过载策略已变化，等待重新判断");
        await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ concurrency: value }) });
        invalidateSub2ApiAccountStatusCache();
      }
      return { previous: prior?.previous ?? previous, value };
    }, { planType: getJobPlanType(findJobByEmail(email)), backend: monitorBackendIdentity(config), value: concurrency, config });
  }

  const accountSessionResets = new AccountSessionResets(path.join(OUTPUT_ROOT, "account-session-resets.json"));
  const sessionResetStarts = new Map();

  const degradationCooldown = new DegradationCooldown({
    filePath: path.join(OUTPUT_ROOT, "degradation-cooldown.json"), dispatchPaused,
    getConfig: () => sub2ApiSettingsConfig || sub2ApiMonitorConfig, backendIdentity: monitorBackendIdentity,
    getRule: () => modelFingerprint.settings.degradationCooldown,
    getValidity: email => { const job = findJobByEmail(email); return readAccountTags(job?.remark || "", job?.accountTagsCleared).validity; },
    sharedLock: (email, action) => overloadCooldown.lock(email, action),
    isBlocked: email => accountAutomationBlocked(email) || sessionResetAutomationPaused(email) || overloadCooldown.isPaused(email),
    canStart: email => !inspectionPaused(email) && !shuttingDown && !findJobByEmail(email)?.proxyBindingInProgress,
    getMonitoringSettings: () => ({ intervalMs: 30_000, concurrency: consoleSettings.current.monitoringSettings.overloadCooldownConcurrency }),
    request: requestSub2Api, onChange: invalidateSub2ApiAccountStatusCache,
    prepareRelogin: (email, event) => prepareCooldownSessionReset(email, { ...event, source: "degradation" }),
    listAccounts: async config => {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw Error("号池账号列表不完整，降智冷却等待重试");
      const mapping = new Map();
      for (const account of listing.accounts) {
        const email = sub2ApiAccountEmail(account), id = normalizeSub2ApiAccountId(account.id);
        if (!email || !id || account.platform !== "openai" || account.type !== "oauth" || account.status !== "active") continue;
        mapping.set(email, [...(mapping.get(email) || []), { id, enabled: sub2ApiAccountSchedulable(account) === true,
          canCount: !accountRateLimit(account).limited && !usageRestricted(normalizeSub2ApiUsage(account))
            && !overloadCooldown.isManuallyDisabled(email, id, config) }]);
      }
      return mapping;
    },
  });

  const fingerprintAccountReader = createFingerprintAccountReader(requestSub2Api);
  async function readFingerprintAccount(config, id) {
    const account = await fingerprintAccountReader(config, id);
    const proxy = { id: Number(account.proxy_id), url: account.fingerprintProxyUrl, ipAddress: account.fingerprintProxyAddress };
    const exit = !account.parent_account_id && proxy.id && proxy.url ? confirmedExit(proxyDiagnostics.get(monitorBackendIdentity(config), proxy)) : null;
    return { ...account, ...(exit ? {fingerprintRoute:{proxyId:proxy.id,ipAddress:exit.ip}} : {}), group_ids: sub2ApiAccountGroupIds(account), fingerprintCooling: overloadCooldown.ownsPause(sub2ApiAccountEmail(account), account.id) || degradationCooldown.ownsPause(sub2ApiAccountEmail(account), account.id) };
  }
  const fingerprintSampler = createFingerprintSampler({ getAccount: readFingerprintAccount, getProxies: listSub2ApiProxies,
    testUrl: process.env.NODE_ENV === "test" ? process.env.TOSUB2_FINGERPRINT_TEST_URL : undefined });
  function assertChatAccount(config, record, id, email) {
    if (config !== sub2ApiSettingsConfig) throw httpError(409, "号池配置已变更，请重新打开对话");
    if (String(record?.id) !== id || record.platform !== "openai" || record.type !== "oauth" || sub2ApiAccountEmail(record) !== email)
      throw httpError(409, "号池账号身份已变更，请重新选择");
    // Dispatch flags describe normal pool traffic. A pinned diagnostic request
    // can report the actual upstream limit without changing pool scheduling.
    if (!["active", "error"].includes(record.status) || accountAutomationBlocked(email) || sessionResetAutomationPaused(email))
      throw httpError(409, "该账号已停用、封禁或正在进行会话维护");
  }
  async function chatTarget(job,requested) {
    const c=sub2ApiSettingsConfig;
    if(!c?.adminApiKey || accountAutomationBlocked(job.email))throw httpError(409,"该账号或号池不可用");
    const status=getSub2ApiAccountStatusForJob(job,await loadSub2ApiAccountStatus({forceRefresh:true}));
    const ids=[...new Set((status.accountIds||[]).map(String))];
    const id=String(requested || (ids.length===1?ids[0]:""));
    if(!ids.includes(id))throw httpError(409,"请选择该账号对应的号池 OAuth ID");
    const current=await getSub2ApiAccount(c,id);
    assertChatAccount(c, current, id, job.email.toLowerCase());
    return {id,account:job.email.toLowerCase(),pool:poolKey(c),c};
  }
  const chatModels = createChatCatalog({ identity: monitorBackendIdentity, request: requestSub2Api });
  const chatStore=new AccountTestChat(book,{catalog:async (target)=>(await chatModels(target)).models,send:async(t,model,prompt,signal,messages,generateImage)=>{
    const record=await readFingerprintAccount(t.c,t.id);
    try { assertChatAccount(t.c, record, t.id, t.account); }
    catch (error) { throw Object.assign(error, { chatMessage: error.message }); }
    try {
      return await (options.accountChatSampler || fingerprintSampler)(t.c, record, model, prompt, signal, {
        messages, upstreamModel: true, accountChat: true, generateImage,
      });
    } catch (error) {
      if (error?.chatMessage) throw error;
      throw Object.assign(new Error("Account chat request failed"), { chatMessage: fingerprintFailure(error).message });
    }
  }});
  const modelFingerprint = new ModelFingerprintService({
    onVerdict: (email, at, status, round) => book.recordQuality(email, at, status, round),
    onCompleted: async (email, round) => {
      try { await degradationCooldown.observeVerdict(email, round); }
      catch { console.error("[degradation-cooldown] 冷却状态保存失败，等待后续检测重试"); }
    },
    dispatchPaused,
    isBlocked: (email, { manual = false, overloadResumeId } = {}) => {
      if (overloadResumeId && (overloadCooldown.isPaused(email) || degradationCooldown.isPaused(email))) return true;
      if (!manual && (inspectionPaused(email) || degradationCooldown.isPaused(email))) return true;
      if (manual && manualFingerprintAllowed(findJobByEmail(email))) return false;
      if (codexChecksBlocked(email)) return true;
      const job = findJobByEmail(email), state = job && getSub2ApiAccountStatusForJob(job);
      return Boolean(state && state.inPool === true && state.enabled === false);
    },
    filePath: path.join(OUTPUT_ROOT, "model-fingerprint.json"),
    getContext: () => ({ config: sub2ApiSettingsConfig, backend: sub2ApiSettingsConfig ? monitorBackendIdentity(sub2ApiSettingsConfig) : null,
      profiles: [...sub2ApiProfiles.values()].map(p => ({ id: p.id, name: p.name, groupIds: p.groupIds || [], planTypes: Object.keys(sub2ApiPlanTypeBindings).filter(t => sub2ApiPlanTypeBindings[t] === p.id) })),
      routing: JSON.stringify({ bindings: sub2ApiPlanTypeBindings, profiles: [...sub2ApiProfiles.values()].map(p => [p.id, p.groupIds]) }),
      jobs: listUniqueJobs().filter(j => !j.deleted && !isActive(j.status) && codexMonitoringAllowed(j)).map(j => ({
        email: j.email, planType: getJobPlanType(j) || "unknown",
        importCheckPending: ["pending", "running"].includes(j.autoTaskStatus)
          && j.autoTaskActions.slice(j.autoTaskIndex).includes(IMPORT_FINGERPRINT_ACTION),
      })) }),
    listTargets: async (config, { manual = false } = {}) => {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("Sub2API 账号列表不完整");
      const limited = new Set(listing.accounts.filter(a => accountRateLimit(a).limited || usageRestricted(normalizeSub2ApiUsage(a))).map(sub2ApiAccountEmail));
      return listing.accounts.filter(a => a.platform === "openai" && sub2ApiAccountEmail(a) && (sub2ApiAccountSchedulable(a) === true || manual && a.status === "active" && (overloadCooldown.ownsPause(sub2ApiAccountEmail(a), a.id) || degradationCooldown.ownsPause(sub2ApiAccountEmail(a), a.id))) && !limited.has(sub2ApiAccountEmail(a))).map(a => ({ id: a.id, email: sub2ApiAccountEmail(a), profileId: resolveSub2ApiConfigForAccount(config, a).profileId }));
    },
    getAccount: readFingerprintAccount, getPoolAccount: getSub2ApiAccount, sample: fingerprintSampler,
    getPoolNumberJobs: () => listUniqueJobs().filter(job => !job.deleted && !isActive(job.status))
      .map(job => ({ email: job.email, planType: getJobPlanType(job) || "unknown" })),
    getPoolNumberPolicy: (email, planType, field, verdict) => {
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      const type = normalizePlanType(planType).toLowerCase();
      if (!config || !type) return null;
      const binding = resolveSub2ApiProfileBinding(type);
      const policies = binding ? sub2ApiProfiles.get(binding)?.fingerprintPoolPolicies : config.fingerprintPoolPolicies;
      const job = findJobByEmail(email);
      const tags = readAccountTags(job?.remark, job?.accountTagsCleared);
      const policy = policies && Object.hasOwn(policies, type) ? policies[type] : null;
      if (!policy) return tags.validity === "轮转" ? { enabled: false, value: null } : null;
      const enabled = policy[field].enabled && (tags.validity === "长效" || tags.validity === "轮转");
      const value = fingerprintPoolNumber(policy, field, verdict, tags);
      return { enabled, value, skip: enabled && value === null };
    },
    getPoolNumberDefaults: async (email, id, planType) => {
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      if (!config) return {};
      const account = await getSub2ApiAccount(config, id);
      if (!account) return {};
      const accountConfig = resolveSub2ApiConfigForAccount(config, { ...account, plan_type: planType,
        credentials: { ...account.credentials, plan_type: planType }, extra: { ...normalizeSub2ApiExtra(account.extra), plan_type: planType } });
      const defaults = { priority: accountConfig.priority, concurrency: accountConfig.concurrency };
      if (accountConfig.importDatePriority?.enabled) {
        const listing = await listSub2ApiAccounts(config, { withMeta: true });
        if (!listing.complete) throw Error("号池列表不完整，请稍后重试");
        const row = listing.accounts.find(item => String(item.id) === String(id));
        if (row) defaults.priority = importDatePriorities(listing.accounts, config).get(row) ?? defaults.priority;
      }
      return defaults;
    },
    onAccountFailure: recoverFingerprintAuthorization,
    updateGroups: async (config, id, ids) => requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ group_ids: ids.map(Number) }) }),
    updateConcurrency: async (config, id, concurrency) => requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ concurrency }) }),
    updatePriority: async (config, id, priority) => requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ priority }) }),
    onChange: invalidateSub2ApiAccountStatusCache,
  });
  async function recoverFingerprintAuthorization(email, failure, source = 'fingerprint') {
    return withEmailJobLock(email, async () => {
      const job = findJobByEmail(email);
      if (!job || shuttingDown || accountAutomationBlocked(email) || sessionResetAutomationPaused(email)) return;
      if (failure.httpStatus === 429 || failure.code === "QUOTA") { await stopUnavailableCodexChecks(email, failure.httpStatus === 429 ? "429 限流" : "上游返回用量限额"); return; }
      if (failure.code === "BANNED") {
        markAutoRepairBlocked(job, failure.upstreamCode || "account_deactivated");
        await automationBlockWrites.get(email.toLowerCase());
        return;
      }
      if (isActive(job.status) || job.autoRepairOperation || job.poolRefreshAction || job.webSessionMaintenancePause || isAutoRepairCoolingDown(job)) return;
      await reloadMissingJobCredentials(job);
      if (!getAutoRepairEligibility(job).eligible) {
        appendJobLog(job, "[fingerprint] 授权失效，但自动登录资料不完整，等待人工处理。\n");
        return;
      }
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("号池列表不完整，等待重试授权修复");
      await reconcileSub2ApiAccountBans(config, listing.accounts);
      if (accountAutomationBlocked(email)) return;
      const accounts = listing.accounts.filter(a => sub2ApiAccountEmail(a) === email && a.platform === "openai" && a.type === "oauth" && sub2ApiAccountSchedulable(a) === true);
      if (!accounts.length) return;
      const operation = createSub2ApiAutoRepairOperation(config, accounts, snapshotSub2ApiProfileState());
      await forceReloginJob(job, {}, { autoRepair: operation, webSessionMonitorRepair: true });
      appendJobLog(job, `[${source}] 检测凭据已失效，已加入共享授权修复队列；先验证 Web，再恢复 OAuth。\n`);
      await saveJobMetadata(job);
    });
  }
  function fingerprintGroupIds(config, account, groups, currentAccount = null) {
    return modelFingerprint.filterGroups(sub2ApiAccountEmail(account), extractPlanTypeFromAccount(account, { preferJwt: false }) || "unknown", config.profileId || "default", groups, currentAccount);
  }
  async function recoverQuotaAuthorization(config, id) {
    if (shuttingDown || !sub2ApiMonitorConfig?.enabled
      || monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiMonitorConfig)) return;
    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) return;
    const account = listing.accounts.find(a => String(a.id) === String(id) && a.platform === 'openai' && a.type === 'oauth');
    if (!account || sub2ApiPermanentAccountFailure(account)) return;
    await recoverFingerprintAuthorization(sub2ApiAccountEmail(account), { code: 'AUTH', httpStatus: 401, upstreamCode: 'token_revoked' }, 'quota');
  }

  const { host: requestedHost, port: requestedPort } = options;
  const hmrPort = requestedPort <= 45_535 ? requestedPort + 20_000 : requestedPort - 20_000;
  let server, vite;

  function isWildcardHost(host) {
    return host === "0.0.0.0" || host === "::";
  }

  function getConsoleUrls(host, port) {
    if (!isWildcardHost(host)) return [`http://${host}:${port}`];
    const addresses = Object.values(os.networkInterfaces())
      .flatMap((entries) => entries || [])
      .filter((entry) => entry.family === "IPv4" && !entry.internal)
      .map((entry) => entry.address);
    return [
      `http://127.0.0.1:${port}`,
      ...[...new Set(addresses)].map((address) => `http://${address}:${port}`),
    ];
  }

  async function handleApi(req, res, requestUrl) {
    if (req.method === "GET" && requestUrl.pathname === "/api/bootstrap") {
      sendJson(res, 200, {
        token: consoleToken,
        taskSettings: publicTaskSettings(false),
        features: {
          retry: true,
          regenerate: true,
          phoneContext: true,
          batchDownload: true,
          bulkActions: true,
          pagination: true,
          uniqueEmail: true,
          smsProviders: publicSmsProviderDefinitions(),
          queue: true,
          taskSettings: true,
          sourceExport: true,
          cancelAll: true,
          sub2apiUpload: true,
          sub2apiPipeline: true,
          sub2apiMonitor: true,
          tlsFingerprint: true,
          totpSetup: true,
          credentialDetails: true,
          totpReplace: true,
          passwordAdd: true,
          forceRelogin: true,
          webLogin: true,
          accountSessions: true,
          accountWorkspaces: true,
          workspaceMembers: true,
          accountUsage: true,
          accountPricing: true,
          sub2apiAccountStatus: true,
          sub2apiAccountToggle: true,
          sub2apiAccountPriority: true,
          sub2apiAccountConcurrency: true,
          accountRemarks: true,
          accountTags: true,
          overloadDetection: true,
          proxyQuality: true,
          overloadAutoCooldown: true,
          modelFingerprint: true,
        },
      });
      return;
    }

    if (req.headers["x-console-token"] !== consoleToken) {
      sendJson(res, 403, { error: "Invalid console token", code: "INVALID_CONSOLE_TOKEN" });
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/release-drain") {
      const busyJobs = [...jobs.values()].filter(j => !j.deleted && (isActive(j.status) || j.autoTaskStatus === "running")).length;
      const busyWorkers = workspaceInvitations.running.size + smsCostWrites.size + chatStore.work.size + Number(Boolean(financeWork)) + Number(iproyal.status().running) + admittedWrites + emailJobLocks.size + activeWebSessionChecks + manualWebSessionCheckOperations.size
        + sessionResetStarts.size + poolRefreshOperations.size + sub2ApiAutoRepairPromises.size + accountSecurityChecks.size
        + modelFingerprint.inFlight.size + modelFingerprint.runningTasks.size + accountDataSyncOperations.size + Number(Boolean(proxyRotation.running)) + proxyDiagnostics.pending.size
        + [cliRuntimeUpdates.running, webSessionMonitor.running, modelFingerprint.ticking, overloadMonitor.running, overloadCooldown.running, degradationCooldown.running, sub2ApiMonitorPromise].filter(Boolean).length;
      sendJson(res, 200, { paused: dispatchPaused(), ready: dispatchStarted && !shuttingDown, busyJobs, busyWorkers });
      return;
    }
    const kind = drainRequestKind(req.method, requestUrl.pathname);
    if (kind === "new" && dispatchPaused()) {
      res.setHeader("Retry-After", "15");
      sendJson(res, 503, { code: "RELEASE_DRAIN", error: "更新维护中：已暂停新任务，请在更新完成后重试" });
      return;
    }
    if (kind === "read") return dispatchApi(req, res, requestUrl);
    admittedWrites++;
    try { return await dispatchApi(req, res, requestUrl); }
    finally { admittedWrites--; }
  }

  async function dispatchApi(req, res, requestUrl) {
    if (req.method === "POST" && ["/api/codex-cli/ua/read", "/api/codex-cli/ua/sync", "/api/codex-cli/ua/gateway"].includes(requestUrl.pathname)) {
      if (["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])) throw httpError(403, "请从当前控制台管理 UA");
      const body = await readJson(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw httpError(400, "UA 请求格式错误");
      sendJson(res, 200, requestUrl.pathname.endsWith("/sync") ? await cliUaSettings.sync(body)
        : requestUrl.pathname.endsWith("/gateway") ? await cliUaSettings.saveGateway(body)
          : await cliUaSettings.read({ refreshCli: body.refreshCli === true, ...(typeof body.includeCli === "boolean" ? { includeCli: body.includeCli } : {}) }));
      return;
    }
    if (req.method === "GET" && requestUrl.pathname === "/api/codex-cli/runtime") { sendJson(res, 200, await cliRuntimeUpdates.snapshot()); return; }
    if (req.method === "POST" && ["/api/codex-cli/runtime/check", "/api/codex-cli/runtime/update"].includes(requestUrl.pathname)) {
      if (["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])) throw httpError(403, "请从当前控制台更新 Codex 环境");
      const body = await readJson(req);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw httpError(400, "Codex 更新请求格式错误");
      sendJson(res, requestUrl.pathname.endsWith("/update") ? 202 : 200,
        requestUrl.pathname.endsWith("/update") ? await cliRuntimeUpdates.update(body) : await cliRuntimeUpdates.check()); return;
    }
    if (requestUrl.pathname === "/api/project-update" && req.method==="GET") {
      sendJson(res,200,await projectUpdates.snapshot());return;
    }
    if (req.method==="POST" && ["/api/project-update/check","/api/project-update/install"].includes(requestUrl.pathname)) {
      // The existing authenticated console boundary applies here too. Reject
      // browser cross-site writes even if a caller has retained a console token.
      if (["cross-site","same-site"].includes(req.headers["sec-fetch-site"])) throw httpError(403,"请从当前控制台发起更新");
      if (requestUrl.pathname.endsWith("/check")) sendJson(res,200,await projectUpdates.check());
      else sendJson(res,202,await projectUpdates.apply(await readJson(req)));
      return;
    }
    if (requestUrl.pathname === "/api/finance/daily" && ["GET","POST"].includes(req.method)) {
      const day = requestUrl.searchParams.get("day") || book.today();
      if(req.method==="POST" && day!==book.today()) throw httpError(409,"历史日期只读");
      sendJson(res,200,req.method==="POST"? await refreshFinance():book.ledger(day)); return;
    }
    const inspectAction = /^\/api\/jobs\/([a-f0-9-]+)\/inspection-pause$/.exec(requestUrl.pathname);
    if(inspectAction && req.method==="POST") {
      const job=jobs.get(inspectAction[1]); if(!job || job.deleted)throw httpError(404,"账号不存在");
      const body=await readJson(req);book.pause(job.email,body.paused);touch(job);
      sendJson(res,200,{job:publicJob(job)});return;
    }
    const policyAction=/^\/api\/sub2api\/proxies\/(\d+)\/allocation$/.exec(requestUrl.pathname);
    if(policyAction && ["GET","PUT"].includes(req.method)) {
      const c=sub2ApiSettingsConfig,id=Number(policyAction[1]);
      if(!c?.adminApiKey)throw httpError(409,"请先配置号池");
      const catalog=normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api,c)),node=catalog.find(p=>p.id===id);
      if(!node)throw httpError(404,"代理不存在");
      const ip=proxyIpKey(node),ns=poolKey(c);for(const p of catalog)if(proxyIpKey(p)===ip)book.seeIp(ns,ip,p.created_at||p.createdAt);
      const body=req.method==="PUT"? await readJson(req):null;
      let policy;
      if(body) {
        const change=accountProxyAssignmentPromise.catch(()=>{}).then(()=>book.savePolicy(ns,id,ip,node.created_at||node.createdAt,body));
        accountProxyAssignmentPromise=change;policy=await change;
      } else policy=book.policy(ns,id,ip);
      sendJson(res,200,{ip,...policy});return;
    }
    const chatAction=/^\/api\/jobs\/([a-f0-9-]+)\/chat(?:\/(models|images\/([a-f0-9-]{36})))?$/.exec(requestUrl.pathname);
    if(chatAction && ["GET","POST"].includes(req.method)){
      const job=jobs.get(chatAction[1]);if(!job || job.deleted)throw httpError(404,"账号不存在");
      const account=job.email.toLowerCase();
      if (chatAction[3]) {
        if (req.method !== "GET") throw httpError(405, "仅可读取对话图片");
        const entry = chatStore.image(account, poolKey(sub2ApiSettingsConfig), chatAction[3]);
        if (!entry) throw httpError(404, "对话图片不存在");
        sendJson(res, 200, { mime: entry.mime, base64: Buffer.from(entry.image).toString("base64") });
        return;
      }
      if (req.method === "GET" && !chatAction[2]) {
        const remote = requestUrl.searchParams.get("remoteId");
        if (remote === null) sendJson(res, 200, { turns: chatStore.list(account) });
        else {
          if (!/^[1-9]\d{0,18}$/.test(remote)) throw httpError(400, "无效的号池账号 ID");
          const selected = requestUrl.searchParams.get("conversationId");
          sendJson(res, 200, chatStore.conversation(account, poolKey(sub2ApiSettingsConfig), remote, selected));
        }
        return;
      }
      const body=req.method==="POST"?await readJson(req):{};
      const target=await chatTarget(job,body.remoteId || requestUrl.searchParams.get("remoteId"));
      if(chatAction[2]){
        // The private GET route remains compatible with earlier console tabs.
        const fresh = req.method === "POST" || requestUrl.searchParams.get("refresh") === "1";
        const catalog = await chatModels(target, {fresh});
        sendJson(res, 200, {id:target.id, source:"sub2api-sync-upstream", ...catalog});
        return;
      }
      sendJson(res,202,await chatStore.start(account,target,body));return;
    }
    if (await handleReadRoute(req, res, requestUrl)) return;

    if (await handleSettingsRoute(req, res, requestUrl)) return;

    if (requestUrl.pathname === "/api/model-fingerprint/settings") {
      if (req.method === "POST") {
        const body = await readJson(req);
        if (body && Object.hasOwn(body, "patch")) await consoleSettings.saveFingerprintSettings(body.patch, { partial: true });
        else await consoleSettings.saveFingerprintSettings(body?.settings || body);
      } else if (req.method !== "GET") throw httpError(405, "Method not allowed");
      let groups = [], groupsError = null;
      if (sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey) {
        try { groups = await listSub2ApiTargetGroups(sub2ApiSettingsConfig); }
        catch { groupsError = "号池分组读取失败，请稍后重新打开设置"; }
      }
      sendJson(res, 200, { ...modelFingerprint.publicSettings(), groups, groupsError, ...consoleSettings.runtimeApplyStatus() }); return;
    }
    if (req.method === "GET" && requestUrl.pathname === "/api/model-fingerprint/reference") {
      sendJson(res, 200, await modelFingerprint.referenceInfo()); return;
    }
    const fingerprintHistoryMatch = /^\/api\/jobs\/([a-f0-9-]+)\/model-fingerprint\/history$/.exec(requestUrl.pathname);
    if (fingerprintHistoryMatch && req.method === "GET") {
      const job = jobs.get(fingerprintHistoryMatch[1]);
      if (!job || job.deleted) throw httpError(404, "账号不存在");
      sendJson(res, 200, requestUrl.searchParams.has("round") ? modelFingerprint.historyDetail(job.email, requestUrl.searchParams.get("round"))
        : { ...modelFingerprint.history(job.email, getJobPlanType(job) || "unknown"),
          quality: book.quality(accountLoginEmails.key(job.email), job.createdAt), joinedAt: job.createdAt }); return;
    }
    const fingerprintMatch = /^\/api\/jobs\/([a-f0-9-]+)\/model-fingerprint(?:\/(check))?$/.exec(requestUrl.pathname);
    if (fingerprintMatch && req.method === "POST") {
      const job = jobs.get(fingerprintMatch[1]);
      if (!job || job.deleted) throw httpError(404, "账号不存在");
      const planType = getJobPlanType(job) || "unknown";
      if (fingerprintMatch[2]) {
        if (accountAutomationBlocked(job.email)) throw httpError(409, "账号已确认永久停用，降智检测已停止");
        if (isActive(job.status)) throw httpError(409, "账号任务正在执行，请完成后再检测");
        const poolState = await loadSub2ApiAccountStatus({ forceRefresh: true });
        if (!manualFingerprintAllowed(job, poolState)) throw httpError(409, "账号需已加入号池并启用，或仅处于 helper 自动冷却中，且未封禁、限流或达到用量限额，才能手动检测");
        void modelFingerprint.run(job.email, planType, { manual: true }).catch(() => {});
        sendJson(res, 202, { job: publicJob(job) }); return;
      }
      else {
        const body = await readJson(req);
        if (accountAutomationBlocked(job.email) && body.enabled !== false) throw httpError(409, "账号已确认永久停用，请先手动恢复账号后再启用自动化");
        if (body.enabled === true && !modelFingerprint.settings.enabledPlanTypes.includes(planType.toLowerCase())) throw httpError(409, "请先在降智检测配置中添加该 PlanType");
        if (body.enabled !== false) await assertCodexMonitoringAllowed(job);
        await modelFingerprint.saveOverride(job.email, body);
      }
      sendJson(res, 200, { job: publicJob(job) }); return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/proxy-quality/check") {
      if (shuttingDown) throw httpError(503, "服务正在关闭");
      const body = await readJson(req);
      let proxyUrl;
      let target;
      let selectedProxy;
      const diagnosticConfig = sub2ApiSettingsConfig;
      if (body.target === "global") {
        proxyUrl = consoleSettings.current.globalProxyUrl;
        target = { type: "global", name: "全局代理" };
      } else if (body.target === "sub2api") {
        const proxyId = normalizeStoredProxyId(body.proxyId);
        if (!proxyId) throw httpError(400, "请选择有效的代理节点");
        let proxy = (await listSub2ApiProxies(diagnosticConfig)).find(item => item.id === proxyId);
        if (!proxy) {
          try { proxy = normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api, diagnosticConfig)).find(item => item.id === proxyId); } catch {}
        }
        if (!proxy) throw httpError(404, "代理节点不存在，请重新读取代理");
        proxyUrl = proxy.url;
        selectedProxy = proxy;
        target = { type: "sub2api", proxyId, name: proxy.name };
      } else throw httpError(400, "请选择全局代理或 Sub2API 代理节点");
      if (!proxyUrl) throw httpError(409, "请先保存有效的代理地址");
      const controller = new AbortController();
      const stop = () => { if (!res.writableEnded) controller.abort(); };
      res.once("close", stop);
      try {
        const result = selectedProxy
          ? await proxyDiagnostics.check(monitorBackendIdentity(diagnosticConfig), selectedProxy, { signal: controller.signal })
          : await proxyQualityService.check(proxyUrl, { signal: controller.signal, rotateSession: true });
        if (!res.destroyed) sendJson(res, 200, { target, result });
      } finally { res.off("close", stop); }
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/direct-ip") {
      const ip = await directPublicIp.read();
      sendJson(res, 200, { ip: ip || null });
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/web-session-monitor") {
      sendJson(res, 200, webSessionMonitor.snapshot());
      return;
    }
    if (req.method === "POST" && requestUrl.pathname === "/api/web-session-monitor/check") {
      await readJson(req);
      if (!consoleSettings.current.webSessionMonitorSettings.enabled) throw httpError(409, "请先启用并保存 WebSession 定时巡检");
      await webSessionMonitor.run({ force: true });
      sendJson(res, 200, webSessionMonitor.snapshot());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/mail-request-config") {
      const body = await readJson(req);
      mailRequestConfig = normalizeMailRequestConfig(body.config);
      sendJson(res, 200, {
        config: {
          method: mailRequestConfig.method,
          urlConfigured: Boolean(mailRequestConfig.url),
          headerCount: Object.keys(mailRequestConfig.headers).length,
        },
      });
      return;
    }

    if (requestUrl.pathname === "/api/child-account-pool") {
      if (req.method === "GET") {
        sendJson(res, 200, childAccountPool.summary()); return;
      }
      if (req.method === "POST") {
        const body = await readJson(req);
        const entries = parseBatchEntries(body.text);
        if (entries.some(e => !e.password || !e.totpSecret)) throw httpError(400, "请按 账号----密码----2fa 填写完整子号凭据");
        const result = await childAccountPool.add(entries, listUniqueJobs().map(j => j.email));
        sendJson(res, 200, { ...childAccountPool.summary(), ...result }); return;
      }
    }
    if (req.method === "POST" && requestUrl.pathname === "/api/child-account-pool/edit") {
      const body = await readJson(req);
      await childAccountPool.edit(body.id, body.action);
      sendJson(res, 200, childAccountPool.summary()); return;
    }
    if (req.method === "POST" && requestUrl.pathname === "/api/jobs") {
      const body = await readJson(req);
      const email = String(body.email || "").trim();
      if (!isEmail(email)) {
        sendJson(res, 400, { error: "Please enter a valid email address" });
        return;
      }
      const hasCredentialUpdate = ["password", "mailApiUrl", "mailRequestBody", "totpSecret"].some((key) => Object.hasOwn(body, key));
      const credentials = normalizeLoginCredentials(body);
      if (Object.hasOwn(body, "remark")) normalizeAccountRemark(body.remark);
      const hasProxyUpdate = Object.hasOwn(body, "proxyUrl");
      const requestedProxyUrl = hasProxyUpdate && String(body.proxyUrl || "").trim()
        ? normalizeProxyUrl(body.proxyUrl)
        : null;
      const result = await withEmailJobLock(email, async () => {
        const existing = findJobByEmail(email);
        if (existing) {
          if (consoleSettings.current.accountProxyMode === "sub2api" && !existing.assignedProxyId) {
            const assignment = (await assignSub2ApiProxies([{ ...existing }])).get(existing.id);
            if (assignment) {
              existing.assignedProxyId = assignment.id;
              existing.proxyUrl = assignment.url;
              await saveStoredLoginCredentials(existing.email, existing);
              await saveJobMetadata(existing);
            }
          }
          const proxyUrl = effectiveAccountProxyUrl(existing.proxyUrl, consoleSettings.current.globalProxyUrl, requestedProxyUrl);
          if (hasCredentialUpdate) await updateJobCredentials(existing, credentials, { proxyUrl, hasProxyUpdate: true });
          else if (hasProxyUpdate) await updateJobProxy(existing, proxyUrl);
          if (Object.hasOwn(body, "remark")) await updateJobRemark(existing, body.remark);
          return { job: existing, created: false, updated: hasCredentialUpdate || hasProxyUpdate || Object.hasOwn(body, "remark") };
        }
        const assignedProxy = consoleSettings.current.accountProxyMode === "sub2api" ? (await assignSub2ApiProxies([{ email }])).get(email.toLowerCase()) : null;
        const proxyUrl = effectiveAccountProxyUrl(assignedProxy?.url, consoleSettings.current.globalProxyUrl, requestedProxyUrl);
        const job = await startJob(email, { ...credentials, assignedProxyId: assignedProxy?.id, ...(Object.hasOwn(body, "remark") ? { remark: normalizeAccountRemark(body.remark) } : {}) }, proxyUrl);
        if (assignedProxy) await saveJobMetadata(job);
        if (Object.hasOwn(body, "remark")) await synchronizeSub2ApiRemark(job);
        return { job, created: true, updated: false };
      });
      sendJson(res, result.created ? 201 : 200, { ...result, job: publicJob(result.job) });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/batch") {
      const body = await readJson(req);
      let entries;
      try {
        entries = prepareBatchAccountDetails(parseBatchEntries(body.text, mailRequestConfig), body, findJobByEmail);
        for (const entry of entries) {
          if (Object.hasOwn(entry, "remark")) entry.remark = normalizeAccountRemark(entry.remark);
          if (Object.hasOwn(entry, "accountCostCny")) validateAccountCostFloor(entry.email, entry.accountCostCny);
        }
      } catch (error) { throw httpError(400, error.message); }
      const requestedProxyUrl = String(body.proxyUrl || "").trim() ? normalizeProxyUrl(body.proxyUrl) : null;
      const assignmentEntries = entries
        .map((entry) => {
          const existing = findJobByEmail(entry.email);
          return existing ? { ...entry, id: existing.id, assignedProxyId: existing.assignedProxyId } : entry;
        })
        .filter((entry) => !entry.assignedProxyId);
      const assignedProxies = consoleSettings.current.accountProxyMode === "sub2api" ? await assignSub2ApiProxies(assignmentEntries) : new Map();
      const results = await Promise.all(entries.map((entry) => withEmailJobLock(entry.email, async () => {
        const existing = findJobByEmail(entry.email);
        if (existing) {
          const proxyUrl = effectiveAccountProxyUrl(existing.proxyUrl, consoleSettings.current.globalProxyUrl, requestedProxyUrl);
          const assignedProxy = assignedProxies.get(existing.id);
          if (assignedProxy) {
            existing.assignedProxyId = assignedProxy.id;
            existing.proxyUrl = assignedProxy.url;
          }
          await updateJobCredentials(existing, entry, { proxyUrl: assignedProxy?.url || proxyUrl || existing.proxyUrl, hasProxyUpdate: true });
          if (Object.hasOwn(entry, "accountCostCny")) await updateJobAccountCost(existing, entry.accountCostCny);
          if (entry.accountTags) await accountTagCatalog.remember(body.tags, entry.accountTags);
          const sub2api = Object.hasOwn(entry, "remark") ? await updateJobRemark(existing, entry.remark, entry.remarkTagsOnly ? entry.accountTags : null) : null;
          existing.autoTaskEligible = true;
          existing.autoTaskActions = [];
          existing.autoTaskStatus = "idle";
          existing.autoTaskIndex = 0;
          existing.autoTaskError = null;
          existing.autoTaskErrorAt = null;
          existing.autoTaskFingerprintRunId = null;
          await saveJobMetadata(existing);
          if ((existing.resultSaved || existing.webSessionAvailable) && !isActive(existing.status)) await queueConfiguredTaskActions(existing);
          return { job: existing, updated: true, sub2api };
        }
        const assignedProxy = assignedProxies.get(entry.email.toLowerCase()) || null;
        const proxyUrl = effectiveAccountProxyUrl(assignedProxy?.url, consoleSettings.current.globalProxyUrl, requestedProxyUrl);
        const job = await startJob(entry.email, { ...entry, assignedProxyId: assignedProxy?.id }, proxyUrl);
        if (entry.accountTags) await accountTagCatalog.remember(body.tags, entry.accountTags);
        const sub2api = Object.hasOwn(entry, "remark") ? await synchronizeSub2ApiRemark(job) : null;
        job.autoTaskEligible = true;
        await saveJobMetadata(job);
        return { job, updated: false, sub2api };
      })));
      sendJson(res, 201, {
        jobs: results.map((item) => publicJob(item.job)),
        created: results.filter((item) => !item.updated).length,
        updated: results.filter((item) => item.updated).length,
        remarkSync: results.reduce((total, item) => ({ updated: total.updated + (item.sub2api?.updated || 0), failed: total.failed + (item.sub2api?.failed || 0), error: total.error || item.sub2api?.error || null }), { updated: 0, failed: 0, error: null }),
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/copy-credentials") {
      const body = await readJson(req);
      sendJson(res, 200, await accountCredentialsForCopy(body.ids));
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/download-batch") {
      const body = await readJson(req);
      await downloadBatchResult(res, body.ids);
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/export-source") {
      const body = await readJson(req);
      await exportSourceAccounts(res, body.ids);
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/delete-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const emails = [...new Set(selected.map((job) => job.email.toLowerCase()))];
      const results = await Promise.all(emails.map((email) => withEmailJobLock(email, () => deleteJobsByEmail(email))));
      const sub2api = results.reduce((summary, result) => {
        summary.configured ||= result.sub2api.configured;
        summary.deleted += result.sub2api.deleted;
        summary.accountIds.push(...result.sub2api.accountIds);
        return summary;
      }, { configured: false, deleted: 0, accountIds: [] });
      sub2api.accountIds = [...new Set(sub2api.accountIds)];
      sendJson(res, 200, { deleted: emails.length, sub2api });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/reauthorize-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const unsupported = selected.find(
        (job) => !["completed", "failed", "mfa_failed", "canceled", "reauth_required", "resume_available"].includes(job.status),
      );
      if (unsupported) throw httpError(409, `${unsupported.email} 当前仍在进行中，不能重新授权`);
      await Promise.all(selected.map((job) => withEmailJobLock(job.email, async () => {
        await authorizeJob(job, body);
      })));
      sendJson(res, 200, { jobs: selected.map(publicJob), started: selected.length });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/web-session-check-progress") {
      const body = await readJson(req);
      if (!Array.isArray(body.attempts) || body.attempts.length > 10000 || body.attempts.some(p => !p || typeof p.id !== "string" || typeof p.attemptId !== "string")) throw httpError(400, "检测批次无效");
      const progress = body.attempts.map(({ id, attemptId }) => {
        const task = manualWebSessionChecks.get(id), job = jobs.get(id);
        if (!task || task.attemptId !== attemptId || !job || job.deleted) return { id, phase: "failed", error: "检测已被替代或服务已重启，请重新检测" };
        const phase = task.phase === "relogin" ? (job.status === "queued" ? "queued" : ["email_otp", "mfa_otp", "password"].includes(job.status) ? "input" : "running") : task.phase;
        return { id, email: job.email, phase, error: task.error || null, renewed: task.renewed === true };
      });
      sendJson(res, 200, { progress }); return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/web-session-check-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids), started = [], skippedJobs = [];
      for (const job of selected) {
        if (!canLoginWeb(job)) { skippedJobs.push({ id: job.id, email: job.email }); continue; }
        await withEmailJobLock(job.email, () => enqueueWebSessionCheck(job));
        started.push(job);
      }
      sendJson(res, 200, { jobs: started.map(publicJob), started: started.length, skipped: skippedJobs.length, skippedJobs, failed: [] });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/web-login-progress") {
      const body = await readJson(req);
      if (!Array.isArray(body.attempts) || body.attempts.length > 10000 || body.attempts.some(p => !p || typeof p.id !== "string" || typeof p.attemptId !== "string")) throw httpError(400, "登录批次无效");
      const progress = body.attempts.map(({ id, attemptId }) => {
        const job = jobs.get(id);
        if (!job || job.deleted) return { id, phase: "failed", error: "账号已删除" };
        if (job.webLoginAttemptId !== attemptId) return { id, email: job.email, phase: "failed", error: "已被后续登录任务替代" };
        const pending = Boolean(job.webLoginPreviousState);
        return { id, email: job.email, phase: pending ? (job.status === "queued" ? "queued" : ["email_otp", "mfa_otp", "password"].includes(job.status) ? "input" : "running")
          : job.webLoginError ? "failed" : "success", error: job.webLoginError || null, prompt: job.prompt };
      });
      sendJson(res, 200, { progress }); return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/web-login-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const outcomes = await Promise.all(selected.map((job) => withEmailJobLock(job.email, async () => {
        if (!canLoginWeb(job)) return { skipped: true, id: job.id, email: job.email };
        try { await startWebLogin(job); return { job }; }
        catch (error) { return { id: job.id, email: job.email, error: String(error.message || error).slice(0, 320) }; }
      })));
      const started = outcomes.filter(item => item.job).map(item => item.job);
      sendJson(res, 200, { jobs: started.map(publicJob), started: started.length,
        skipped: outcomes.filter(item => item.skipped).length, skippedJobs: outcomes.filter(item => item.skipped), failed: outcomes.filter(item => item.error) });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/relogin-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const started = await Promise.all(selected.map((job) => withEmailJobLock(job.email, async () => {
        if (!canForceRelogin(job)) return null;
        await forceReloginJob(job, body);
        return job;
      })));
      const eligible = started.filter(Boolean);
      if (!eligible.length) throw httpError(409, "选中的账号当前都不能重新登录");
      sendJson(res, 200, {
        jobs: eligible.map(publicJob),
        started: eligible.length,
        skipped: selected.length - eligible.length,
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/session-reset-batch") {
      const body = await readJson(req);
      let cooldownMinutes;
      try { cooldownMinutes = normalizeSessionResetDelay(body.cooldownMinutes); }
      catch (error) { throw httpError(400, error.message); }
      const selected = resolveSelectedJobs(body.ids);
      await loadSub2ApiAccountStatus({ forceRefresh: true });
      const results = await Promise.allSettled(selected.map(job => withEmailJobLock(job.email, async () => {
        await startAccountSessionReset(job, { cooldownMinutes });
        return job;
      })));
      const started = results.filter(result => result.status === "fulfilled").map(result => result.value);
      sendJson(res, 202, { jobs: started.map(publicJob), started: started.length,
        skipped: selected.length - started.length, cooldownMinutes,
        failed: results.flatMap((result, index) => result.status === "rejected"
          ? [{ email: selected[index].email, error: String(result.reason?.message || result.reason).slice(0, 300) }] : []) });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/cooldown-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const eligible = selected.filter((job) => canLogoutAllSessions(job) && canForceRelogin(job));
      if (!eligible.length) throw httpError(409, "选中的账号当前都不能冷却");
      const delayMinutes = consoleSettings.current.accountProxyCooldownMinutes;
      const results = await Promise.allSettled(eligible.map((job) => withEmailJobLock(job.email, async () => {
        if (!canLogoutAllSessions(job)) throw httpError(409, "账号状态已变化，请刷新后重试");
        await refreshJobProxyBinding(job);
        await revokeAllAccountSessions(job);
        beginPoolRefresh(job, "cooldown", new Date(Date.now() + delayMinutes * 60_000).toISOString());
        recordJobOperation(job, "cooldown");
        appendJobLog(job, `[cooldown] 已登出全部设备，保持当前代理，${delayMinutes} 分钟后重新登录并同步号池凭据。\n`);
        touch(job);
        await saveJobMetadata(job);
        schedulePoolRefresh(job, delayMinutes * 60_000);
        finishAccountLogOperation(job);
        return job;
      })));
      const started = results.filter((result) => result.status === "fulfilled").map((result) => result.value);
      sendJson(res, 200, {
        jobs: started.map(publicJob),
        started: started.length,
        skipped: selected.length - started.length,
        failed: results.filter((result) => result.status === "rejected").map((result) => ({ email: eligible[results.indexOf(result)].email, error: String(result.reason?.message || result.reason).slice(0, 300) })),
        cooldownMinutes: delayMinutes,
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/switch-proxy-batch") {
      const selected = resolveSelectedJobs((await readJson(req)).ids);
      if (!["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)) throw httpError(409, "请先切换并保存 Sub2API 代理模式");
      if (!sub2ApiSettingsConfig?.baseUrl || !sub2ApiSettingsConfig?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
      const eligible = selected.filter((job) => jobCanSwitchProxy(job) && canLogoutAllSessions(job) && canForceRelogin(job));
      if (!eligible.length) throw httpError(409, "所选账号没有可切换项：当前方案需指定直连、固定代理或均衡分配，且账号已有授权、当前未运行任务");
      const results = await Promise.allSettled(eligible.map((job) => withEmailJobLock(job.email, async () => {
        if (!canLogoutAllSessions(job)) throw httpError(409, "账号状态已变化，请刷新后重试");
        const proxy = await resolveManualProxySwitch(job);
        // Use the replacement for logout too, including after a restart without cached proxy credentials.
        try {
          await revokeAllAccountSessions({ ...job, proxyUrl: proxy?.url || null, fixedProxy: true });
        } catch (error) {
          accountProxyReservations.delete(job.email.toLowerCase());
          throw error;
        }
        job.proxyFallbackActive = false;
        job.manualProxyBinding = false;
        await saveJobProxyBinding(job, proxy);
        appendJobLog(job, `[proxy-switch] 已手动应用当前方案：${proxy ? `代理 #${proxy.id}` : "直连（清除原代理绑定）"}；方案配置保持不变。\n`);
        await forceReloginJob(job, { proxyUrl: job.proxyUrl }, { poolRefreshAction: "switch-proxy" });
        await saveJobMetadata(job);
        return job;
      })));
      const started = results.filter((result) => result.status === "fulfilled").map((result) => result.value);
      sendJson(res, 200, {
        jobs: started.map(publicJob),
        started: started.length,
        skipped: selected.length - eligible.length,
        failed: results.filter((result) => result.status === "rejected").map((result) => ({ email: eligible[results.indexOf(result)].email, error: String(result.reason?.message || result.reason).slice(0, 300) })),
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/setup-2fa-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const started = await Promise.all(selected.map((job) => withEmailJobLock(job.email, async () => {
        if (!canSetupTotp(job)) return null;
        await startTotpSetup(job, body);
        return job;
      })));
      const eligible = started.filter(Boolean);
      if (!eligible.length) throw httpError(409, "选中的账号都不能设置 2FA");
      sendJson(res, 200, {
        jobs: eligible.map(publicJob),
        started: eligible.length,
        skipped: selected.length - eligible.length,
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/add-password-batch") {
      const body = await readJson(req);
      const selected = resolveSelectedJobs(body.ids);
      const started = await Promise.all(selected.map((job) => withEmailJobLock(job.email, async () => {
        if (!canAddPassword(job)) return null;
        await startPasswordAdd(job, body);
        return job;
      })));
      const eligible = started.filter(Boolean);
      if (!eligible.length) throw httpError(409, "选中的账号当前都不能添加密码");
      sendJson(res, 200, {
        jobs: eligible.map(publicJob),
        started: eligible.length,
        skipped: selected.length - eligible.length,
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/jobs/cancel-all") {
      const canceled = await cancelAllJobs();
      sendJson(res, 200, { canceled });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/groups") {
      const body = await readJson(req);
      const config = normalizeSub2ApiConfig(body.config);
      sendJson(res, 200, {
        groups: await listSub2ApiTargetGroups(config),
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/iproyal/test-connection") {
      sendJson(res, 200, await iproyal.checkConnection());
      return;
    }
    if (requestUrl.pathname === "/api/iproyal/patrol") {
      if (req.method === "GET") sendJson(res, 200, iproyal.status());
      else if (req.method === "PUT") sendJson(res, 200, await iproyal.configure(await readJson(req)));
      else if (req.method === "POST") {
        if (!iproyal.status().enabled) throw httpError(409, "请先开启 IPRoyal 巡检");
        void iproyal.run();
        sendJson(res, 202, iproyal.status());
      } else throw httpError(405, "不支持的请求方法");
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/proxies") {
      const body = await readJson(req);
      const config = sub2ApiSettingsConfig;
      const result = await importSub2ApiProxies(config, body);
      void iproyal.run({ afterCurrent: true });
      // Refresh cached choices independently; creation results must survive a read failure.
      try {
        const proxies = await listSub2ApiProxies(config);
        proxyDiagnostics.enqueue(monitorBackendIdentity(config), proxies);
      } catch {}
      sendJson(res, 200, result);
      return;
    }

    const proxyHistoryMatch = /^\/api\/sub2api\/proxies\/(\d+)\/history$/.exec(requestUrl.pathname);
    if (proxyHistoryMatch && req.method === 'GET') {
      const config = sub2ApiSettingsConfig;
      const range = proxyHistoryRange(requestUrl.searchParams);
      const sequence = ++proxyObservationSequence;
      const [catalog,listing] = await Promise.all([
        listAllSub2ApiProxies(requestSub2Api, config), listSub2ApiAccounts(config, {withMeta:true}),
      ]);
      const byId = new Map(normalizeSub2ApiProxyList(catalog).map(proxy=>[proxy.id,proxy]));
      const proxy = byId.get(Number(proxyHistoryMatch[1]));
      if (!proxy) throw httpError(404, '代理已不存在');
      if (listing.complete) observePoolBindings(config, sequence, listing.accounts, byId);
      sendJson(res, 200, book.proxyActivity.timeline.history(monitorBackendIdentity(config), proxyHistoryIp(config, proxy),
        { ...range, account: requestUrl.searchParams.get('account') || '' }));
      return;
    }

    const proxyEditMatch = /^\/api\/sub2api\/proxies\/(\d+)$/.exec(requestUrl.pathname);
    if (proxyEditMatch && ["GET", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const config = sub2ApiSettingsConfig;
      const proxyId = Number(proxyEditMatch[1]);
      if (req.method === "GET") {
        const result = await sub2ApiProxyEditor.get(config, proxyId);
        if (requestUrl.searchParams.has("deletion")) result.deletion = await previewProxyRemoval(config, proxyId);
        sendJson(res, 200, result);
      }
      else {
        const body = await readJson(req);
        const deleting = req.method === "DELETE";
        let result;
        if (deleting) result = await deleteUnusedSub2ApiProxy(config, proxyId, body);
        else if (req.method === "PATCH") result = await sub2ApiProxyEditor.setStatus(config, proxyId, body);
        else result = await sub2ApiProxyEditor.update(config, proxyId, body);
        sub2ApiProxyStateCache.delete(`${monitorBackendIdentity(config)}:${proxyId}`);
        invalidateSub2ApiAccountStatusCache();
        if (deleting) {
          if (publicProxyCatalog.backend === monitorBackendIdentity(config)) publicProxyCatalog.proxies.delete(proxyId);
        } else {
          try { await listSub2ApiProxies(config); } catch {}
        }
        sendJson(res, 200, result);
      }
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/options") {
      const body = await readJson(req);
      const config = normalizeSub2ApiConfig(body.config);
      const observation = ++proxyObservationSequence;
      const [groupPayload, proxyPayload] = await Promise.all([
        listSub2ApiTargetGroups(config),
        body.includeInactiveProxies === true
          ? listAllSub2ApiProxies(requestSub2Api, config)
          : requestSub2Api(config, "/api/v1/admin/proxies/all"),
      ]);
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      const proxyCounts = new Map();
      const proxiesById = new Map(normalizeSub2ApiProxyList(proxyPayload).map((proxy) => [proxy.id, proxy]));
      const activityPool = monitorBackendIdentity(config);
      for (const proxy of proxiesById.values()) book.seeIp(poolKey(config), proxyIpKey(proxy), proxy.created_at || proxy.createdAt);
      if (listing.complete) observePoolBindings(config, observation, listing.accounts, proxiesById);
      const activity = book.proxyActivity.byIp(activityPool);
      publicProxyCatalog = { backend: monitorBackendIdentity(config), proxies: new Map([...proxiesById.values()].map((proxy) => [proxy.id, publicSub2ApiProxy(proxy, config)])) };
      const countedEmails = new Set();
      const bindingAccountCounts = bindingCounts(config, [...proxiesById.values()], listing.accounts);
      let directAccountCount = 0;
      for (const account of listing.accounts) {
        // Filter before email deduplication: an API Key with the same email must
        // not hide an OAuth account or contribute to either IP/direct counts.
        if (account.platform !== "openai" || account.type !== "oauth") continue;
        const email = sub2ApiAccountEmail(account);
        if (accountAutomationBlocked(email) || sub2ApiPermanentAccountFailure(account)) continue;
        if (email && countedEmails.has(email)) continue;
        if (email) countedEmails.add(email);
        const job = ["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode) ? findJobByEmail(email) : null;
        const proxyId = consoleSettings.current.accountProxyMode === "plan" && hasPlanProxyBinding(job)
          ? normalizeStoredProxyId(job.assignedProxyId) : normalizeStoredProxyId(job?.assignedProxyId || account.proxy_id);
        if (!proxyId) directAccountCount += 1;
        const proxy = proxiesById.get(proxyId);
        if (!proxy) continue;
        const ip = proxyIpKey(proxy);
        proxyCounts.set(ip, (proxyCounts.get(ip) || 0) + 1);
      }
      if (["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)) {
        for (const job of listUniqueJobs()) {
          // A login/canceled task is not an OAuth account until it has saved an
          // authorization result. Pool OAuth records were already counted above.
          if (accountAutomationBlocked(job.email) || !job.resultSaved || countedEmails.has(job.email.toLowerCase())) continue;
          if (!normalizeStoredProxyId(job.assignedProxyId)) directAccountCount += 1;
          const proxy = proxiesById.get(normalizeStoredProxyId(job.assignedProxyId));
          if (!proxy) continue;
          const ip = proxyIpKey(proxy);
          proxyCounts.set(ip, (proxyCounts.get(ip) || 0) + 1);
        }
      }
      sendJson(res, 200, {
        groups: groupPayload,
        proxies: [...proxiesById.values()].map((proxy) => {
          const reuseCooldown = proxyReuseState(config, proxy);
          return {
          ...publicSub2ApiProxy(proxy, config),
          iproyal: iproyal.lookup(monitorBackendIdentity(config), addressOf(proxy)) ?? undefined,
          ...book.policy(poolKey(config),proxy.id,proxyIpKey(proxy)),
          historicalAccountCount: activity.get(proxyHistoryIp(config, proxy))?.historicalAccountCount ?? (listing.complete ? 0 : null),
          lastRequestAt: reuseCooldown.lastUsedAt,
          reuseCooldown,
          accountCount: proxyCounts.get(proxyIpKey(proxy)) || 0,
          bindingAccountCount: bindingAccountCounts.get(proxyIpKey(proxy)) || 0,
          maxAccountsPerIp: consoleSettings.current.maxAccountsPerIp,
          bindingLimitReached: (bindingAccountCounts.get(proxyIpKey(proxy)) || 0) >= consoleSettings.current.maxAccountsPerIp,
          availableForBinding: listing.complete && !proxyBindingUnavailable(config, proxy)
            && (bindingAccountCounts.get(proxyIpKey(proxy)) || 0) < consoleSettings.current.maxAccountsPerIp,
          availableForForcedBinding: listing.complete && !proxyBindingUnavailable(config, proxy, { force: true }),
        }; }),
        directAccountCount,
        directIp: directPublicIp.peek(),
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/upload") {
      const body = await readJson(req);
      const config = normalizeSub2ApiConfig(body.config);
      const requestProfileState = normalizeSub2ApiProfileState(body.config, config);
      const selected = resolveSelectedJobs(body.ids);
      try {
        const result = await uploadJobsToSub2Api(selected, config, requestProfileState);
        for (const job of selected) await recordTeamPoolUpload(job, "completed");
        sendJson(res, 200, result);
      } catch (error) {
        for (const job of selected.filter(job => job.teamParentJobId)) await recordTeamPoolUpload(job, "failed", error);
        throw error;
      }
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/sub2api/account-status") {
      const forceRefresh = requestUrl.searchParams.get("refresh") === "1";
      const state = await loadSub2ApiAccountStatus({ forceRefresh });
      sendJson(res, 200, publicSub2ApiAccountStatusState(state));
      return;
    }

    const autoCooldownMatch = /^\/api\/jobs\/([a-f0-9-]+)\/overload-auto-cooldown$/.exec(requestUrl.pathname);
    if (req.method === "POST" && autoCooldownMatch) {
      const job = jobs.get(autoCooldownMatch[1]);
      if (!job) throw httpError(404, "Login flow not found");
      const body = await readJson(req);
      if (typeof body.enabled !== "boolean") throw httpError(400, "自动冷却状态必须是布尔值");
      if (body.enabled && accountAutomationBlocked(job.email)) throw httpError(409, "账号已确认永久停用，自动冷却已关闭");
      if (body.enabled && !overloadCooldown.snapshot(job.email).configured) throw httpError(409, "请先配置 Sub2API 后端地址和管理员 API Key");
      if (body.enabled) await assertCodexMonitoringAllowed(job);
      if (body.strategyOverride != null && (overloadCooldown.snapshot(job.email).settings.stateConcurrencies || overloadCooldown.snapshot(job.email).settings.stateStrategies)) throw httpError(400, "请在 Sub2API 设置中配置四组过载处理及启用开关");
      if (body.strategyOverride !== undefined && body.strategyOverride !== null
        && (typeof body.strategyOverride !== "object" || Array.isArray(body.strategyOverride))) throw httpError(400, "过载处理策略格式无效");
      try { await overloadCooldown.setEnabled(job.email, body.enabled, body.strategyOverride); }
      catch (error) { if (/过载.*(策略|并发)/.test(error.message)) throw httpError(400, error.message); throw error; }
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }

    const overloadMatch = /^\/api\/jobs\/([a-f0-9-]+)\/overload-detection$/.exec(requestUrl.pathname);
    if (req.method === "POST" && overloadMatch) {
      const job = jobs.get(overloadMatch[1]);
      if (!job) throw httpError(404, "Login flow not found");
      const body = await readJson(req);
      if (typeof body.enabled !== "boolean") throw httpError(400, "检测状态必须是布尔值");
      if (body.enabled && accountAutomationBlocked(job.email)) throw httpError(409, "账号已确认永久停用，过载检测已关闭");
      if (body.enabled && !overloadMonitor.snapshot(job.email).configured) {
        throw httpError(409, "请先配置 Sub2API 后端地址和管理员 API Key");
      }
      if (body.enabled) await assertCodexMonitoringAllowed(job);
      await withEmailJobLock(job.email, () => overloadMonitor.setEnabled(job.email, body.enabled));
      if (body.enabled) overloadMonitor.trigger();
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/account-tag-options") {
      sendJson(res, 200, await accountTagCatalog.list(jobs.values()));
      return;
    }
    if (req.method === "DELETE" && requestUrl.pathname === "/api/account-tag-options") {
      const { field, value } = (await readJson(req)) || {};
      if (typeof field !== "string" || !Object.hasOwn(TAG_OPTION_KEYS, field)) throw httpError(400, "请选择要删除的标签选项");
      let label;
      try { label = patchAccountTags({}, { [field]: value })[field]; }
      catch (error) { throw httpError(400, error.message); }
      if (!label) throw httpError(400, "请输入要删除的选项名称");
      await accountTagCatalog.remove(field, label);
      sendJson(res, 200, await accountTagCatalog.list(jobs.values()));
      return;
    }
    const tagsMatch = /^\/api\/jobs\/([a-f0-9-]+)\/tags$/.exec(requestUrl.pathname);
    if (req.method === "POST" && tagsMatch) {
      const patch = await readJson(req);
      const job = jobs.get(tagsMatch[1]);
      if (!job) throw httpError(404, "账号不存在");
      const sub2api = await withEmailJobLock(job.email, async () => {
        if (jobs.get(job.id) !== job || job.deleted) throw httpError(404, "账号不存在");
        let tags;
        try { tags = patchAccountTags(readAccountTags(job.remark, job.accountTagsCleared), patch); }
        catch (error) { throw httpError(400, error.message); }
        const remark = normalizeAccountRemark(writeAccountTags(job.remark || "", tags));
        await accountTagCatalog.remember(patch, tags);
        return updateJobRemark(job, remark, tags);
      });
      sendJson(res, 200, { job: publicJob(job), sub2api });
      return;
    }

    const remarkMatch = /^\/api\/jobs\/([a-f0-9-]+)\/remark$/.exec(requestUrl.pathname);
    if ((req.method === "POST" || req.method === "PUT") && remarkMatch) {
      const body = await readJson(req);
      const job = jobs.get(remarkMatch[1]);
      if (!job) throw httpError(404, "Login flow not found");
      if (!Object.hasOwn(body, "remark")) throw httpError(400, "请提供备注内容");
      const sub2api = await withEmailJobLock(job.email, () => updateJobRemark(job, body.remark));
      sendJson(res, 200, { job: publicJob(job), sub2api });
      return;
    }

    const costMatch = /^\/api\/jobs\/([a-f0-9-]+)\/cost$/.exec(requestUrl.pathname);
    if ((req.method === "POST" || req.method === "PUT") && costMatch) {
      const body = await readJson(req), job = jobs.get(costMatch[1]);
      if (!job) throw httpError(404, "Login flow not found");
      if (!Object.hasOwn(body, "accountCostCny")) throw httpError(400, "请提供账号成本");
      let cost;
      try { cost = normalizeAccountCost(body.accountCostCny); } catch (error) { throw httpError(400, error.message); }
      await withEmailJobLock(job.email, async () => {
        if (jobs.get(job.id) !== job || job.deleted) throw httpError(404, "Login flow not found");
        await updateJobAccountCost(job, cost);
      });
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }

    const sub2ApiSchedulableMatch = /^\/api\/sub2api\/accounts\/([a-f0-9-]+)\/schedulable$/.exec(requestUrl.pathname);
    if (req.method === "POST" && sub2ApiSchedulableMatch) {
      const body = await readJson(req);
      if (typeof body.enabled !== "boolean") throw httpError(400, "启用状态必须是布尔值");
      const job = jobs.get(sub2ApiSchedulableMatch[1]);
      if (!job) {
        sendJson(res, 404, { error: "Login flow not found" });
        return;
      }
      if (body.enabled && accountAutomationBlocked(job.email)) throw httpError(409, "账号已确认封禁，请先完成重新登录授权以确认恢复");
      if (body.enabled && sessionResetAutomationPaused(job.email)) throw httpError(409, "一键重登尚未成功，号池保持暂停；请完成或重试一键重登");
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
      const state = await loadSub2ApiAccountStatus({ forceRefresh: true });
      const entry = state.accounts.get(job.email.toLowerCase());
      if (!entry?.accountIds?.length) throw httpError(409, `${job.email} 尚未加入 Sub2API 号池`);
      await overloadCooldown.manualOverride(job.email, entry.accountIds, async () => {
        await degradationCooldown.manualOverrideLocked(job.email, entry.accountIds);
        if (body.enabled && sessionResetAutomationPaused(job.email)) throw httpError(409, "一键重登尚未成功，号池保持暂停");
        return Promise.all(entry.accountIds.map((accountId) => requestSub2Api(
        config,
        `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/schedulable`,
        {
          method: "POST",
          body: JSON.stringify({ schedulable: body.enabled }),
        },
      )));
      }, { enabled: body.enabled });
      const nextEntry = {
        ...entry,
        enabled: body.enabled,
        fetchedAt: new Date().toISOString(),
      };
      state.accounts.set(job.email.toLowerCase(), nextEntry);
      if (!body.enabled) modelFingerprint.invalidateAccount(job.email);
      state.fetchedAt = new Date().toISOString();
      // Resume the charts immediately, after publishing the successful pool
      // switch. Otherwise the admission gate sees the pre-enable cache and the
      // last pre-cooldown chart remains frozen until the next statistics tick.
      if (body.enabled) { overloadMonitor.trigger(); wakeOverloadResumeChecks(); }
      sendJson(res, 200, { status: publicSub2ApiAccountStatusEntry(nextEntry) });
      return;
    }

    const sub2ApiPriorityMatch = /^\/api\/sub2api\/accounts\/([a-f0-9-]+)\/(priority|concurrency)$/.exec(requestUrl.pathname);
    if ((req.method === "POST" || req.method === "PUT") && sub2ApiPriorityMatch) {
      const body = await readJson(req);
      const field = sub2ApiPriorityMatch[2], fieldName = field === "priority" ? "优先级" : "并发数";
      if (typeof body?.[field] === "boolean") throw httpError(400, `${fieldName}必须是 0 到 10000 的整数`);
      const value = parseOptionalSub2ApiInteger(body?.[field], fieldName, 0, 10000);
      if (value === null) throw httpError(400, `${fieldName}必须是 0 到 10000 的整数`);
      const job = jobs.get(sub2ApiPriorityMatch[1]);
      if (!job) {
        sendJson(res, 404, { error: "Login flow not found" });
        return;
      }
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
      const state = await loadSub2ApiAccountStatus({ forceRefresh: true });
      const entry = state.accounts.get(job.email.toLowerCase());
      const accountIds = [...new Set(entry?.accountIds || [])];
      if (!accountIds.length) throw httpError(409, `${job.email} 尚未加入 Sub2API 号池`);
      try {
        const write = async (recordEdit = async () => {}) => {
          const results = await Promise.allSettled(accountIds.map(async (accountId) => {
            // Persist the manual exception before the remote write, including
            // uncertain responses, so the next poll cannot undo a committed edit.
            await recordEdit(accountId);
            await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, { method: "PUT", body: JSON.stringify({ [field]: value }) });
          }));
          const failed = results.find(result => result.status === "rejected");
          if (failed) throw failed.reason;
        };
        const edit = () => modelFingerprint.manualPoolNumber(job.email, field, write, {
          planType: getJobPlanType(job), backend: monitorBackendIdentity(config), value, config,
        });
        if (field === "concurrency") await overloadCooldown.manualConcurrencyOverride(job.email, accountIds, edit);
        else await edit();
      } finally {
        invalidateSub2ApiAccountStatusCache();
      }
      const refreshedState = await loadSub2ApiAccountStatus({ forceRefresh: true });
      const refreshedEntry = refreshedState.accounts.get(job.email.toLowerCase()) || {
        ...(entry || {}),
        email: job.email.toLowerCase(),
        accountIds,
        [field]: value,
        fetchedAt: new Date().toISOString(),
      };
      sendJson(res, 200, {
        updated: accountIds.length,
        [field]: value,
        status: publicSub2ApiAccountStatusEntry(refreshedEntry),
      });
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/sub2api/settings") {
      sendJson(res, 200, publicSub2ApiSettingsState());
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/plan-type-mapping") {
      sendJson(res, 200, {
        configured: planTypeLabelMappingConfigured,
        mapping: { ...planTypeLabelMapping },
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/plan-type-mapping") {
      const body = await readJson(req);
      const mapping = normalizePlanTypeLabelMapping(body.mapping);
      await persistPlanTypeLabelMapping(mapping);
      planTypeLabelMapping = mapping;
      planTypeLabelMappingConfigured = true;
      sendJson(res, 200, {
        configured: true,
        mapping: { ...planTypeLabelMapping },
      });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/settings") {
      const body = await readJson(req);
      const previousProfileState = snapshotSub2ApiProfileState();
      const config = applySub2ApiSettingsBody(body);
      const profileSyncTargets = diffSub2ApiProfileSyncTargets(previousProfileState, snapshotSub2ApiProfileState());
      sub2ApiProxyStateCache.clear();
      if (sub2ApiMonitorConfig) {
        sub2ApiMonitorConfig = { ...config, enabled: sub2ApiMonitorConfig.enabled === true };
        await persistSub2ApiMonitorConfiguration();
      }
      invalidateSub2ApiAccountStatusCache();
      await persistSub2ApiSettingsConfiguration();
      const profileSync = await syncSub2ApiProfileChanges(config, profileSyncTargets, snapshotSub2ApiProfileState());
      const datePrioritySync = await refreshImportDatePriorities(config);
      await modelFingerprint.refreshPoolNumbers();
      overloadMonitor.trigger();
      overloadCooldown.trigger();
      sendJson(res, 200, { ...publicSub2ApiSettingsState(), profileSync, datePrioritySync });
      return;
    }

    if (req.method === "GET" && requestUrl.pathname === "/api/sub2api/monitor") {
      sendJson(res, 200, publicSub2ApiMonitorState());
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/monitor") {
      const body = await readJson(req);
      const previousProfileState = snapshotSub2ApiProfileState();
      const config = applySub2ApiSettingsBody(body);
      const profileSyncTargets = diffSub2ApiProfileSyncTargets(previousProfileState, snapshotSub2ApiProfileState());
      sub2ApiProxyStateCache.clear();
      invalidateSub2ApiAccountStatusCache();
      await persistSub2ApiSettingsConfiguration();
      sub2ApiMonitorConfig = { ...config, enabled: body.enabled === true };
      sub2ApiMonitorState.lastError = null;
      await persistSub2ApiMonitorConfiguration();
      requestSub2ApiStatusRefresh();
      const profileSync = await syncSub2ApiProfileChanges(config, profileSyncTargets, snapshotSub2ApiProfileState());
      const datePrioritySync = await refreshImportDatePriorities(config);
      await modelFingerprint.refreshPoolNumbers();
      overloadMonitor.trigger();
      overloadCooldown.trigger();
      sendJson(res, 200, { ...publicSub2ApiMonitorState(), profileSync, datePrioritySync });
      return;
    }

    if (req.method === "POST" && requestUrl.pathname === "/api/sub2api/monitor/check") {
      if (!sub2ApiMonitorConfig?.enabled) throw httpError(409, "请先启用 Sub2API 号池监控");
      const result = await runSub2ApiMonitor("manual");
      sendJson(res, 200, { ...publicSub2ApiMonitorState(), result });
      return;
    }

    if (requestUrl.pathname === "/api/sms-provider-settings" && req.method === "GET") {
      sendJson(res, 200, smsProviderSettingsState);
      return;
    }
    if (requestUrl.pathname === "/api/sms-provider-settings" && req.method === "POST") {
      const body = await readJson(req);
      try {
        const settings = await saveSmsSettings(SMS_SETTINGS_PATH, body.settings);
        smsProviderSettingsState = { configured: true, settings };
      } catch (error) { throw httpError(400, safeSmsProviderError(error, body.settings?.configs?.[body.settings?.selectedProviderId]?.apiKey)); }
      sendJson(res, 200, smsProviderSettingsState);
      for (const job of jobs.values()) maybeAcquireAutomaticSms(job);
      return;
    }
    const providerBalanceMatch = /^\/api\/sms-providers\/([a-z0-9_-]+)\/balance$/.exec(requestUrl.pathname);
    if (req.method === "POST" && providerBalanceMatch) {
      const body = await readJson(req);
      try {
        const balance = await readSmsProviderBalance(providerBalanceMatch[1], body.config, { smsBowerApiBase: process.env.SMSBOWER_API_BASE });
        sendJson(res, 200, { providerId: providerBalanceMatch[1], balance, fetchedAt: new Date().toISOString() });
      } catch (error) {
        throw httpError(error?.status || (/请输入有效的/.test(error.message) ? 400 : 502), safeSmsProviderError(error, body.config?.apiKey));
      }
      return;
    }
    const providerInventoryMatch = /^\/api\/sms-providers\/([a-z0-9_-]+)\/inventory$/.exec(requestUrl.pathname);
    if (req.method === "POST" && providerInventoryMatch) {
      const body = await readJson(req);
      let smsClient;
      try {
        smsClient = createSmsProvider(providerInventoryMatch[1], body.config, { smsBowerApiBase: process.env.SMSBOWER_API_BASE, smsBowerCatalogBase: process.env.SMSBOWER_CATALOG_BASE });
        if (!smsClient.estimateNumberAvailability) throw httpError(400, "该接码平台不支持库存预估");
        if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(String(body.config?.maxPrice || "")) || Number(body.config.maxPrice) <= 0) throw httpError(400, "请填写有效的最高价格（USD）");
      } catch (error) { throw httpError(error.status || 400, safeSmsProviderError(error, body.config?.apiKey)); }
      try {
        const estimate = await smsClient.estimateNumberAvailability();
        sendJson(res, 200, { providerId: smsClient.id, estimate, fetchedAt: new Date().toISOString() });
      } catch (error) { throw httpError(502, safeSmsProviderError(error, body.config?.apiKey)); }
      return;
    }
    const providerOptionsMatch = /^\/api\/sms-providers\/([a-z0-9_-]+)\/options$/.exec(requestUrl.pathname);
    if (req.method === "POST" && providerOptionsMatch) {
      const body = await readJson(req);
      let smsClient;
      try {
        smsClient = createSmsProvider(providerOptionsMatch[1], body.config, {
          lubanApiBase: process.env.LUBAN_SMS_API_BASE,
          smsBowerApiBase: process.env.SMSBOWER_API_BASE, smsBowerCatalogBase: process.env.SMSBOWER_CATALOG_BASE,
        });
        if (!smsClient.listNumberOptions) throw httpError(400, "该接码平台不支持价格查询");
        const options = await smsClient.listNumberOptions();
        sendJson(res, 200, { providerId: smsClient.id, options });
      } catch (error) {
        if (error?.status) throw error;
        throw httpError(502, safeSmsProviderError(error, body.config?.apiKey));
      }
      return;
    }

    const match = /^\/api\/jobs\/([a-f0-9-]+)(?:\/(input|cancel|authorize|retry|regenerate|relogin|proxy-binding|proxy-history|session-reset|web-login|web-session-check|setup-2fa|replace-2fa|add-password|replace-password|security-state|credentials|email|usage|logs|download|sms-number|luban-number|sessions(?:\/(?:logout|logout-all))?|workspaces(?:\/(?:switch|members|invite|remove-member))?))?$/.exec(requestUrl.pathname);
    if (!match) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const job = jobs.get(match[1]);
    if (!job) {
      sendJson(res, 404, { error: "Login flow not found" });
      return;
    }

    const action = match[2];
    if (req.method !== "GET" && activeSessionReset(job) && !["input", "cancel", "sms-number", "luban-number"].includes(action))
      throw httpError(409, "会话重建正在进行，请等待 Web、OAuth 和号池更新全部完成");
    if (/^(?:sessions|workspaces)(?:\/|$)/.test(action || "")) assertAccountWebActionsAllowed(job);
    if (req.method === "GET" && action === "proxy-history") {
      const pool = monitorBackendIdentity(sub2ApiSettingsConfig);
      const activity = book.proxyActivity.byIp(pool);
      const history = book.proxyActivity.byAccount(pool, accountLoginEmails.emails(job.email)).map(item => ({
        ...item,
        ipAddedAt: book.policy(poolKey(sub2ApiSettingsConfig), null, item.ipAddress).ipAddedAt,
        historicalAccountCount: activity.get(item.ipAddress)?.historicalAccountCount ?? null,
        iproyal: iproyal.lookup(pool, item.ipAddress) ?? undefined,
      }));
      if (requestUrl.searchParams.has('ip')) {
        const range = proxyHistoryRange(requestUrl.searchParams);
        const item = history.find(item => item.ipAddress === requestUrl.searchParams.get('ip'));
        if (!item) throw httpError(404, '此账号没有该 IP 的历史记录');
        // Read the saved IP identity, never resolve an old node ID through the
        // current catalog: deleted/reused IDs must retain their original history.
        const details = proxyDiagnostics.exit(pool, item.ipAddress) || {};
        sendJson(res, 200, {
          ...book.proxyActivity.timeline.history(pool, item.ipAddress, range),
          proxy: { ...details.nodes?.at(-1), ...item, ...details },
        });
      } else {
        sendJson(res, 200, { history: history.map(item => ({ ...item, ...proxyDiagnostics.exit(pool, item.ipAddress) })) });
      }
      return;
    }
    if (req.method === "GET" && action === "logs") {
      if (requestUrl.searchParams.has("view")) {
        if (requestUrl.searchParams.get("view") === "credentials") await reloadMissingJobCredentials(job);
        sendJson(res, 200, { id: job.id, ...await readAccountLogEntries(job, { view: requestUrl.searchParams.get("view"), entryId: requestUrl.searchParams.get("entry"), emailHistory: accountLoginEmails.history(job.email) }) });
        return;
      }
      sendJson(res, 200, { id: job.id, ...await readAccountLog(job, {
        full: requestUrl.searchParams.get("full") === "1", credentials: requestUrl.searchParams.get("credentials") === "1",
        emailHistory: accountLoginEmails.history(job.email),
      }) });
      return;
    }
    if (req.method === "GET" && action === "credentials") {
      await reloadMissingJobCredentials(job);
      sendJson(res, 200, { credentials: await publicCredentialDetails(job) });
      return;
    }
    if (req.method === "GET" && action === "security-state") {
      assertAccountWebActionsAllowed(job);
      const field = requestUrl.searchParams.get("field") || "all";
      if (!["all", "totp", "password"].includes(field)) throw httpError(400, "不支持的安全状态类型");
      try {
        await withEmailJobLock(job.email, async () => {
          if (isActive(job.status)) throw httpError(409, "当前账号正在执行任务，请结束后再核对安全状态");
          assertAccountWebActionsAllowed(job);
          await refreshJobProxyBinding(job);
          job.securityState = mergeSecurityState(job.securityState, await readAccountSecurityState(job, { field }));
          appendJobLog(job, `[security] 已手动核对${field === "totp" ? " 2FA" : field === "password" ? "密码" : "密码与 2FA"}的远端开启状态。\n`);
          await saveJobMetadata(job);
        });
        sendJson(res, 200, { securityState: publicSecurityState(job), job: publicJob(job) });
      } catch (error) { throw sessionApiError(error, job); }
      return;
    }
    if (req.method === "GET" && action === "sessions") {
      try {
        await refreshJobProxyBinding(job);
        sendJson(res, 200, { sessions: await listAccountSessions(job) });
      } catch (error) {
        throw sessionApiError(error, job);
      }
      return;
    }
    if (req.method === "GET" && action === "workspaces") {
      if (!job.resultSaved && !job.webSessionAvailable) throw httpError(409, "请先登录 Web，再读取工作空间");
      try {
        await refreshJobProxyBinding(job);
        const workspaces = await listAccountWorkspaces(job);
        Object.assign(job, workspaceOwnerFields(workspaces.workspaces));
        await saveJobMetadata(job);
      const ownerBySpace = new Map([...jobs.values()].flatMap(j => (j.teamOwnerWorkspaceIds || []).map(id => [id, j.email])));
      workspaces.workspaces = workspaces.workspaces.map(w => ({ ...w, ownerEmail: w.ownerEmail
        || (w.id === job.teamWorkspaceId ? job.teamOwnerEmail : null) || ownerBySpace.get(w.id) || null }));
      sendJson(res, 200, { job: publicJob(job), workspaces });
      } catch (error) {
        throw sessionApiError(error, job);
      }
      return;
    }
    if (req.method === "GET" && action === "workspaces/members") {
      try {
        await refreshJobProxyBinding(job);
        sendJson(res, 200, await readWorkspaceMembers(job, requestUrl.searchParams.get("workspaceId")));
      } catch (error) { throw sessionApiError(error, job); }
      return;
    }
    if (req.method === "POST" && action === "workspaces/invite") {
      const body = await readJson(req);
      if (!["emails", "quick", "pool"].includes(body.mode)) throw httpError(400, "请选择仅填邮箱、快捷导入或子号池拉取");
      const entries = body.mode === "pool" ? [] : body.mode === "quick" ? parseBatchEntries(body.text, mailRequestConfig)
        : [...new Set(String(body.text || "").split(/[\s,;，；]+/).filter(Boolean).map(e => e.toLowerCase()))].map(email => ({ email }));
      if (body.mode !== "pool" && (!entries.length || entries.length > 50)) throw httpError(400, "一次请输入 1 至 50 个成员");
      if (entries.some(e => !isEmail(e.email) || e.email.toLowerCase() === job.email.toLowerCase())) throw httpError(400, "请填写其他成员的有效邮箱");
      if (body.mode === "quick" && entries.some(e => !e.password && !e.totpSecret)) throw httpError(400, "快捷导入请填写完整账号凭据；只有邮箱时请选择仅填邮箱");
      const task = await withEmailJobLock(job.email, async () => {
        if (isActive(job.status)) throw httpError(409, "请等待当前账号操作完成");
        return workspaceInvitations.submit({ jobId: job.id, workspaceId: body.workspaceId, mode: body.mode, entries });
      });
      sendJson(res, 202, { task, job: publicJob(job) });
      return;
    }
    if (req.method === "GET" && action === "workspaces/invite") {
      sendJson(res, 200, { task: workspaceInvitations.latest(job.id) }); return;
    }
    if (req.method === "POST" && action === "workspaces/remove-member") {
      const body = await readJson(req);
      try {
        const result = await withEmailJobLock(job.email, async () => {
          if (isActive(job.status)) throw httpError(409, "请等待当前账号操作完成");
          await refreshJobProxyBinding(job);
          return removeWorkspaceMember(job, body.workspaceId, body.memberId);
        });
        appendJobLog(job, "[workspace-members] 已移除空间成员。\n");
        sendJson(res, 200, result);
      } catch (error) { throw sessionApiError(error, job); }
      return;
    }
    if (req.method === "POST" && action === "workspaces/switch") {
      const body = await readJson(req);
      const workspaceId = normalizeSub2ApiAccountId(body?.workspaceId);
      if (!workspaceId) throw httpError(400, "工作空间 ID 无效");
      await withEmailJobLock(job.email, async () => {
        if ((!job.resultSaved && !job.webSessionAvailable) || !canForceRelogin(job)
          || job.workspaceOAuthPending && isActive(job.status)
          || ["pending", "queued", "running"].includes(job.autoTaskStatus)) {
          throw httpError(409, "当前账号不能切换工作空间，请等待当前操作完成");
        }
        const available = await listAccountWorkspaces(job);
        const target = available.workspaces.find((workspace) => workspace.id === workspaceId);
        if (!target || !isAccountWorkspaceAvailable(target)) {
          throw httpError(409, accountWorkspaceAvailabilityLabel(target));
        }
        if (!target.planType) throw httpError(409, "目标工作空间没有可核对的套餐，已停止切换");
        const result = await switchAccountWorkspace(job, workspaceId);
        job.workspacePlanType = result.planType || target.planType || null;
        job.workspaceAccountId = target.id;
        job.workspaceOAuthPending = { workspaceId: target.id, planType: job.workspacePlanType,
          requestedAt: new Date().toISOString() };
        appendJobLog(job, `[workspace] 已选择 ${target.name || target.id}（PlanType ${job.workspacePlanType || "未知"}）；旧 Codex refresh token 仍属于原工作空间，已暂停号池同步并排队重新授权。\n`);
        touch(job);
        await saveJobMetadata(job);
        const config = sub2ApiSettingsConfig;
        const poolState = getSub2ApiAccountStatusForJob(job);
        const sub2api = { configured: Boolean(config?.baseUrl && config?.adminApiKey), pending: Boolean(config?.baseUrl && config?.adminApiKey),
          matched: poolState.accountIds?.length || 0, updated: 0,
          accountIds: [...(poolState.accountIds || [])] };
        try {
          await forceReloginJob(job, {}, { unified: true, workspaceSwitch: true,
            poolRefreshAction: sub2api.configured ? "workspace-switch" : null, skipPoolRefresh: !sub2api.configured });
        } catch (error) {
          job.lastError = `工作空间重新授权未能启动：${String(error?.message || error).slice(0, 400)}`;
          await saveJobMetadata(job);
          throw error;
        }
        sendJson(res, 200, { job: publicJob(job), workspaces: result, sub2api });
        return;
      });
      return;
    }
    if (req.method === "GET" && action === "usage") {
      if (!job.resultSaved && getSub2ApiAccountStatusForJob(job).inPool !== true) {
        await loadSub2ApiAccountStatus();
        if (getSub2ApiAccountStatusForJob(job).inPool !== true) throw httpError(409, "账号尚未加入号池，暂时没有可读取的 Sub2API 用量");
      }
      try {
        const usage = await getAccountUsage(job, requestUrl.searchParams.get("refresh") === "1");
        sendJson(res, 200, { usage, job: publicJob(job) });
      } catch (error) {
        throw accountUsageApiError(error);
      }
      return;
    }
    if (req.method === "GET" && action === "download") {
      await downloadResult(res, job);
      return;
    }
    if (req.method === "POST" && ["sms-number", "luban-number"].includes(action)) {
      const body = await readJson(req);
      const providerId = action === "luban-number" ? "luban" : body.providerId;
      const config = action === "luban-number"
        ? { apiKey: body.apiKey, serviceId: body.serviceId }
        : body.config;
      await withEmailJobLock(job.email, () => acquireSmsNumber(job, providerId, config));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "cancel") {
      job.poolRefreshCancellationRequested = true;
      job.poolRefreshAbortController?.abort();
      clearPoolRefreshTimer(job);
      await withEmailJobLock(job.email, () => cancelJob(job));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "retry") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, async () => {
        if (accountSessionResets.get(job.email)?.status === "failed") {
          await startAccountSessionReset(job, { cooldownMinutes: 0 });
          return;
        }
        await retryJob(job, body);
      });
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "authorize") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => authorizeJob(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "regenerate") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => regenerateJob(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "web-session-check") {
      await readJson(req);
      if (!canLoginWeb(job)) throw httpError(409, "账号正在运行或已有 Web 检测任务");
      await withEmailJobLock(job.email, () => enqueueWebSessionCheck(job));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "web-login") {
      await readJson(req);
      await withEmailJobLock(job.email, () => startWebLogin(job));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "relogin") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => forceReloginJob(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "proxy-binding") {
      const { proxyId, relogin = true, force = false } = await readJson(req);
      if (!Number.isSafeInteger(proxyId) || proxyId < 0) throw httpError(400, "代理节点 ID 无效");
      if (typeof relogin !== "boolean") throw httpError(400, "重登选项必须为布尔值");
      if (typeof force !== "boolean") throw httpError(400, "强制指定选项必须为布尔值");
      await withEmailJobLock(job.email, () => switchJobProxyBinding(job, proxyId, { relogin, force }));
      sendJson(res, 202, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "session-reset") {
      const body = await readJson(req);
      let cooldownMinutes;
      try { cooldownMinutes = normalizeSessionResetDelay(body.cooldownMinutes); } catch (error) { throw httpError(400, error.message); }
      await loadSub2ApiAccountStatus({ forceRefresh: true });
      await withEmailJobLock(job.email, () => startAccountSessionReset(job, { cooldownMinutes }));
      sendJson(res, 202, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "setup-2fa") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => startTotpSetup(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "sessions/logout") {
      const body = await readJson(req);
      let result;
      try {
        result = await withEmailJobLock(job.email, async () => {
          await refreshJobProxyBinding(job);
          return revokeAccountSession(job, body);
        });
      } catch (error) {
        throw sessionApiError(error, job);
      }
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && action === "sessions/logout-all") {
      let result;
      try {
        result = await withEmailJobLock(job.email, async () => {
          if (!canLogoutAllSessions(job)) {
            throw httpError(409, "账号正在运行或没有已保存的授权，暂不能登出所有设备");
          }
          await refreshJobProxyBinding(job);
          const previousPause = job.webSessionMaintenancePause || null;
          job.webSessionMaintenancePause = { reason: "logout", at: new Date().toISOString() };
          await saveJobMetadata(job);
          try { return await revokeAllAccountSessions(job); }
          catch (error) { job.webSessionMaintenancePause = previousPause; await saveJobMetadata(job); throw error; }
        });
      } catch (error) {
        throw sessionApiError(error, job);
      }
      sendJson(res, 200, result);
      return;
    }
    if (req.method === "POST" && action === "replace-2fa") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => startTotpSetup(job, { ...body, replaceExisting: true }));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "PUT" && action === "credentials") {
      const body = await readJson(req);
      let persisted = false;
      await withEmailJobLock(job.email, async () => {
        persisted = await updateStoredCredentialFields(job, body);
      });
      sendJson(res, 200, { credentials: await publicCredentialDetails(job, persisted), job: publicJob(job) });
      return;
    }
    if (req.method === "PUT" && action === "email") {
      const body = await readJson(req);
      const email = normalizeLoginEmail(body.email);
      if (typeof body.expectedEmail !== "string") throw httpError(400, "请提供当前登录邮箱后再保存");
      // Fetch raw pool data before acquiring account locks: the status loader also
      // imports accounts and must never run inside a login-email mutation lock.
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      const listing = config?.baseUrl && config?.adminApiKey ? await listSub2ApiAccounts(config, { withMeta: true }) : null;
      if (listing && !listing.complete) throw httpError(409, "号池列表不完整，请稍后重试");
      const poolEmails = new Set((listing?.accounts || []).map(sub2ApiAccountEmail).filter(Boolean));
      await withEmailJobLock(job.email, async () => {
        if (job.deleted || jobs.get(job.id) !== job) throw httpError(404, "账号不存在");
        const related = [...jobs.values()].filter(item => item.email.toLowerCase() === job.email.toLowerCase());
        if (related.some(item => isActive(item.status) || item.child || item.poolRefreshAction || item.autoRepairOperation
          || activeSessionReset(item) || webSessionCheckPending(item) || ["pending", "queued", "running"].includes(item.autoTaskStatus)))
          throw httpError(409, "账号任务正在进行，请完成后再修改登录邮箱");
        const occupied = findJobByEmail(email);
        if (occupied && occupied.email.toLowerCase() !== job.email.toLowerCase()) throw httpError(409, "该邮箱已关联其他账号");
        // New-account imports use the same lock. The store's serialized mutation
        // checks collisions again just before its atomic email+history commit.
        const save = async () => accountLoginEmails.update(job.email, email, { expectedEmail: body.expectedEmail,
          assertAvailable: async (value, key) => {
            const existing = findJobByEmail(value);
            if (existing && existing.email.toLowerCase() !== key) throw httpError(409, "该邮箱已关联其他账号");
            if (poolEmails.has(accountLoginEmails.key(value)) && accountLoginEmails.key(value) !== key) throw httpError(409, "该邮箱已关联其他号池账号");
          } });
        const changed = accountLoginEmails.key(email) === job.email.toLowerCase() ? await save() : await withEmailJobLock(email, save);
        if (changed) {
          recordJobOperation(job, "credential_update");
          appendJobLog(job, "[account] Helper 登录邮箱已更新，旧邮箱、新邮箱及修改时间已保存至凭据历史。\n");
          touch(job);
          await refreshSubscriptionHistory().catch(() => console.error("[subscription-history] 邮箱变更已保存，历史订阅信息稍后重试同步。"));
          finishAccountLogOperation(job);
        }
      });
      await reloadMissingJobCredentials(job);
      sendJson(res, 200, { job: publicJob(job), credentials: await publicCredentialDetails(job, true) });
      return;
    }
    if (req.method === "POST" && action === "add-password") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => startPasswordAdd(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "replace-password") {
      await readJson(req);
      await withEmailJobLock(job.email, () => startPasswordAdd(job, { replaceExisting: true }));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }
    if (req.method === "POST" && action === "input") {
      const body = await readJson(req);
      await withEmailJobLock(job.email, () => submitJobInput(job, body));
      sendJson(res, 200, { job: publicJob(job) });
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  }

  const queryJobs = createJobListService({
    syncCompletedOutputs, getCachedPoolState: () => sub2ApiAccountStatusCache,
    loadPoolState: loadSub2ApiAccountStatus, listJobs: listUniqueJobs, ensureSubscriptionHistoryFresh,
    loadBoundProxies: loadBoundProxyCatalog,
    inspectWebSession: inspectAccountWebSession, pageSize: PAGE_SIZE, webSessionChecks: () => activeWebSessionChecks,
    readRow: readJobListRow, isCheckingSession: job => activeWebSessionCheckAccounts.has(job.email.toLowerCase()),
    matchesMonitoring: matchesMonitoringFilters, toSelection: publicSelectionJob, toDetail: publicJobDetails,
    historyStats: () => ({ historicalSubscriptions: subscriptionHistory.size,
      historicalSubscriptionUnreadPlanChanges: subscriptionHistory.unreadPlanChangeCount,
      historicalSubscriptionUnreadChanges: subscriptionHistory.unreadChangeCount }),
    taskSettings: publicTaskSettings,
  });

  const handleReadRoute = createConsoleReadRoutes({
    readJson, sendJson, httpError, queryJobs, normalizeEmailFilter,
    syncCompletedOutputs, ensureSubscriptionHistoryFresh, subscriptionHistory,
    qualityFor:(email,joined)=>book.quality(email,findJobByEmail(email)?.createdAt || joined),
    qualityPageFor: (email, before) => book.qualityPage(email, before),
    qualityPeriodsFor: (email, joined) => book.qualityPeriods(email, findJobByEmail(email)?.createdAt || joined),
    getPriceMultiplier: () => consoleSettings.current.poolPriceMultiplier, maxBatchJobs: MAX_BATCH_JOBS,
  });

  function readJobListRow(job, poolState) {
    const pool = getSub2ApiAccountStatusForJob(job, poolState), blocked = accountAutomationBlocked(job.email);
    return { job, pool, blocked, displayStatus:inspectionPaused(job.email)?"inspection_paused":displayLoginStatus(job), planType: getJobPlanType(job, poolState, pool), active: occupiesActiveSlot(job),
      health: accountHealth(job, pool, blocked, accountSessionResets.get(job.email)), boundProxies: boundProxyFilters(job, pool) };
  }

  function matchesMonitoringFilters({ job, pool: sub2ApiStatus, blocked, planType }, filters, poolState) {
    const eligible = codexMonitoringAllowed(job, poolState);
    if (filters.overload) {
      const detection = overloadMonitor.snapshot(job.email), cooldown = overloadCooldown.snapshot(job.email);
      // An overload-owned pause temporarily disables pool scheduling. Keep that
      // active cooldown searchable, without admitting other disabled accounts.
      const ownsCooldown = cooldown.enabled && !pendingCodexBlocks.has(job.email.toLowerCase()) && !blocked
        && sub2ApiStatus.inPool === true && sub2ApiStatus.remoteStatus === "active"
        && !sub2ApiStatus.rateLimited && !sub2ApiStatus.quotaRestricted && !usageRestricted(sub2ApiStatus.usage)
        && sub2ApiStatus.accountIds.some(id => overloadCooldown.ownsPause(job.email, id));
      if (overloadFilterValue({ ...detection, enabled: eligible && detection.enabled },
        { ...cooldown, enabled: Boolean(eligible || ownsCooldown) && cooldown.enabled }) !== filters.overload) return false;
    }
    if (filters.fingerprint && (!eligible
      || fingerprintFilterValue(modelFingerprint.snapshot(job.email, planType || "unknown")) !== filters.fingerprint)) return false;
    return true;
  }

  function normalizeEmailFilter(value) {
    if (!Array.isArray(value) || value.length === 0) throw httpError(400, "请至少输入一个筛选邮箱");
    if (value.length > MAX_BATCH_JOBS) throw httpError(400, `一次最多筛选 ${MAX_BATCH_JOBS} 个邮箱`);
    const unique = new Set();
    value.forEach((item, index) => {
      const email = String(item || "").trim().toLowerCase();
      if (!isEmail(email)) throw httpError(400, `第 ${index + 1} 个筛选邮箱格式错误`);
      unique.add(email);
    });
    return [...unique];
  }

  async function startJob(email, credentials = {}, proxyUrl = null) {
    proxyUrl = effectiveAccountProxyUrl(proxyUrl, consoleSettings.current.globalProxyUrl);
    const { loginMode, mailApiUrl, mailRequestBody, password, totpSecret } = normalizeLoginCredentials(credentials);
    await saveStoredLoginCredentials(email, { password, totpSecret, proxyUrl });
    const id = crypto.randomUUID();
    const outputDir = path.join(OUTPUT_ROOT, id);
    const outputPath = path.join(outputDir, "sub2api-import-oauth.json");
    const checkpointPath = path.join(outputDir, LOGIN_CHECKPOINT_FILENAME);
    const totpResultPath = path.join(outputDir, TOTP_SETUP_RESULT_FILENAME);
    const passwordAddResultPath = path.join(outputDir, PASSWORD_ADD_RESULT_FILENAME);
    await fs.mkdir(outputDir, { recursive: true });

    const createdAt = new Date().toISOString();
    const job = {
      id,
      email,
      // Other accounts can drain the queue while credential history is saved.
      // Admit this account only after its initial login mode has been selected.
      status: "starting",
      prompt: "正在保存登录资料",
      createdAt,
      updatedAt: createdAt,
      lastOperationAt: createdAt,
      lastOperationType: "initial_authorization",
      completedAt: null,
      outputPath,
      checkpointPath,
      totpResultPath,
      passwordAddResultPath,
      logs: "",
      lastError: null,
      child: null,
      parserTail: "",
      resultSaved: false,
      planType: null,
      loginMode,
      teamParentJobId: credentials.teamParentJobId || null,
      teamWorkspaceId: credentials.teamWorkspaceId || null,
      teamOwnerEmail: credentials.teamOwnerEmail || null,
      password,
      totpSecret,
      autoTaskEligible: credentials.autoTaskEligible === true,
      teamPoolUploadStatus: credentials.teamPoolUploadStatus || null,
      remark: normalizeAccountRemark(credentials.remark || ""),
      accountCostCny: credentials.accountCostCny ?? 0,
      accountCostUpdatedAt: Object.hasOwn(credentials, "accountCostCny") ? createdAt : null,
      ...(Object.hasOwn(credentials, "accountCostCny") ? { accountBaseCostCny: (Math.round(credentials.accountCostCny * 100) - Math.round(smsExpenses.total(email) * 100)) / 100 } : {}),
      remarkSyncPending: Object.hasOwn(credentials, "remark"),
      remarkRevision: crypto.randomUUID(),
      hasPasswordCredential: Boolean(password),
      hasTotpCredential: Boolean(totpSecret),
      proxyUrl,
      assignedProxyId: normalizeStoredProxyId(credentials.assignedProxyId),
      fixedProxy: consoleSettings.current.accountProxyMode === "sub2api",
      poolRefreshAction: null,
      poolRefreshDueAt: null,
      poolRefreshError: null,
      poolRefreshReady: false,
      mailApiUrl,
      mailRequestBody,
      mailSeenCandidateKeys: new Set(),
      mailCandidateCounts: new Map(),
      mailStatus: mailApiUrl ? "baseline" : "manual",
      mailApiError: null,
      mailPollRunning: false,
      mailPollToken: null,
      mailOtpRequestedAt: null,
      currentPhone: null,
      phoneError: null,
      restartRequired: false,
      attempt: 1,
      runId: null,
      runMode: null,
      queuedMode: "full",
      queuedAt: new Date().toISOString(),
      queuedStartPrompt: "正在建立登录会话",
      directTlsFallbackAttempted: false,
      fallbackInProgress: false,
      totpSetupSecret: null,
      totpSetupUri: null,
      totpSetupError: null,
      totpSetupReplaceExisting: false,
      totpRotationRemoteDisabled: false,
      totpRotationStage: null,
      totpRotationIncomplete: false,
      totpSetupResumesAuthorization: false,
      passwordAddError: null,
      passwordAddedAt: null,
      pendingNewPassword: null,
      passwordAddResumesAuthorization: false,
      loginCheckpointAvailable: false,
      totpKnownEnabled: false,
      totpSetupAttempt: 0,
      totpResultLoading: false,
      proxyRiskRetryCount: 0,
      proxyConnectionFailureCount: 0,
      proxyRiskRestarting: false,
      proxyFallbackAttempted: false,
      proxyFallbackActive: false,
      proxySessionAttemptIds: new Set(),
      proxyAttemptParserTail: "",
      queueRunId: null,
      startedAt: null,
      lastAuthAutomated: false,
      lastAuthAutomationReason: "尚未完成可验证的全自动登录",
      lastAuthAutomatedAt: null,
      lastAuthRequirements: null,
      authAutomationAttempt: null,
      autoRepairBlocked: false,
      autoRepairBlockedReason: null,
      autoRepairBlockedAt: null,
      autoRepairLastAttemptAt: null,
      autoRepairLastSuccessAt: null,
      autoRepairLastError: null,
      autoRepairPendingAccountIds: [],
      autoRepairPendingBackend: null,
      autoRepairOperation: null,
      autoTaskActions: [],
      autoTaskStatus: "idle",
      autoTaskIndex: 0,
      autoTaskError: null,
      autoTaskErrorAt: null,
      autoTaskEligible: false,
      ...newSmsState(),
    };
    beginAuthorizationAutomationAttempt(job, "initial");
    registerJob(id, job);
    if (password) await recordCredentialHistory(outputDir, { type: "password", stage: "imported", email, before: null, after: { password } });
    if (totpSecret) await recordCredentialHistory(outputDir, { type: "2fa", stage: "imported", email,
      before: null, after: { totpSecret } });
    await saveJobMetadata(job);
    if (process.env.NODE_ENV === "test" && process.env.TOSUB2_TEST_LEGACY_IMPORT === "1") {
      job.status = "queued";
      job.prompt = "已加入任务队列";
      beginAccountLogOperation(job, "initial_authorization");
      scheduleQueuedJobs();
    } else {
      job.status = "completed";
      job.queuedMode = null;
      job.queuedAt = null;
      job.autoTaskEligible = true;
      await startWebLogin(job, { initialImport: true });
    }
    return job;
  }

  function scheduleQueuedJobs() {
    if (shuttingDown || queueSchedulingPaused) return;
    let availableSlots = consoleSettings.current.maxActiveJobs - [...jobs.values()].filter(occupiesActiveSlot).length - activeWebSessionChecks;
    if (availableSlots <= 0) return;
    const queuedJobs = [...jobs.values()]
      .filter((job) => job.status === "queued" && activeSessionReset(job)?.status !== "cooling")
      .sort((a, b) => String(a.queuedAt || a.createdAt).localeCompare(String(b.queuedAt || b.createdAt)));
    for (const job of queuedJobs.slice(0, availableSlots)) {
      const mode = job.queuedMode || "full";
      const queueRunId = crypto.randomUUID();
      job.queueRunId = queueRunId;
      job.status = mode === "refresh"
        ? "refreshing"
        : mode === "totp_setup"
          ? "totp_starting"
          : mode === "password_add"
            ? "password_add_starting"
            : "starting";
      job.prompt = job.queuedStartPrompt || (mode === "refresh"
        ? "正在使用已有刷新令牌直接生成新授权"
        : mode === "totp_setup"
          ? "正在重新验证账号并准备设置 2FA"
          : mode === "password_add"
            ? "正在重新验证账号并准备添加密码"
            : "正在建立登录会话");
      job.queuedAt = null;
      job.startedAt = new Date().toISOString();
      loginTimeouts.resume(job, mode);
      touch(job);
      void saveJobMetadata(job).catch(() => {});
      void prepareAndLaunchJob(job, mode, queueRunId);
      availableSlots -= 1;
      if (availableSlots <= 0) break;
    }
    drainWebSessionChecks();
  }

  async function withWebSessionCheckSlot(job, operation) {
    // Foreground login jobs get first use of available shared slots. Checks that
    // find the pool full remain due and are retried by the monitor's next tick.
    scheduleQueuedJobs();
    if (shuttingDown || queueSchedulingPaused || [...jobs.values()].filter(occupiesActiveSlot).length + activeWebSessionChecks >= consoleSettings.current.maxActiveJobs) return;
    activeWebSessionChecks++;
    const email = job.email.toLowerCase();
    activeWebSessionCheckAccounts.set(email, (activeWebSessionCheckAccounts.get(email) || 0) + 1);
    try { return await operation(); }
    finally {
      activeWebSessionChecks--;
      const remaining = activeWebSessionCheckAccounts.get(email) - 1;
      if (remaining > 0) activeWebSessionCheckAccounts.set(email, remaining);
      else activeWebSessionCheckAccounts.delete(email);
      scheduleQueuedJobs();
    }
  }

  async function prepareAndLaunchJob(job, mode, queueRunId) {
    const current = () => !shuttingDown && isActive(job.status) && job.status !== "queued" && job.queueRunId === queueRunId;
    try {
      if (mode === "full" && activeSessionReset(job)) {
        const route = await withEmailJobLock(job.email, () => current() ? prepareSessionResetLogin(job, current) : null);
        if (current() && route) launchJob(job, { mode, ...route });
        return;
      }
      if (mode === "web_login" && activeSessionReset(job)?.status === "recovering_web") {
        const route = await validateSessionResetRoute(job, activeSessionReset(job));
        await ensureSessionResetPoolPaused(job);
        if (job.mailApiUrl) await loadMailboxBaseline(job);
        if (current()) launchJob(job, { mode, ...route, codexAuthMode: "local", sub2ApiOAuth: null });
        return;
      }
      const bannedWeb = mode === "web_login" && job.manualBannedWebLogin;
      const webOnlyDuringPoolPause = mode === "web_login" && sessionResetAutomationPaused(job.email);
      if (bannedWeb || webOnlyDuringPoolPause) {
        // Do not run the phased PlanType binding step during an independent
        // Web login. The existing route and the pending Codex reset stay intact.
        if (bannedWeb) job.proxyUrl = consoleSettings.current.globalProxyUrl;
        else if (hasPlanProxyBinding(job)) await restorePlanProxyBinding(job);
        if (job.mailApiUrl) await loadMailboxBaseline(job);
        if (current()) launchJob(job, { mode, codexAuthMode: "local", loginProxyUrl: job.proxyUrl, loginProxyFixed: !bannedWeb && hasPlanProxyBinding(job) });
        return;
      }
      let hasBinding = consoleSettings.current.accountProxyMode === "plan" && hasPlanProxyBinding(job);
      if (consoleSettings.current.accountProxyMode === "plan") {
        const knownPlanType = normalizePlanType(getJobPlanType(job));
        if ((job.webSessionMonitorRepair || job.manualProxyBinding) && hasBinding) {
          await restorePlanProxyBinding(job);
        } else if (knownPlanType) {
          await preparePlanCodexProxy(job, knownPlanType, job.workspaceAccountId, { reapply: true });
          hasBinding = true;
          appendJobLog(job, `[proxy-plan] 已在登录前应用 PlanType ${knownPlanType} 的当前 IP 方案。\n`);
        } else if (hasBinding) await restorePlanProxyBinding(job);
        else if (mode !== "refresh" && !consoleSettings.current.globalProxyUrl) throw httpError(409, "请先在代理 IP 配置中保存首次网页登录使用的动态代理");
        job.runProxyFixed = hasBinding;
      } else await refreshJobProxyBinding(job);
      if (!job.proxyFallbackActive && consoleSettings.current.accountProxyMode !== "plan") job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
      if (!current()) return;
      const oauthSettings = consoleSettings.current.accountProxyMode === "plan" && ["full", "web_login"].includes(mode)
        ? { codexAuthMode: consoleSettings.current.codexAuthMode, phasedProxy: true, loginProxyFixed: Boolean(job.proxyUrl),
            loginProxyUrl: job.proxyUrl || consoleSettings.current.globalProxyUrl }
        : ["full", "refresh"].includes(mode) ? await codexOAuthSettingsForJob(job)
          : { codexAuthMode: "local", ...(consoleSettings.current.accountProxyMode === "plan" && !hasBinding ? { phasedProxy: true, loginProxyUrl: consoleSettings.current.globalProxyUrl } : {}) };
      if (!current()) return;
      if (["full", "web_login", "totp_setup", "password_add"].includes(mode) && job.mailApiUrl) await loadMailboxBaseline(job);
      if (!current()) return;
      launchJob(job, { mode, ...oauthSettings });
    } catch (error) {
      if (!current()) return;
      if (activeSessionReset(job)) await accountSessionResets.fail(job.email, error);
      if (mode === "web_login") {
        await finishWebLogin(job, 1, null, `准备 Web 登录失败：${error.message}`);
        return;
      } else if (mode === "totp_setup") {
        await restoreTotpSetupFailure(job, `准备 2FA 设置失败：${error.message}`);
      } else if (mode === "password_add") {
        restorePasswordAddFailure(job, `准备添加密码失败：${error.message}`);
      } else {
        failJob(job, `准备登录任务失败：${error.message}`);
      }
      if (job.poolRefreshAction && job.status !== "completed") {
        job.poolRefreshError = job.lastError || job.prompt || `登录任务准备失败：${error.message}`;
        job.poolRefreshDueAt = null;
        touch(job);
        await saveJobMetadata(job);
      }
      scheduleQueuedJobs();
    }
  }

  async function expireLogin(job, entry) {
    if (shuttingDown || job.deleted || !occupiesActiveSlot(job)) return;
    const message = entry.phase === "sms"
      ? `SMS_TIMEOUT: 接码超时（${entry.minutes} 分钟），已停止本次尝试并提交号码取消请求，可手动重试`
      : `LOGIN_TIMEOUT: 登录超时（${entry.minutes} 分钟），已停止本次尝试，可手动重试`;
    const prompt = entry.phase === "sms" ? "接码超时，已停止任务并提交号码取消请求" : "登录超时，本次尝试已停止";
    await stopLoginAttempt(job, { mode: job.runMode || entry.mode, message, prompt, logPrefix: "login-timeout" });
  }

  function stopAutomaticSmsAttempt(job, code, reason, { prompt = "接码已停止，本次授权已结束，可检查原因后手动重新授权" } = {}) {
    if (!smsProviderSettingsState.settings.autoAcquire || !job.child || isTerminalStatus(job.status)) return false;
    job.smsAutoStopped = true;
    job.smsAutoBlockedRunId = job.runId;
    void stopLoginAttempt(job, { mode: job.runMode, message: `${code}: ${reason}`,
      prompt, smsError: reason, logPrefix: "sms-stop" })
      .catch(error => appendJobLog(job, `[sms-stop] 任务收尾失败：${error.message}\n`));
    return true;
  }

  async function stopLoginAttempt(job, { mode, message, prompt, smsError = null, logPrefix }) {
    loginTimeouts.stop(job);
    if (job.status === "mfa_otp" || job.awaitingMfa) pauseAutomaticLogin(job, "mfa_failed");
    else if (job.phoneVerificationPending) pauseAutomaticLogin(job, "phone_unverified");
    const child = job.child;
    // Invalidate first: a late child event or preparation result cannot revive
    // this attempt. Kill outside the email lock even if an upstream call holds it.
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    const runId = job.runId;
    job.child = null;
    const reaped = waitForChildExit(child, 1_000);
    child?.kill("SIGTERM");
    stopMailPolling(job);
    stopSmsPolling(job);
    releaseSmsNumber(job, smsError ? "error" : "idle", smsError);
    const mfaPending = job.status === "mfa_otp" || job.awaitingMfa === true;
    job.status = mfaPending ? "mfa_failed" : "failed";
    job.prompt = prompt;
    job.lastError = message;
    if (mode === "web_login") job.webLoginError = message;
    if (mode === "totp_setup") job.totpSetupError = message;
    if (mode === "password_add") job.passwordAddError = message;
    appendJobLog(job, `[${logPrefix}] ${message}\n`);
    touch(job);
    // Queue cleanup before admitting same-account retries. Other accounts can
    // immediately use the released slot, without waiting on a stalled lock.
    const finishing = withEmailJobLock(job.email, async () => {
      await saveJobMetadata(job);
      await handleChildClose(job, { code: 1, signal: "SIGTERM", mode, runId });
    });
    scheduleQueuedJobs();
    try { await finishing; }
    finally { await reaped; scheduleQueuedJobs(); }
  }

  function enqueueJob(job, mode, startPrompt, { preserveLoginTimeout = false } = {}) {
    if (!preserveLoginTimeout) loginTimeouts.stop(job);
    job.queueRunId = null;
    job.status = "queued";
    job.prompt = "已加入任务队列";
    job.queuedMode = mode;
    job.queuedAt = new Date().toISOString();
    job.queuedStartPrompt = startPrompt;
    touch(job);
    void saveJobMetadata(job).catch(() => {});
    scheduleQueuedJobs();
  }

  // A team space that no longer exists cannot be re-entered. Keep the durable
  // binding in sync with the space the authorization actually used, so the next
  // attempt stops pinning the dead team and re-discovers the personal space.
  function applyWorkspaceFallback(job, notice) {
    const from = String(notice?.from || job.teamWorkspaceId || "").trim() || null;
    const to = String(notice?.to || "").trim();
    if (!to) return false;
    job.workspaceFallback = { from, to, planType: notice?.planType || null,
      reason: notice?.reason || null, at: new Date().toISOString() };
    if (!from || !job.teamWorkspaceId || job.teamWorkspaceId === from) job.teamWorkspaceId = null;
    job.workspaceOAuthPending = null;
    job.workspaceOAuthTarget = null;
    if (notice?.planType) job.workspacePlanType = notice.planType;
    appendJobLog(job, `[workspace] ${from ? `团队空间 ${from}` : "原工作空间"} 已不可用，本次授权改用个人空间 ${to}${notice?.planType ? `（${notice.planType}）` : ""}；号池随后按新空间更新。\n`);
    touch(job);
    return true;
  }

  function helperLoginProxyRoute(job, proxyUrl, { dynamic = false } = {}) {
    if (!proxyUrl) return { kind: "direct", name: "直连" };
    const bound = proxyUrl === job.proxyUrl && Boolean(job.boundProxyName && normalizeStoredProxyId(job.assignedProxyId));
    const dynamicProxy = dynamic || proxyUrl === consoleSettings.current.globalProxyUrl;
    return { kind: "proxy", name: bound ? job.boundProxyName : dynamicProxy ? "动态代理" : "自定义代理",
      proxyId: bound ? normalizeStoredProxyId(job.assignedProxyId) : null };
  }

  function launchJob(job, options = {}) {
    if (options.phasedProxy) job.runLoginProxyUrl = options.loginProxyUrl;
    else if (Object.hasOwn(options, "loginProxyUrl")) job.proxyUrl = options.loginProxyUrl;
    else if (!job.proxyFallbackActive && !activeSessionReset(job)) job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    job.runProxyFixed = options.loginProxyFixed === true || !options.phasedProxy && (consoleSettings.current.accountProxyMode === "sub2api" || Boolean(options.sub2ApiOAuth?.proxyId) || job.fixedProxy);
    const mode = options.mode || "full";
    if (mode === "full" && !job.authAutomationAttempt) {
      beginAuthorizationAutomationAttempt(job, "login");
    }
    const runId = crypto.randomUUID();
    job.runResultSaved = false;
    job.runId = runId;
    job.runMode = mode;
    job.workspaceOAuthTarget = ["full", "refresh"].includes(mode)
      ? job.workspaceOAuthPending || (job.workspaceAccountId
        ? { workspaceId: job.workspaceAccountId, planType: getJobPlanType(job) } : null) : null;
    const outputPath = job.workspaceOAuthTarget
      ? path.join(path.dirname(job.outputPath), `workspace-oauth-${runId}.json`) : job.outputPath;
    job.workspaceOAuthCandidatePath = outputPath === job.outputPath ? null : outputPath;
    job.inCodexSignIn = false;
    job.mailOtpRequestedAt = null;
    const args = mode === "web_login"
      ? [PROTOCOL_SCRIPT, "--email", job.loginEmail, "--web-only", "--output-mode", "web",
        "--sub2api-out", job.outputPath, "--checkpoint", webLoginCheckpointPath(job), "--verbose"]
      : mode === "refresh"
      ? [
          PROTOCOL_SCRIPT,
          "--refresh-sub2api",
          job.outputPath,
          "--sub2api-out",
          outputPath,
          "--verbose",
        ]
      : mode === "totp_setup"
        ? [
            PROTOCOL_SCRIPT,
            "--email",
            job.loginEmail,
            job.totpSetupReplaceExisting ? "--replace-totp" : "--setup-totp",
            "--totp-result",
            job.totpResultPath,
            ...(job.totpSetupResumesAuthorization ? ["--resume-checkpoint", job.checkpointPath] : []),
            "--verbose",
          ]
      : mode === "password_add"
        ? [
            PROTOCOL_SCRIPT,
            "--email",
            job.loginEmail,
            job.passwordReplaceExisting ? "--replace-password" : "--add-password",
            "--password-add-result",
            job.passwordAddResultPath,
            ...(job.passwordAddResumesAuthorization ? ["--resume-checkpoint", job.checkpointPath] : []),
            "--verbose",
          ]
      : [
          PROTOCOL_SCRIPT,
          "--email",
          job.loginEmail,
          "--output-mode",
          "sub2api",
          "--sub2api-out",
          outputPath,
          "--checkpoint",
          job.checkpointPath,
          "--resume-checkpoint",
          job.checkpointPath,
          "--verbose",
        ];
    const child = spawn(process.execPath, args, {
      cwd: WORKSPACE_ROOT,
      env: {
        ...process.env,
        CHATGPT_LOGIN_PASSWORD: job.password || "",
        TOSUB2_ACCOUNT_EMAIL_ALIASES: JSON.stringify(job.emailAliases),
        TOSUB2_EMAIL_OTP_API_AVAILABLE: job.mailApiUrl && mailApiUrlForJob(job) ? "1" : "0",
        TOSUB2_BROWSER_IDENTITY_ROOT: path.join(OUTPUT_ROOT, "browser-identities"),
        TOSUB2_CLI_PROFILE_ROOT: path.join(OUTPUT_ROOT, "codex-cli-profiles"),
        TOSUB2_CLI_PROFILE_EMAIL: job.email,
        TOSUB2_WEB_SESSION_PATH: mode === "web_login" ? webLoginCandidatePath(job) : webSessionPathForJob(job),
        TOSUB2_EXPECTED_WORKSPACE_ID: job.workspaceOAuthTarget?.workspaceId || job.teamWorkspaceId || "",
        TOSUB2_INVITED_WORKSPACE_ID: job.teamWorkspaceId || "",
        TOSUB2_EXPECTED_WORKSPACE_PLAN_TYPE: job.workspaceOAuthTarget?.planType || (job.teamWorkspaceId ? "team" : ""),
        TOSUB2_CREDENTIAL_HISTORY_ROOT: path.dirname(job.outputPath),
        TOSUB2_LOGIN_RUN_ID: runId,
        CHATGPT_TOTP_SECRET: job.totpSecret || "",
        CHATGPT_NEW_PASSWORD: mode === "password_add" ? job.pendingNewPassword || "" : "",
        CHATGPT_PROXY_URL: job.proxyFallbackActive ? "" : ((options.phasedProxy ? options.loginProxyUrl : job.proxyUrl) || ""),
        TOSUB2_WEB_LOGIN_PROXY: JSON.stringify(helperLoginProxyRoute(job, job.proxyFallbackActive ? null : options.phasedProxy ? options.loginProxyUrl : job.proxyUrl)),
        CHATGPT_PROXY_FIXED: job.runProxyFixed ? "1" : "0",
        TOSUB2_PHASED_PROXY: options.phasedProxy ? "1" : "0",
        TOSUB2_WEB_MONITOR_REPAIR: job.webSessionMonitorRepair ? "1" : "0",
        TOSUB2_CODEX_AUTH_MODE: options.codexAuthMode || "local",
        TOSUB2_OAUTH_BASE_URL: options.sub2ApiOAuth?.baseUrl || "",
        TOSUB2_OAUTH_ADMIN_KEY: options.sub2ApiOAuth?.adminApiKey || "",
        TOSUB2_OAUTH_PROXY_ID: options.sub2ApiOAuth?.proxyId ? String(options.sub2ApiOAuth.proxyId) : "",
        CHATGPT_PROXY_MAX_ATTEMPTS: String(Math.max(0, MAX_PROXY_RISK_RETRIES - (job.proxyRiskRetryCount || 0))),
        TOSUB2_TLS_PROFILE:
          String(process.env.TOSUB2_TLS_PROFILE || "").trim()
          || (!job.proxyUrl ? String(options.tlsProfile || DEFAULT_TLS_PROFILE) : ""),
      },
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    job.child = child;

    child.on("message", (message) => {
      if (message?.type === 'proxy-request-used') {
        if (job.runId === runId && job.child === child && !job.proxyFallbackActive && job.assignedProxyId && job.boundIp
          && message.route === proxyRouteKey(job.proxyUrl) && sub2ApiSettingsConfig) {
          const proxy = publicProxyCatalog.backend === monitorBackendIdentity(sub2ApiSettingsConfig) ? publicProxyCatalog.proxies.get(Number(job.assignedProxyId)) : null;
          const ip = proxy?.detectedIpAddress || job.boundIp;
          book.proxyActivity.noteUse(monitorBackendIdentity(sub2ApiSettingsConfig), ip, accountLoginEmails.key(job.email));
        }
        return;
      }
      if (message?.type === "workspace-fallback") {
        void withEmailJobLock(job.email, async () => {
          if (job.runId !== runId || job.child !== child) return;
          if (!applyWorkspaceFallback(job, message)) return;
          await saveJobMetadata(job);
        }).catch(() => {});
        return;
      }
      if (!options.phasedProxy || job.runId !== runId || job.child !== child || !isActive(job.status)) return;
      if (message?.type === "web-proxy-phase") { job.runProxyFixed = message.fixed === true; return; }
      if (message?.type !== "codex-proxy-request" || typeof message.id !== "string") return;
      void withEmailJobLock(job.email, async () => {
        if (job.runId !== runId || job.child !== child || !isActive(job.status)) return;
        try {
          if (job.proxyPhaseSelecting) throw httpError(409, "授权代理正在选择中");
          job.proxyPhaseSelecting = true;
          job.planAutomationPlanType ||= getJobPlanType(job);
          const route = await preparePlanCodexProxy(job, message.planType, message.workspaceId, { reapply: true });
          if (job.runId !== runId || job.child !== child || !isActive(job.status)) return;
          await reconcilePlanAutomations(job, message.planType);
          if (mode === "web_login") job.webLoginPlanType = message.planType;
          if (job.runId !== runId || job.child !== child || !isActive(job.status)) return;
          job.runProxyFixed = true;
          child.send({ type: "codex-proxy-response", id: message.id, route });
        } catch (error) {
          if (job.runId === runId && child.connected) child.send({ type: "codex-proxy-response", id: message.id, error: error.message });
        } finally {
          job.proxyPhaseSelecting = false;
        }
      }).catch((error) => {
        if (job.runId === runId && child.connected) child.send({ type: "codex-proxy-response", id: message.id, error: error.message });
      });
    });

    child.stdout.on("data", (chunk) => {
      if (job.runId === runId) consumeOutput(job, chunk.toString("utf8"));
    });
    child.stderr.on("data", (chunk) => {
      if (job.runId === runId) consumeOutput(job, chunk.toString("utf8"));
    });
    child.on("error", (error) => {
      if (job.runId === runId) loginTimeouts.stop(job);
      void withEmailJobLock(job.email, async () => {
        if (job.runId !== runId) return;
        if (mode === "web_login") await finishWebLogin(job, 1, null, `无法启动 Web 登录进程：${error.message}`);
        else if (mode === "totp_setup") await restoreTotpSetupFailure(job, `无法启动 2FA 设置进程：${error.message}`);
        else if (mode === "password_add") restorePasswordAddFailure(job, `无法启动添加密码进程：${error.message}`);
        else failJob(job, `无法启动登录进程：${error.message}`);
        if (job.poolRefreshAction) {
          job.poolRefreshError = job.lastError || job.prompt || `登录进程启动失败：${error.message}`;
          job.poolRefreshDueAt = null;
          await saveJobMetadata(job);
        }
      });
    });
    child.on("close", (code, signal) => {
      if (job.runId === runId) loginTimeouts.pause(job);
      void withEmailJobLock(job.email, () => handleChildClose(job, { code, signal, mode, runId }))
        .catch((error) => {
          void handleChildCloseFailure(job, mode, runId, error);
        }).finally(async () => {
          if (outputPath !== job.outputPath) await removePrivateFile(outputPath);
        });
    });
  }

  async function handleChildClose(job, outcome) {
    if (job.runId !== outcome.runId) return;
    const operation = job.logOperation;
    try { await job.phoneCredentialWrite; return await handleChildCloseRun(job, outcome); }
    finally {
      if (job.runId === outcome.runId && job.workspaceOAuthCandidatePath) {
        await removePrivateFile(job.workspaceOAuthCandidatePath);
        job.workspaceOAuthCandidatePath = null;
        job.resultSaved = await fileExists(job.outputPath);
        await saveJobMetadata(job);
      }
      if (!shuttingDown && activeSessionReset(job) && outcome.mode !== "web_login" && (outcome.code !== 0 || !job.runResultSaved)) {
        await accountSessionResets.fail(job.email, job.lastError || job.prompt || "会话重建未完成");
        overloadCooldown.trigger();
      }
      if (operation && !(operation.type === "session_reset" && activeSessionReset(job)))
        finishAccountLogOperation(job, operation, outcome.code === 0 && job.status === "completed" ? "completed" : "failed");
    }
  }

  async function handleChildCloseRun(job, { code, signal, mode, runId }) {
    if (job.runId !== runId) return;
    loginTimeouts.pause(job);
    if (code !== 0 && (job.status === "mfa_otp" || job.awaitingMfa)) pauseAutomaticLogin(job, "mfa_failed");
    if (code !== 0 && job.phoneVerificationPending) pauseAutomaticLogin(job, "phone_unverified");
    stopMailPolling(job);
    job.child = null;
    if (mode === "web_login") {
      await finishWebLogin(job, code, signal);
      return;
    }
    if (mode === "totp_setup") {
      await finishTotpSetup(job, code, signal);
      if (job.poolRefreshAction && job.status === "completed" && job.resultSaved) await synchronizePoolRefresh(job);
      scheduleQueuedJobs();
      return;
    }
    if (mode === "password_add") {
      await finishPasswordAdd(job, code, signal);
      scheduleQueuedJobs();
      return;
    }
    if (["canceled", "reauth_required"].includes(job.status)) {
      await finishSub2ApiAutoRepairFailure(job);
      scheduleQueuedJobs();
      return;
    }
    if (!isTerminalStatus(job.status) && code === 0 && job.runResultSaved && (await fileExists(job.workspaceOAuthCandidatePath || job.outputPath))) {
      if (job.codexEmailGate?.required && ["full", "refresh"].includes(mode)) setCodexEmailGate(job, false);
      if (job.workspaceOAuthTarget) {
        const pendingWorkspace = job.workspaceOAuthTarget;
        let exported;
        try { exported = await privateJsonIfPresent(job.workspaceOAuthCandidatePath || job.outputPath); }
        catch { exported = null; }
        try {
          assertWorkspaceOAuthIdentity(exported?.accounts?.[0], pendingWorkspace);
        } catch (error) {
          job.status = "failed";
          job.workspaceOAuthPending = { ...pendingWorkspace, requestedAt: pendingWorkspace.requestedAt || new Date().toISOString() };
          job.workspacePlanType = pendingWorkspace.planType;
          job.workspaceAccountId = pendingWorkspace.workspaceId;
          job.prompt = "授权凭据与所选工作空间不一致，号池保持未更新";
          job.lastError = String(error?.message || error).slice(0, 500);
          job.resultSaved = await fileExists(job.outputPath);
          await removePrivateFile(job.workspaceOAuthCandidatePath);
          job.workspaceOAuthCandidatePath = null;
          job.completedAt = null;
          job.poolRefreshReady = false;
          job.poolRefreshDueAt = null;
          if (job.poolRefreshAction) recordPoolRefreshFailure(job, "authorization", error);
          else appendJobLog(job, `[workspace] ${job.lastError}；原号池凭据未覆盖。\n`);
          touch(job);
          await saveJobMetadata(job);
          scheduleQueuedJobs();
          return;
        }
        if (job.workspaceOAuthCandidatePath) {
          const account = exported.accounts[0];
          account.account_id = pendingWorkspace.workspaceId;
          account.plan_type = pendingWorkspace.planType;
          account.credentials = { ...account.credentials, account_id: pendingWorkspace.workspaceId,
            chatgpt_account_id: pendingWorkspace.workspaceId, plan_type: pendingWorkspace.planType };
          account.extra = { ...account.extra, account_id: pendingWorkspace.workspaceId,
            chatgpt_account_id: pendingWorkspace.workspaceId, workspace_id: pendingWorkspace.workspaceId,
            plan_type: pendingWorkspace.planType };
          await writePrivateJsonAtomic(job.outputPath, exported);
          await removePrivateFile(job.workspaceOAuthCandidatePath);
          job.workspaceOAuthCandidatePath = null;
        }
        job.workspaceOAuthPending = null;
        job.workspaceOAuthTarget = null;
        job.workspaceAccountId = pendingWorkspace.workspaceId;
        job.workspacePlanType = pendingWorkspace.planType;
      }
      job.planType = await readPlanTypeFromOutput(job.outputPath);
      await reconcilePlanAutomations(job, job.planType);
      if (job.webSessionMonitorRepair) {
        job.workspacePlanType = job.planType || null;
        job.webSessionMonitorRepair = false;
        await webSessionMonitor.repairFinished(job.email);
      }
      if (mode === "full") {
        completeAuthorizationAutomationAttempt(job);
        // A successful new login supersedes an old Web-only ban diagnostic.
        job.webLoginError = null;
      }
      if (job.phoneVerificationPending) {
        // A completed OAuth export also resolves a pending phone gate, even if
        // an older protocol build omitted the OTP-accepted stdout marker.
        job.phoneVerificationPending = false;
        job.phoneVerifiedAt ||= new Date().toISOString();
        if (accountLoginPause(job)?.reason === "phone_unverified") clearAutomaticLoginPause(job);
      }
      job.loginCheckpointAvailable = false;
      job.status = "completed";
      job.prompt = "授权完成，可以下载导入文件";
      job.completedAt = new Date().toISOString();
      if (job.poolRefreshAction) job.poolRefreshReady = true;
      touch(job);
      await saveJobMetadata(job);
      // A resumed phone checkpoint may never repeat password/MFA acceptance.
      // Make the normal Web/security inspection due after every completed OAuth,
      // not only after a monitor-initiated recovery (still obeys monitor opt-in).
      await webSessionMonitor.repairFinished(job.email, { success: true, webOnly: true });
      await finishSub2ApiAutoRepairSuccess(job);
      if (job.poolRefreshAction) await synchronizePoolRefresh(job);
      await recoverTeamTaskActions(job);
      await queueConfiguredTaskActions(job);
      if (job.teamParentJobId && !job.autoTaskActions?.includes("upload")) void uploadTeamChildToPool(job);
      scheduleQueuedJobs();
      return;
    }
    // The protocol saves Web cookies before starting Codex OAuth. Read that
    // independent result even if the process failed before its success marker.
    if (mode === "full") await inspectAccountWebSession(job);
    if (!isTerminalStatus(job.status)) {
      if (job.status === "mfa_otp") {
        markMfaFailed(job, signal ? `2FA 验证阶段被 ${signal} 终止` : `2FA 验证阶段退出，代码 ${code ?? "未知"}`);
        await saveJobMetadata(job);
      } else if (await fileExists(job.checkpointPath)) {
        markResumeAvailable(job, signal ? `登录进程被 ${signal} 终止` : "登录流程中断");
      } else {
        failJob(job, signal ? `登录进程被 ${signal} 终止` : `登录进程退出，代码 ${code ?? "未知"}`);
      }
    }
    await finishSub2ApiAutoRepairFailure(job);
    if (job.webSessionMonitorRepair) {
      job.webSessionMonitorRepair = false;
      await webSessionMonitor.repairFinished(job.email, { success: false });
    }
    if (job.poolRefreshAction) {
      recordPoolRefreshFailure(job, "authorization", job.lastError || job.prompt || "重新授权未完成");
      job.poolRefreshDueAt = null;
      touch(job);
      await saveJobMetadata(job);
    }
    scheduleQueuedJobs();
  }

  function handleChildCloseFailure(job, mode, runId, error) {
    if (mode === "web_login") {
      if (job.runId === runId) void finishWebLogin(job, 1, null, `Web 登录收尾失败：${error.message}`);
      return;
    }
    if (job.runId !== runId && !(["totp_setup", "password_add"].includes(mode) && job.runId === null)) return;
    const message = `收尾处理失败：${error.message}`;
    if (mode === "totp_setup") {
      const replacingTotp = Boolean(job.totpSetupReplaceExisting);
      if (replacingTotp) job.totpRotationIncomplete = true;
      job.status = "completed";
      job.prompt = replacingTotp && job.totpRotationRemoteDisabled
        ? "原 2FA 状态可能已关闭，新 2FA 尚未激活；可以重试更换流程"
        : "原授权文件仍然可用，2FA 密钥尚未完成安全保存";
      job.totpSetupError = replacingTotp && job.totpRotationRemoteDisabled
        ? `${message}；远端 2FA 状态可能已关闭，结果文件已保留`
        : `${message}；已保留 2FA 结果文件，请重试保存`;
      job.totpRotationStage = replacingTotp ? (job.totpRotationStage || "failed") : null;
      job.totpSetupReplaceExisting = false;
      job.runMode = null;
      job.runId = null;
    } else if (mode === "password_add") {
      restorePasswordAddFailure(job, message);
    } else {
      failJob(job, message);
    }
    if (job.poolRefreshAction && !job.poolRefreshReady) {
      job.poolRefreshError = message;
      job.poolRefreshDueAt = null;
    }
    touch(job);
    void saveJobMetadata(job).catch(() => {});
    scheduleQueuedJobs();
  }

  async function retryJob(job, options = {}) {
    if (activeSessionReset(job)) throw httpError(409, "会话重建正在进行，请等待完成");
    if (accountAutomationBlocked(job.email)) throw httpError(409, "账号已封禁，授权已停用，请先手动登录 Web 核查");
    const needsNewPhone = accountLoginPause(job)?.reason === "phone_unverified";
    if (job.webLoginPreviousState) throw httpError(409, "Web 登录仍在运行，请等待完成或取消后再授权");
    if (!["failed", "mfa_failed", "canceled", "reauth_required", "resume_available"].includes(job.status)) {
      throw httpError(409, "当前任务不需要重新授权");
    }
    if (job.workspaceOAuthPending) return authorizeJob(job, options);
    job.webSessionMaintenancePause = null;
    const retryingSecurityCheck = Boolean(job.securityCheckRequired);
    job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    if (Object.hasOwn(options, "proxyUrl")) {
      job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl, String(options.proxyUrl || "").trim() ? normalizeProxyUrl(options.proxyUrl) : null);
      const persisted = await saveStoredLoginCredentials(job.email, job);
    }
    const resumingCheckpoint = await fileExists(job.checkpointPath);
    job.loginCheckpointAvailable = resumingCheckpoint;
    stopMailPolling(job);
    if (resumingCheckpoint) stopSmsPolling(job);
    else releaseSmsNumber(job, "idle");
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    const startPrompt = retryingSecurityCheck && resumingCheckpoint
      ? "正在使用已有登录状态重试手机号绑定"
      : resumingCheckpoint ? "正在继续已有 Codex 授权检查点" : "正在重新建立登录会话";
    job.lastError = null;
    job.parserTail = "";
    job.completedAt = null;
    job.currentPhone = resumingCheckpoint ? (job.currentPhone || job.smsNumber) : null;
    job.phoneError = null;
    job.securityCheckRequired = false;
    job.restartRequired = false;
    job.attempt += 1;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.proxyRiskRestarting = false;
    job.proxySessionAttemptIds.clear();
    job.proxyAttemptParserTail = "";
    job.mailCandidateCounts.clear();
    clearAutoRepairBlock(job);
    clearAutomaticLoginPause(job);
    job.smsResumeNeedsNewNumber = needsNewPhone;
    job.autoRepairOperation = null;
    job.autoRepairPendingAccountIds = [];
    job.autoRepairPendingBackend = null;
    beginAuthorizationAutomationAttempt(job, "manual_retry");
    recordJobOperation(job, resumingCheckpoint ? "resume" : "reauthorize");
    beginPoolRefresh(job, "reauthorize");
    appendJobLog(
      job,
      retryingSecurityCheck
        ? `\n[retry] 开始第 ${job.attempt} 次手动重试；优先复用已有登录检查点。\n`
        : `\n[retry] 开始第 ${job.attempt} 次授权登录。\n`,
    );
    enqueueJob(job, "full", startPrompt);
  }

  async function authorizeJob(job, options = {}, context = {}) {
    if (activeSessionReset(job)) throw httpError(409, "会话重建正在进行，请等待完成");
    const automatic = context.automatic === true;
    if (!automatic && ["pending", "running"].includes(job.autoTaskStatus)) throw httpError(409, "账号自动化任务正在进行，请等待完成后再授权");
    if (automatic && inspectionPaused(job.email)) throw httpError(409,"该账号已暂停 helper 自动巡检");
    if (automatic && automaticLoginBlocked(job, "oauth")) throw httpError(409, loginAutomationPauseMessage(accountLoginPause(job)));
    await automationBlockWrites.get(job.email.toLowerCase());
    if (!canForceRelogin(job)) throw httpError(409, "账号封禁或任务正在进行中，暂不能授权");
    const reset = accountSessionResets.get(job.email);
    if (!automatic && reset?.status === 'failed' && reset.poolPauseActive && job.resultSaved
      && Date.parse(job.completedAt) > Date.parse(reset.logoutCompletedAt)) {
      // Continue the saved OAuth result on its original route after a canceled
      // sync; do not create another Web/Codex session.
      job.poolRefreshCancellationRequested = false;
      await accountSessionResets.save(job.email, { status: 'syncing', error: null });
      beginPoolRefresh(job, 'session-reset');
      job.status = 'completed'; job.poolRefreshReady = true;
      appendJobLog(job, '[session-reset] 使用已保存的新凭据继续号池同步，不重复登录或登出。\n');
      await saveJobMetadata(job);
      await synchronizePoolRefresh(job);
      return;
    }
    // A valid refresh token can still be bound to the previously selected
    // workspace. Workspace switches always require a full Web/Codex OAuth flow.
    if (job.workspaceOAuthPending) {
      await forceReloginJob(job, options, { ...context, unified: true, workspaceSwitch: true,
        poolRefreshAction: sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey ? "workspace-switch" : null,
        skipPoolRefresh: !(sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey) });
      return;
    }
    const saved = job.resultSaved ? await privateJsonIfPresent(job.outputPath) : null;
    const refreshToken = saved?.type === "sub2api-data" && saved.accounts?.[0]?.credentials?.refresh_token;
    if (typeof refreshToken === "string" && refreshToken.trim()) {
      await regenerateJob(job, options, { ...context, unified: true });
    } else {
      await forceReloginJob(job, options, { ...context, unified: true });
    }
  }

  async function regenerateJob(job, options = {}, context = {}) {
    if (activeSessionReset(job)) throw httpError(409, "会话重建正在进行，请等待完成");
    if (accountAutomationBlocked(job.email)) throw httpError(409, "账号已封禁，授权已停用，请先手动登录 Web 核查");
    if (job.webLoginPreviousState) throw httpError(409, "Web 登录仍在运行，请等待完成或取消后再授权");
    if (!(context.unified ? canForceRelogin(job) : job.status === "completed") || !job.resultSaved) {
      throw httpError(409, "只能为已经完成的任务重新生成授权");
    }
    if (job.workspaceOAuthPending) {
      await forceReloginJob(job, options, { ...context, unified: true, workspaceSwitch: true,
        poolRefreshAction: sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey ? "workspace-switch" : null,
        skipPoolRefresh: !(sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey) });
      return;
    }
    // A refresh fallback must start from the current Web session, not resume an
    // unrelated older OAuth challenge. Clear it under the caller's email lock.
    await removePrivateFile(job.checkpointPath);
    job.loginCheckpointAvailable = false;
    if (!context.automatic) { job.webSessionMaintenancePause = null; clearAutomaticLoginPause(job); }
    job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    if (Object.hasOwn(options, "proxyUrl")) {
      job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl, String(options.proxyUrl || "").trim() ? normalizeProxyUrl(options.proxyUrl) : null);
      await saveStoredLoginCredentials(job.email, job);
    }
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    job.lastError = null;
    job.parserTail = "";
    job.currentPhone = null;
    job.phoneError = null;
    releaseSmsNumber(job, "idle");
    job.restartRequired = false;
    job.completedAt = null;
    job.attempt += 1;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.proxyRiskRestarting = false;
    job.proxySessionAttemptIds.clear();
    job.proxyAttemptParserTail = "";
    recordJobOperation(job, "reauthorize");
    if (!context.authorizeOnly) beginPoolRefresh(job, "reauthorize");
    appendJobLog(job, `\n[authorize] 路径：刷新已有 Codex OAuth 凭据；仅在令牌明确失效时转入 Web 登录与授权链接。\n`);
    enqueueJob(job, "refresh", "正在使用已有刷新令牌直接生成新授权");
  }

  function webLoginCheckpointPath(job) {
    return path.join(path.dirname(job.outputPath), "web-login-checkpoint.json");
  }

  function webLoginCandidatePath(job) {
    return path.join(path.dirname(job.outputPath), `web-login-${job.webLoginAttemptId}.json`);
  }

  async function privateJsonIfPresent(file) {
    try { return JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) {
      if (error.code === "ENOENT") return null;
      if (error instanceof SyntaxError) return { invalidJson: await fs.readFile(file, "utf8") };
      throw error;
    }
  }

  async function archiveTotpResult(job, stage) {
    const result = await privateJsonIfPresent(job.totpResultPath);
    if (result) await recordCredentialHistory(path.dirname(job.outputPath), {
      type: "2fa", stage, email: job.email, before: { totpSecret: job.totpSecret || "" }, after: result,
    });
  }

  async function archivePasswordResult(job, stage) {
    const result = await privateJsonIfPresent(job.passwordAddResultPath);
    if (result) await recordCredentialHistory(path.dirname(job.outputPath), {
      type: "password", stage, email: job.email, before: { password: job.password || "" }, after: result,
    });
  }

  function inspectImportedAccountSecurity(job, { allowBanned = false } = {}) {
    if (shuttingDown || job.deleted || accountAutomationBlocked(job.email) && !allowBanned) return Promise.resolve();
    const runId = job.runId;
    if (job.securityInspectionRunId === runId && job.securityInspectionPromise) return job.securityInspectionPromise;
    const operation = (async () => {
      if (!await fileExists(webSessionPathForJob(job))) return;
      try {
        const state = await readAccountSecurityState(job);
        if (job.deleted || job.runId !== runId) return;
        job.securityState = mergeSecurityState(job.securityState, state);
        appendJobLog(job, "[security] 已在首次 Web 登录后核对密码与 2FA 状态。\n");
        await saveJobMetadata(job);
      } catch {
        if (!job.deleted && job.runId === runId) appendJobLog(job, "[security] 安全状态暂未完成核对，保留上次结果；可手动核对或等待后续巡检。\n");
      }
    })();
    job.securityInspectionRunId = runId;
    job.securityInspectionPromise = operation;
    accountSecurityChecks.add(operation);
    void operation.finally(() => accountSecurityChecks.delete(operation));
    return operation;
  }

  function webSessionCheckPending(job) {
    return ["queued", "checking", "relogin"].includes(manualWebSessionChecks.get(job.id)?.phase);
  }

  async function enqueueWebSessionCheck(job) {
    clearAutomaticLoginPause(job);
    const task = { attemptId: crypto.randomUUID(), phase: "queued", renewed: false, error: null };
    manualWebSessionChecks.set(job.id, task);
    if (accountAutomationBlocked(job.email)) {
      task.phase = "relogin";
      task.bannedWebOnly = true;
      try { await startWebLogin(job, { checkTask: task }); }
      catch (error) { task.phase = "failed"; task.error = error.message; throw error; }
    } else scheduleQueuedJobs();
  }

  function drainWebSessionChecks() {
    if (drainingWebSessionChecks || shuttingDown) return;
    drainingWebSessionChecks = true;
    try {
      for (const [id, task] of manualWebSessionChecks) {
        if (task.phase !== "queued") continue;
        const job = jobs.get(id);
        if (!job || job.deleted || !canLoginWeb(job, { checking: true })) { task.phase = "failed"; task.error = "账号状态已变化，本次检测已跳过"; continue; }
        // withSlot reserves synchronously; retries keep this same shared slot.
        const operation = withWebSessionCheckSlot(job, () => {
          task.phase = "checking";
          touch(job);
          return withEmailJobLock(job.email, async () => {
            if (!canLoginWeb(job, { checking: true })) throw new Error("账号状态已变化，请稍后重试");
            job.webSessionMaintenancePause = null;
            await saveJobMetadata(job);
            try {
              const snapshot = await webSessionMonitor.probeWithRetries(job, {}, { isInterrupted: () => shuttingDown || accountAutomationBlocked(job.email) });
              if (["web_workspace_unavailable", "workspace_unavailable"].includes(snapshot.repairReason)) throw new Error("SESSION_WORKSPACE_UNAVAILABLE: Web 会话绑定空间已不可用");
              task.phase = "success";
              task.error = null;
              job.webLoginError = null;
              appendJobLog(job, `[web-session-check] 会话有效，已核对套餐与自动化开关${snapshot.repairReason ? "；授权或绑定差异交由巡检继续处理" : ""}。\n`);
              await saveJobMetadata(job);
            } catch (error) {
              const invalid = /^SESSION_(?:TOKEN_EXPIRED|CREDENTIALS_UNAVAILABLE|WORKSPACE_UNAVAILABLE):/.test(error.message || "");
              if (!invalid || task.renewed || accountAutomationBlocked(job.email)) throw error;
              // Never expose a temporary "success" while preparing the renewal.
              // Durable history writes make that transition observable to polls.
              task.renewed = true;
              task.phase = "relogin";
              await startWebLogin(job, { checkTask: task });
            }
          });
        }).catch(error => { task.phase = "failed"; task.error = sessionApiError(error, job).message; touch(job); });
        manualWebSessionCheckOperations.add(operation);
        void operation.finally(() => manualWebSessionCheckOperations.delete(operation));
      }
    } finally { drainingWebSessionChecks = false; }
  }

  async function reconcilePlanAutomations(job, planType, { observedOnWeb = false } = {}) {
    const plan = normalizePlanType(planType);
    if (!plan || accountAutomationBlocked(job.email)) return;
    if (job.workspaceOAuthPending) return;
    const codexPaused = sessionResetAutomationPaused(job.email);
    if (codexPaused && !observedOnWeb) return;
    const previousPlan = normalizePlanType(job.planAutomationPlanType || getJobPlanType(job));
    job.planAutomationPlanType = previousPlan;
    job.workspacePlanType = plan;
    // A confirmed Web plan can update the list before the pool can use it.
    if (codexPaused) {
      await saveJobMetadata(job);
      return;
    }
    const changed = previousPlan !== plan;
    await modelFingerprint.observePlan(job.email, plan);
    // Re-evaluate ongoing switches only. One-shot uploads/2FA rotations stay one-shot.
    const actions = taskAutoActionsForPlanType(plan);
    for (const [action, service] of [["enable-overload-detection", overloadMonitor], ["enable-overload-cooldown", overloadCooldown]]) {
      if (service === overloadCooldown && activeSessionReset(job)) continue;
      const governed = Object.values(consoleSettings.current.taskAutoActions).some(values => values.includes(action));
      if (!governed) continue;
      const allowed = actions.includes(action), state = service.snapshot(job.email);
      if ((!allowed && state.enabled) || (changed && allowed && !state.enabled && state.configured)) await service.setEnabled(job.email, allowed);
    }
    // Inherited fingerprint settings immediately use the live plan; explicit account
    // overrides keep their documented meaning. Abort work carrying an old plan.
    if (changed) modelFingerprint.invalidateAccount(job.email);
    job.planAutomationPlanType = plan;
    await saveJobMetadata(job);
  }

  function webSessionNeedsLogin(reason) {
    return ["expired", "web_workspace_unavailable", "missing"].includes(reason);
  }

  async function startWebLogin(job, { maintenance = false, checkTask = null, initialImport = false, sessionResetId = null } = {}) {
    if (maintenance && automaticLoginBlocked(job, "web")) throw httpError(409, loginAutomationPauseMessage(accountLoginPause(job)));
    const checking = Boolean(checkTask && manualWebSessionChecks.get(job.id) === checkTask);
    const reset = activeSessionReset(job);
    const recoveringReset = sessionResetId && reset?.id === sessionResetId && reset.status === "recovering_web";
    if (sessionResetId && !recoveringReset) throw httpError(409, "会话重建已停止，Web 恢复不再执行");
    await automationBlockWrites.get(job.email.toLowerCase());
    if (!recoveringReset && !canLoginWeb(job, { maintenance, checking })) throw httpError(409, "账号正在运行或有待完成的号池操作，暂不能登录 Web");
    await reloadMissingJobCredentials(job);
    if (!recoveringReset && !canLoginWeb(job, { maintenance, checking })) throw httpError(409, "账号当前不能登录 Web");
    if (!maintenance && !recoveringReset) { job.webSessionMaintenancePause = null; clearAutomaticLoginPause(job); }
    const preserved = ["status", "prompt", "lastError", "completedAt", "startedAt", "attempt", "loginCheckpointAvailable",
      "securityCheckRequired", "restartRequired", "currentPhone", "phoneError", "proxyRiskRetryCount", "proxyConnectionFailureCount",
      "webSessionAvailable", "webSessionStatus", "webSessionVerifiedAt", "webSessionReadError", "webSessionContext"];
    const previousState = Object.fromEntries(preserved.map(key => [key, job[key]]));
    if (recoveringReset) Object.assign(previousState, { status: "failed", prompt: "会话重建等待 Web 登录恢复", lastError: null });
    job.manualBannedWebLogin = !maintenance && accountAutomationBlocked(job.email);
    job.initialWebImport = initialImport;
    job.webLoginError = null;
    job.webLoginPlanType = null;
    job.webLoginAttemptId = crypto.randomUUID();
    if (recoveringReset) await accountSessionResets.save(job.email, { webRecoveryAttemptId: job.webLoginAttemptId });
    if (checking) checkTask.loginAttemptId = job.webLoginAttemptId;
    let oldBytes = null;
    try { oldBytes = await fs.readFile(webSessionPathForJob(job)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    let oldSession = null;
    if (oldBytes) { try { oldSession = JSON.parse(oldBytes.toString("utf8")); } catch { oldSession = { invalidJson: oldBytes.toString("utf8") }; } }
    job.webLoginOriginalHash = oldBytes ? crypto.createHash("sha256").update(oldBytes).digest("hex") : null;
    await recordCredentialHistory(path.dirname(job.outputPath), { type: "web_login", stage: "started", email: job.email,
      attemptId: job.webLoginAttemptId, before: oldSession, after: null });
    if (oldBytes && !recoveringReset) await fs.writeFile(webLoginCandidatePath(job), oldBytes, { mode: 0o600 });
    job.webLoginPreviousState = previousState;
    job.webLoginResultSaved = false;
    job.lastError = null;
    job.parserTail = "";
    job.securityCheckRequired = false;
    job.restartRequired = false;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.proxyRiskRestarting = false;
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    job.directTlsFallbackAttempted = false;
    job.proxySessionAttemptIds?.clear();
    job.proxyAttemptParserTail = "";
    await removePrivateFile(webLoginCheckpointPath(job));
    if (!recoveringReset) recordJobOperation(job, initialImport ? "initial_web_login" : "web_login");
    appendJobLog(job, "\n[web-login] 仅登录 ChatGPT Web；不执行 Codex 授权、刷新或号池上传。\n");
    enqueueJob(job, "web_login", "正在登录 ChatGPT Web");
    await saveJobMetadata(job);
  }

  async function synchronizeWebLoginProxy(job) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    if (!config?.baseUrl || !hasPlanProxyBinding(job)) return;
    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) throw new Error("号池列表不完整");
    await reconcileSub2ApiAccountBans(config, listing.accounts);
    for (const account of listing.accounts) {
      if (accountAutomationBlocked(job.email)) return;
      if (account.platform !== "openai" || account.type !== "oauth" || sub2ApiAccountEmail(account) !== job.email.toLowerCase()) continue;
      const proxyId = normalizeStoredProxyId(job.assignedProxyId) || 0;
      if (Number(account.proxy_id || 0) === proxyId) continue;
      await requestProfileSync(config, `/api/v1/admin/accounts/${encodeURIComponent(account.id)}`, { method: "PUT", body: JSON.stringify({ proxy_id: proxyId }) });
    }
    invalidateSub2ApiAccountStatusCache();
  }
  async function finishWebLogin(job, code, signal, message = null) {
    stopMailPolling(job);
    const reset = accountSessionResets.get(job.email);
    const resetRecovery = reset?.jobId === job.id && reset.webRecoveryAttemptId === job.webLoginAttemptId;
    let success = code === 0 && job.webLoginResultSaved;
    let webSession;
    if (success) {
      try {
        webSession = await readAccountWebSession({ ...job, webSessionPath: webLoginCandidatePath(job) });
        if (!webSession.accessToken) throw new Error("WEB_LOGIN_SESSION_MISSING: 新 Web 会话缺少已验证的访问令牌");
        await writeAccountWebSession(webSessionPathForJob(job), webSession, { expectedHash: job.webLoginOriginalHash });
      }
      catch (error) { success = false; message = error.message; }
    }
    const failure = message || job.lastError || (signal ? `Web 登录被 ${signal} 中断` : `Web 登录未完成，退出代码 ${code ?? "未知"}`);
    const initialImport = job.initialWebImport === true;
    const poolPaused = sessionResetAutomationPaused(job.email);
    const previous = job.webLoginPreviousState;
    if (previous && !initialImport) Object.assign(job, previous);
    await recordCredentialHistory(path.dirname(job.outputPath), { type: "web_login", stage: success ? "committed" : "failed_preserved",
      email: job.email, attemptId: job.webLoginAttemptId, after: await privateJsonIfPresent(webLoginCandidatePath(job)) });
    await inspectAccountWebSession(job);
    job.webLoginError = success ? null : failure;
    if (!success && isPermanentAccountFailure(failure)) {
      markAutoRepairBlocked(job, failure);
      await automationBlockWrites.get(job.email.toLowerCase());
    }
    if (success) {
      await inspectImportedAccountSecurity(job, { allowBanned: job.manualBannedWebLogin });
      job.webLoginCompletedAt = new Date().toISOString();
      job.webSessionAvailable = true;
      try { Object.assign(job, workspaceOwnerFields((await listAccountWorkspaces(job)).workspaces)); }
      catch { appendJobLog(job, "[workspace] 所有者身份待下次空间检查核对。\n"); }
      const plan = webSession?.web?.planType || job.webLoginPlanType;
      await reconcilePlanAutomations(job, plan, { observedOnWeb: true });
      if (plan && consoleSettings.current.accountProxyMode === "plan" && !accountAutomationBlocked(job.email) && !poolPaused) {
        try { await synchronizeWebLoginProxy(job); }
        catch (error) { appendJobLog(job, `[web-login] IP 绑定同步待号池巡检重试：${error.message}\n`); }
      }
      // Schedule a follow-up even for manual/Web-only entry points, without waiting 15 minutes.
      if (!accountAutomationBlocked(job.email)) await webSessionMonitor.repairFinished(job.email, { success: true, webOnly: true });
    }
    if (initialImport || success && !job.resultSaved && !job.poolOnly) {
      job.status = success ? "completed" : "failed";
      job.completedAt = success ? new Date().toISOString() : null;
    }
    if (accountAutomationBlocked(job.email)) job.status = "banned";
    job.prompt = accountAutomationBlocked(job.email) ? job.banProxyReleasePending ? "账号已确认封禁，IP 解绑待重试" : "账号已确认封禁，已停止自动化并解除 IP 绑定"
      : success ? initialImport ? "Web 登录完成；后续任务按 PlanType 规则执行" : "Web 登录成功，登录态已保存；原 Codex 授权保持不变" : `Web 登录未完成：${failure}`;
    job.webLoginPreviousState = null;
    job.manualBannedWebLogin = false;
    job.webLoginResultSaved = false;
    if (job.webSessionMonitorRepair) {
      job.webSessionMonitorRepair = false;
      await webSessionMonitor.repairFinished(job.email, { success, webOnly: true });
    }
    job.runMode = null;
    job.runId = null;
    job.queueRunId = null;
    job.queuedMode = null;
    job.queuedAt = null;
    job.child = null;
    await removePrivateFile(webLoginCheckpointPath(job));
    await removePrivateFile(webLoginCandidatePath(job));
    appendJobLog(job, !success ? `[web-login] ${failure}\n` : poolPaused
      ? "[web-login] Web 登录态已保存，Codex 授权结果与号池暂停状态已保留。\n"
      : "[web-login] Web 登录态已保存，已核对套餐、IP 绑定及自动开关；未重签 Codex 凭据。\n");
    const check = manualWebSessionChecks.get(job.id);
    if (check?.phase === "relogin" && check.loginAttemptId === job.webLoginAttemptId) {
      check.phase = success ? check.bannedWebOnly ? "success" : "queued" : "failed";
      check.error = success ? null : failure;
    }
    job.initialWebImport = false;
    if (resetRecovery) {
      if (success && reset.status === "recovering_web" && !shuttingDown && !accountAutomationBlocked(job.email)) {
        await accountSessionResets.save(job.email, { status: "queued", error: null, webRecoveryAttemptId: null });
        job.lastError = null; job.poolRefreshError = null;
        appendJobLog(job, "[session-reset] Web 登录态已恢复，继续确认登出全部设备，再重新登录并完成授权。\n");
        enqueueJob(job, "full", "Web 登录态已恢复，继续会话重建");
      } else if (!shuttingDown) {
        const canceled = failure === "Web 登录已取消";
        const error = canceled ? "用户取消了会话重建" : success ? "会话重建已停止" : `Web 登录恢复失败：${failure}`;
        await accountSessionResets.fail(job.email, error);
        if (!accountAutomationBlocked(job.email)) job.status = canceled ? "canceled" : "failed";
        job.lastError = error; job.poolRefreshError = error;
        job.prompt = error;
      }
    }
    touch(job);
    await saveJobMetadata(job);
    if (success && (initialImport || job.autoTaskEligible) && !accountAutomationBlocked(job.email) && !poolPaused) await queueConfiguredTaskActions(job);
    scheduleQueuedJobs();
  }

  function restoreWebLoginState(job, metadata) {
    job.teamOwnerWorkspaceIds = Array.isArray(metadata.team_owner_workspace_ids) ? metadata.team_owner_workspace_ids.filter(id => typeof id === "string").slice(0, 100) : [];
    job.teamParentJobId = metadata.team_parent_job_id || null;
    job.teamWorkspaceId = metadata.team_workspace_id || null;
    job.workspaceFallback = metadata.workspace_fallback || null;
    job.teamOwnerEmail = metadata.team_owner_email || null;
    job.workspaceInvitation = metadata.workspace_invitation || null;
    job.teamPoolUploadStatus = ["running", "pending", "completed", "failed"].includes(metadata.team_pool_upload_status)
      ? metadata.team_pool_upload_status === "running" ? "pending" : metadata.team_pool_upload_status : null;
    job.teamPoolUploadError = metadata.team_pool_upload_error || null;
    job.initialWebImport = metadata.initial_web_import === true;
    job.webSessionMonitorRepair = metadata.web_session_monitor_repair === true;
    job.manualBannedWebLogin = metadata.manual_banned_web_login === true;
    job.webLoginAttemptId = metadata.web_login_attempt_id || null;
    job.webLoginOriginalHash = metadata.web_login_original_hash;
    job.webLoginCompletedAt = metadata.web_login_completed_at || null;
    job.webLoginError = metadata.web_login_error || null;
    job.workspaceOAuthPending = metadata.workspace_oauth_pending && typeof metadata.workspace_oauth_pending === "object"
      ? metadata.workspace_oauth_pending : null;
    job.workspaceAccountId = job.workspaceOAuthPending?.workspaceId || metadata.workspace_account_id || null;
    const previous = metadata.web_login_previous_state;
    if (!previous || !isTerminalStatus(previous.status)) return;
    if (metadata.queued_mode === "web_login" && ["queued", "starting"].includes(metadata.status)) {
      job.webLoginPreviousState = previous;
      job.status = "queued";
      job.queuedMode = "web_login";
      job.queuedAt = metadata.queued_at || new Date().toISOString();
      job.queuedStartPrompt = "正在登录 ChatGPT Web";
      job.prompt = "服务重启后已恢复 Web 登录队列";
    } else {
      Object.assign(job, previous);
      job.webLoginPreviousState = null;
      job.webLoginError = "Web 登录因服务重启中断，请重新点击登录 Web";
      job.prompt = job.webLoginError;
      job.queuedMode = null;
    }
  }

  function activeSessionReset(job) {
    if (!job) return null;
    const state = accountSessionResets.get(job.email);
    return sessionResetPending(state) ? state : null;
  }

  function sessionResetAutomationPaused(email) {
    return sessionResetBlocksAutomation(accountSessionResets.get(email));
  }

  function sessionResetPoolIdPaused(id, config = sub2ApiSettingsConfig || sub2ApiMonitorConfig) {
    const backend = monitorBackendIdentity(config);
    return [...accountSessionResets.accounts.values()].some(state => state.backend === backend
      && sessionResetBlocksAutomation(state) && state.accountIds?.includes(String(id)));
  }

  async function sessionResetPoolRecords(job, state, config) {
    if (monitorBackendIdentity(config) !== state.backend) throw Error("号池后端已变化，原号池保持暂停");
    const records = [];
    for (const id of state.accountIds) {
      const response = await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`);
      const account = response?.data || response;
      if (account.platform !== "openai" || account.type !== "oauth" || sub2ApiAccountEmail(account) !== job.email.toLowerCase()
        || (normalizeStoredProxyId(account.proxy_id) || 0) !== state.proxyId) throw Error("号池账号身份或 IP 绑定已变化，已停止会话重建");
      records.push(account);
    }
    return records;
  }

  async function ensureSessionResetPoolPaused(job) {
    return overloadCooldown.lock(job.email.toLowerCase(), async () => {
      let state = accountSessionResets.get(job.email);
      if (!sessionResetBlocksAutomation(state)) return false;
      const config = sub2ApiSettingsConfig;
      const records = await sessionResetPoolRecords(job, state, config);
      if (!state.poolPauseActive) {
        // Persist ownership BEFORE the first remote write, including uncertain
        // responses. A retry must not mistake our own pause for a user disable.
        state = await accountSessionResets.save(job.email, { poolPauseActive: true,
          resumeAccountIds: records.filter(a => sub2ApiAccountSchedulable(a) === true).map(a => String(a.id)) });
      }
      modelFingerprint.invalidateAccount(job.email);
      try {
        for (const account of records) {
          if (sub2ApiAccountSchedulable(account) === false) continue;
          await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(account.id)}/schedulable`, {
            method: "POST", body: JSON.stringify({ schedulable: false }),
          });
        }
        await accountSessionResets.save(job.email, { poolPausedAt: new Date().toISOString() });
        return true;
      } finally { invalidateSub2ApiAccountStatusCache(); }
    });
  }

  async function finishSessionResetPoolPause(job, expected) {
    return overloadCooldown.lock(job.email.toLowerCase(), async () => {
      const config = sub2ApiSettingsConfig, attempted = [];
      const current = () => {
        const state = accountSessionResets.get(job.email);
        if (state?.id !== expected.id || !sessionResetPending(state) || accountAutomationBlocked(job.email) || job.poolRefreshCancellationRequested)
          throw Error("一键重登已停止，号池保持暂停");
        return state;
      };
      const state = current(), records = await sessionResetPoolRecords(job, state, config);
      try {
        for (const account of records) {
          current();
          if (!(state.resumeAccountIds || []).includes(String(account.id)) || overloadCooldown.isPaused(job.email) || degradationCooldown.isPaused(job.email)
            || overloadCooldown.isManuallyDisabled(job.email, account.id, config)) continue;
          // Restore scheduling opt-in; Sub2API still gates serving by quota and
          // rate limits, and its auto-reset worker requires this opt-in.
          if (account.status !== "active")
            throw Error("新凭据已保存，但号池仍有错误，继续保持暂停");
          attempted.push(account.id);
          await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(account.id)}/schedulable`, {
            method: "POST", body: JSON.stringify({ schedulable: true }),
          });
        }
        current();
        await accountSessionResets.complete(job.email);
        await degradationCooldown.completeReloginLocked(job.email, state.degradationRequestId);
      } catch (error) {
        // A later row/response/save failure must not leave earlier rows enabled.
        const results = await Promise.allSettled(attempted.map(id => requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}/schedulable`, {
          method: "POST", body: JSON.stringify({ schedulable: false }),
        })));
        if (results.some(r => r.status === "rejected")) throw Error(`${error.message}；号池暂停请求待重试`);
        throw error;
      } finally { invalidateSub2ApiAccountStatusCache(); }
    });
  }

  async function reconcileSessionResetPoolPauses(config, accounts) {
    for (const [email, state] of accountSessionResets.accounts) {
      if (!state.poolPauseActive || state.backend !== monitorBackendIdentity(config) || accountAutomationBlocked(email)) continue;
      const matching = accounts.filter(a => state.accountIds.includes(String(a.id)));
      if (!matching.some(a => sub2ApiAccountSchedulable(a) !== false)) continue;
      const job = jobs.get(state.jobId);
      if (!job) continue;
      try {
        if (await ensureSessionResetPoolPaused(job)) for (const account of matching) account.schedulable = false;
      } catch (error) {
        await accountSessionResets.save(email, { error: `号池暂停待重试：${String(error.message).slice(0, 400)}` });
      }
    }
  }

  function canResetAccountSessions(job, { requirePoolSnapshot = true } = {}) {
    const state = accountSessionResets.get(job.email);
    return canForceRelogin(job) && !sessionResetPending(state) && !job.autoRepairOperation
      && !webSessionCheckPending(job) && !["pending", "running"].includes(job.autoTaskStatus)
      && (!job.poolRefreshAction || job.poolRefreshAction === "session-reset" && job.poolRefreshError)
      && Boolean(sub2ApiSettingsConfig?.baseUrl && sub2ApiSettingsConfig?.adminApiKey)
      && (!requirePoolSnapshot || getSub2ApiAccountStatusForJob(job).inPool === true);
  }

  async function validateSessionResetRoute(job, state) {
    if (accountAutomationBlocked(job.email)) throw httpError(409, "账号已封禁，已停止会话重建");
    const config = sub2ApiSettingsConfig;
    if (!config || monitorBackendIdentity(config) !== state.backend) throw httpError(409, "号池后端已变化，已停止会话重建");
    if (state.proxyId) {
      const proxy = (await listSub2ApiProxies(config)).find(p => p.id === state.proxyId);
      if (!proxy?.url || isSub2ApiProxyExpired(proxy) || proxy.url !== state.proxyUrl
        || state.boundIp && proxy.ipAddress && state.boundIp !== proxy.ipAddress) throw httpError(409, "原绑定代理已失效或出口已变化，已停止操作并保留原绑定");
    }
    job.proxyUrl = state.proxyUrl || null;
    job.assignedProxyId = state.proxyId || null;
    job.boundIp = state.boundIp || null;
    job.boundProxyName = state.proxyName || null;
    job.authorizationProxySelected = true;
    job.fixedProxy = true;
    job.proxyFallbackActive = false;
    return { codexAuthMode: state.codexAuthMode, loginProxyUrl: state.proxyUrl || null, loginProxyFixed: true,
      sub2ApiOAuth: ["sub2api", "cli"].includes(state.codexAuthMode) ? { baseUrl: config.baseUrl, adminApiKey: config.adminApiKey, proxyId: state.proxyId || null } : null };
  }

  async function startAccountSessionReset(job, { automatic = false, requestId = null, cooldownMinutes = 0, source = "cooldown" } = {}) {
    cooldownMinutes = normalizeSessionResetDelay(cooldownMinutes);
    // The authoritative pool listing below also works before the first status
    // snapshot after restart, including an already-expired cooldown deadline.
    if (!canResetAccountSessions(job, { requirePoolSnapshot: false })) throw httpError(409, "账号正在执行任务或尚未加入号池，暂不能重建会话");
    await reloadMissingJobCredentials(job);
    if (automatic) {
      const eligible = getAutoRepairEligibility(job, { degradationRequestId: source === "degradation" ? requestId : null });
      if (!eligible.eligible) throw httpError(409, eligible.reason);
    }
    const config = sub2ApiSettingsConfig, backend = monitorBackendIdentity(config);
    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) throw httpError(409, "号池列表不完整，已停止会话重建");
    const records = listing.accounts.filter(a => a.platform === "openai" && a.type === "oauth" && sub2ApiAccountEmail(a) === job.email.toLowerCase());
    if (!records.length) throw httpError(409, "账号尚未加入号池，已停止会话重建");
    const ids = [...new Set(records.map(a => normalizeStoredProxyId(a.proxy_id) || 0))];
    if (ids.length !== 1 || job.assignedProxyId && Number(job.assignedProxyId) !== ids[0]) throw httpError(409, "号池与本地存在不同 IP 绑定，请先确认绑定后再重建会话");
    const proxyId = ids[0], proxy = proxyId ? (await listSub2ApiProxies(config)).find(p => p.id === proxyId) : null;
    if (proxyId && (!proxy?.url || isSub2ApiProxyExpired(proxy))) throw httpError(409, "原绑定代理不可用，已停止操作并保留绑定");
    if (proxyId) assertBoundProxyIp(job, proxy);
    const previous = accountSessionResets.get(job.email);
    if (previous?.poolPauseActive && (previous.backend !== backend || previous.proxyId !== proxyId
      || previous.accountIds.some(id => !records.some(a => String(a.id) === id)))) throw httpError(409, "上次一键重登尚未恢复，请保留原号池账号与 IP 绑定后重试");
    // A zero-delay manual retry of the same paused reset keeps its confirmed logout,
    // even if the first attempt or an independent Web login saved a new session.
    const retrySamePausedReset = !automatic && cooldownMinutes === 0 && previous?.poolPauseActive
      && previous.jobId === job.id && previous.accountIds.length === records.length;
    const logoutCompletedAt = previous?.status === "failed" && (!job.webSessionAvailable || retrySamePausedReset)
      ? previous.logoutCompletedAt || null : null;
    const state = await accountSessionResets.begin(job.email, { id: requestId || crypto.randomUUID(), backend,
      jobId: job.id, source: automatic ? source : "manual", proxyId, proxyUrl: proxy?.url || null,
      degradationRequestId: automatic && source === "degradation" ? requestId : previous?.status === "failed" ? previous.degradationRequestId || null : null,
      boundIp: proxy?.ipAddress || null, proxyName: proxy?.name || null, codexAuthMode: consoleSettings.current.codexAuthMode,
      accountIds: records.map(a => String(a.id)), cooldownMinutes, resumeAt: null,
      poolPauseActive: previous?.poolPauseActive === true,
      resumeAccountIds: previous?.poolPauseActive ? previous.resumeAccountIds || [] : [],
      logoutCompletedAt, webRecoveryAttempts: 0, webRecoveryAttemptId: null });
    try {
      await validateSessionResetRoute(job, state);
      await ensureSessionResetPoolPaused(job);
      await saveStoredLoginCredentials(job.email, job);
      await forceReloginJob(job, {}, { automatic, sessionReset: true, poolRefreshAction: "session-reset" });
      await accountSessionResets.save(job.email, { logOperationId: job.logOperation?.id || null });
      const logoutStep = state.logoutCompletedAt ? "已确认上次登出，跳过重复登出" : "登出所有设备";
      appendJobLog(job, `[session-reset] 已暂停号池与相关自动化，已加入共享任务队列：${logoutStep} → ${cooldownMinutes ? `冷却 ${cooldownMinutes} 分钟 → ` : ""}重新登录 Web → Codex OAuth → 更新现有号池凭据 → 恢复原启用状态；全程保持原 IP 绑定${state.proxyId ? `（代理 ${state.proxyId}）` : "（直连）"}。\n`);
      await saveJobMetadata(job);
    } catch (error) { await accountSessionResets.fail(job.email, error); throw error; }
  }

  function prepareCooldownSessionReset(email, { id, backend, cooldownMinutes = 0, logoutBeforeCooldown = false, source = "cooldown" }) {
    const service = source === "degradation" ? degradationCooldown : overloadCooldown;
    const job = findJobByEmail(email), state = accountSessionResets.get(email);
    if ((dispatchPaused() || inspectionPaused(email)) && state?.id !== id) return { status: "pending" };
    if (!job) return { status: "failed", error: "冷却已到期，但本地账号记录不存在" };
    if (state?.id === id || (source === "degradation" ? state?.degradationRequestId === id
      : state?.source === "manual" && Date.parse(state.startedAt) >= Date.parse(overloadCooldown.accounts.get(email)?.coolingUntil))) {
      if (state.status === "completed") return { status: "completed" };
      return { status: "pending", resumeAt: state.resumeAt || null, logoutCompletedAt: state.logoutCompletedAt || null,
        error: state.status === "failed" ? `会话重建失败：${state.error}；请手动重试` : state.error };
    }
    if (!sessionResetStarts.has(email) && !isActive(job.status) && !activeSessionReset(job)) {
      // Dispatch outside the cooldown lock; the account workflow later acquires
      // that lock to recover authorization without reversing lock order.
      const promise = Promise.resolve().then(() => withEmailJobLock(email, async () => {
        const entry = service.accounts.get(email);
        if (shuttingDown || !entry?.resumeAccountIds?.length || entry.resetRequestId !== id || entry.backend !== backend
          || dispatchPaused() || inspectionPaused(email) || job.codexEmailGate?.required
          || (source === "degradation" ? !entry.reloginEnabled : consoleSettings.current.overloadAutoCooldownSettings.reauthorizeAfterCooldown !== true)) return;
        try { await startAccountSessionReset(job, { automatic: true, requestId: id, source, cooldownMinutes: logoutBeforeCooldown ? cooldownMinutes : 0 }); }
        catch (error) {
          const failed = accountSessionResets.get(email);
          // Preserve a partially-started reset's confirmed logout and pause.
          await accountSessionResets.save(email, { id, source, jobId: job.id, status: "failed",
            degradationRequestId: source === "degradation" ? id : null,
            logoutCompletedAt: failed?.id === id ? failed.logoutCompletedAt || null : null,
            completedAt: null, startedAt: new Date().toISOString(), error: String(error.message).slice(0, 500) });
          appendJobLog(job, `[session-reset] 冷却重登未能启动：${error.message}\n`);
        }
      })).finally(() => { sessionResetStarts.delete(email); service.trigger(); });
      sessionResetStarts.set(email, promise);
      void promise.catch(error => console.warn(`[session-reset] ${error.message}`));
    }
    return { status: "pending" };
  }

  async function recoverSessionResetWeb(job) {
    const state = activeSessionReset(job);
    if (!state || state.logoutCompletedAt) throw new Error("会话重建状态已变化，停止 Web 登录恢复");
    if (state.webRecoveryAttempts >= 1) throw new Error("Web 登录恢复后登出仍返回会话失效，已停止本轮重建；请核查账号 Web 会话后重试");
    await accountSessionResets.save(job.email, { status: "recovering_web", webRecoveryAttempts: (state.webRecoveryAttempts || 0) + 1, error: null });
    appendJobLog(job, "[session-reset] 原 Web 登录态已失效或缺失，先使用原绑定 IP 恢复 Web 登录；号池保持暂停。\n");
    await startWebLogin(job, { sessionResetId: state.id });
    return null;
  }

  async function prepareSessionResetLogin(job, current = () => true) {
    let state = activeSessionReset(job);
    const route = await validateSessionResetRoute(job, state);
    await ensureSessionResetPoolPaused(job);
    // Fresh Web login must exclude existing inbox codes just like ordinary login.
    if (job.mailApiUrl) await loadMailboxBaseline(job);
    if (!current()) return null;
    if (!state.logoutCompletedAt) {
      if (state.status === "logging_out") throw new Error("上次登出请求被中断，远端结果待确认；请手动检查会话后重试");
      await inspectAccountWebSession(job);
      if (!current()) return null;
      if (["expired", "absent"].includes(job.webSessionStatus)) return recoverSessionResetWeb(job);
      await accountSessionResets.save(job.email, { status: "logging_out" });
      appendJobLog(job, "[session-reset] 1/4：使用原绑定 IP 登出所有设备与会话。\n");
      try { await revokeAllAccountSessions(job); }
      catch (error) {
        if (current() && /^SESSION_TOKEN_EXPIRED:/.test(error.message)) return recoverSessionResetWeb(job);
        throw error;
      }
      const logoutConfirmedAt = Date.now();
      state = await accountSessionResets.save(job.email, { logoutCompletedAt: new Date(logoutConfirmedAt).toISOString(),
        resumeAt: state.cooldownMinutes ? new Date(logoutConfirmedAt + state.cooldownMinutes * 60_000).toISOString() : null,
        status: "authorizing" });
      await removePrivateFile(job.checkpointPath);
    } else await accountSessionResets.save(job.email, { status: "authorizing" });
    if (state.source === "cooldown" && state.logoutCompletedAt && state.resumeAt) {
      await overloadCooldown.lock(job.email, async () => {
        const cooling = overloadCooldown.accounts.get(job.email);
        if (cooling?.logoutBeforeCooldown && cooling.resetRequestId === state.id) {
          await overloadCooldown.update(job.email, { phase: "cooling", coolingUntil: state.resumeAt, lastError: null,
            ...(cooling.operation ? { operation: { ...cooling.operation, until: state.resumeAt, coolingStartedAt: state.logoutCompletedAt } } : {}) });
        }
      });
    }
    if (!current()) { await accountSessionResets.fail(job.email, "会话重建已停止，已保存登出结果"); return null; }
    const remaining = Date.parse(state.resumeAt) - Date.now();
    if (remaining > 0) {
      await accountSessionResets.save(job.email, { status: "cooling" });
      loginTimeouts.pause(job);
      job.queueRunId = null;
      job.status = "queued";
      job.queuedMode = "full";
      job.queuedAt = new Date().toISOString();
      job.poolRefreshDueAt = state.resumeAt;
      job.prompt = `设备已登出，冷却 ${state.cooldownMinutes} 分钟后重新登录`;
      appendJobLog(job, `[session-reset] 设备已登出；冷却至 ${state.resumeAt}，等待期间释放登录并发，原 IP 绑定保持不变。\n`);
      touch(job);
      await saveJobMetadata(job);
      schedulePoolRefresh(job, remaining);
      scheduleQueuedJobs();
      return null;
    }
    appendJobLog(job, "[session-reset] 2/4：重新登录 Web；3/4：使用新 Web 会话完成 Codex OAuth，不走旧 OAuth 刷新。\n");
    return route;
  }

  async function restoreAccountSessionResets() {
    for (const [email, state] of accountSessionResets.accounts) {
      if (!sessionResetBlocksAutomation(state)) continue;
      const job = jobs.get(state.jobId);
      if (!job || accountAutomationBlocked(email) || automaticLoginBlocked(job, "oauth")) {
        await accountSessionResets.fail(email, "账号缺失、已封禁或自动登录暂停，需要手动处理");
        if (job?.codexEmailGate?.required && job.status === "queued" && job.poolRefreshAction === "session-reset") {
          job.queuedMode = null;
          job.poolRefreshDueAt = null;
          failJob(job, "邮箱二验：已停止冷却后的自动授权，请手动重新授权");
          await saveJobMetadata(job);
        }
        continue;
      }
      try { await ensureSessionResetPoolPaused(job); }
      catch (error) { await accountSessionResets.fail(email, error); continue; }
      if (state.status === 'failed' && state.error === '用户取消了会话重建' && job.poolRefreshAction === 'session-reset') {
        // Older versions canceled the reset record but left its retry intent.
        job.status = 'canceled'; job.poolRefreshAction = null; job.poolRefreshReady = false;
        job.poolRefreshDueAt = null; job.poolRefreshError = null; job.poolRefreshFailure = null;
        job.poolRefreshRecovery = null; clearPoolRefreshTimer(job);
        await saveJobMetadata(job);
      }
      if (!sessionResetPending(state)) continue;
      if (state.status === "logging_out") {
        await accountSessionResets.fail(email, "服务重启中断了登出请求，远端结果待确认，请手动检查后重试"); continue;
      }
      if (!job.logOperation && state.logOperationId) {
        const entry = await privateJsonIfPresent(path.join(path.dirname(job.outputPath), "operation-logs", `${state.logOperationId}.json`));
        if (entry?.type === "session_reset") restoreAccountLogOperation(job, entry);
      }
      if (state.status === "recovering_web") {
        try {
          await validateSessionResetRoute(job, state);
          await startWebLogin(job, { sessionResetId: state.id });
        } catch (error) {
          await accountSessionResets.fail(email, error);
          job.webLoginPreviousState = null; job.queuedMode = null; job.queueRunId = null;
          failJob(job, `恢复会话重建失败：${error.message}`);
          job.poolRefreshError = job.lastError;
          await saveJobMetadata(job);
        }
        continue;
      }
      if (state.status === "syncing") {
        job.status = "completed"; job.poolRefreshAction = "session-reset"; job.poolRefreshReady = true;
        schedulePoolRefresh(job, 0); continue;
      }
      if (state.status === "cooling") {
        job.status = "queued"; job.queuedMode = "full"; job.poolRefreshAction = "session-reset";
        job.poolRefreshDueAt = state.resumeAt;
        schedulePoolRefresh(job, Math.max(0, Date.parse(state.resumeAt) - Date.now()));
        continue;
      }
      if (job.status === "queued") {
        job.queuedMode = "full"; job.poolRefreshAction = "session-reset";
        continue;
      }
      await forceReloginJob(job, {}, { automatic: true, sessionReset: true, resumeSessionReset: true, poolRefreshAction: "session-reset" });
    }
  }

  async function synchronizeSessionResetCredentials(job) {
    const recorded = accountSessionResets.get(job.email);
    // Completion can be durable before job metadata clears its pending intent.
    if (recorded?.status === "completed" && recorded.jobId === job.id) return;
    const state = activeSessionReset(job), config = sub2ApiSettingsConfig;
    if (!state) throw Error("会话重建上下文缺失，已停止更新号池");
    await validateSessionResetRoute(job, state);
    await ensureSessionResetPoolPaused(job);
    await accountSessionResets.save(job.email, { status: "syncing", error: null });
    const payload = await buildSub2ApiUploadPayload([job]);
    const local = payload.accounts.find(a => sub2ApiAccountEmail(a) === job.email.toLowerCase());
    for (const id of state.accountIds) {
      if (job.poolRefreshCancellationRequested) throw Error('会话重建已取消');
      const response = await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`), remote = response?.data || response;
      if (sub2ApiAccountEmail(remote) !== job.email.toLowerCase() || (normalizeStoredProxyId(remote.proxy_id) || 0) !== state.proxyId)
        throw Error("号池账号身份或 IP 绑定已变化，已停止覆盖");
      await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(resetCredentialUpdate(local, remote)), signal: job.poolRefreshAbortController?.signal });
      await recoverSub2ApiAuthorization(config, id, job.email, { recoveryJob: job, freshCredentials: true });
    }
    invalidateSub2ApiAccountStatusCache();
    await finishSessionResetPoolPause(job, state);
    await reconcilePlanAutomations(job, job.planType);
    const entry = job.logOperation || (state.logOperationId ? await privateJsonIfPresent(path.join(path.dirname(job.outputPath), "operation-logs", `${state.logOperationId}.json`)) : null);
    appendJobLog(job, "[session-reset] 4/4：已原位更新号池 Codex 凭据并恢复原启用状态；原先关闭的账号保持关闭，原 IP 绑定保持不变。\n");
    if (entry?.type === "session_reset") finishAccountLogOperation(job, entry, "completed");
    overloadCooldown.trigger();
    degradationCooldown.trigger();
  }

  async function forceReloginJob(job, options = {}, context = {}) {
    const automatic = context.autoRepair || context.webSessionMonitorRepair || context.automatic;
    const canRelogin = () => canForceRelogin(context.proxyRemoval ? { ...job, proxyBindingInProgress: false } : job);
    if (automatic && !context.sessionReset && sessionResetAutomationPaused(job.email)) throw httpError(409, "一键重登尚未成功，自动授权已暂停");
    if (automatic && inspectionPaused(job.email)) throw httpError(409,"该账号已暂停 helper 自动巡检");
    if (automatic && automaticLoginBlocked(job, "oauth")) throw httpError(409, loginAutomationPauseMessage(accountLoginPause(job)));
    await automationBlockWrites.get(job.email.toLowerCase());
    if (sessionResetPending(accountSessionResets.get(job.email)) && !context.sessionReset) throw httpError(409, "会话重建正在进行，请等待完成");
    if (!canRelogin()) {
      throw httpError(409, "当前任务正在进行中，不能重新登录");
    }
    await reloadMissingJobCredentials(job);
    if (!automatic) { job.webSessionMaintenancePause = null; clearAutomaticLoginPause(job); }
    if (context.sessionReset && !activeSessionReset(job)) throw httpError(409, "一键重登已停止，号池保持暂停");
    job.webSessionMonitorRepair = context.webSessionMonitorRepair === true;
    if (!context.sessionReset) job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    if (!canRelogin()) {
      throw httpError(409, "当前任务正在进行中，不能重新登录");
    }
    if (Object.hasOwn(options, "proxyUrl")) {
      job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl, String(options.proxyUrl || "").trim() ? normalizeProxyUrl(options.proxyUrl) : null);
      await saveStoredLoginCredentials(job.email, job);
    }
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    await archiveTotpResult(job, "before_reauthorize");
    await Promise.all([
      removePrivateFile(job.checkpointPath),
      removePrivateFile(job.totpResultPath),
    ]);
    job.loginCheckpointAvailable = false;
    job.lastError = null;
    job.parserTail = "";
    job.completedAt = null;
    job.currentPhone = null;
    job.phoneError = null;
    job.securityCheckRequired = false;
    job.restartRequired = false;
    job.totpSetupSecret = null;
    job.totpSetupUri = null;
    job.totpSetupError = null;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.proxyRiskRestarting = false;
    job.proxySessionAttemptIds.clear();
    job.proxyAttemptParserTail = "";
    job.mailCandidateCounts.clear();
    job.attempt += 1;
    if (!context.autoRepair) {
      clearAutoRepairBlock(job);
      job.autoRepairPendingAccountIds = [];
      job.autoRepairPendingBackend = null;
    }
    job.autoRepairOperation = context.autoRepair || null;
    if (context.autoRepair) {
      job.autoRepairLastAttemptAt = new Date().toISOString();
      job.autoRepairLastError = null;
      job.autoRepairPendingAccountIds = [...new Set(context.autoRepair.accountIds || [])];
      job.autoRepairPendingBackend = context.autoRepair.backend || null;
    }
    beginAuthorizationAutomationAttempt(job, context.workspaceSwitch ? "workspace_switch" : context.autoRepair ? "sub2api_monitor" : "manual_relogin");
    // Restoring one durable reset continues its existing log across restarts.
    if (!context.resumeSessionReset || job.logOperation?.type !== "session_reset")
      recordJobOperation(job, context.sessionReset ? "session_reset" : context.workspaceSwitch ? "workspace_switch"
        : context.autoRepair ? "automatic_relogin" : context.unified ? "reauthorize" : "relogin");
    if (!context.autoRepair && !context.authorizeOnly && !context.skipPoolRefresh) {
      beginPoolRefresh(job, context.workspaceSwitch ? "workspace-switch" : context.poolRefreshAction || "relogin");
    }
    appendJobLog(job, context.workspaceSwitch
      ? "\n[authorize] 路径：工作空间已更换，跳过原空间的 OAuth 刷新令牌，复用 Web 会话并为所选空间重新授权。\n"
      : context.unified
      ? "\n[authorize] 路径：没有可刷新的 Codex OAuth 凭据，检测并复用 Web 会话；失效时先登录 Web，再通过授权链接完成 Codex OAuth。\n"
      : `\n[relogin] 第 ${job.attempt} 次授权：跳过 OAuth 刷新，检测 Web 会话；失效时先重新登录 Web，再通过授权链接完成 Codex OAuth。\n`);
    if (job.hasTotpCredential && !job.totpSecret) {
      appendJobLog(job, "[mfa] 本地未能读取已记录的 2FA 密钥，遇到 2FA 时需要手动输入验证码。\n");
    }
    enqueueJob(job, "full", "正在检测 Web 会话并完成 Codex 授权");
  }

  async function reloadMissingJobCredentials(job) {
    const boundDirect = consoleSettings.current.accountProxyMode === "plan" && hasPlanProxyBinding(job) && !normalizeStoredProxyId(job.assignedProxyId);
    if (boundDirect) job.proxyUrl = null;
    if (
      (job.password || !job.hasPasswordCredential)
      && (job.totpSecret || !job.hasTotpCredential)
      && (job.proxyUrl || boundDirect)
    ) return;
    const stored = await loadStoredLoginCredentials(job.email);
    job.password ||= stored.password;
    job.totpSecret ||= stored.totpSecret;
    if (!boundDirect) job.proxyUrl ||= stored.proxyUrl || consoleSettings.current.globalProxyUrl;
    if (job.password) job.hasPasswordCredential = true;
    if (job.totpSecret) job.hasTotpCredential = true;
    if (stored.password || stored.totpSecret || stored.proxyUrl) {
      await saveStoredLoginCredentials(job.email, job);
    }
  }

  async function startTotpSetup(job, options = {}) {
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    const replaceExisting = Boolean(options.replaceExisting);
    await reloadMissingJobCredentials(job);
    if (replaceExisting) {
      if (!canReplaceTotp(job)) {
        throw httpError(409, "只能为已完成授权且已知启用 2FA 的账号更换 2FA");
      }
    } else {
      if (!canSetupTotp(job)) {
        throw httpError(409, "只能为已完成授权，或已保存邮箱登录检查点且尚未设置 2FA 的账号设置 2FA");
      }
      if (hasJobTotpKey(job)) {
        throw httpError(409, "该账号已经保存了 2FA 密钥，无需重复设置");
      }
      if (job.totpKnownEnabled) {
        throw httpError(409, "该账号已经启用 2FA，但本地没有它的原始密钥，无法重复创建");
      }
    }
    const resumeAuthorization = replaceExisting ? false : !job.resultSaved && !job.webSessionAvailable;
    if (resumeAuthorization && !(await fileExists(job.checkpointPath))) {
      job.loginCheckpointAvailable = false;
      throw httpError(409, "邮箱登录检查点已丢失，请先重新登录");
    }
    if (Object.hasOwn(options, "proxyUrl")) {
      job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl, String(options.proxyUrl || "").trim() ? normalizeProxyUrl(options.proxyUrl) : null);
      await saveStoredLoginCredentials(job.email, job);
    }
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    job.currentPhone = null;
    job.phoneError = null;
    const resumeDisabledRotation = replaceExisting
      && await hasIncompleteRemoteTotpRotation(job.totpResultPath, job.totpRotationRemoteDisabled);
    await archiveTotpResult(job, "before_retry");
    await recordCredentialHistory(path.dirname(job.outputPath), { type: "2fa", stage: "started", email: job.email,
      before: { totpSecret: job.totpSecret || "" }, after: null });
    if (!resumeDisabledRotation) await removePrivateFile(job.totpResultPath);
    job.totpSetupSecret = null;
    job.totpSetupUri = null;
    job.totpSetupError = null;
    job.totpSetupReplaceExisting = replaceExisting;
    const previousRotation = resumeDisabledRotation ? await privateJsonIfPresent(job.totpResultPath) : null;
    job.totpRotationRemoteDisabled = previousRotation?.remote_disabled === true && previousRotation?.disable_uncertain !== true;
    job.totpRotationStage = job.totpRotationRemoteDisabled ? "disabled" : (replaceExisting ? "starting" : null);
    job.totpRotationIncomplete = replaceExisting;
    job.totpSetupAttempt = (job.totpSetupAttempt || 0) + 1;
    job.totpManualOverride = false;
    job.totpSetupResumesAuthorization = resumeAuthorization;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.proxyRiskRestarting = false;
    job.proxySessionAttemptIds.clear();
    job.proxyAttemptParserTail = "";
    job.lastError = null;
    job.parserTail = "";
    recordJobOperation(job, replaceExisting ? "replace_2fa" : "setup_2fa");
    appendJobLog(
      job,
      replaceExisting
        ? `\n[2fa] 开始第 ${job.totpSetupAttempt} 次 2FA 更换；原授权文件保持不变，失败时可能需要重新启用 2FA。\n`
        : `\n[2fa] 开始第 ${job.totpSetupAttempt} 次 2FA 设置，原授权文件保持不变。\n`,
    );
    enqueueJob(job, "totp_setup", replaceExisting ? "正在重新验证账号并更换 2FA" : "正在重新验证账号并准备设置 2FA");
  }

  async function hasIncompleteRemoteTotpRotation(resultPath, metadataFlag = false) {
    if (metadataFlag) return fileExists(resultPath);
    try {
      const result = JSON.parse(await fs.readFile(resultPath, "utf8"));
      return result?.version === 1
        && result?.operation === "replace_totp"
        && result?.activation_succeeded !== true
        && (result?.remote_disabled === true || ["disabling", "disable_unconfirmed"].includes(result?.stage));
    } catch {
      return false;
    }
  }

  async function startPasswordAdd(job, options = {}) {
    const replacing = options.replaceExisting === true;
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl);
    if (replacing ? !canReplacePassword(job) : !canAddPassword(job)) {
      throw httpError(409, "只能为已完成授权，或已保存邮箱登录检查点且尚未保存密码的账号添加密码");
    }
    await reloadMissingJobCredentials(job);
    const resumeAuthorization = !job.resultSaved && !job.webSessionAvailable;
    if (job.hasTotpCredential && !job.totpSecret || job.hasPasswordCredential && !job.password) {
      throw httpError(409, "现有登录凭据尚未读取完整，请重新读取凭据，或明确清空本地记录后再轮换密码");
    }
    if (resumeAuthorization && !(await fileExists(job.checkpointPath))) {
      job.loginCheckpointAvailable = false;
      throw httpError(409, "邮箱登录检查点已丢失，请先重新登录");
    }
    if (Object.hasOwn(options, "proxyUrl")) {
      job.proxyUrl = effectiveAccountProxyUrl(job.proxyUrl, consoleSettings.current.globalProxyUrl, String(options.proxyUrl || "").trim() ? normalizeProxyUrl(options.proxyUrl) : null);
      await saveStoredLoginCredentials(job.email, job);
    }
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    job.currentPhone = null;
    job.phoneError = null;
    await archivePasswordResult(job, "before_retry");
    await removePrivateFile(job.passwordAddResultPath);
    job.pendingNewPassword = generateStrongPassword();
    await recordCredentialHistory(path.dirname(job.outputPath), { type: "password", stage: "started", email: job.email,
      before: { password: job.password || "" }, after: { password: job.pendingNewPassword }, operation: replacing ? "replace_password" : "add_password" });
    job.passwordReplaceExisting = replacing;
    job.passwordManualOverride = false;
    job.passwordAddResumesAuthorization = resumeAuthorization;
    job.passwordAddError = null;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.proxyRiskRestarting = false;
    job.proxySessionAttemptIds.clear();
    job.proxyAttemptParserTail = "";
    job.lastError = null;
    job.parserTail = "";
    recordJobOperation(job, replacing ? "replace_password" : "add_password");
    appendJobLog(job, replacing ? "\n[password-replace] 开始轮换密码，原值和候选新值已保存到私有凭据历史。\n"
      : "\n[password-add] 开始为无密码账号添加密码，候选值已保存到私有凭据历史。\n");
    enqueueJob(job, "password_add", replacing ? "正在验证身份并轮换密码" : "正在重新验证账号并准备添加密码");
  }

  function generateStrongPassword() { return generateAccountPassword(); }

  async function finishPasswordAdd(job, code, signal) {
    const replacing = job.passwordReplaceExisting === true;
    const followUpFailure = code !== 0 ? (job.passwordAddError || job.lastError || "密码已变更，但后续会话验证未完成") : null;
    let result = null;
    try {
      result = JSON.parse(await fs.readFile(job.passwordAddResultPath, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") job.passwordAddError = `添加密码结果无法读取：${error.message}`;
    }

    if (
      result?.version === 1
      && job.emailAliases.includes(String(result.email || "").toLowerCase())
      && typeof result.password === "string"
      && result.password === job.pendingNewPassword
      && result.activation_succeeded !== false
      && (!(replacing || result.operation) || result.activation_succeeded === true)
    ) {
      await recordCredentialHistory(path.dirname(job.outputPath), { type: "password", stage: "confirmed_before_save", email: job.email,
        before: { password: job.password || "" }, after: result });
      job.password = result.password;
      job.hasPasswordCredential = true;
      job.loginMode = "password";
      job.passwordAddedAt = result.added_at || new Date().toISOString();
      job.securityState = mergeSecurityState(job.securityState, { passwordEnabled: true });
      const persisted = await saveStoredLoginCredentials(job.email, job);
      job.passwordAddError = persisted
        ? followUpFailure
        : "当前系统不支持持久凭据存储，新密码仅在本次服务运行期间可用";
      job.prompt = persisted && followUpFailure ? "新密码已确认并保存，但后续会话验证未完成；原 Web 文件保持不变" : persisted
        ? job.passwordAddResumesAuthorization
          ? "密码添加成功，可以继续未完成的 Codex 授权"
          : replacing ? "密码轮换成功，新密码已保存，原授权文件保持不变" : "密码添加成功，账号原始信息已经更新"
        : "密码添加成功，但新密码未能持久保存";
      appendJobLog(job, persisted
        ? "[password-add] 密码添加成功，新密码已安全保存，未写入协议日志。\n"
        : "[password-add] 密码添加成功，但当前系统不支持持久保存新密码。\n");
      if (persisted) await removePrivateFile(job.passwordAddResultPath);
    } else {
      job.prompt = job.passwordAddResumesAuthorization
        ? "本次添加密码未完成，原登录检查点仍可继续"
        : "原授权文件仍可使用，本次添加密码未完成";
      job.passwordAddError ||= signal
        ? `添加密码进程被 ${signal} 终止`
        : `添加密码进程退出，代码 ${code ?? "未知"}`;
      await archivePasswordResult(job, "failed_preserved");
    }

    job.status = job.passwordAddResumesAuthorization ? "resume_available" : "completed";
    job.lastError = job.passwordAddResumesAuthorization
      ? "ChatGPT 登录状态已保留，点击“继续授权”即可重新开始 Codex 授权"
      : null;
    job.runMode = null;
    job.runId = null;
    job.pendingNewPassword = null;
    job.passwordAddResumesAuthorization = false;
    job.passwordReplaceExisting = false;
    touch(job);
    await saveJobMetadata(job);
    if (job.poolRefreshAction && job.status === "completed" && job.resultSaved) await synchronizePoolRefresh(job);
  }

  function restorePasswordAddFailure(job, message) {
    const resumeAuthorization = Boolean(job.passwordAddResumesAuthorization);
    job.status = resumeAuthorization ? "resume_available" : "completed";
    job.prompt = resumeAuthorization
      ? "本次添加密码未完成，原登录检查点仍可继续"
      : "原授权文件仍可使用，本次添加密码未完成";
    job.passwordAddError = message;
    job.lastError = resumeAuthorization ? "点击“继续授权”可恢复 Codex 授权" : null;
    job.runMode = null;
    job.runId = null;
    job.pendingNewPassword = null;
    job.passwordAddResumesAuthorization = false;
    job.passwordReplaceExisting = false;
    job.child?.kill("SIGTERM");
    job.child = null;
    touch(job);
    // Preserve the private result/history even if the process failed after the
    // remote password mutation, so crash recovery can save a confirmed new key.
    void saveJobMetadata(job).catch(() => {});
    if (job.poolRefreshAction && !resumeAuthorization) void synchronizePoolRefresh(job).catch(() => {});
  }

  async function loadTotpSetupResult(job) {
    const data = JSON.parse(await fs.readFile(job.totpResultPath, "utf8"));
    if (data?.version !== 1) throw new Error("2FA 设置结果文件格式不正确");
    job.totpSetupReplaceExisting = data?.operation === "replace_totp";
    job.totpRotationRemoteDisabled = Boolean(data?.remote_disabled);
    job.totpRotationStage = typeof data?.stage === "string" ? data.stage : null;
    job.totpRotationIncomplete = data?.operation === "replace_totp" && data?.activation_succeeded !== true;
    if (data.already_enabled) {
      job.totpKnownEnabled = true;
      job.totpSetupSecret = null;
      job.totpSetupUri = null;
      return data;
    }
    if (!data.secret) return data; // Disable/enroll failures do not contain a new key.
    const secret = normalizeTotpSecret(data.secret);
    const uri = String(data.otpauth_uri || "");
    if (!uri.startsWith("otpauth://totp/")) throw new Error("2FA 设置地址格式不正确");
    job.totpSetupSecret = secret;
    job.totpSetupUri = uri;
    if (data.activation_mode === "automatic") {
      if (job.status !== "totp_setup_otp") setStage(job, "working", "2FA 密钥已生成，正在自动激活");
    } else {
      setStage(job, "totp_setup_otp", "密钥已生成，请添加到验证器后输入当前 6 位验证码");
    }
    return data;
  }

  async function finishTotpSetup(job, code, signal) {
    const resumeAuthorization = Boolean(job.totpSetupResumesAuthorization);
    let result = null;
    try {
      result = await loadTotpSetupResult(job);
    } catch (error) {
      if (error?.code !== "ENOENT" && !job.totpSetupError) job.totpSetupError = error.message;
    }

    const activationSucceeded = result?.activation_succeeded === true;
    const replacingTotp = Boolean(job.totpSetupReplaceExisting || result?.operation === "replace_totp");
    let removeResult = false;
    if (code === 0 && result?.already_enabled) {
      job.totpKnownEnabled = true;
      job.securityState = mergeSecurityState(job.securityState, { totpEnabled: true });
      job.prompt = "账号已经启用 2FA，但服务端不会返回原始密钥";
      job.totpSetupError = "如需自动登录，请重新导入这个账号原有的 2FA 密钥";
      removeResult = true;
    } else if ((code === 0 || activationSucceeded) && result?.secret) {
      const secret = normalizeTotpSecret(result.secret);
      await recordCredentialHistory(path.dirname(job.outputPath), { type: "2fa", stage: "activated_before_save", email: job.email,
        before: { totpSecret: job.totpSecret || "" }, after: { ...result, totpSecret: secret } });
      job.totpSecret = secret;
      job.hasTotpCredential = true;
      job.totpKnownEnabled = true;
      job.securityState = mergeSecurityState(job.securityState, { totpEnabled: true });
      job.totpRotationRemoteDisabled = false;
      job.totpRotationStage = result?.confirmation_succeeded === false ? "confirmation_failed" : "confirmed";
      job.totpRotationIncomplete = false;
      const persisted = await saveStoredLoginCredentials(job.email, job);
      job.prompt = activationSucceeded && code !== 0
        ? "2FA 已激活并保存，但最终状态确认未完成"
        : resumeAuthorization
          ? "2FA 已设置并安全保存，可以继续未完成的 Codex 授权"
          : "2FA 已设置并安全保存，可以继续下载或重新授权";
      job.totpSetupError = !persisted
        ? "当前系统不支持持久凭据存储，2FA 密钥已保留在私有结果文件中，请不要删除该任务目录"
        : activationSucceeded && code !== 0
        ? "激活接口已返回成功，但后续确认请求失败；密钥已保留"
        : null;
      appendJobLog(job, persisted
        ? (replacingTotp
          ? "[2fa] 2FA 更换成功，新密钥已写入系统凭据存储，未写入协议日志。\n"
          : "[2fa] 2FA 设置成功，密钥已写入系统凭据存储，未写入协议日志。\n")
        : (replacingTotp
          ? "[2fa] 2FA 更换成功，但当前系统不支持持久凭据存储；新密钥已保留在私有结果文件中。\n"
          : "[2fa] 2FA 设置成功，但当前系统不支持持久凭据存储；密钥已保留在私有结果文件中。\n"));
      removeResult = persisted;
    } else {
      const remoteDisabled = Boolean(job.totpRotationRemoteDisabled || result?.remote_disabled);
      job.totpRotationRemoteDisabled = replacingTotp && remoteDisabled;
      job.totpRotationStage = result?.stage || (replacingTotp ? "failed" : null);
      job.totpRotationIncomplete = replacingTotp;
      job.totpKnownEnabled = replacingTotp ? !remoteDisabled : job.totpKnownEnabled;
      if (replacingTotp && result?.remote_disabled === true && !result?.disable_uncertain && result?.stage !== "disable_unconfirmed") {
        job.securityState = mergeSecurityState(job.securityState, { totpEnabled: false });
      } else if (replacingTotp && (result?.disable_uncertain || result?.stage === "disable_unconfirmed")) {
        job.securityState = mergeSecurityState(job.securityState, { totpEnabled: null, totpCheckedAt: new Date().toISOString() });
      }
      job.prompt = replacingTotp && remoteDisabled
        ? "原 2FA 状态可能已关闭，新 2FA 尚未激活；可以重试更换流程"
        : resumeAuthorization
          ? "本次 2FA 设置未完成，原登录检查点仍可继续"
          : "授权文件仍然可用，本次 2FA 设置未完成";
      job.totpSetupError ||= replacingTotp && remoteDisabled
        ? "远端 2FA 状态可能已关闭，结果文件已保留；请重试以完成新密钥激活"
        : signal
          ? `2FA 设置进程被 ${signal} 终止`
          : `2FA 设置进程退出，代码 ${code ?? "未知"}`;
    }

    job.status = resumeAuthorization ? "resume_available" : "completed";
    job.lastError = resumeAuthorization
      ? "ChatGPT 登录状态已保留，点击“继续授权”即可重新开始 Codex 授权"
      : null;
    job.runMode = null;
    job.runId = null;
    job.totpSetupSecret = null;
    job.totpSetupUri = null;
    job.totpSetupReplaceExisting = false;
    job.totpSetupResumesAuthorization = false;
    if (removeResult || (!replacingTotp && (!result?.secret || result?.activation_succeeded === false))) {
      await removePrivateFile(job.totpResultPath);
    }
    touch(job);
    await saveJobMetadata(job);
    if (job.poolRefreshAction && job.status === "completed" && job.resultSaved) await synchronizePoolRefresh(job);
  }

  async function removePrivateFile(filePath) {
    if (!filePath) return;
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  function restoreTotpSetupFailure(job, message) {
    const resumeAuthorization = Boolean(job.totpSetupResumesAuthorization);
    const replacingTotp = Boolean(job.totpSetupReplaceExisting);
    // Keep the remote-disabled flag conservative. The protocol persists the
    // disable state before enrollment, and re-checks mfa_info when a retry
    // resumes from the durable result file.
    if (replacingTotp) job.totpRotationIncomplete = true;
    job.status = resumeAuthorization ? "resume_available" : "completed";
    job.prompt = replacingTotp && job.totpRotationRemoteDisabled
      ? "原 2FA 已关闭，新 2FA 尚未激活；可以重试更换流程"
      : resumeAuthorization
      ? "本次 2FA 设置未完成，原登录检查点仍可继续"
      : "授权文件仍然可用，本次 2FA 设置未完成";
    job.totpSetupError = replacingTotp && job.totpRotationRemoteDisabled
      ? `${message}；远端 2FA 状态可能已关闭，结果文件已保留`
      : message;
    job.totpRotationStage = replacingTotp ? (job.totpRotationStage || "failed") : null;
    job.totpSetupSecret = null;
    job.totpSetupUri = null;
    job.totpSetupReplaceExisting = false;
    job.totpSetupResumesAuthorization = false;
    job.lastError = resumeAuthorization ? "点击“继续授权”可恢复 Codex 授权" : null;
    job.runMode = null;
    job.child?.kill("SIGTERM");
    job.child = null;
    if (!replacingTotp) void removePrivateFile(job.totpResultPath).catch(() => {});
    touch(job);
    void saveJobMetadata(job).catch(() => {});
  }

  async function fallbackFromRefresh(job) {
    if (job.runMode !== "refresh" || job.fallbackInProgress) return;
    job.fallbackInProgress = true;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    job.status = "starting";
    job.prompt = "OAuth 刷新令牌已失效，正在检测 Web 会话并重新授权";
    job.lastError = null;
    job.parserTail = "";
    job.currentPhone = null;
    job.phoneError = null;
    beginAuthorizationAutomationAttempt(job, "refresh_fallback");
    appendJobLog(job, "[authorize] OAuth 刷新令牌已确认失效，转入 Web 会话检测；有效则复用，失效则先登录 Web，再通过授权链接授权。\n");
    job.fallbackInProgress = false;
    if (job.status !== "canceled") {
      enqueueJob(job, "full", "刷新令牌已失效，正在重新登录并授权", { preserveLoginTimeout: true });
    }
    touch(job);
  }

  function consumeOutput(job, rawText) {
    const proxyAttemptScan = `${job.proxyAttemptParserTail || ""}${rawText}`;
    job.proxyAttemptParserTail = proxyAttemptScan.slice(-160);
    let proxyAttemptNotices = "";
    for (const match of proxyAttemptScan.matchAll(/\[proxy-session-attempt\]\s+([a-f0-9-]{36})/gi)) {
      const attemptId = match[1].toLowerCase();
      if (job.proxySessionAttemptIds.has(attemptId)) continue;
      job.proxySessionAttemptIds.add(attemptId);
      job.proxyRiskRetryCount = Math.min(MAX_PROXY_RISK_RETRIES, (job.proxyRiskRetryCount || 0) + 1);
      job.proxyConnectionFailureCount = 0;
      proxyAttemptNotices += `[proxy] 正在检测第 ${job.proxyRiskRetryCount}/${MAX_PROXY_RISK_RETRIES} 个新代理会话。\n`;
      void saveJobMetadata(job).catch(() => {});
    }
    const text = `${proxyAttemptNotices}${sanitizeLog(rawText)}`
      .replace(/^\[proxy-session-attempt\][^\r\n]*(?:\r?\n)?/gim, "");
    markAccountLogSms(job, text);
    appendTimestampedAccountLog(job, text);
    const scan = `${job.parserTail}${text}`;
    job.parserTail = scan.slice(-2_000);
    job.smsOutputOffset = (job.smsOutputOffset || 0) + text.length;
    const smsScanBase = job.smsOutputOffset - scan.length;
    const freshSmsFailure = (kind, match) => {
      const position = smsScanBase + match.index;
      const key = `${job.runId}:${kind}:${position}`;
      if (job.smsSeenFailureEvents?.has(key)) return false;
      if (job.smsFailureRunId !== job.runId) {
        job.smsSeenFailureEvents = new Set(); job.smsFailureRunId = job.runId;
      }
      job.smsSeenFailureEvents ||= new Set();
      job.smsSeenFailureEvents.add(key);
      job.smsLastFailurePosition = position;
      return true;
    };
    if (scan.includes("[ok] Password accepted")) job.securityState = mergeSecurityState(job.securityState, { passwordEnabled: true });
    if (scan.includes("[ok] 2FA verification accepted")) job.securityState = mergeSecurityState(job.securityState, { totpEnabled: true });

    if (scan.includes("[3/5] Password login page reached.")) {
      markAuthorizationRequirement(job, "password");
      if (job.password) markAuthorizationAutomatic(job, "password");
    }
    if (scan.includes("[3/5] Email OTP page reached.")) {
      markAuthorizationRequirement(job, "emailOtp");
    }
    const mailRequestMarkers = [...scan.matchAll(/\[email-otp-requested-at\]\s+(\S+)/g)];
    const latestMailRequestAt = Date.parse(mailRequestMarkers.at(-1)?.[1] || "");
    if (Number.isFinite(latestMailRequestAt)) job.mailOtpRequestedAt = latestMailRequestAt;
    if (job.runMode !== "web_login" && (scan.includes("[checkpoint] Saved verified email login state.")
      || scan.includes("[checkpoint] Updated verified login state after adding the password.")
      || scan.includes("[checkpoint] Updated verified login state after setting 2FA."))) {
      job.loginCheckpointAvailable = true;
    }

    if (scan.includes("[proxy-risk-retry]")) {
      void restartAfterProxyRisk(job, {
        connectionFailure: scan.includes("PROXY_CONNECTION_RETRY"),
      }).catch((error) => {
        finishProxyRiskRetries(job, `自动更换代理会话失败：${error.message}`);
      });
      return;
    }

    if (job.runMode === "refresh" && scan.includes("REFRESH_TOKEN_INVALID")) {
      void fallbackFromRefresh(job);
      return;
    }

    if (job.runMode === "totp_setup" && scan.includes("[2fa-setup-ready]") && !job.totpResultLoading && !job.totpSetupSecret) {
      job.totpResultLoading = true;
      setStage(job, "working", "2FA 密钥已经生成，正在安全读取");
      void loadTotpSetupResult(job)
        .catch((error) => {
          job.totpSetupError = `无法读取 2FA 密钥：${error.message}`;
          job.child?.kill("SIGTERM");
          touch(job);
        })
        .finally(() => {
          job.totpResultLoading = false;
        });
    }

    if (job.runMode === "totp_setup" && scan.includes("[2fa-already-enabled]")) {
      job.totpKnownEnabled = true;
      job.securityState = mergeSecurityState(job.securityState, { totpEnabled: true });
      setStage(job, "working", "账号已经启用 2FA，正在收尾");
    }

    if (job.runMode === "totp_setup" && scan.includes("[ok] 2FA setup activated")) {
      setStage(job, "working", "2FA 已激活，正在安全保存密钥");
    }

    if (scan.includes("[security-check-required]")) {
      if (job.runMode === "totp_setup") {
        job.totpSetupError = "本次登录需要浏览器安全校验，2FA 尚未设置";
        touch(job);
        return;
      }
      if (job.runMode === "password_add") {
        job.passwordAddError = "添加密码需要浏览器安全校验，请稍后重试或更换代理 IP";
        touch(job);
        return;
      }
      requireBrowserSecurityCheck(job);
      return;
    }

    if (scan.includes("[profile-security-check-required]")) {
      if (job.runMode === "totp_setup") {
        job.totpSetupError = "账号资料校验未通过，2FA 尚未设置";
        touch(job);
        return;
      }
      if (job.runMode === "password_add") {
        job.passwordAddError = "账号资料校验未通过，密码尚未添加";
        touch(job);
        return;
      }
      requireProfileSecurityCheck(job);
      return;
    }

    if (scan.includes("ACCOUNT_PROFILE_REQUIRED")) {
      failAccountProfileRequired(job);
      return;
    }

    const sessionErrorLines = [...scan.matchAll(/^\[error\]\s*([^\r\n]+)/gim)];
    const latestSessionError = sessionErrorLines.at(-1)?.[1] || "";
    if (/Your sign-in session is no longer valid|["']code["']\s*:\s*["'](?:invalid_state|invalid_auth_step)["']|Invalid authorization step/i.test(latestSessionError)) {
      if (job.runMode === "totp_setup") {
        job.totpSetupError = "设置 2FA 时登录状态失效，请稍后重试";
        touch(job);
        return;
      }
      if (job.runMode === "password_add") {
        job.passwordAddError = "添加密码时登录状态失效，请稍后重试";
        touch(job);
        return;
      }
      requireReauthorization(job, "当前登录状态已经失效，继续更换手机号也无法发送验证码");
      return;
    }

    for (const { type } of authOutputStages(scan, scan.length - text.length)) {
      if (type === "auth_expired") {
        job.inCodexSignIn = false;
        job.awaitingMfa = false;
        stopSmsPolling(job);
        releaseSmsNumber(job, "idle");
        job.currentPhone = null;
        job.phoneError = null;
        setStage(job, "starting", "新登录状态被服务端拒绝，正在自动重新获取邮箱验证码");
      }
      if (type === "codex_auth_login") {
        job.inCodexSignIn = job.runMode === "full";
        setStage(job, "working", "Codex 要求独立身份验证，正在继续授权；原 Web 会话已保留");
      }
      if (type === "email_otp") {
        if (job.inCodexSignIn && !job.codexEmailGate?.required) setCodexEmailGate(job, true);
        job.awaitingMfa = false;
        markAuthorizationRequirement(job, "emailOtp");
        const rejected = scan.includes("[email-otp-rejected]");
        setStage(
          job,
          "email_otp",
          rejected
            ? "邮箱验证码错误，请重新输入或重新发送"
            : job.mailApiUrl
              ? "正在等待收码接口返回新验证码，也可以手动输入"
              : "需要邮箱验证码；未配置自动收码接口，请手动输入",
        );
        if (job.mailApiUrl) void beginMailPolling(job);
      }
      if (type === "password") {
        job.awaitingMfa = false;
        markAuthorizationRequirement(job, "password");
        stopMailPolling(job);
        setStage(job, "password", "请输入账号密码");
      }
      if (type === "totp_setup_otp") {
        setStage(job, "totp_setup_otp", "请将密钥添加到验证器后输入当前 6 位验证码");
      }
      if (type === "mfa_preparing") {
        job.awaitingMfa = true;
        stopMailPolling(job);
        markAuthorizationRequirement(job, "mfa");
        setStage(job, "working", job.totpSecret ? "正在自动完成 2FA 验证" : "正在准备 2FA 验证");
      } else if (type === "mfa_otp") {
        job.awaitingMfa = true;
        stopMailPolling(job);
        markAuthorizationRequirement(job, "mfa");
        setStage(job, "mfa_otp", "请输入 6 位 2FA 验证码");
      }
      if (type === "mfa_accepted") {
        job.awaitingMfa = false;
        setStage(job, "working", "2FA 验证通过，正在继续后续验证");
      }
      if (type === "password_accepted") setStage(job, "working", "密码验证通过，正在继续后续验证");
    }
    if (scan.includes("[mfa] Generated a 6-digit code from the configured 2FA key.")) {
      markAuthorizationAutomatic(job, "mfa");
    }
    if (job.phonePhaseRunId !== job.runId && (scan.includes("[4/5] Phone binding is required")
      || scan.includes("Phone number, E.164 format") || scan.includes("Phone OTP (r=resend, p=change phone, q=quit):"))) {
      job.phonePhaseRunId = job.runId;
      job.awaitingMfa = false;
      job.phoneVerificationPending = true;
      job.phoneVerifiedAt = null;
      pauseAutomaticLogin(job, "phone_unverified");
      if (loginTimeouts.enterSms(job)) appendJobLog(job, `[login-timeout] 已切换到接码时限 ${consoleSettings.current.smsTimeoutMinutes} 分钟，后续换号、验证码验证和授权收尾不重置或切回登录时限。\n`);
    }
    const phoneNumberPromptIndex = scan.lastIndexOf("Phone number, E.164 format");
    const phoneOtpPromptIndex = scan.lastIndexOf("Phone OTP (r=resend, p=change phone, q=quit):");
    if (phoneNumberPromptIndex > phoneOtpPromptIndex) {
      job.smsResumeNeedsNewNumber = false;
      stopMailPolling(job);
      const automatic = smsProviderSettingsState.settings.autoAcquire === true;
      setStage(job, "phone", job.phoneError
        ? automatic && job.smsAutoStopped ? `短信发送失败：${job.phoneError}；自动取号已暂停，请稍后或手动处理`
          : automatic ? "手机号被拒绝，正在按配置更换手机号" : "短信发送失败，请检查错误后更换手机号或手动重试"
        : automatic ? "Codex 需要手机号验证，正在通过接码平台自动取号" : "Codex 需要手机号验证，请输入手机号或使用接码平台取号");
      if (smsScanBase + phoneNumberPromptIndex > (job.smsLastFailurePosition ?? -1)) job.smsAutoRetryReady = true;
      maybeAcquireAutomaticSms(job);
    } else if (phoneOtpPromptIndex > phoneNumberPromptIndex) {
      // Keep the refusal reason visible while the flow is still switching numbers;
      // a late prompt re-render must not erase why the previous number was dropped.
      if (!["error", "refused"].includes(job.smsStatus)) job.phoneError = null;
      setStage(
        job,
        "phone_otp",
        job.currentPhone ? `短信验证码已发送至 ${job.currentPhone}` : "请输入手机短信验证码",
      );
      if (job.smsResumeNeedsNewNumber && !job.smsOrderId) {
        job.smsResumeNeedsNewNumber = false;
        void submitJobInput(job, { action: "change_phone", value: "" }).catch(error => failJob(job, error.message));
      } else if (job.smsOrderId && job.smsNumber === job.currentPhone) void beginSmsPolling(job);
    }

    const sendFailures = [...scan.matchAll(/\[warn\] Could not send SMS to (\+\d+):[^\S\r\n]*([^\r\n]+)\r?\n/g)];
    if (sendFailures.length && freshSmsFailure("send", sendFailures.at(-1))) {
      const latest = sendFailures.at(-1);
      const terminal = isTerminalPhoneRejection(latest[2]);
      job.smsAutoStopped = terminal;
      if (terminal) job.smsAutoBlockedRunId = job.runId;
      job.smsAutoRetryReady = smsScanBase + phoneNumberPromptIndex > job.smsLastFailurePosition;
      job.currentPhone = latest[1];
      job.phoneError = friendlyPhoneError(latest[2]);
      const budget = smsProviderSettingsState.settings.maxAutoNumbers;
      if (!terminal && ACCOUNT_SCOPED_PHONE_REFUSAL.test(String(latest[2] || ""))) {
        appendJobLog(job, `[sms] 上游拒绝属于账号/出口 IP 级（风控或频率），本次授权继续换号，已用 ${job.smsAutoNumberCount || 0}/${budget} 个号码。\n`);
      }
      if (job.smsOrderId && job.smsNumber === job.currentPhone) {
        rememberRejectedSmsPool(job, latest[2]);
        // A refusal we are about to retry is not a platform error: keep it out of
        // the provider feedback line and report it as an upstream refusal instead.
        releaseSmsNumber(job, terminal ? "error" : "refused", terminal
          ? job.phoneError || "该平台手机号无法接收验证码，请重新取号或手动输入其他手机号" : null);
      }
      setStage(job, "phone", job.smsAutoStopped
        ? `短信发送失败：${job.phoneError || "需要人工检查"}；自动取号已暂停`
        : `手机号 ${job.currentPhone} 被拒绝，正在按配置更换手机号`);
      if (job.smsAutoStopped && stopAutomaticSmsAttempt(job,
        /suspicious behavior|phone_suspicious_behavior/i.test(latest[2]) ? "PHONE_RISK_REJECTED" : "PHONE_SEND_STOPPED", job.phoneError)) return;
      maybeAcquireAutomaticSms(job);
    }

    const validationFailures = [...scan.matchAll(/\[warn\] Phone OTP validation failed:[^\S\r\n]*([^\r\n]+)\r?\n/g)];
    if (validationFailures.length && freshSmsFailure("otp", validationFailures.at(-1))) {
      const validationMessage = validationFailures.at(-1)[1];
      job.phoneError = friendlyPhoneOtpError(validationMessage);
      stopSmsPolling(job);
      if (job.smsStatus === "submitted") {
        job.smsStatus = "error";
        job.smsError = "平台返回的验证码未通过验证，请重新发送或更换手机号";
      }
      setStage(
        job,
        "phone_otp",
        job.currentPhone ? `请重新输入发送至 ${job.currentPhone} 的验证码` : "请重新输入手机验证码",
      );
      if (shouldReplaceRejectedOtp(validationMessage)) {
        rememberRejectedSmsPool(job, validationMessage);
        job.smsAutoStopped = false;
        job.smsAutoRetryReady = false;
        appendJobLog(job, ACCOUNT_SCOPED_PHONE_REFUSAL.test(String(validationMessage || ""))
          ? "[sms] 上游把验证码校验判为账号/出口 IP 级风控，本轮继续换号，不结束授权。\n"
          : "[sms] 当前手机号已被服务端拒绝，停止提交旧验证码并自动返回换号步骤。\n");
        void submitJobInput(job, { action: "change_phone", value: "" }, {
          preservePhoneError: true,
        }).catch((error) => {
          failJob(job, `无法自动返回换号步骤：${error.message}`);
        });
        touch(job);
        return;
      }
      // A wrong or expired code keeps the manual retry opportunity; only a dead
      // account/session ends the attempt here.
      if (isTerminalPhoneRejection(validationMessage) && stopAutomaticSmsAttempt(job, "PHONE_SEND_STOPPED", job.phoneError)) return;
    }
    if (scan.includes("[ok] Phone OTP validated")) {
      const acceptedPosition = `${job.runId}:${smsScanBase + scan.lastIndexOf("[ok] Phone OTP validated")}`;
      if (job.phoneCredentialSuccessPosition !== acceptedPosition) {
        job.phoneCredentialSuccessPosition = acceptedPosition;
        const accepted = { phone: job.currentPhone, email: job.email, runId: job.runId, order: job.smsOrderDetails };
        job.phoneCredentialWrite = (job.phoneCredentialWrite || Promise.resolve()).catch(() => {}).then(() => recordAcceptedPhone(path.dirname(job.outputPath), accepted));
        void job.phoneCredentialWrite.catch(error => appendJobLog(job, `[credential-history] 成功接码记录保存失败：${error.message}\n`));
      }
      job.phoneVerificationPending = false;
      job.phoneVerifiedAt ||= new Date().toISOString();
      if (accountLoginPause(job)?.reason === "phone_unverified") clearAutomaticLoginPause(job);
      completeSmsNumber(job);
    }
    if (scan.includes("[5/5] Select workspace") || scan.includes("[6/6] Convert OAuth callback")) {
      setStage(job, "finalizing", "正在完成授权并生成文件");
    }
    if (scan.includes("[4/5] Existing workspace/session selected")) {
      setStage(job, "finalizing", "账号已绑定手机号，正在继续授权");
    }
    if (scan.includes("[ok] Saved sub2api import:")) {
      job.resultSaved = true;
      job.runResultSaved = true;
      setStage(job, "finalizing", "导入文件已生成，正在收尾");
    }
    if (scan.includes("[ok] Saved web session:")) {
      job.webSessionAvailable = true;
      if (job.runMode !== "web_login") void inspectImportedAccountSecurity(job);
      if (job.runMode === "web_login") {
        job.webLoginResultSaved = true;
        setStage(job, "finalizing", "Web 登录成功，正在保存会话");
      }
    }
    if (scan.includes("[ok] Account password added and saved securely")) {
      setStage(job, "finalizing", "密码已添加，正在安全保存新密码");
    }
    const errorMatches = [...scan.matchAll(/\[error\]\s*([^\r\n]+)/g)];
    if (errorMatches.length) {
      const errorMessage = extractResponseMessage(errorMatches.at(-1)[1]);
      if (job.runMode === "web_login") {
        job.lastError = errorMessage;
      } else if (job.runMode === "totp_setup") {
        job.totpSetupError = errorMessage;
      } else if (job.runMode === "password_add") {
        job.passwordAddError = errorMessage;
      } else {
        failJob(job, errorMessage);
      }
    }
    touch(job);
  }

  async function restartAfterProxyRisk(job, options = {}) {
    if (job.proxyRiskRestarting || isTerminalStatus(job.status)) return;
    job.proxyRiskRestarting = true;
    const mode = job.runMode || job.queuedMode || "full";
    const sourceRunId = job.runId;
    const runProxyUrl = consoleSettings.current.accountProxyMode === "plan" && !job.runProxyFixed ? job.runLoginProxyUrl : job.proxyUrl;
    try {
      if (consoleSettings.current.accountProxyMode === "sub2api" || job.runProxyFixed) {
        finishProxyRiskRetries(job, "账号固定代理连接失败或触发安全校验；已保留 IP 绑定，请重试或手动切换 IP");
        return;
      }
      if (!runProxyUrl || job.proxyFallbackActive) {
        if (job.directTlsFallbackAttempted) {
          finishProxyRiskRetries(job, "Cloudflare 安全校验未能完成，直连 TLS 指纹筛选已经使用过，请稍后重试");
          return;
        }
        job.directTlsFallbackAttempted = true;
        const fallbackProfile = await directTlsProfileProbe.resolve();
        if (job.runId !== sourceRunId || isTerminalStatus(job.status)) return;
        appendJobLog(job, `[tls] Cloudflare 求解未完成，正在启用直连 TLS 指纹筛选兜底（${fallbackProfile}）。\n`);
      } else if (!proxySupportsSessionRotation(runProxyUrl)) {
        finishProxyRiskRetries(
          job,
          "当前代理没有可识别的会话编号，无法自动轮换；请更换代理配置后重试",
        );
        return;
      }
      if ((job.proxyRiskRetryCount || 0) >= MAX_PROXY_RISK_RETRIES) {
        finishProxyRiskRetries(job, `代理会话已自动更换 ${MAX_PROXY_RISK_RETRIES} 次，仍然触发安全校验`);
        return;
      }
      if (options.connectionFailure) {
        job.proxyConnectionFailureCount = (job.proxyConnectionFailureCount || 0) + 1;
        if (job.proxyConnectionFailureCount >= MAX_PROXY_CONNECTION_FAILURES) {
          finishProxyRiskRetries(
            job,
            `代理连接连续失败 ${MAX_PROXY_CONNECTION_FAILURES} 次，已停止自动重试`,
          );
          return;
        }
      }

      stopMailPolling(job);
      stopSmsPolling(job);
      releaseSmsNumber(job, "idle");
      job.queueRunId = null;
      job.runId = crypto.randomUUID();
      const restartRunId = job.runId;
      job.child?.kill("SIGTERM");
      job.child = null;
      if (mode === "full") await removePrivateFile(job.checkpointPath);
      job.parserTail = "";
      job.lastError = null;
      job.currentPhone = null;
      job.phoneError = null;
      job.securityCheckRequired = false;
      job.restartRequired = false;
      appendJobLog(
        job,
        options.connectionFailure
          ? `[proxy] 代理连接失败，HTTP 检测次数仍为 ${job.proxyRiskRetryCount}/${MAX_PROXY_RISK_RETRIES}；连接失败 ${job.proxyConnectionFailureCount}/${MAX_PROXY_CONNECTION_FAILURES}。\n`
          : `[proxy] 登录阶段触发安全校验，已使用 ${job.proxyRiskRetryCount}/${MAX_PROXY_RISK_RETRIES} 个代理会话，正在继续更换。\n`,
      );
      if (options.connectionFailure) {
        const retryDelay = Math.min(
          PROXY_CONNECTION_RETRY_MAX_MS,
          PROXY_CONNECTION_RETRY_BASE_MS * (2 ** Math.min(job.proxyConnectionFailureCount - 1, 4)),
        );
        job.status = "starting";
        job.prompt = `代理连接失败，${Math.ceil(retryDelay / 1_000)} 秒后更换会话`;
        touch(job);
        await saveJobMetadata(job);
        await delay(retryDelay);
        if (job.runId !== restartRunId || isTerminalStatus(job.status)) return;
      }
      job.proxyRiskRestarting = false;
      enqueueJob(
        job,
        mode,
        options.connectionFailure
          ? `代理连接失败，正在更换会话；HTTP 检测次数仍为 ${job.proxyRiskRetryCount}/${MAX_PROXY_RISK_RETRIES}`
          : `代理触发安全校验，已使用 ${job.proxyRiskRetryCount}/${MAX_PROXY_RISK_RETRIES} 个代理会话`,
        { preserveLoginTimeout: true },
      );
    } finally {
      job.proxyRiskRestarting = false;
    }
  }

  function finishProxyRiskRetries(job, message) {
    job.proxyRiskRestarting = false;
    const runProxyUrl = consoleSettings.current.accountProxyMode === "plan" && !job.runProxyFixed ? job.runLoginProxyUrl : job.proxyUrl;
    if (consoleSettings.current.accountProxyMode !== "sub2api" && !job.runProxyFixed && consoleSettings.current.allowDirectFallback && runProxyUrl && !job.proxyFallbackAttempted) {
      void fallbackToDirectIp(job, message).catch((error) => {
        finishProxyRiskRetries(job, `本地出口回退失败：${error.message}`);
      });
      return;
    }
    if (job.runMode === "totp_setup" || job.queuedMode === "totp_setup") {
      restoreTotpSetupFailure(job, message);
      return;
    }
    if (job.runMode === "password_add" || job.queuedMode === "password_add") {
      restorePasswordAddFailure(job, message);
      scheduleQueuedJobs();
      return;
    }
    if (job.resultSaved) {
      job.status = "completed";
      job.prompt = "原授权文件仍然可用，自动更换代理未能完成本次操作";
      job.lastError = message;
      job.runMode = null;
      job.child?.kill("SIGTERM");
      job.child = null;
      touch(job);
      void saveJobMetadata(job).catch(() => {});
      scheduleQueuedJobs();
      return;
    }
    failJob(job, message);
    job.child?.kill("SIGTERM");
    job.child = null;
    scheduleQueuedJobs();
  }

  async function fallbackToDirectIp(job, reason) {
    job.proxyFallbackAttempted = true;
    job.proxyFallbackActive = true;
    const mode = job.runMode || job.queuedMode || "full";
    stopMailPolling(job);
    stopSmsPolling(job);
    releaseSmsNumber(job, "idle");
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    const runId = job.runId;
    job.child?.kill("SIGTERM");
    job.child = null;
    if (mode === "full") await removePrivateFile(job.checkpointPath);
    if (job.runId !== runId || isTerminalStatus(job.status)) return;
    job.proxyRiskRetryCount = 0;
    job.proxyConnectionFailureCount = 0;
    job.directTlsFallbackAttempted = false;
    job.parserTail = "";
    job.lastError = null;
    job.currentPhone = null;
    job.phoneError = null;
    job.securityCheckRequired = false;
    job.restartRequired = false;
    appendJobLog(job, `[proxy] ${reason}；按配置回退本地出口 IP，本次任务仅回退一次。\n`);
    enqueueJob(job, mode, "代理不可用，正在回退本地出口 IP", { preserveLoginTimeout: true });
  }

  function requireReauthorization(job, message) {
    if (isTerminalStatus(job.status)) return;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.status = "reauth_required";
    job.prompt = "登录状态已失效，需要重新授权";
    job.lastError = message;
    job.phoneError = null;
    job.restartRequired = true;
    job.child?.kill("SIGTERM");
    touch(job);
  }

  function requireBrowserSecurityCheck(job) {
    if (isTerminalStatus(job.status)) return;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.status = "failed";
    job.prompt = "手机号绑定需要浏览器安全校验";
    job.lastError = "邮箱登录已经成功，但服务端拒绝了本次纯协议短信请求；可以手动重试，若仍被拒绝则需要稍后再试";
    job.phoneError = null;
    job.securityCheckRequired = true;
    job.child?.kill("SIGTERM");
    touch(job);
  }

  function requireProfileSecurityCheck(job) {
    if (isTerminalStatus(job.status)) return;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.status = "failed";
    job.prompt = "账号资料创建需要安全校验";
    job.lastError = "邮箱验证码已经通过，但账号资料创建仍被 Sentinel 安全校验拒绝；可以点击重新授权再次生成动态校验令牌";
    job.phoneError = null;
    job.securityCheckRequired = true;
    job.child?.kill("SIGTERM");
    touch(job);
    void saveJobMetadata(job).catch(() => {});
  }

  function failAccountProfileRequired(job) {
    if (isTerminalStatus(job.status)) return;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.status = "failed";
    job.prompt = "账号注册资料未完成";
    job.lastError = "邮箱验证已经成功，但该邮箱还没有完成账号资料填写。请先在官方页面完成姓名和出生日期后再重新授权。";
    job.phoneError = null;
    job.child?.kill("SIGTERM");
    touch(job);
    void saveJobMetadata(job).catch(() => {});
  }

  function markResumeAvailable(job, reason = "登录流程中断") {
    stopMailPolling(job);
    stopSmsPolling(job);
    job.status = "resume_available";
    job.prompt = "邮箱登录检查点仍然有效，可以继续手机号绑定";
    job.lastError = `${reason}，继续时会优先恢复已保存状态；状态失效才重新获取邮箱验证码`;
    job.child = null;
    job.currentPhone = null;
    job.loginCheckpointAvailable = true;
    touch(job);
  }

  function extractResponseMessage(value) {
    const text = String(value || "").trim();
    const jsonAt = text.indexOf("{");
    if (jsonAt >= 0) {
      try {
        const payload = JSON.parse(text.slice(jsonAt));
        const message = payload?.error?.message || payload?.message;
        if (typeof message === "string" && message.trim()) return message.trim();
      } catch {}
    }
    const match = text.match(/"message"\s*:\s*"((?:\\.|[^"\\])*)"/i);
    if (match) {
      try {
        return JSON.parse(`"${match[1]}"`).trim();
      } catch {
        return match[1].replace(/\\"/g, '"').replace(/\\n/g, "\n").trim();
      }
    }
    return text;
  }

  function queueSmsCostSync(email) {
    const previous = smsCostWrites.get(email) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => withEmailJobLock(email, () => syncSmsCost(email)))
      .catch(error => { const job = findJobByEmail(email); if (job) appendJobLog(job, `[sms-cost] 成本同步待重试：${error.message}\n`); })
      .finally(() => { if (smsCostWrites.get(email) === work) smsCostWrites.delete(email); });
    smsCostWrites.set(email, work);
  }
  async function syncSmsCost(email) {
    const fixed = Math.round(smsExpenses.total(email) * 100);
    for (const job of jobs.forAccount(email)) {
      const base = restoredAccountCost(job.accountBaseCostCny ?? job.accountCostCny);
      const total = (Math.round(base * 100) + fixed) / 100;
      const remark = smsExpenses.remark(email, job.remark || "");
      const changed = total !== job.accountCostCny || remark !== job.remark;
      job.accountBaseCostCny = base;
      if (!changed) continue;
      job.accountCostCny = total; job.accountCostUpdatedAt = new Date().toISOString();
      if (remark !== job.remark) { job.remark = remark; job.remarkRevision = crypto.randomUUID(); job.remarkSyncPending = true; job.remarkTagsOnly = false; }
      touch(job); await saveJobMetadata(job);
    }
  }

  async function runWorkspaceInvitation(task, persist) {
    const job = jobs.get(task.jobId);
    if (!job || job.deleted) throw Error("母号记录已删除");
    await withEmailJobLock(job.email, async () => {
      assertAccountWebActionsAllowed(job);
      if (isActive(job.status)) throw httpError(409, "母号正在执行其他操作，请重试后台邀请任务");
      await refreshJobProxyBinding(job);
      const snapshot = await readWorkspaceMembers(job, task.workspaceId);
      task.ownerEmail = snapshot.members.find(m => isWorkspaceOwner({ ...m, structure: "workspace" }))?.email || (isWorkspaceOwner(snapshot.workspace) ? job.loginEmail : null);
      task.workspaceName = snapshot.workspace.name;
      const existing = new Map([...snapshot.members, ...snapshot.invites].map(m => [m.email.toLowerCase(), m]));
      if (task.mode === "pool" && !isWorkspaceOwner(snapshot.workspace)) throw httpError(403, "请使用母号从子号池拉取");
      if (task.mode === "pool" && !task.entries.length) {
        if (snapshot.seatsError || snapshot.seats.available === null) throw Error("席位信息未就绪，请刷新后重试");
        task.entries = await childAccountPool.reserve(task, snapshot.seats.available,
          [...existing.keys(), ...listUniqueJobs().flatMap(j => accountLoginEmails.emails(j.email))]);
        task.total = task.entries.length;
        task.requested = snapshot.seats.available;
        task.shortfall = Math.max(0, task.requested - task.total);
        await persist();
      }
      const needed = task.entries.filter(e => !existing.has(e.email.toLowerCase()) && !task.results.some(r => r.email === e.email && r.invited)).length;
      if (needed && snapshot.seats.available === null) throw Error("席位信息未就绪，请刷新后重试");
      if (needed > snapshot.seats.available) throw Error(`当前可用席位 ${snapshot.seats.available}，本次需要 ${needed} 个席位`);
      for (const entry of task.entries) {
        if (workspaceInvitations.stopped) return;
        if (task.results.some(r => r.email === entry.email && r.invited)) continue;
        let outcome;
        try {
          const current = existing.get(entry.email.toLowerCase());
          if (!current) await inviteWorkspaceMember(job, task.workspaceId, entry.email);
          outcome = { email: entry.email, invited: true, status: current ? current.pending ? "already_invited" : "already_member" : "invited" };
        } catch (error) { outcome = { email: entry.email, invited: false, error: sessionApiError(error, job).message }; }
        task.results = [...task.results.filter(r => r.email !== entry.email), outcome]; await persist();
      }
    });
    if (["quick", "pool"].includes(task.mode)) for (const entry of task.entries) {
      if (workspaceInvitations.stopped) return;
      const result = task.results.find(r => r.email === entry.email);
      if (!result?.invited || result.imported) continue;
      try {
        const child = await withEmailJobLock(entry.email, async () => {
          const existing = findJobByEmail(entry.email);
          if (task.mode === "pool" && existing && (existing.teamParentJobId !== job.id || existing.teamWorkspaceId !== task.workspaceId)) {
            throw httpError(409, "该子号已存在于其他账号任务，请核对归属后继续");
          }
          if (existing) return existing;
          const assigned = consoleSettings.current.accountProxyMode === "sub2api" ? (await assignSub2ApiProxies([entry])).get(entry.email.toLowerCase()) : null;
          return startJob(entry.email, { ...entry, assignedProxyId: assigned?.id, teamParentJobId: job.id, teamWorkspaceId: task.workspaceId,
            teamOwnerEmail: task.ownerEmail, autoTaskEligible: true, teamPoolUploadStatus: "pending" }, effectiveAccountProxyUrl(assigned?.url, consoleSettings.current.globalProxyUrl));
        });
        result.imported = true; result.jobId = child.id;
      } catch (error) { result.imported = false; result.error = `邀请已发送，账号导入失败：${error.message}`; }
      await persist();
    }
  }

  function currentSmsPoolPolicy(job) {
    const attemptKey = `${job.lastOperationAt || job.createdAt}:${job.attempt}`;
    if (job.smsPoolPolicy?.attemptKey !== attemptKey) job.smsPoolPolicy = createSmsPoolPolicy(attemptKey);
    return job.smsPoolPolicy;
  }

  function rememberRejectedSmsPool(job, message) {
    if (job.smsProviderId !== "smsbower" || !job.smsOrderId || job.smsOrderRoute?.requestId !== job.smsOrderId || job.smsNumber !== job.currentPhone || !blamesSmsPool(message)) return;
    const limit = smsProviderSettingsState.settings.maxFailuresPerPool ?? DEFAULT_SMS_POOL_FAILURE_LIMIT;
    const result = recordSmsPoolFailure(currentSmsPoolPolicy(job), job.smsOrderRoute, message, limit);
    if (!result) return;
    const route = job.smsOrderRoute;
    const scope = smsPoolHealthScope(job.smsClient?.apiKey, route.service);
    const durable = smsPoolHealth.record(scope, route, message, limit);
    appendJobLog(job, `[sms-pool] ${route.countryName}（ID ${route.country}）/供应商 ${route.providerId}：本次授权明确拒绝 ${result.count}/${limit} 次；${result.immediate ? "上游禁止 VoIP，立即排除该号池" : result.excluded ? "达到阈值，排除该号池并尝试下一候选" : "未达排除阈值，该池后置，下一次优先其他合格号池"}${durable?.excluded ? "；已写入跨任务冷却" : ""}。\n`);
  }

  function acquireCustomSmsEntry(entries) {
    const poolKey = crypto.createHash("sha256")
      .update(JSON.stringify(entries))
      .digest("base64url");
    const nextIndex = customSmsPoolPositions.get(poolKey) || 0;
    if (nextIndex >= entries.length) return null;
    customSmsPoolPositions.set(poolKey, nextIndex + 1);
    return entries[nextIndex];
  }

  async function acquireSmsNumber(job, providerId, config) {
    requireStage(job, "phone");
    if (job.smsStatus === "requesting") throw httpError(409, "正在获取手机号，请不要重复提交");
    const runId = job.runId, child = job.child;

    let smsClient;
    try {
      smsClient = createSmsProvider(providerId, config, {
        lubanApiBase: process.env.LUBAN_SMS_API_BASE,
        smsBowerApiBase: process.env.SMSBOWER_API_BASE, smsBowerCatalogBase: process.env.SMSBOWER_CATALOG_BASE,
        acquireCustomSmsEntry,
      });
    } catch (error) {
      throw httpError(400, safeSmsProviderError(error, config?.apiKey));
    }

    releaseSmsNumber(job, "idle");
    job.smsClient = smsClient;
    job.smsProviderId = smsClient.id;
    job.smsProviderName = smsClient.name;
    job.smsServiceLabel = smsClient.serviceLabel;
    job.smsStatus = "requesting";
    job.smsError = null;
    touch(job);

    let order, cancellationQueued = false;
    try {
      const policy = smsClient.id === "smsbower" ? currentSmsPoolPolicy(job) : null;
      const healthScope = smsPoolHealthScope(smsClient.apiKey, config.service || "dr");
      const failureLimit = smsProviderSettingsState.settings.maxFailuresPerPool ?? DEFAULT_SMS_POOL_FAILURE_LIMIT;
      const excludedPools = policy ? [...new Set([...excludedSmsPools(policy, failureLimit), ...smsPoolHealth.excluded(healthScope)])] : [];
      if (policy) await smsPoolHealth.write;
      const remaining = loginTimeouts.remaining(job);
      if (remaining !== null && remaining <= SMS_FINALIZATION_RESERVE_MS) {
        throw httpError(409, "接码剩余时间不足以完成验证与授权收尾，已停止购买新号码");
      }
      await saveJobMetadata(job);
      if (job.status !== "phone" || !job.child || job.runId !== runId || job.child !== child) throw httpError(409, "任务已离开手机号步骤，未发起取号");
      order = await smsClient.getNumber({ excludedPools, deferredPools: policy?.deferredPools || [], poolQuality: policy ? smsPoolHealth.quality(healthScope) : {}, allowCountryFallback: smsProviderSettingsState.settings.allowCountryFallback,
        onSelection: event => {
          appendJobLog(job, smsSelectionLog(event, job.smsLastSelection));
          if (event.type === "candidate") job.smsLastSelection = { country: event.country, rank: event.rank, providerId: event.providerId };
        } });
      smsExpenses.track(job, smsClient.id, order, smsProviderSettingsState.settings.usdCnyRate);
      const duplicate = [...jobs.values()].find(other => other !== job && other.smsProviderId === smsClient.id && other.smsNumber === order.number && other.smsOrderId);
      const late = job.status !== "phone" || !job.child || job.runId !== runId || job.child !== child || duplicate;
      appendJobLog(job, smsOrderLog(smsClient.name, order, { maxPrice: config?.maxPrice, late }));
      if (late) {
        cancellationQueued = true;
        if (!duplicate || duplicate.smsOrderId !== order.requestId) void smsCancellations.cancel({ jobId: job.id, providerId: smsClient.id, requestId: order.requestId }, smsClient).catch(() => {});
        throw httpError(409, "任务已经不在手机号输入步骤，已提交号码取消请求");
      }
      job.smsOrderId = order.requestId;
      job.smsOrderDetails = { ...phoneOrderDetails(order, smsClient.id, smsClient.name), runId };
      // The protocol process commits the accepted phone before advancing OAuth.
      await writePrivateJsonAtomic(path.join(path.dirname(job.outputPath), "sms-order.json"), job.smsOrderDetails);
      job.smsOrderRoute = smsClient.id === "smsbower" ? normalizeSmsPoolRoute({ ...order, service: String(config.service || "dr").trim().toLowerCase() }) : null;
      job.smsNumber = order.number;
      job.smsStatus = "number_acquired";
      job.smsError = null;
      await saveJobMetadata(job);
      appendJobLog(job, `[sms] 已从 ${smsClient.name} 获取手机号并提交，等待短信发送结果。\n`);
      await submitJobInput(job, { action: "phone", value: order.number }, { source: "sms-provider" });
    } catch (error) {
      if (!order && error.smsOrder) {
        order = error.smsOrder;
      }
      if (order?.requestId) smsExpenses.track(job, smsClient.id, order, smsProviderSettingsState.settings.usdCnyRate);
      if (order?.requestId && job.smsOrderId === order.requestId) releaseSmsNumber(job, "error");
      else if (order?.requestId && !cancellationQueued) void smsCancellations.cancel({ jobId: job.id, providerId: smsClient.id, requestId: order.requestId }, smsClient).catch(() => {});
      if (error.smsOrder) appendJobLog(job, smsOrderLog(smsClient.name, order, { maxPrice: config?.maxPrice, invalid: true }));
      if (job.status === "phone" && job.runId === runId && job.child === child) {
        job.smsStatus = "error";
        job.smsError = safeSmsProviderError(error, smsClient.apiKey);
        if (!order) job.smsClient = null;
        touch(job);
      }
      if (error?.status) throw error;
      throw httpError(502, safeSmsProviderError(error, smsClient.apiKey));
    }
  }

  function maybeAcquireAutomaticSms(job) {
    const state = smsProviderSettingsState;
    const attemptKey = `${job.lastOperationAt || job.createdAt}:${job.attempt}`;
    if (!state?.configured || !state.settings.autoAcquire || job.status !== "phone" || !job.child || !job.runId
      || shuttingDown || accountAutomationBlocked(job.email) || job.smsOrderId || job.smsStatus === "requesting"
      || job.smsReleasePending || job.smsAutoBlockedRunId === job.runId) return;
    if (job.smsAutoAttemptKey !== attemptKey) {
      job.smsAutoAttemptKey = attemptKey;
      job.smsAutoNumberCount = 0; job.smsAutoStopped = false; job.smsAutoLimitLogged = false;
    }
    if (job.smsAutoStopped || job.smsAutoRetryReady === false) return;
    const limit = state.settings.maxAutoNumbers;
    if ((job.smsAutoNumberCount || 0) >= limit) {
      const prompt = job.phoneError
        ? `本轮已达自动取号上限 ${limit} 次（换满 ${limit} 个号码仍被拒绝：${job.phoneError}）`
        : `自动取号已达本次授权上限 ${limit} 次，请检查接码反馈后手动处理`;
      if (!job.smsAutoLimitLogged) {
        job.smsAutoLimitLogged = true;
        appendJobLog(job, `[sms] 自动取号已达上限 ${limit} 次，停止购买新号码并结束本次尝试。\n`);
        touch(job);
      }
      // Waiting for the SMS deadline would repeat the same outcome ten minutes
      // later and report it as SMS_TIMEOUT instead of the real cause.
      stopAutomaticSmsAttempt(job, "SMS_NUMBER_BUDGET_EXHAUSTED", job.phoneError || `本轮已用满自动取号上限 ${limit} 次`, { prompt });
      return;
    }
    const runId = job.runId;
    job.smsAutoNumberCount = (job.smsAutoNumberCount || 0) + 1;
    const providerId = state.settings.selectedProviderId, config = structuredClone(state.settings.configs[providerId]);
    // Claim synchronously; cancel/timeout must not wait for a supplier request.
    void (async () => {
      try {
        appendJobLog(job, `[sms] 自动取号 ${job.smsAutoNumberCount}/${limit}；号码级与账号级（风控/频率）拒绝都会继续换号，直到本上限。\n`);
        await acquireSmsNumber(job, providerId, config);
      } catch (error) {
        if (job.runId !== runId || job.status !== "phone") return;
        // Includes ambiguous supplier timeouts: do not buy again blindly.
        job.smsAutoStopped = true;
        job.prompt = "自动取号未完成，请检查接码反馈或手动重试";
        job.smsError = safeSmsProviderError(error, config?.apiKey);
        appendJobLog(job, `[sms] 自动取号停止：${job.smsError}\n`);
        touch(job);
        await saveJobMetadata(job);
      }
    })().catch(() => {});
  }

  async function beginSmsPolling(job) {
    if (
      !job.smsClient
      || !job.smsOrderId
      || job.smsPollToken
      || job.status !== "phone_otp"
      || !["number_acquired", "waiting_sms"].includes(job.smsStatus)
    ) return;
    const pollToken = crypto.randomUUID();
    const requestId = job.smsOrderId;
    const smsClient = job.smsClient;
    const startedAt = Date.now();
    job.smsPollToken = pollToken;
    job.smsStatus = "waiting_sms";
    job.smsError = null;
    touch(job);

    try {
      if (smsClient.markReady) {
        await smsClient.markReady(requestId).catch((error) => {
          appendJobLog(job, `[sms] ${smsClient.name} 更新号码就绪状态失败：${safeSmsProviderError(error)}\n`);
        });
      }
      while (
        job.smsPollToken === pollToken &&
        job.smsOrderId === requestId &&
        job.status === "phone_otp" &&
        job.child &&
        Date.now() - startedAt < SMS_POLL_TIMEOUT_MS &&
        (loginTimeouts.remaining(job) ?? consoleSettings.current.smsTimeoutMinutes * 60_000) > 0
      ) {
        try {
          // A stalled provider read must not extend this number's wait budget.
          let requestTimer;
          const waitMs = Math.max(0, Math.min(SMS_POLL_TIMEOUT_MS - (Date.now() - startedAt), loginTimeouts.remaining(job) ?? Infinity));
          const result = await Promise.race([
            smsClient.getSms(requestId),
            new Promise(resolve => { requestTimer = setTimeout(() => resolve(null), waitMs); }),
          ]).finally(() => clearTimeout(requestTimer));
          if (job.smsPollToken !== pollToken || job.status !== "phone_otp" || !job.child) return;
          if (result === null) break;
          if (result.status === "received") {
            if (smsClient.id === "smsbower" && job.smsOrderRoute?.requestId === requestId) smsPoolHealth.outcome(smsPoolHealthScope(smsClient.apiKey, job.smsOrderRoute.service), job.smsOrderRoute, "received");
            smsExpenses.settle(smsClient.id, requestId, "charged");
            if (job.smsLastSubmittedCode === result.code) {
              job.smsStatus = "error";
              job.smsError = "接码平台仍返回已提交过的验证码，已停止重复提交";
              appendJobLog(job, `[sms] ${smsClient.name} 返回了已提交过的验证码，已停止本次自动轮询。\n`);
              touch(job);
              return;
            }
            job.smsLastSubmittedCode = result.code;
            job.smsStatus = "submitting";
            job.smsError = null;
            appendJobLog(job, `[sms] 已从 ${smsClient.name} 获取短信验证码并自动提交。\n`);
            await submitJobInput(job, { action: "phone_otp", value: result.code }, { source: "sms-provider" });
            return;
          }
          job.smsStatus = "waiting_sms";
          job.smsError = null;
        } catch (error) {
          if (job.smsPollToken !== pollToken) return;
          if (error?.terminal) {
            job.smsStatus = "error";
            job.smsError = `${safeSmsProviderError(error)}，可以手动输入验证码或更换手机号`;
            touch(job);
            return;
          }
          job.smsStatus = "waiting_sms";
          job.smsError = `${safeSmsProviderError(error)}，正在自动重试`;
          touch(job);
        }
        await delay(Math.max(0, Math.min(SMS_POLL_INTERVAL_MS, SMS_POLL_TIMEOUT_MS - (Date.now() - startedAt))));
      }

      if (job.smsPollToken === pollToken && job.status === "phone_otp") {
        if (smsClient.id === "smsbower" && job.smsOrderRoute?.requestId === requestId) {
          smsPoolHealth.outcome(smsPoolHealthScope(smsClient.apiKey, job.smsOrderRoute.service), job.smsOrderRoute, "timeout");
          deferSmsPool(currentSmsPoolPolicy(job), job.smsOrderRoute);
          appendJobLog(job, `[sms-pool] ${job.smsOrderRoute.countryName}（ID ${job.smsOrderRoute.country}）/供应商 ${job.smsOrderRoute.providerId}：无码超时，该池后置；取消完成后优先其他合格号池。\n`);
        }
        job.smsStatus = "error";
        job.smsError = "等待平台短信超时，可以手动输入验证码或更换手机号";
        touch(job);
        if (smsProviderSettingsState.settings.autoAcquire === true && job.child && !job.smsAutoStopped) {
          job.smsAutoRetryReady = false;
          appendJobLog(job, "[sms] 当前号码达到单号等待上限，正在取消订单并自动返回换号步骤。\n");
          void submitJobInput(job, { action: "change_phone", value: "" }, { preservePhoneError: true }).catch(error => {
            failJob(job, `无法在接码单号超时后返回换号步骤：${error.message}`);
          });
        }
      }
    } finally {
      if (job.smsPollToken === pollToken) {
        job.smsPollToken = null;
        touch(job);
      }
    }
  }

  function stopSmsPolling(job) {
    job.smsPollToken = null;
  }

  function releaseSmsNumber(job, nextStatus = "idle", errorMessage = null) {
    const requestId = job.smsOrderId;
    const smsClient = job.smsClient;
    const providerName = job.smsProviderName || smsClient?.name || "接码平台";
    stopSmsPolling(job);
    job.smsOrderId = null;
    job.smsOrderRoute = null;
    job.smsOrderDetails = null;
    job.smsNumber = null;
    job.smsClient = null;
    job.smsLastSubmittedCode = null;
    job.smsStatus = nextStatus;
    job.smsError = errorMessage;
    if (nextStatus === "idle") {
      job.smsProviderId = null;
      job.smsProviderName = null;
      job.smsServiceLabel = null;
    }
    if (requestId && smsClient) {
      const pending = smsCancellations.cancel({ jobId: job.id, providerId: smsClient.id, requestId }, smsClient).catch(() => {
        job.smsAutoStopped = true; job.smsAwaitingCancellation = true;
        appendJobLog(job, `[sms] ${providerName} 号码取消请求未完成，已暂停自动换号并保留记录，后台继续重试取消。\n`);
      }).finally(() => {
        if (job.smsReleasePending === pending) {
          job.smsReleasePending = null;
          maybeAcquireAutomaticSms(job);
        }
      });
      job.smsReleasePending = pending;
    }
    if (job.outputPath) void saveJobMetadata(job).catch(() => {});
  }

  function completeSmsNumber(job) {
    const requestId = job.smsOrderId;
    const smsClient = job.smsClient;
    if (!requestId || !smsClient) return;
    if (smsClient.id === "smsbower" && job.smsOrderRoute?.requestId === requestId) smsPoolHealth.outcome(smsPoolHealthScope(smsClient.apiKey, job.smsOrderRoute.service), job.smsOrderRoute, "verified");
    smsExpenses.settle(smsClient.id, requestId, "charged");
    stopSmsPolling(job);
    job.smsOrderId = null;
    job.smsOrderRoute = null;
    job.smsOrderDetails = null;
    job.smsClient = null;
    job.smsLastSubmittedCode = null;
    job.smsStatus = "completed";
    job.smsError = null;
    appendJobLog(job, `[sms] 手机验证码已通过，正在完成 ${smsClient.name} 订单 ${JSON.stringify(requestId)}。\n`);
    if (smsClient.complete) {
      void smsClient.complete(requestId).catch((error) => {
        appendJobLog(job, `[sms] ${smsClient.name} 完成订单失败：${safeSmsProviderError(error)}\n`);
        touch(job);
      });
    }
    touch(job);
    if (job.outputPath) void saveJobMetadata(job).catch(() => {});
  }

  function newSmsState() {
    return {
      smsProviderId: null,
      smsProviderName: null,
      smsServiceLabel: null,
      smsOrderId: null,
      smsOrderRoute: null,
      smsOrderDetails: null,
      smsPoolPolicy: null,
      smsNumber: null,
      smsClient: null,
      smsStatus: "idle",
      smsError: null,
      smsPollToken: null,
      smsLastSubmittedCode: null,
      smsAutoBlockedRunId: null,
    };
  }

  function restoredSmsState(metadata = {}) {
    const orderId = metadata.sms_order_id || metadata.luban_request_id;
    const number = metadata.sms_number || metadata.luban_number;
    const base = { ...newSmsState(), smsPoolPolicy: restoreSmsPoolPolicy(metadata.sms_pool_policy) };
    if (!orderId || !number) return base;
    return {
      ...base,
      smsOrderRoute: normalizeSmsPoolRoute(metadata.sms_order_route),
      smsOrderDetails: metadata.sms_order_details || null,
      smsProviderId: metadata.sms_provider_id || "luban",
      smsProviderName: metadata.sms_provider_name || (metadata.sms_provider_id === "smsbower" ? "SMSBower" : "LubanSMS"),
      smsServiceLabel: metadata.sms_service_label || metadata.luban_service_id || null,
      smsOrderId: String(orderId),
      smsNumber: String(number),
      smsClient: null,
      smsStatus: "error",
      smsError: "服务重启后已停止自动收短信，可手动输入验证码或换号",
      smsPollToken: null,
      smsLastSubmittedCode: null,
    };
  }

  function safeSmsProviderError(error, apiKey = "") {
    let message = String(error?.message || "接码平台请求失败");
    if (apiKey) message = message.replaceAll(apiKey, "<已隐藏密钥>");
    return message
      .replace(/apikey=[^&\s]+/gi, "apikey=<已隐藏>")
      .replace(/api_key=[^&\s]+/gi, "api_key=<已隐藏>")
      .replace(/https?:\/\/\S+/gi, "<已隐藏接口地址>")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 220);
  }

  async function submitJobInput(job, body, options = {}) {
    if (!job.child || !isActive(job.status)) {
      throw httpError(409, "This login flow is not waiting for input");
    }
    const action = String(body.action || "");
    const rawValue = String(body.value || "");
    const value = rawValue.trim();
    let inputValue = "";

    if (action === "password") {
      requireStage(job, "password");
      if (!rawValue) throw httpError(400, "密码不能为空");
      await saveStoredLoginCredentials(job.email, {
        password: rawValue,
        totpSecret: job.totpSecret,
        proxyUrl: job.proxyUrl,
      });
      job.loginMode = "password";
      job.password = rawValue;
      job.hasPasswordCredential = true;
      markAuthorizationManual(job, "password");
      await saveJobMetadata(job);
      inputValue = rawValue;
      setStage(job, "working", "正在验证账号密码");
    } else if (action === "mfa_otp") {
      requireStage(job, "mfa_otp");
      if (!/^\d{6}$/.test(value)) throw httpError(400, "2FA 验证码必须是 6 位数字");
      inputValue = value;
      markAuthorizationManual(job, "mfa");
      setStage(job, "working", "正在验证 2FA 验证码");
    } else if (action === "totp_setup_otp") {
      requireStage(job, "totp_setup_otp");
      if (!/^\d{6}$/.test(value)) throw httpError(400, "设置 2FA 的验证码必须是 6 位数字");
      inputValue = value;
      setStage(job, "working", "正在激活新的 2FA");
    } else if (action === "email_otp") {
      requireStage(job, "email_otp");
      if (!/^\d{6}$/.test(value)) throw httpError(400, "Email code must be 6 digits");
      stopMailPolling(job);
      job.parserTail = "";
      markAuthorizationManual(job, "emailOtp");
      inputValue = value;
      setStage(job, "working", "正在验证邮箱验证码");
    } else if (action === "resend_email") {
      requireStage(job, "email_otp");
      stopMailPolling(job);
      job.parserTail = "";
      inputValue = "r";
      setStage(job, "working", "正在重新发送邮箱验证码");
    } else if (action === "phone") {
      requireStage(job, "phone");
      if (!/^\+[1-9]\d{6,14}$/.test(value)) throw httpError(400, "Phone number must use E.164 format, for example +60123456789");
      if (options.source !== "sms-provider") releaseSmsNumber(job, "idle");
      if (options.source !== "sms-provider") appendJobLog(job, smsOrderLog("手动号码", { number: value }));
      job.currentPhone = value;
      job.phoneError = null;
      inputValue = value;
      setStage(job, "working", `正在向 ${value} 发送手机验证码`);
    } else if (action === "phone_otp") {
      requireStage(job, "phone_otp");
      if (!/^\d{4,8}$/.test(value)) throw httpError(400, "Phone code must be 4 to 8 digits");
      stopSmsPolling(job);
      if (job.smsOrderId) job.smsStatus = options.source === "sms-provider" ? "submitted" : "manual_submitted";
      job.phoneError = null;
      inputValue = value;
      setStage(job, "working", "正在验证手机验证码");
    } else if (action === "resend_phone") {
      requireStage(job, "phone_otp");
      stopSmsPolling(job);
      if (job.smsOrderId) job.smsStatus = "number_acquired";
      job.phoneError = null;
      inputValue = "r";
      setStage(job, "working", job.currentPhone ? `正在向 ${job.currentPhone} 重新发送验证码` : "正在重新发送手机验证码");
    } else if (action === "change_phone") {
      requireStage(job, "phone_otp");
      const preservedPhoneError = options.preservePhoneError ? job.phoneError : null;
      releaseSmsNumber(
        job,
        options.preservePhoneError ? "refused" : "idle",
        null,
      );
      job.currentPhone = null;
      job.phoneError = preservedPhoneError;
      inputValue = "p";
      setStage(
        job,
        "working",
        options.preservePhoneError ? "当前手机号不可用，正在返回换号步骤" : "正在返回手机号输入",
      );
    } else {
      throw httpError(400, "Unsupported input action");
    }

    job.parserTail = "";
    job.child.stdin.write(`${inputValue}\n`);
    touch(job);
  }

  async function cancelJob(job) {
    if (shuttingDown && activeSessionReset(job)?.status === "cooling") {
      await saveJobMetadata(job);
      return;
    }
    const operation = job.logOperation;
    try {
      if (!isActive(job.status) && (activeSessionReset(job) || job.poolRefreshAction)) {
        const completedReset = job.poolRefreshAction === 'session-reset' && accountSessionResets.get(job.email)?.status === 'completed';
        job.status = completedReset ? 'completed' : 'canceled';
        job.prompt = completedReset ? '号池同步已经完成' : '号池同步已取消，已保存的授权仍然保留，号池保持暂停';
        touch(job);
      } else await cancelJobRun(job);
    }
    finally {
      if (!shuttingDown && activeSessionReset(job)) await accountSessionResets.fail(job.email, "用户取消了会话重建");
      if (!shuttingDown) {
        job.poolRefreshCancellationRequested = true;
        job.poolRefreshAbortController?.abort();
        clearPoolRefreshTimer(job);
        job.poolRefreshAction = null; job.poolRefreshReady = false;
        job.poolRefreshDueAt = null; job.poolRefreshRecovery = null;
        job.poolRefreshError = null; job.poolRefreshFailure = null;
        await saveJobMetadata(job);
      }
      if (operation) finishAccountLogOperation(job, operation, "canceled");
    }
  }

  async function cancelJobRun(job) {
    if (!isActive(job.status)) return;
    if (job.status === "mfa_otp" || job.awaitingMfa) pauseAutomaticLogin(job, "mfa_failed");
    if (job.webLoginPreviousState && (job.runMode === "web_login" || job.queuedMode === "web_login")) {
      job.runId = null;
      job.child?.kill("SIGTERM");
      job.child = null;
      if (!shuttingDown) job.webSessionMaintenancePause = { reason: "canceled", at: new Date().toISOString() };
      await finishWebLogin(job, 1, "SIGTERM", shuttingDown ? "Web 登录因服务停止中断，将由巡检重试" : "Web 登录已取消");
      return;
    }
    if (job.runMode === "totp_setup" || job.queuedMode === "totp_setup") {
      stopMailPolling(job);
      job.runId = crypto.randomUUID();
      job.child?.kill("SIGTERM");
      job.child = null;
      await finishTotpSetup(job, 1, "SIGTERM");
      if (!job.totpKnownEnabled && !job.totpRotationRemoteDisabled) {
        job.prompt = job.resultSaved
          ? "授权文件仍然可用，2FA 设置已取消"
          : "2FA 设置已取消，原登录检查点仍可继续";
        job.totpSetupError = "用户取消了本次 2FA 设置";
        touch(job);
        await saveJobMetadata(job);
      }
      scheduleQueuedJobs();
      return;
    }
    if (job.runMode === "password_add" || job.queuedMode === "password_add") {
      stopMailPolling(job);
      job.runId = crypto.randomUUID();
      job.child?.kill("SIGTERM");
      job.child = null;
      await finishPasswordAdd(job, 1, "SIGTERM");
      if (job.passwordAddError) {
        job.prompt = "原授权文件仍可使用，添加密码已取消";
        job.passwordAddError = "用户取消了本次添加密码";
        touch(job);
        await saveJobMetadata(job);
      }
      scheduleQueuedJobs();
      return;
    }
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    if (!shuttingDown) job.webSessionMaintenancePause = { reason: "canceled", at: new Date().toISOString() };
    const mfaPending = job.status === "mfa_otp" || job.awaitingMfa === true;
    job.status = mfaPending ? "mfa_failed" : "canceled";
    job.prompt = mfaPending ? "2FA 未通过，流程已停止" : "流程已取消";
    if (mfaPending) job.lastError = "任务在 2FA 验证阶段停止，验证码未完成校验";
    if (job.poolRefreshAction && !job.poolRefreshReady && !shuttingDown) {
      job.poolRefreshError = "登录授权已取消，请重新登录后更新号池凭据";
      job.poolRefreshDueAt = null;
      clearPoolRefreshTimer(job);
    }
    job.child?.kill("SIGTERM");
    job.child = null;
    touch(job);
    void saveJobMetadata(job).catch(() => {});
    scheduleQueuedJobs();
  }

  async function cancelAllJobs() {
    const activeJobs = [...jobs.values()].filter((job) => isActive(job.status) || activeSessionReset(job) || job.poolRefreshAction);
    if (!activeJobs.length) return 0;
    queueSchedulingPaused = true;
    try {
      for (const job of activeJobs) { job.poolRefreshCancellationRequested = true; job.poolRefreshAbortController?.abort(); clearPoolRefreshTimer(job); }
      await Promise.all(activeJobs.map((job) => withEmailJobLock(job.email, () => cancelJob(job))));
      await Promise.all(activeJobs.map((job) => saveJobMetadata(job)));
    } finally {
      queueSchedulingPaused = false;
    }
    scheduleQueuedJobs();
    return activeJobs.length;
  }

  async function downloadResult(res, job) {
    if (job.workspaceOAuthPending) throw httpError(409, "工作空间正在重新授权，请等待凭据与所选空间核对完成后再下载");
    if (!job.resultSaved || !(await fileExists(job.outputPath))) {
      sendJson(res, 409, { error: "The sub2api import file is not ready" });
      return;
    }
    const safeEmail = job.email.replace(/[^a-zA-Z0-9@._+-]/g, "_");
    const payload = JSON.parse(await fs.readFile(job.outputPath, "utf8"));
    payload.accounts = payload.accounts.map((account) => accountWithRemark(account, job));
    const data = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`);
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${safeEmail}-sub2api-import-oauth-${downloadTimestamp()}.json"`,
      "content-length": data.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(data);
  }

  async function downloadBatchResult(res, ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw httpError(400, "请至少选择一个已完成任务");
    }
    const uniqueIds = [...new Set(ids.map((id) => String(id)))];
    if (uniqueIds.length > MAX_BATCH_JOBS) throw httpError(400, `一次最多下载 ${MAX_BATCH_JOBS} 个账号`);

    const selected = uniqueIds.map((id) => jobs.get(id));
    if (selected.some((job) => !job)) throw httpError(404, "部分任务不存在，请刷新页面后重试");
    if (selected.some(job => job.workspaceOAuthPending)) throw httpError(409, "选中的账号包含尚未完成工作空间授权的任务");
    const downloadable = selected.filter((job) => job.resultSaved);
    if (downloadable.length === 0) throw httpError(409, "选中的任务里没有已完成的导入文件");

    const accounts = [];
    const proxies = [];
    for (const job of downloadable) {
      if (!(await fileExists(job.outputPath))) throw httpError(409, `${job.email} 的导入文件不存在`);
      const data = JSON.parse(await fs.readFile(job.outputPath, "utf8"));
      if (data.type !== "sub2api-data" || !Array.isArray(data.accounts)) {
        throw httpError(409, `${job.email} 的导入文件格式不正确`);
      }
      accounts.push(...data.accounts.map((account) => accountWithRemark(account, job)));
      if (Array.isArray(data.proxies)) proxies.push(...data.proxies);
    }

    const payload = Buffer.from(`${JSON.stringify({
      type: "sub2api-data",
      version: 1,
      exported_at: new Date().toISOString(),
      proxies: uniqueByJson(proxies),
      accounts,
    }, null, 2)}\n`);
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="sub2api-import-oauth-${accounts.length}-accounts-${downloadTimestamp()}.json"`,
      "content-length": payload.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(payload);
  }

  async function buildSub2ApiUploadPayload(downloadable) {
    if (downloadable.some(job => job.workspaceOAuthPending)) throw httpError(409, "工作空间正在重新授权，旧凭据暂不允许同步到号池");
    const accounts = [];
    const proxies = [];
    for (const job of downloadable) {
      if (!(await fileExists(job.outputPath))) throw httpError(409, `${job.email} 的导入文件不存在`);
      const data = JSON.parse(await fs.readFile(job.outputPath, "utf8"));
      if (data.type !== "sub2api-data" || !Array.isArray(data.accounts)) {
        throw httpError(409, `${job.email} 的导入文件格式不正确`);
      }
      accounts.push(...data.accounts.map((account) => accountWithRemark(account, job)));
      if (Array.isArray(data.proxies)) proxies.push(...data.proxies);
    }
    return {
      type: "sub2api-data",
      version: 1,
      exported_at: new Date().toISOString(),
      proxies: uniqueByJson(proxies),
      accounts,
    };
  }

  async function uploadJobsToSub2Api(selected, config, profileState = snapshotSub2ApiProfileState(), { recoverAuthorization = false } = {}) {
    if (selected.some(job => job.workspaceOAuthPending)) throw httpError(409, "工作空间已切换，必须先完成匹配该空间的 Codex OAuth 授权");
    if (selected.some(job => activeSessionReset(job))) throw httpError(409, "会话重建正在进行，将在授权完成后统一更新号池凭据");
    if (!recoverAuthorization && selected.some(job => job.proxyMoveFromIds?.length)) {
      throw httpError(409, "账号正在更换绑定，请等待重新登录与号池同步完成");
    }
    const eligible = selected.filter(job => job.resultSaved && !accountAutomationBlocked(job.email));
    if (!eligible.length) throw httpError(409, "选中的任务里没有已完成的导入文件");
    try {
      const result = await performUploadJobsToSub2Api(selected, config, profileState, { recoverAuthorization });
      for (const job of eligible) if (job.teamParentJobId) await recordTeamPoolUpload(job, "completed");
      return result;
    } catch (error) {
      for (const job of eligible) if (job.teamParentJobId) await recordTeamPoolUpload(job, "failed", error);
      throw error;
    }
  }

  function isOAuthPoolAccount(account) {
    return (account.platform || "openai") === "openai" && (account.type || "oauth") === "oauth";
  }

  async function performUploadJobsToSub2Api(selected, config, profileState, { recoverAuthorization = false } = {}) {
    const downloadable = selected.filter((job) => job.resultSaved && !accountAutomationBlocked(job.email));
    if (downloadable.length === 0) throw httpError(409, "选中的任务里没有已完成的导入文件");
    if (consoleSettings.current.accountProxyMode === "sub2api") {
      const unassigned = downloadable.filter((job) => !job.manualProxyBinding && !normalizeStoredProxyId(job.assignedProxyId));
      const assignments = unassigned.length ? await assignSub2ApiProxies(unassigned) : new Map();
      for (const job of unassigned) {
        const proxy = assignments.get(job.id);
        if (!proxy) continue;
        job.assignedProxyId = proxy.id;
        job.proxyUrl = proxy.url;
        await saveStoredLoginCredentials(job.email, job);
        await saveJobMetadata(job);
      }
      for (const job of downloadable) await refreshJobProxyBinding(job);
    }
    const payload = await buildSub2ApiUploadPayload(downloadable);
    if (payload.accounts.some(account => !isOAuthPoolAccount(account))) throw httpError(409, "此上传入口只接受 OpenAI OAuth 账号，已停止上传非 OAuth 记录");
    payload.accounts = uniquePoolUploadAccounts(payload.accounts, sub2ApiAccountEmail);
    const accountsByProfile = new Map();
    for (const account of payload.accounts) {
      const accountConfig = await resolveSub2ApiWriteConfig(resolveSub2ApiConfigForAccount(config, account, profileState));
      const { proxy_key: _proxyKey, ...accountData } = account;
      const proxyFields = await sub2ApiProxyFieldsForAccount(accountConfig, sub2ApiAccountEmail(account));
      const credentials = { ...(account.credentials || {}) };
      const extra = buildSub2ApiAccountExtra(account.extra, accountConfig, account);
      const accountName = renderSub2ApiAccountName(accountConfig.accountNameTemplate, account);
      if (accountConfig.modelWhitelist.length) {
        credentials.model_mapping = Object.fromEntries(accountConfig.modelWhitelist.map((model) => [model, model]));
      }
      const prepared = {
        ...accountData,
        ...(accountName ? { name: accountName } : {}),
        credentials,
        extra,
        status: "active",
        schedulable: !overloadCooldown.isPaused(sub2ApiAccountEmail(account)) && !degradationCooldown.isPaused(sub2ApiAccountEmail(account)),
        group_ids: fingerprintGroupIds(accountConfig, account, accountConfig.groupIds.length ? accountConfig.groupIds : (account.group_ids || [])),
        ...proxyFields,
        ...(accountConfig.concurrency !== null ? { concurrency: accountConfig.concurrency } : {}),
        ...(accountConfig.loadFactor !== null ? { load_factor: accountConfig.loadFactor } : {}),
        ...(accountConfig.priority !== null && !accountConfig.importDatePriority?.enabled ? { priority: accountConfig.priority } : {}),
      };
      const profileId = accountConfig.profileId || "default";
      if (!accountsByProfile.has(profileId)) accountsByProfile.set(profileId, { config: accountConfig, accounts: [] });
      accountsByProfile.get(profileId).accounts.push(prepared);
    }

    const results = [];
    let createdCount = 0;
    let updatedCount = 0;
    const updatedAccountIds = [];
    for (const { config: accountConfig, accounts } of accountsByProfile.values()) {
      // PlanType bindings can route a top-level config to another backend. Lock
      // the resolved write target, not the caller's initially selected profile.
      await poolUploadLocks.run(accountConfig, accounts.map(sub2ApiAccountEmail), async () => {
        const listing = await listSub2ApiAccounts(accountConfig, { withMeta: true });
        if (!listing.complete) throw new Error("Sub2API 账号列表不完整，已停止上传以避免创建重复账号");
        listing.accounts = listing.accounts.filter(isOAuthPoolAccount);
        const profileNewAccounts = accounts.filter((account) => !listing.accounts.some((remote) => sub2ApiAccountEmail(account) === sub2ApiAccountEmail(remote)));
        // Replace each existing row's PlanType with the uploaded workspace PlanType
        // but keep its original pool import date. New rows join the same day ranks.
        const effective = listing.accounts.map((remote) => {
          const local = accounts.find((account) => sub2ApiAccountEmail(account) === sub2ApiAccountEmail(remote));
          return local ? { ...remote, ...local, id: remote.id, created_at: remote.created_at } : remote;
      });
      const dayPriorities = importDatePriorities([...effective, ...profileNewAccounts], config, profileState);
      const lookup = async (id, email) => {
        const remote = await getSub2ApiAccount(accountConfig, id);
        if (remote && (!isOAuthPoolAccount(remote) || sub2ApiAccountEmail(remote) !== email)) throw httpError(409, "号池账号身份已改变，已停止重传旧创建意图");
        return remote;
      };
      const updateExisting = async (account, remoteAccount, writeConfig = accountConfig) => {
        const email = sub2ApiAccountEmail(account), accountId = normalizeSub2ApiAccountId(remoteAccount?.id);
        if (!accountId) throw new Error("号池账号缺少有效 ID");
        const accountUpdate = await buildSub2ApiAccountUpdate(account, writeConfig, remoteAccount);
        const dated = effective.find(item => item.id === remoteAccount.id);
        if (dayPriorities.has(dated)) accountUpdate.priority = dayPriorities.get(dated);
        await writePoolAccount(accountConfig, remoteAccount, accountUpdate);
        const recoveryJob = downloadable.find(job => job.email.toLowerCase() === email);
        if (recoverAuthorization) await recoverSub2ApiAuthorization(accountConfig, accountId, email, { recoveryJob, freshCredentials: true });
        updatedCount++; updatedAccountIds.push(accountId);
      };
      const accountsToCreate = [];
      for (const account of accounts) {
        const email = sub2ApiAccountEmail(account);
        const matches = email
          ? listing.accounts.filter((remoteAccount) => sub2ApiAccountEmail(remoteAccount) === email)
          : [];
        if (!matches.length) {
          if (dayPriorities.has(account)) account.priority = dayPriorities.get(account);
          accountsToCreate.push(account);
          continue;
        }
        // A previous POST may have committed even though its response was lost.
        // Seeing its row in a complete listing resolves that pending intent too.
        await poolUploadIntents.observeExisting(accountConfig, JSON.parse(JSON.stringify(account)), matches.map(row => normalizeSub2ApiAccountId(row.id)));
        for (const remoteAccount of matches) {
          await updateExisting(account, remoteAccount);
        }
      }
      for (const account of accountsToCreate) {
        const email = sub2ApiAccountEmail(account);
        // Validate before freezing the create intent, never change a POST body
        // while reusing its original idempotency key.
        const groups = await sub2ApiGroupReferences.resolve(accountConfig, account.group_ids);
        if (shuttingDown) throw httpError(503, "服务正在关闭，已停止创建号池账号");
        account.group_ids = groups.ids;
        const intent = await poolUploadIntents.prepare(accountConfig, poolCreateAccount(JSON.parse(JSON.stringify(account))), { lookupAccount: id => lookup(id, email) });
        if (intent.existingIds.length) {
          for (const id of intent.existingIds) await updateExisting(account, await lookup(id, email));
          continue;
        }
        const recoverGroupFailure = async error => {
          const removed = await sub2ApiGroupReferences.resolve(accountConfig, intent.account.group_ids, { force: true });
          if (!removed.missing.length) throw error;
          const fresh = await listSub2ApiAccounts(accountConfig, { withMeta: true });
          const matches = fresh.accounts.filter(row => isOAuthPoolAccount(row) && sub2ApiAccountEmail(row) === email && normalizeSub2ApiAccountId(row.id));
          if (!fresh.complete || !matches.length) throw httpError(502, "POOL_UPLOAD_GROUPS_PENDING: 失效分组已确认，旧创建请求尚未核对到账号；保留原幂等请求，等待重试核对，不重复创建");
          const cleaned = await sub2ApiGroupReferences.resolve(accountConfig, accountConfig.groupIds, { force: true });
          await poolUploadIntents.confirm(accountConfig, email, intent.id, matches.map(row => normalizeSub2ApiAccountId(row.id)));
          for (const remote of matches) await updateExisting(account, await lookup(remote.id, email), { ...accountConfig, groupIds: cleaned.ids });
          results.push({ recoveredGroupBinding: true, removedGroupIds: removed.missing, accountIds: matches.map(row => row.id) });
          createdCount++;
        };
        const frozenGroups = await sub2ApiGroupReferences.resolve(accountConfig, intent.account.group_ids);
        if (frozenGroups.missing.length) {
          await recoverGroupFailure(new Error("GROUP_NOT_FOUND: 旧创建请求含已删除的分组"));
          continue;
        }
        let response;
        try {
          if (shuttingDown) throw httpError(503, "服务正在关闭，已保留原上传请求");
          response = await requestSub2Api(accountConfig, "/api/v1/admin/accounts/batch", {
            method: "POST",
            headers: { "Idempotency-Key": intent.key },
            body: JSON.stringify({ accounts: [intent.account] }),
          });
        } catch (error) {
          if (!isMissingPoolGroup(error)) throw error;
          await recoverGroupFailure(error);
          continue;
        }
        results.push(response);
        const data = response?.data || response;
        const receipt = poolBatchResult(response, intent.account);
        if (receipt.rejected) {
          if (isMissingPoolGroup(receipt.error)) {
            results.pop();
            await recoverGroupFailure(new Error(receipt.error));
            continue;
          }
          // A known account-insert FK failure permits a corrected generation.
          // Other item failures can follow a committed insert (e.g. BindGroups):
          // keep their original key until a later listing resolves the outcome.
          if (receipt.noCommit) await poolUploadIntents.reject(accountConfig, email, intent.id);
          throw new Error(`POOL_UPLOAD_REJECTED: ${sanitizeLog(receipt.error).slice(0, 500)}`);
        }
        let confirmed = (Array.isArray(data?.accounts) ? data.accounts : []).filter(row => isOAuthPoolAccount(row) && sub2ApiAccountEmail(row) === email && normalizeSub2ApiAccountId(row.id));
        if (!confirmed.length && receipt.ids.length) {
          confirmed = (await Promise.all(receipt.ids.map(id => lookup(id, email)))).filter(Boolean);
          // Keep a cached receipt's IDs even if its rows have since been deleted.
          if (!confirmed.length) {
            await poolUploadIntents.confirm(accountConfig, email, intent.id, receipt.ids);
            throw new Error("POOL_UPLOAD_REMOTE_MISSING: 创建回执对应账号已不存在，等待确认新的创建代次");
          }
        }
        if (!confirmed.length) {
          const fresh = await listSub2ApiAccounts(accountConfig, { withMeta: true });
          if (fresh.complete) confirmed = fresh.accounts.filter(row => isOAuthPoolAccount(row) && sub2ApiAccountEmail(row) === email && normalizeSub2ApiAccountId(row.id));
        }
        if (!confirmed.length) throw new Error("POOL_UPLOAD_UNCONFIRMED: 创建响应尚未核对到号池账号，已保留原请求与幂等键，等待重试确认");
        await poolUploadIntents.confirm(accountConfig, email, intent.id, confirmed.map(row => normalizeSub2ApiAccountId(row.id)));
        // An idempotency cache can return a former success after a remote row was
        // deleted. Keep those IDs for the next generation's absence check, but do
        // not report success until the actual remote entities are still present.
        confirmed = (await Promise.all(confirmed.map(row => lookup(normalizeSub2ApiAccountId(row.id), email)))).filter(Boolean);
        if (!confirmed.length) throw new Error("POOL_UPLOAD_REMOTE_MISSING: 创建回执对应账号已不存在，已保留 ID 供重试时确认新的创建代次");
        if (intent.payloadChanged) for (const remote of confirmed) await updateExisting(account, remote);
        createdCount++;
      }
      });
    }
    const datePrioritySync = await refreshImportDatePriorities(config, profileState);
    invalidateSub2ApiAccountStatusCache();
    return {
      selected: selected.length,
      uploaded: downloadable.length,
      skipped: selected.length - downloadable.length,
      created: createdCount,
      updated: updatedCount,
      updatedAccountIds,
      datePrioritySync,
      groupIds: config.groupIds,
      result: results.length === 1 ? results[0] : results,
    };
  }

  function normalizeSub2ApiConfig(value, options = {}) {
    const config = value && typeof value === "object" ? value : {};
    const fallback = sub2ApiSettingsConfig || sub2ApiMonitorConfig || {};
    const stored = options.inheritStoredFields ? fallback : {};
    const baseUrl = String(config.baseUrl || fallback.baseUrl || "").trim().replace(/\/+$/, "");
    const adminApiKey = String(config.adminApiKey || fallback.adminApiKey || "").trim();
    if (!baseUrl) throw httpError(400, "请填写 Sub2API 后端地址");
    let parsed;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw httpError(400, "Sub2API 后端地址格式不正确");
    }
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw httpError(400, "Sub2API 后端地址必须使用 HTTP 或 HTTPS");
    }
    if (!adminApiKey || adminApiKey.length > 512 || /[\r\n]/.test(adminApiKey)) {
      throw httpError(400, "请填写有效的 Sub2API 管理员 API Key");
    }
    const rawGroupIds = Array.isArray(config.groupIds)
      ? config.groupIds
      : Object.hasOwn(config, "groupId")
        ? (String(config.groupId || "").trim() ? [config.groupId] : [])
        : Array.isArray(stored.groupIds) ? stored.groupIds : [];
    const groupIds = [...new Set(rawGroupIds.map((value) => String(value).trim()).filter(Boolean))].map((value) => {
      if (!/^\d+$/.test(value) || Number(value) <= 0 || Number(value) > Number.MAX_SAFE_INTEGER) {
        throw httpError(400, "目标号池 ID 无效");
      }
      return Number(value);
    });
    const rawProxyId = Object.hasOwn(config, "proxyId") ? config.proxyId : stored.proxyId;
    // Serialized legacy settings use 0 for "no proxy"; treat it as empty rather than
    // rejecting a configuration during the next process start.
    const rawProxyText = rawProxyId === 0 || String(rawProxyId ?? "").trim() === "0"
      ? ""
      : String(rawProxyId ?? "").trim().toLowerCase();
    const proxyText = rawProxyText;
    if (proxyText && ![SUB2API_PROXY_DIRECT, SUB2API_PROXY_BALANCED].includes(proxyText)
      && (!/^\d+$/.test(proxyText) || Number(proxyText) <= 0 || Number(proxyText) > Number.MAX_SAFE_INTEGER)) {
      throw httpError(400, "代理 ID 无效");
    }
    // 0 keeps the account's existing proxy, "direct" clears it, and a number pins it.
    const proxyId = [SUB2API_PROXY_DIRECT, SUB2API_PROXY_BALANCED].includes(proxyText) ? proxyText : proxyText ? Number(proxyText) : 0;
    const concurrency = parseOptionalSub2ApiInteger(
      Object.hasOwn(config, "concurrency") ? config.concurrency : stored.concurrency,
      "并发数",
      0,
      10000,
    );
    const loadFactor = parseOptionalSub2ApiInteger(
      Object.hasOwn(config, "loadFactor") ? config.loadFactor : stored.loadFactor,
      "负载因子",
      0,
      10000,
    );
    const priority = parseOptionalSub2ApiInteger(
      Object.hasOwn(config, "priority") ? config.priority : stored.priority,
      "优先级",
      0,
      10000,
    );
    const accountNameTemplate = normalizeSub2ApiAccountNameTemplate(
      Object.hasOwn(config, "accountNameTemplate") ? config.accountNameTemplate : stored.accountNameTemplate,
    );
    const modelWhitelist = parseSub2ApiModelWhitelist(
      Object.hasOwn(config, "modelWhitelist") ? config.modelWhitelist : stored.modelWhitelist,
    );
    const codexFingerprintMode = String(
      Object.hasOwn(config, "codexFingerprintMode") ? config.codexFingerprintMode : (stored.codexFingerprintMode || "session"),
    ).trim().toLowerCase() || "session";
    if (!["off", "device", "session", "full"].includes(codexFingerprintMode)) {
      throw httpError(400, "Codex 指纹收敛模式无效");
    }
    const wsMode = normalizeSub2ApiWsMode(
      config.wsMode
        ?? config.openaiWsMode
        ?? config.openaiOAuthResponsesWebsocketsV2Mode
        ?? stored.wsMode
        ?? "off",
    );
    const importDatePriority = normalizeImportDatePriority(config.importDatePriority ?? stored.importDatePriority);
    const fingerprintPoolPolicies = normalizeFingerprintPoolPolicies(config.fingerprintPoolPolicies ?? stored.fingerprintPoolPolicies);
    const autoResetCreditEnabled = config.autoResetCreditEnabled ?? stored.autoResetCreditEnabled ?? false;
    if (typeof autoResetCreditEnabled !== "boolean") throw httpError(400, "自动使用重置卡开关必须是布尔值");
    const autoResetCredit5hThresholdPercent = normalizeAutoResetCreditThreshold(config.autoResetCredit5hThresholdPercent ?? stored.autoResetCredit5hThresholdPercent ?? 100, "5h");
    const autoResetCredit7dThresholdPercent = normalizeAutoResetCreditThreshold(config.autoResetCredit7dThresholdPercent ?? stored.autoResetCredit7dThresholdPercent ?? 100, "7d");
    return { baseUrl, adminApiKey, groupIds, proxyId, concurrency, loadFactor, priority, importDatePriority, fingerprintPoolPolicies, accountNameTemplate, modelWhitelist, codexFingerprintMode, autoResetCreditEnabled, autoResetCredit5hThresholdPercent, autoResetCredit7dThresholdPercent, wsMode, profileId: String(config.profileId || stored.profileId || "default") };
  }

  function normalizeFingerprintPoolPolicies(value = {}) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw httpError(400, "PlanType 调度规则格式无效");
    const policies = Object.create(null);
    for (const [key, policy] of Object.entries(value)) {
      const type = normalizePlanType(key).toLowerCase();
      if (!type || Object.hasOwn(policies, type) || !policy || typeof policy !== "object" || Array.isArray(policy)) {
        throw httpError(400, "PlanType 调度规则格式无效");
      }
      const normalized = {};
      const rotation = policy.rotation && typeof policy.rotation === "object" && !Array.isArray(policy.rotation) ? policy.rotation : {};
      for (const [field, label] of Object.entries(FINGERPRINT_POOL_FIELDS)) {
        const section = Object.hasOwn(policy, field) ? policy[field] : DEFAULT_FINGERPRINT_POOL_POLICY[field];
        if (typeof section?.enabled !== "boolean") throw httpError(400, `分级${label}开关必须为布尔值`);
        if (field === "concurrency" && isLegacyFingerprintConcurrency(section)) {
          if (parseOptionalSub2ApiInteger(section.value, "旧版不降智账号并发", 0, 10000) === null) {
            throw httpError(400, "请填写旧版不降智账号并发");
          }
        }
        const ladder = { enabled: section.enabled };
        const values = fingerprintPoolTierValues(section, field, rotation);
        for (const [tier, tierLabel] of Object.entries(FINGERPRINT_POOL_TIERS)) {
          ladder[tier] = parseOptionalSub2ApiInteger(values[tier], tierLabel + label, 0, 10000);
        }
        normalized[field] = ladder;
      }
      if (Object.hasOwn(policy, "overload")) {
        try { normalized.overload = normalizeStateStrategies(policy.overload); }
        catch (error) { throw httpError(400, error.message); }
      }
      policies[type] = normalized;
    }
    return policies;
  }

  function normalizeAutoResetCreditThreshold(value, label) {
    const validType = typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()));
    const number = validType ? Number(value) : NaN;
    if (!Number.isFinite(number) || number < 0.1 || number > 100) throw httpError(400, `${label} 自动用重置卡阈值必须为 0.1–100%`);
    return number;
  }

  function normalizeImportDatePriority(value) {
    if (value === undefined || value === null) return { enabled: false, min: 2, max: 5 };
    if (typeof value !== "object" || Array.isArray(value) || typeof value.enabled !== "boolean") throw httpError(400, "导入日期优先级开关必须是布尔值");
    const min = parseOptionalSub2ApiInteger(value.min, "日期优先级下限", 0, 10000);
    const max = parseOptionalSub2ApiInteger(value.max, "日期优先级上限", 0, 10000);
    if (min === null || max === null || min > max) throw httpError(400, "日期优先级范围必须是 0–10000 的整数，且下限不能大于上限");
    return { enabled: value.enabled, min, max };
  }

  function accountImportDay(account) {
    const remoteTimestamp = account.created_at ? Date.parse(account.created_at) : Number.NaN;
    if (Number.isFinite(remoteTimestamp)) return importDayFormatter.format(new Date(remoteTimestamp));
    const local = findJobByEmail(sub2ApiAccountEmail(account));
    for (const value of [local?.poolOnly ? null : local?.createdAt]) {
      if (!value) continue;
      const timestamp = Date.parse(value);
      if (Number.isFinite(timestamp)) return importDayFormatter.format(new Date(timestamp));
    }
    return null;
  }

  function importDatePriorities(accounts, config, profileState) {
    const groups = new Map();
    for (const account of accounts) {
      if (accountSyncBlocked(account)) continue;
      if (account.platform && account.platform !== "openai" || account.type && account.type !== "oauth") continue;
      const accountConfig = resolveSub2ApiConfigForAccount(config, account, profileState);
      const profileId = accountConfig.profileId || "default";
      const rule = accountConfig.importDatePriority;
      const day = accountImportDay(account);
      if (!rule?.enabled || !day) continue;
      if (!groups.has(profileId)) groups.set(profileId, []);
      groups.get(profileId).push({ account, day, rule });
    }
    const priorities = new Map();
    for (const entries of groups.values()) {
      const days = [...new Set(entries.map((entry) => entry.day))].sort();
      const ranks = new Map(days.map((day, index) => [day, index]));
      for (const { account, day, rule } of entries) priorities.set(account, Math.min(rule.max, rule.min + ranks.get(day)));
    }
    return priorities;
  }

  async function syncImportDatePriorities(config, listing, profileState = snapshotSub2ApiProfileState()) {
    const result = { updated: 0, failed: 0, incomplete: !listing.complete, error: null };
    if (!listing.complete) return { ...result, error: "账号列表不完整，已停止日期优先级同步" };
    const priorities = importDatePriorities(listing.accounts, config, profileState);
    for (const [account, priority] of priorities) {
      const id = normalizeSub2ApiAccountId(account.id);
      if (!id || accountSyncBlocked(account) || sub2ApiAccountPriority(account) === priority) continue;
      try {
        await modelFingerprint.poolAccountUpdate(sub2ApiAccountEmail(account), id, monitorBackendIdentity(config), { priority }, async update => {
          if (sub2ApiAccountPriority(account) !== update.priority) {
            await requestProfileSync(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(update) });
            result.updated += 1;
          }
          account.priority = update.priority;
        }, { updateBase: true, planType: extractPlanTypeFromAccount(account, { preferJwt: false }) });
      } catch (error) {
        result.failed += 1;
        result.error ||= String(error?.message || error).slice(0, 500);
      }
    }
    return result;
  }

  async function refreshImportDatePriorities(config, profileState = snapshotSub2ApiProfileState()) {
    profileState ||= snapshotSub2ApiProfileState();
    if (!config.importDatePriority?.enabled && ![...profileState.profiles.values()].some((profile) => profile.importDatePriority?.enabled)) return null;
    try {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      const result = await syncImportDatePriorities(config, listing, profileState);
      if (result.updated) invalidateSub2ApiAccountStatusCache();
      return result;
    } catch (error) {
      return { updated: 0, failed: 0, error: String(error?.message || error).slice(0, 500) };
    }
  }

  function normalizeSub2ApiProxyId(stored = {}) {
    const raw = stored.proxyId ?? "";
    if (raw === 0 || String(raw).trim() === "0") return "";
    const text = String(raw).trim().toLowerCase();
    return text === SUB2API_PROXY_DIRECT ? SUB2API_PROXY_DIRECT : text;
  }

  function normalizeSub2ApiProfile(value, fallback = {}, id = "default") {
    const source = value && typeof value === "object" ? value : {};
    const merged = { ...fallback, ...source };
    merged.proxyId = normalizeSub2ApiProxyId(merged);
    const normalized = normalizeSub2ApiConfig({
      baseUrl: "http://127.0.0.1",
      adminApiKey: "profile-placeholder-key",
      ...merged,
    });
    const profileId = String(source.id ?? id).trim().slice(0, 128) || id;
    const name = String(source.name ?? profileId).trim().slice(0, 128) || profileId;
    return {
      id: profileId,
      name,
      ...Object.fromEntries(SUB2API_PROFILE_FIELDS.map((field) => [field, normalized[field]])),
    };
  }

  function profileConfig(profile, globalConfig) {
    if (!profile) return { ...globalConfig, profileId: globalConfig?.profileId || "default" };
    return {
      ...globalConfig,
      ...profile,
      profileId: profile.id,
      baseUrl: globalConfig.baseUrl,
      adminApiKey: globalConfig.adminApiKey,
    };
  }

  function normalizeSub2ApiPlanTypeBindings(value, profiles = sub2ApiProfiles) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const profileMap = profiles instanceof Map ? profiles : new Map();
    const bindings = {};
    for (const [rawPlanType, rawProfileId] of Object.entries(value)) {
      const planType = normalizePlanType(rawPlanType);
      const profileId = String(rawProfileId ?? "").trim();
      if (!planType || !profileId || !profileMap.has(profileId)) continue;
      const canonicalPlanType = planType.toLowerCase();
      if (["__proto__", "constructor", "prototype"].includes(canonicalPlanType)) continue;
      bindings[canonicalPlanType] = profileId;
    }
    return bindings;
  }

  function resolveSub2ApiProfileBinding(planType, bindings = sub2ApiPlanTypeBindings) {
    const normalized = normalizePlanType(planType);
    if (!normalized || !bindings || typeof bindings !== "object") return "";
    if (Object.hasOwn(bindings, normalized) && bindings[normalized]) return String(bindings[normalized]);
    const lower = normalized.toLowerCase();
    const match = Object.entries(bindings).find(([key]) => String(key).toLowerCase() === lower);
    return match ? String(match[1] || "") : "";
  }

  function normalizeSub2ApiProfileState(value, baseConfig) {
    const source = value && typeof value === "object" ? value : {};
    if (!Array.isArray(source.profiles)) return null;
    const profiles = new Map();
    for (const item of source.profiles) {
      const id = String(item?.id || "").trim();
      if (id) {
        const normalized = normalizeSub2ApiProfile(item, {}, id);
        profiles.set(normalized.id, normalized);
      }
    }
    if (!profiles.size) return null;
    if (!profiles.has("default")) {
      profiles.set("default", normalizeSub2ApiProfile({ ...baseConfig, id: "default" }, {}, "default"));
    }
    const bindings = normalizeSub2ApiPlanTypeBindings(source.planTypeBindings, profiles);
    return { profiles, bindings };
  }

  function resolveSub2ApiConfigForAccount(baseConfig, account, requestProfileState = null) {
    const planType = normalizePlanType(extractPlanTypeFromAccount(account, { preferJwt: false }) || "");
    const profileState = requestProfileState || { profiles: sub2ApiProfiles, bindings: sub2ApiPlanTypeBindings };
    const binding = resolveSub2ApiProfileBinding(planType, profileState.bindings);
    // Explicit upload config remains authoritative for legacy callers. A bound
    // plan type is the only case where the persisted profile overrides it.
    if (!binding) return { ...baseConfig, profileId: baseConfig?.profileId || "default" };
    const profileId = String(binding);
    const profile = profileState.profiles.get(profileId) || profileState.profiles.get("default");
    return profile ? profileConfig(profile, baseConfig) : { ...baseConfig, profileId };
  }

  function applySub2ApiSettingsBody(body = {}) {
    const rawConfig = body.config && typeof body.config === "object" ? body.config : body;
    const config = normalizeSub2ApiConfig(rawConfig, { inheritStoredFields: true });
    const rawProfiles = Array.isArray(body.profiles)
      ? body.profiles
      : Array.isArray(rawConfig.profiles) ? rawConfig.profiles : null;
    const nextProfiles = new Map();
    if (rawProfiles) {
      for (const item of rawProfiles) {
        const id = String(item?.id || "").trim();
        if (!id || id.length > 128) throw httpError(400, "配置方案 ID 无效");
        const previous = sub2ApiProfiles.get(id) || {};
        const normalized = normalizeSub2ApiProfile(item, previous, id);
        nextProfiles.set(normalized.id, normalized);
      }
    } else {
      // Older clients only send the legacy top-level profile fields. Preserve
      // every stored profile in that case and update only the active one.
      for (const [id, profile] of sub2ApiProfiles.entries()) {
        nextProfiles.set(profile.id || id, { ...profile });
      }
      const profileId = String(rawConfig.profileId || sub2ApiActiveProfileId || "default").trim() || "default";
      const previous = nextProfiles.get(profileId) || {};
      nextProfiles.set(profileId, normalizeSub2ApiProfile(rawConfig, previous, profileId));
    }
    if (!nextProfiles.size) {
      const profileId = String(rawConfig.profileId || sub2ApiActiveProfileId || "default");
      const normalized = normalizeSub2ApiProfile(rawConfig, sub2ApiProfiles.get(profileId) || {}, profileId);
      nextProfiles.set(normalized.id, normalized);
    }
    if (!nextProfiles.has("default")) {
      nextProfiles.set("default", normalizeSub2ApiProfile({ ...config, id: "default" }, {}, "default"));
    }
    sub2ApiProfiles = nextProfiles;
    const bindings = body.planTypeBindings ?? rawConfig.planTypeBindings ?? sub2ApiPlanTypeBindings;
    sub2ApiPlanTypeBindings = normalizeSub2ApiPlanTypeBindings(bindings, sub2ApiProfiles);
    sub2ApiActiveProfileId = String(
      body.activeProfileId
        || rawConfig.activeProfileId
        || rawConfig.profileId
        || sub2ApiActiveProfileId
        || "default",
    );
    if (!sub2ApiProfiles.has(sub2ApiActiveProfileId)) sub2ApiActiveProfileId = "default";
    sub2ApiSettingsConfig = profileConfig(sub2ApiProfiles.get(sub2ApiActiveProfileId), config);
    return sub2ApiSettingsConfig;
  }

  function normalizeSub2ApiAccountNameTemplate(value) {
    const text = String(value ?? "").trim();
    if (text.length > 256) throw httpError(400, "账号命名模板最多 256 个字符");
    if (/[\r\n]/.test(text)) throw httpError(400, "账号命名模板不能包含换行");
    const unsupported = [...text.matchAll(/\{([^{}]*)\}/g)]
      .map((match) => match[1])
      .filter((key) => !SUB2API_ACCOUNT_NAME_TEMPLATE_KEYS.has(key));
    if (unsupported.length) {
      throw httpError(400, `账号命名模板包含不支持的占位符：${unsupported[0]}`);
    }
    return text;
  }

  function renderSub2ApiAccountName(template, account) {
    if (!template) return String(account?.name || "").trim().slice(0, 256);
    const email = sub2ApiAccountEmail(account) || "";
    const planType = extractPlanTypeFromAccount(account, { preferJwt: false }) || "";
    const planTypeDisp = displayPlanTypeLabel(planType);
    const accountId = String(
      account?.id
        ?? account?.account_id
        ?? account?.credentials?.chatgpt_account_id
        ?? account?.credentials?.account_id
        ?? account?.credentials?.accountId
        ?? "",
    ).trim();
    const values = {
      email,
      planType,
      planType_disp: planTypeDisp,
      plan_type: planType,
      accountId,
      account_id: accountId,
      id: accountId,
      name: String(account?.name || "").trim(),
    };
    const rendered = template.replace(/\{(email|planType_disp|planType|plan_type|accountId|account_id|id|name)\}/g, (_match, key) => values[key] || "").trim();
    return (rendered || values.name || email).slice(0, 256);
  }

  function displayPlanTypeLabel(planType) {
    const raw = normalizePlanType(planType);
    if (!raw) return "";
    if (planTypeLabelMapping[raw]) return planTypeLabelMapping[raw];
    const lower = raw.toLowerCase();
    const match = Object.entries(planTypeLabelMapping).find(([key]) => String(key).toLowerCase() === lower);
    return match ? String(match[1]) : raw;
  }

  function normalizeSub2ApiWsMode(value) {
    const mode = String(value ?? "").trim().toLowerCase() || "off";
    if (!SUB2API_WS_MODES.has(mode)) throw httpError(400, "Sub2API WS mode 无效");
    return mode;
  }

  function buildSub2ApiAccountExtra(value, config, account = {}) {
    const extra = value && typeof value === "object" ? { ...value } : {};
    // OpenAI OAuth accounts imported by toSub2 are always opted out of model
    // training. Keep this in the shared payload builder so new uploads,
    // workspace switches, and credential repairs use the same privacy state.
    extra.privacy_mode = "training_off";
    extra.codex_fingerprint_mode = config.codexFingerprintMode;
    if (account.parent_account_id == null) {
      extra.auto_reset_credit_enabled = config.autoResetCreditEnabled === true;
      extra.auto_reset_credit_5h_threshold = config.autoResetCredit5hThresholdPercent / 100;
      extra.auto_reset_credit_7d_threshold = config.autoResetCredit7dThresholdPercent / 100;
    }
    else for (const key of ["auto_reset_credit_enabled", "auto_reset_credit_5h_threshold", "auto_reset_credit_7d_threshold"]) delete extra[key];
    delete extra.codex_auto_reset_credit_state;
    extra.openai_oauth_responses_websockets_v2_mode = config.wsMode;
    extra.openai_oauth_responses_websockets_v2_enabled = config.wsMode !== "off";
    delete extra.responses_websockets_v2_enabled;
    delete extra.openai_ws_enabled;
    return extra;
  }

  function readDurationEnv(name, fallback, minimum) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= minimum ? value : fallback;
  }

  function taskAutoActionsForPlanType(planType) {
    const normalized = normalizePlanType(planType).toLowerCase();
    if (!normalized) return [];
    const match = Object.entries(consoleSettings.current.taskAutoActions).find(([key]) => key.toLowerCase() === normalized);
    return match ? [...match[1]] : [];
  }

  function parseOptionalSub2ApiInteger(value, label, min, max) {
    const text = String(value ?? "").trim();
    if (!text) return null;
    if (!/^\d+$/.test(text)) throw httpError(400, `${label}必须是数字`);
    const parsed = Number(text);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw httpError(400, `${label}范围必须是 ${min} 到 ${max}`);
    return parsed;
  }

  function parseSub2ApiModelWhitelist(value) {
    const models = String(value || "")
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (models.length > 200) throw httpError(400, "支持模型最多填写 200 个");
    if (models.some((model) => model.length > 200 || /[\r\n]/.test(model))) throw httpError(400, "支持模型名称格式不正确");
    return [...new Set(models)];
  }

  function requestSub2Api(config, endpoint, options = {}) {
    const requestPromise = sub2ApiGroupReferences.write(config, endpoint, options, performSub2ApiRequest);
    sub2ApiRequestPromises.add(requestPromise);
    void requestPromise.then(
      () => sub2ApiRequestPromises.delete(requestPromise),
      () => sub2ApiRequestPromises.delete(requestPromise),
    );
    return requestPromise;
  }

  async function performSub2ApiRequest(config, endpoint, options = {}) {
    const { timeoutMs = 120_000, signal: requestSignal, ...fetchOptions } = options;
    const controller = new AbortController();
    sub2ApiRequestControllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${config.baseUrl}${endpoint}`, {
        ...fetchOptions,
        redirect: "manual",
        signal: requestSignal ? AbortSignal.any([controller.signal, requestSignal]) : controller.signal,
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-api-key": config.adminApiKey,
          ...(fetchOptions.headers || {}),
        },
      });
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const message = sub2ApiResponseMessage(payload, text).slice(0, 500);
        const error = httpError(502, `Sub2API 返回 HTTP ${response.status}${message ? `：${message}` : ""}`);
        error.remoteStatus = response.status;
        error.remoteCode = typeof payload?.code === "string" ? payload.code : payload?.error?.code;
        throw error;
      }
      return payload;
    } catch (error) {
      if (error?.status) throw error;
      if (error?.name === "AbortError") {
        throw httpError(shuttingDown ? 503 : 504, shuttingDown ? "Sub2API 请求已因服务关闭而取消" : "Sub2API 请求超时");
      }
      throw httpError(502, `无法连接 Sub2API 后端：${error.message}`);
    } finally {
      clearTimeout(timeout);
      sub2ApiRequestControllers.delete(controller);
    }
  }

  function sub2ApiResponseMessage(payload, text) {
    const message = payload?.error?.message || payload?.message || payload?.error || "";
    return typeof message === "string" && message.trim()
      ? message.trim()
      : extractResponseMessage(text);
  }

  function serializeSub2ApiConfig(config) {
    return {
      baseUrl: config.baseUrl,
      adminApiKey: config.adminApiKey,
      groupIds: config.groupIds,
      proxyId: config.proxyId,
      concurrency: config.concurrency,
      loadFactor: config.loadFactor,
      priority: config.priority,
      importDatePriority: config.importDatePriority,
      fingerprintPoolPolicies: config.fingerprintPoolPolicies,
      accountNameTemplate: config.accountNameTemplate,
      modelWhitelist: config.modelWhitelist,
      codexFingerprintMode: config.codexFingerprintMode,
      autoResetCreditEnabled: config.autoResetCreditEnabled,
      autoResetCredit5hThresholdPercent: config.autoResetCredit5hThresholdPercent,
      autoResetCredit7dThresholdPercent: config.autoResetCredit7dThresholdPercent,
      wsMode: config.wsMode,
      profileId: config.profileId || "default",
    };
  }

  function publicSub2ApiConfig(config) {
    if (!config) return null;
    const { adminApiKey: _adminApiKey, ...publicConfig } = serializeSub2ApiConfig(config);
    return publicConfig;
  }

  function publicSub2ApiSettingsState() {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    const publicProfiles = [...sub2ApiProfiles.values()].map((profile) => ({ ...profile }));
    return {
      configured: Boolean(config?.baseUrl && config?.adminApiKey),
      hasAdminApiKey: Boolean(config?.adminApiKey),
      monitorEnabled: Boolean(sub2ApiMonitorConfig?.enabled),
      config: publicSub2ApiConfig(config),
      baseUrl: config?.baseUrl || null,
      profiles: publicProfiles,
      planTypeBindings: { ...sub2ApiPlanTypeBindings },
      activeProfileId: sub2ApiActiveProfileId,
    };
  }

  async function loadSub2ApiSettingsConfiguration() {
    try {
      const saved = JSON.parse(await fs.readFile(SUB2API_SETTINGS_PATH, "utf8"));
      let needsMigration = saved.version !== 2 || !Array.isArray(saved.profiles);
      sub2ApiSettingsConfig = normalizeSub2ApiConfig(saved.config || saved);
      sub2ApiProfiles = new Map();
      const profiles = Array.isArray(saved.profiles) ? saved.profiles : [];
      for (const item of profiles) {
        const id = String(item?.id || "").trim();
        if (id) {
          const normalized = normalizeSub2ApiProfile(item, {}, id);
          sub2ApiProfiles.set(normalized.id, normalized);
        }
      }
      if (!sub2ApiProfiles.size) {
        sub2ApiProfiles.set("default", normalizeSub2ApiProfile(saved.config || {}, {}, "default"));
      } else if (!sub2ApiProfiles.has("default")) {
        // Keep the settings invariant even for hand-edited or partially written
        // v2 files. The first profile remains available under its original ID.
        const firstProfile = sub2ApiProfiles.values().next().value;
        sub2ApiProfiles.set("default", normalizeSub2ApiProfile({ ...firstProfile, id: "default" }, {}, "default"));
        needsMigration = true;
      }
      sub2ApiActiveProfileId = String(saved.activeProfileId || sub2ApiSettingsConfig.profileId || "default");
      if (!sub2ApiProfiles.has(sub2ApiActiveProfileId)) {
        sub2ApiActiveProfileId = sub2ApiProfiles.has("default")
          ? "default"
          : sub2ApiProfiles.keys().next().value;
        needsMigration = true;
      }
      sub2ApiPlanTypeBindings = normalizeSub2ApiPlanTypeBindings(saved.planTypeBindings, sub2ApiProfiles);
      sub2ApiSettingsConfig = profileConfig(sub2ApiProfiles.get(sub2ApiActiveProfileId), sub2ApiSettingsConfig);
      if (needsMigration) await persistSub2ApiSettingsConfiguration();
    } catch (error) {
      if (error?.code !== "ENOENT") {
        console.warn(`[warn] Sub2API 设置配置无法读取：${String(error?.message || error).slice(0, 180)}`);
      }
      sub2ApiSettingsConfig = null;
    }
  }

  async function persistSub2ApiSettingsConfiguration() {
    if (!sub2ApiSettingsConfig) return;
    const payload = {
      version: 2,
      config: serializeSub2ApiConfig(sub2ApiSettingsConfig),
      profiles: [...sub2ApiProfiles.values()].map((profile) => ({ ...profile })),
      planTypeBindings: { ...sub2ApiPlanTypeBindings },
      activeProfileId: sub2ApiActiveProfileId,
      updatedAt: new Date().toISOString(),
    };
    const tempPath = `${SUB2API_SETTINGS_PATH}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tempPath, SUB2API_SETTINGS_PATH);
  }

  async function pruneDeletedSub2ApiGroupReferences(config, catalog, missing) {
    if (!sub2ApiSettingsConfig || monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig)) return;
    let changed = false;
    const deleted = new Set(missing.map(String));
    const prune = value => {
      const ids = value.groupIds || [], kept = ids.filter(id => !deleted.has(String(id)));
      // Empty means "monitor all groups" elsewhere. Retain an all-deleted scope
      // until explicitly edited; write paths still skip its nonexistent IDs.
      if (!kept.length || kept.length === ids.length) return value;
      changed = true;
      return { ...value, groupIds: kept };
    };
    sub2ApiSettingsConfig = prune(sub2ApiSettingsConfig);
    if (sub2ApiMonitorConfig) sub2ApiMonitorConfig = prune(sub2ApiMonitorConfig);
    for (const [id, profile] of sub2ApiProfiles) sub2ApiProfiles.set(id, prune(profile));
    if (!changed) return;
    await persistSub2ApiSettingsConfiguration();
    if (sub2ApiMonitorConfig) await persistSub2ApiMonitorConfiguration();
    console.warn("[groups] 已清理号池方案中确认删除的分组引用；保留有效分组及原有监控范围。");
  }

  async function loadSub2ApiMonitorConfiguration() {
    try {
      const saved = JSON.parse(await fs.readFile(SUB2API_MONITOR_PATH, "utf8"));
      if (!sub2ApiSettingsConfig) {
        // Older deployments only persisted the monitor file. Migrate its
        // connection/profile fields once, then use the canonical settings state.
        const legacyConfig = normalizeSub2ApiConfig(saved.config || saved);
        sub2ApiSettingsConfig = legacyConfig;
        if (!sub2ApiProfiles.size) {
          const savedProfiles = Array.isArray(saved.profiles) ? saved.profiles : [];
          for (const item of savedProfiles) {
            const id = String(item?.id || "").trim();
            if (!id) continue;
            const normalized = normalizeSub2ApiProfile(item, {}, id);
            sub2ApiProfiles.set(normalized.id, normalized);
          }
        }
        if (!sub2ApiProfiles.size) sub2ApiProfiles.set("default", normalizeSub2ApiProfile(legacyConfig, {}, "default"));
        if (!sub2ApiProfiles.has("default")) {
          const firstProfile = sub2ApiProfiles.values().next().value;
          sub2ApiProfiles.set("default", normalizeSub2ApiProfile({ ...firstProfile, id: "default" }, {}, "default"));
        }
        sub2ApiPlanTypeBindings = normalizeSub2ApiPlanTypeBindings(saved.planTypeBindings, sub2ApiProfiles);
        sub2ApiActiveProfileId = String(saved.activeProfileId || "default");
        if (!sub2ApiProfiles.has(sub2ApiActiveProfileId)) sub2ApiActiveProfileId = "default";
        sub2ApiSettingsConfig = profileConfig(sub2ApiProfiles.get(sub2ApiActiveProfileId), legacyConfig);
        await persistSub2ApiSettingsConfiguration();
      }
      sub2ApiMonitorConfig = { ...sub2ApiSettingsConfig, enabled: saved.enabled === true };
      sub2ApiMonitorState.lastCheckAt = saved.state?.lastCheckAt || null;
      sub2ApiMonitorState.lastError = saved.state?.lastError || null;
      sub2ApiMonitorState.lastResult = saved.state?.lastResult && typeof saved.state.lastResult === "object"
        ? saved.state.lastResult
        : null;
      sub2ApiMonitorState.planTypes = normalizeSub2ApiPlanTypeState(saved.state?.planTypes);
      sub2ApiMonitorState.planTypesBackend = typeof saved.state?.planTypesBackend === "string"
        ? saved.state.planTypesBackend
        : null;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        console.warn(`[warn] Sub2API 号池监控配置无法读取：${String(error?.message || error).slice(0, 180)}`);
      }
      sub2ApiMonitorConfig = sub2ApiSettingsConfig
        ? { ...sub2ApiSettingsConfig, enabled: false }
        : null;
    }
  }

  async function persistSub2ApiMonitorConfiguration() {
    if (!sub2ApiMonitorConfig) return;
    const payload = {
      version: 1,
      enabled: Boolean(sub2ApiMonitorConfig.enabled),
      config: serializeSub2ApiConfig(sub2ApiMonitorConfig),
      profiles: [...sub2ApiProfiles.values()].map((profile) => ({ ...profile })),
      planTypeBindings: { ...sub2ApiPlanTypeBindings },
      activeProfileId: sub2ApiActiveProfileId,
      state: {
        lastCheckAt: sub2ApiMonitorState.lastCheckAt,
        lastError: sub2ApiMonitorState.lastError,
        lastResult: sub2ApiMonitorState.lastResult,
        planTypes: sub2ApiMonitorState.planTypes,
        planTypesBackend: sub2ApiMonitorState.planTypesBackend,
      },
      updatedAt: new Date().toISOString(),
    };
    const tempPath = `${SUB2API_MONITOR_PATH}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tempPath, SUB2API_MONITOR_PATH);
  }

  function publicSub2ApiMonitorState() {
    const config = sub2ApiMonitorConfig || sub2ApiSettingsConfig;
    return {
      configured: Boolean(config?.baseUrl && config?.adminApiKey),
      hasAdminApiKey: Boolean(config?.adminApiKey),
      enabled: Boolean(sub2ApiMonitorConfig?.enabled),
      baseUrl: config?.baseUrl || null,
      groupIds: config?.groupIds || [],
      config: publicSub2ApiConfig(config),
      profiles: [...sub2ApiProfiles.values()].map((profile) => ({ ...profile })),
      planTypeBindings: { ...sub2ApiPlanTypeBindings },
      activeProfileId: sub2ApiActiveProfileId,
      intervalMinutes: consoleSettings.current.monitoringSettings.accountStatusIntervalSeconds / 60,
      intervalSeconds: consoleSettings.current.monitoringSettings.accountStatusIntervalSeconds,
      triggerMode: "account_status_refresh",
      cooldownMinutes: consoleSettings.current.monitoringSettings.poolRepairRetrySeconds / 60,
      running: sub2ApiMonitorState.running,
      lastCheckAt: sub2ApiMonitorState.lastCheckAt,
      nextCheckAt: null,
      lastError: sub2ApiMonitorState.lastError,
      lastResult: sub2ApiMonitorState.lastResult,
    };
  }

  function normalizePlanTypeLabelMapping(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw httpError(400, "PlanType 映射必须是对象");
    }
    const mapping = {};
    for (const [rawKey, rawLabel] of Object.entries(value).slice(0, 100)) {
      const key = String(rawKey || "").trim();
      const label = String(rawLabel || "").trim();
      if (!key && !label) continue;
      if (!key || !label || key.length > 128 || label.length > 128 || /[\r\n]/.test(key) || /[\r\n]/.test(label)) {
        throw httpError(400, "PlanType 映射项格式不正确");
      }
      if (["__proto__", "constructor", "prototype"].includes(key.toLowerCase())) continue;
      mapping[key] = label;
    }
    return mapping;
  }

  async function loadPlanTypeLabelMapping() {
    try {
      const saved = JSON.parse(await fs.readFile(PLAN_TYPE_MAPPING_PATH, "utf8"));
      planTypeLabelMapping = normalizePlanTypeLabelMapping(saved.mapping ?? saved);
      planTypeLabelMappingConfigured = true;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        console.warn(`[warn] PlanType 映射无法读取：${String(error?.message || error).slice(0, 180)}`);
      }
      planTypeLabelMapping = {};
      planTypeLabelMappingConfigured = false;
    }
  }

  async function persistPlanTypeLabelMapping(mapping) {
    const payload = {
      version: 1,
      mapping: { ...mapping },
      updatedAt: new Date().toISOString(),
    };
    const tempPath = `${PLAN_TYPE_MAPPING_PATH}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tempPath, PLAN_TYPE_MAPPING_PATH);
  }

  function requestSub2ApiStatusRefresh() {
    // Status and initial usage/card sync run even when automatic OAuth repair is off.
    // queueSub2ApiRecovery independently checks the repair setting.
    if (shuttingDown) return;
    void loadSub2ApiAccountStatus({ forceRefresh: true }).catch(error => console.warn('[warn] 号池状态刷新失败：' + error.message));
  }

  async function runSub2ApiMonitor() {
    if (!sub2ApiMonitorConfig?.enabled) throw httpError(409, "Sub2API 号池监控未启用");
    // An explicit check must start after a prior refresh, rather than joining a
    // snapshot that was already being read before the click.
    if (sub2ApiAccountStatusPromise) await sub2ApiAccountStatusPromise;
    await loadSub2ApiAccountStatus({ forceRefresh: true });
    while (sub2ApiMonitorPromise) await sub2ApiMonitorPromise;
    return sub2ApiMonitorState.lastResult;
  }

  function queueSub2ApiRecovery(listing, config) {
    if (dispatchPaused() || shuttingDown || !sub2ApiMonitorConfig?.enabled || monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiMonitorConfig)) return;
    // Keep the freshest complete list if status refreshes arrive during a repair.
    sub2ApiRecoverySnapshot = sub2ApiRecoveryPending = { listing, config: { ...config, groupIds: [...config.groupIds] } };
    if (sub2ApiMonitorPromise) return sub2ApiMonitorPromise;
    sub2ApiMonitorPromise = Promise.resolve().then(async () => {
      while (sub2ApiRecoveryPending && !shuttingDown && sub2ApiMonitorConfig?.enabled) {
        const snapshot = sub2ApiRecoveryPending; sub2ApiRecoveryPending = null;
        if (monitorBackendIdentity(snapshot.config) !== monitorBackendIdentity(sub2ApiMonitorConfig)) continue;
        await processSub2ApiRecovery(snapshot);
      }
    }).finally(() => {
      sub2ApiMonitorPromise = null;
      // A refresh can arrive after the drain's last condition but before this
      // finalizer. Never strand that newer complete snapshot.
      if (sub2ApiRecoveryPending && !shuttingDown && sub2ApiMonitorConfig?.enabled) {
        const next = sub2ApiRecoveryPending;
        queueSub2ApiRecovery(next.listing, next.config);
      }
    });
    void sub2ApiMonitorPromise.catch(error => console.warn('[warn] 号池异常恢复失败：' + String(error.message).slice(0, 180)));
    return sub2ApiMonitorPromise;
  }

  async function processSub2ApiRecovery({ listing: accountListing, config }) {
    const trigger = "status_refresh";
    const profileState = snapshotSub2ApiProfileState();
    const monitorGroupIds = sub2ApiMonitorGroupIds(config, profileState);
    const backend = monitorBackendIdentity(config);
    {
      sub2ApiMonitorState.running = true;
      sub2ApiMonitorState.lastError = null;
      const summary = {
        trigger,
        checked: 0,
        matched: 0,
        started: 0,
        updated: 0,
        missingTask: 0,
        ineligible: 0,
        blocked: 0,
        busy: 0,
        cooldown: 0,
        outsideGroups: 0,
        missingEmail: 0,
        planTypeChecked: 0,
        planTypeChanged: 0,
        planTypeChanges: 0,
        planTypeUpdated: 0,
        planTypeSkipped: 0,
        planTypeUpdateFailed: 0,
        planTypeScanIncomplete: false,
        proxyFallbackUpdated: 0,
        proxyFallbackFailed: 0,
      };
      try {
        await syncCompletedOutputs(true);
        const refreshRetries = await Promise.allSettled([...jobs.values()]
          .filter((job) => !inspectionPaused(job.email) && job.poolRefreshAction && job.poolRefreshReady && job.poolRefreshError && job.status === "completed")
          .map((job) => withEmailJobLock(job.email, () => synchronizePoolRefresh(job))));
        const refreshFailure = refreshRetries.find((result) => result.status === "rejected");
        if (refreshFailure) summary.poolCredentialSyncFailed = refreshRetries.filter((result) => result.status === "rejected").length;
        await retryPendingSub2ApiUploads(config, summary, profileState);
        if (shuttingDown) throw httpError(503, "服务正在关闭，已停止号池巡检");
        const allRemoteAccounts = accountListing.accounts;
        if (accountListing.complete) {
          await fallBackExpiredSub2ApiProxies(config, profileState, allRemoteAccounts.filter(r=>!inspectionPaused(sub2ApiAccountEmail(r)) && !degradationCooldown.isPaused(sub2ApiAccountEmail(r))), summary);
          const previousPlanTypes = sub2ApiMonitorState.planTypesBackend === backend
            ? normalizeSub2ApiPlanTypeState(sub2ApiMonitorState.planTypes)
            : Object.create(null);
          const nextPlanTypes = Object.create(null);
          for (const account of allRemoteAccounts) {
            if (inspectionPaused(sub2ApiAccountEmail(account))) {
              const id=normalizeSub2ApiAccountId(account.id);if(id && previousPlanTypes[id])nextPlanTypes[id]=previousPlanTypes[id];continue;
            }
            if (accountSyncBlocked(account)) continue;
            const accountId = normalizeSub2ApiAccountId(account?.id);
            if (!accountId) continue;
            summary.planTypeChecked += 1;
            const planType = normalizePlanType(extractPlanTypeFromAccount(account, { preferJwt: false }) || "");
            const previous = Object.hasOwn(previousPlanTypes, accountId)
              ? normalizePlanType(previousPlanTypes[accountId] || "")
              : "";
            // A transiently missing PlanType must not erase a known baseline;
            // otherwise the next restored value would look like a first sighting.
            if (!planType && previous) {
              nextPlanTypes[accountId] = previous;
              continue;
            }
            nextPlanTypes[accountId] = planType || null;
            if (!previous || !planType || previous === planType) continue;
            const profileId = resolveSub2ApiProfileBinding(planType, profileState.bindings);
            const profile = profileId ? profileState.profiles.get(profileId) : null;
            if (!profile) {
              summary.planTypeSkipped += 1;
              continue;
            }
            summary.planTypeChanged += 1;
            summary.planTypeChanges += 1;
            try {
              if (await updateSub2ApiAccountFromProfile(config, account, profile)) summary.planTypeUpdated += 1;
            } catch (error) {
              summary.planTypeUpdateFailed += 1;
              // Keep the previous value so the next scheduled check retries the PUT.
              nextPlanTypes[accountId] = previous || null;
              console.warn(`[warn] Sub2API 账号 ${accountId} 配置方案更新失败：${String(error?.message || error).slice(0, 180)}`);
            }
          }
          sub2ApiMonitorState.planTypes = nextPlanTypes;
          sub2ApiMonitorState.planTypesBackend = backend;
          if (summary.planTypeUpdated) invalidateSub2ApiAccountStatusCache();
        } else {
          summary.planTypeScanIncomplete = true;
          // Keep the last complete baseline. Applying changes from a partial
          // page could mistake a temporarily truncated response for a PlanType
          // transition and update the wrong account.
        }
        const remoteAccounts = allRemoteAccounts.filter(account => String(account.platform || "openai") === "openai" && String(account.status || "").toLowerCase() === "error");
        summary.checked = remoteAccounts.length;
        const grouped = new Map();
        for (const account of remoteAccounts) {
          if (!isSub2ApiAccountInMonitoredGroups(account, monitorGroupIds)) {
            summary.outsideGroups += 1;
            continue;
          }
          const email = sub2ApiAccountEmail(account);
          if (!email) {
            summary.missingEmail += 1;
            continue;
          }
          if (!grouped.has(email)) grouped.set(email, []);
          grouped.get(email).push(account);
        }

        for (const [email, accounts] of grouped) {
          await withEmailJobLock(email, async () => {
            if (shuttingDown || !sub2ApiMonitorConfig?.enabled || backend !== monitorBackendIdentity(sub2ApiMonitorConfig)) return;
            const latest = sub2ApiRecoverySnapshot;
            if (latest && latest.config && monitorBackendIdentity(latest.config) === backend
              && !latest.listing.accounts.some(a => sub2ApiAccountEmail(a) === email && a.status === "error" && isSub2ApiAccountInMonitoredGroups(a, monitorGroupIds))) return;
            const job = findJobByEmail(email);
            if (!job) {
              summary.missingTask += accounts.length;
              return;
            }
            summary.matched += accounts.length;
            if (job.autoRepairBlocked) {
              summary.blocked += accounts.length;
              return;
            }
            if (isActive(job.status) || job.autoRepairOperation) {
              summary.busy += accounts.length;
              return;
            }
            if (job.poolRefreshAction || isAutoRepairCoolingDown(job)) {
              summary.cooldown += accounts.length;
              return;
            }
            await reloadMissingJobCredentials(job);
            const eligibility = getAutoRepairEligibility(job);
            if (!eligibility.eligible) {
              summary.ineligible += accounts.length;
              return;
            }

            const operation = createSub2ApiAutoRepairOperation(config, accounts, profileState);
            await forceReloginJob(job, {}, { autoRepair: operation });
            appendJobLog(job, `[monitor] Sub2API 号池发现 ${accounts.length} 条异常记录，已自动加入重新登录并授权队列。\n`);
            await saveJobMetadata(job);
            summary.started += accounts.length;
          });
        }

        sub2ApiMonitorState.lastCheckAt = new Date().toISOString();
        sub2ApiMonitorState.lastResult = summary;
        await persistSub2ApiMonitorConfiguration();
        return summary;
      } catch (error) {
        sub2ApiMonitorState.lastCheckAt = new Date().toISOString();
        sub2ApiMonitorState.lastError = String(error?.message || error).slice(0, 500);
        await persistSub2ApiMonitorConfiguration().catch(() => {});
        throw error;
      } finally {
        sub2ApiMonitorState.running = false;
      }
    }
  }

  const SUB2API_PROFILE_FIELD_LABELS = {
    groupIds: "号池",
    proxyId: "代理",
    concurrency: "并发数",
    loadFactor: "负载因子",
    priority: "优先级",
    importDatePriority: "按导入日期设置优先级",
    accountNameTemplate: "账号命名模板",
    modelWhitelist: "模型白名单",
    codexFingerprintMode: "Codex 指纹模式",
    autoResetCreditEnabled: "自动使用重置卡",
    autoResetCredit5hThresholdPercent: "5h 自动用卡阈值",
    autoResetCredit7dThresholdPercent: "7d 自动用卡阈值",
    wsMode: "WS mode",
  };
  const SUB2API_PROXY_STATE_TTL_MS = 60_000;
  const sub2ApiProxyStateCache = new Map();

  function isSub2ApiProxyExpired(proxy, now = Date.now()) {
    if (["expired", "deleted", "removed", "disabled", "inactive"].includes(String(proxy?.status || "").trim().toLowerCase())) return true;
    const expiresAt = proxyExpiryTime(proxy?.expires_at);
    return Number.isFinite(expiresAt) && expiresAt <= now;
  }

  async function getSub2ApiProxyState(config, proxyId) {
    const key = `${monitorBackendIdentity(config)}:${proxyId}`;
    const cached = sub2ApiProxyStateCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < SUB2API_PROXY_STATE_TTL_MS) return cached.state;
    let state;
    try {
      const payload = await requestSub2Api(config, `/api/v1/admin/proxies/${encodeURIComponent(proxyId)}`);
      const proxy = payload?.data && typeof payload.data === "object" ? payload.data : payload;
      if (!proxy || Number(proxy.id) !== Number(proxyId)) return { found: null };
      state = { found: true, proxy };
    } catch (error) {
      // Some Sub2API versions expose only /proxies/all. Confirm a 404 against
      // that list before treating the configured proxy as deleted.
      if (error?.remoteStatus !== 404) return { found: null };
      try {
        const payload = await requestSub2Api(config, "/api/v1/admin/proxies/all");
        const items = Array.isArray(payload)
          ? payload
          : Array.isArray(payload?.data) ? payload.data : [];
        const proxy = items.find((item) => Number(item?.id) === Number(proxyId));
        state = proxy ? { found: true, proxy } : { found: false };
      } catch (listError) {
        // A transient failure must not switch accounts to direct. Only a
        // successful list that omits the ID is treated as a deletion.
        return { found: null };
      }
    }
    sub2ApiProxyStateCache.set(key, { fetchedAt: Date.now(), state });
    return state;
  }

  /**
   * Resolve the proxy that should actually be written for a configured proxy ID.
   * An expired or deleted proxy falls back to direct, unless Sub2API itself was
   * configured to fall back to a backup proxy that is still usable. When the
   * state cannot be read, the configured proxy is kept unchanged.
   */
  async function resolveSub2ApiProxyFallback(config, proxyId) {
    const state = await getSub2ApiProxyState(config, proxyId);
    if (state.found === null) return proxyId;
    if (state.found && !isSub2ApiProxyExpired(state.proxy)) return proxyId;
    const backupId = Number(state.proxy?.backup_proxy_id);
    if (state.found && state.proxy.fallback_mode === "proxy" && Number.isSafeInteger(backupId) && backupId > 0 && backupId !== proxyId) {
      const backup = await getSub2ApiProxyState(config, backupId);
      if (backup.found && !isSub2ApiProxyExpired(backup.proxy)
        && String(backup.proxy.status || "active").toLowerCase() === "active") {
        return backupId;
      }
    }
    return SUB2API_PROXY_DIRECT;
  }

  async function resolveSub2ApiWriteConfig(accountConfig) {
    if (consoleSettings.current.accountProxyMode === "sub2api") return accountConfig;
    const proxyId = Number(accountConfig?.proxyId);
    if (!Number.isSafeInteger(proxyId) || proxyId <= 0) return accountConfig;
    const target = await resolveSub2ApiProxyFallback(accountConfig, proxyId);
    return target === proxyId ? accountConfig : { ...accountConfig, proxyId: target, proxyFallbackFrom: proxyId };
  }

  function sub2ApiProxyFields(accountConfig) {
    if (accountConfig?.proxyId === SUB2API_PROXY_BALANCED) return {};
    if (String(accountConfig?.proxyId || "").trim().toLowerCase() === SUB2API_PROXY_DIRECT) {
      return { proxy_id: 0 };
    }
    return accountConfig.proxyId ? { proxy_id: accountConfig.proxyId } : {};
  }

  /**
   * Move pool accounts off proxies that a profile uses but that have expired or
   * been deleted. Accounts Sub2API already moved (to direct or a backup proxy)
   * no longer reference the expired ID and are left alone.
   */
  async function fallBackExpiredSub2ApiProxies(config, profileState, accounts, summary) {
    if (["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)) {
      for (const account of accounts) {
        if (shuttingDown) return;
        const job = findJobByEmail(sub2ApiAccountEmail(account));
        if (accountSyncBlocked(account)) continue;
        if (job && (activeSessionReset(job) || job.proxyMoveFromIds?.length)) continue;
        if (consoleSettings.current.accountProxyMode === "plan" && !hasPlanProxyBinding(job)) continue;
        const accountId = normalizeSub2ApiAccountId(account?.id);
        const assignedProxyId = normalizeStoredProxyId(job?.assignedProxyId);
        if (!accountId || (!assignedProxyId && consoleSettings.current.accountProxyMode !== "plan")) continue;
        try {
          if (assignedProxyId) {
            const state = await getSub2ApiProxyState(config, assignedProxyId);
            if (state.found !== true || isSub2ApiProxyExpired(state.proxy)) throw new Error("账号绑定代理已失效或状态未知，请修复代理或手动切换 IP");
            if (consoleSettings.current.accountProxyMode === "plan") assertBoundProxyIp(job, normalizeSub2ApiProxyList([state.proxy])[0]);
          }
          const proxyId = assignedProxyId || 0;
          if (Number(account?.proxy_id) === Number(proxyId)) continue;
          await requestProfileSync(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
            method: "PUT",
            body: JSON.stringify({ proxy_id: proxyId }),
          });
          summary.proxyFallbackUpdated += 1;
        } catch (error) {
          summary.proxyFallbackFailed += 1;
          console.warn(`[warn] Sub2API 账号 ${accountId} 代理回退失败：${String(error?.message || error).slice(0, 180)}`);
        }
      }
      if (summary.proxyFallbackUpdated) invalidateSub2ApiAccountStatusCache();
      return;
    }
    const proxyIds = [...new Set([...profileState.profiles.values()]
      .map((profile) => Number(profile.proxyId))
      .filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (proxyIds.length) await refreshProxyReuseActivity(config);
    for (const proxyId of proxyIds) {
      if (shuttingDown) return;
      const target = await resolveSub2ApiProxyFallback(config, proxyId);
      const targetState = Number(target) > 0 ? await getSub2ApiProxyState(config, Number(target)) : null;
      const targetProxy = targetState?.proxy ? normalizeSub2ApiProxyList([targetState.proxy])[0] : Number(target);
      if (target === proxyId || allocationBlocked(config,targetProxy)) continue;
      for (const account of accounts) {
        const accountId = normalizeSub2ApiAccountId(account?.id);
        if (accountSyncBlocked(account)) continue;
        const reset = accountSessionResets.get(sub2ApiAccountEmail(account));
        if (sessionResetBlocksAutomation(reset)) continue;
        if (!accountId || Number(account?.proxy_id) !== proxyId) continue;
        try {
          await requestProfileSync(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, {
            method: "PUT",
            body: JSON.stringify({ proxy_id: target === SUB2API_PROXY_DIRECT ? 0 : target }),
          });
          summary.proxyFallbackUpdated += 1;
        } catch (error) {
          summary.proxyFallbackFailed += 1;
          console.warn(`[warn] Sub2API 账号 ${accountId} 代理回退失败：${String(error?.message || error).slice(0, 180)}`);
        }
      }
    }
    if (summary.proxyFallbackUpdated) invalidateSub2ApiAccountStatusCache();
  }

  /**
   * Compare the profile state before and after a settings save and return the
   * PlanTypes whose bound profile parameters changed. Only PlanTypes that were
   * explicitly bound both before and after the save qualify: for a newly bound
   * PlanType the parameters currently stored on its pool accounts are unknown,
   * and unbound PlanTypes follow the fallback profile, which is deliberately
   * never pushed automatically.
   */
  function diffSub2ApiProfileSyncTargets(previous, next) {
    const targets = [];
    for (const [planType, profileId] of Object.entries(next.bindings || {})) {
      const previousProfileId = resolveSub2ApiProfileBinding(planType, previous.bindings);
      if (!previousProfileId) continue;
      const before = previous.profiles.get(previousProfileId);
      const after = next.profiles.get(profileId);
      if (!before || !after) continue;
      const fields = SUB2API_PROFILE_FIELDS.filter((field) => field !== "fingerprintPoolPolicies" && (
        JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null)
      ));
      if (fields.length) targets.push({ planType, profileId, fields });
    }
    return targets;
  }

  // A cleared profile value means "keep whatever the account already has" on
  // every other write path, so a save never clears these fields remotely either.
  function unsyncableSub2ApiProfileFields(accountConfig, fields) {
    return fields.filter((field) => {
      if (field === "groupIds") return !accountConfig.groupIds.length;
      if (field === "proxyId") return ["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode) || !accountConfig.proxyId || accountConfig.proxyId === SUB2API_PROXY_BALANCED;
      if (["concurrency", "loadFactor", "priority"].includes(field)) return accountConfig[field] === null;
      if (field === "accountNameTemplate") return !accountConfig.accountNameTemplate;
      if (field === "modelWhitelist") return !accountConfig.modelWhitelist.length;
      return false;
    });
  }

  async function writePoolAccount(config, account, body, { profile = false } = {}) {
    const id = normalizeSub2ApiAccountId(account.id);
    return modelFingerprint.poolAccountUpdate(sub2ApiAccountEmail(account), id, monitorBackendIdentity(config), body,
      update => (profile ? requestProfileSync : requestSub2Api)(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(update) }),
      { updateBase: profile, planType: normalizePlanType(body.plan_type || body.credentials?.plan_type || normalizeSub2ApiExtra(body.extra).plan_type
        || extractPlanTypeFromAccount(account, { preferJwt: false })) });
  }

  async function buildSub2ApiProfileSyncUpdate(remoteAccount, accountConfig, fields) {
    const changed = new Set(fields);
    const body = {};
    if (changed.has("groupIds")) body.group_ids = fingerprintGroupIds(accountConfig, remoteAccount, accountConfig.groupIds, remoteAccount);
    if (changed.has("proxyId")) Object.assign(body, await sub2ApiProxyFieldsForAccount(accountConfig, sub2ApiAccountEmail(remoteAccount), remoteAccount));
    if (changed.has("concurrency")) body.concurrency = accountConfig.concurrency;
    if (changed.has("loadFactor")) body.load_factor = accountConfig.loadFactor;
    if (changed.has("priority") && !accountConfig.importDatePriority?.enabled) body.priority = accountConfig.priority;
    if (changed.has("importDatePriority") && !accountConfig.importDatePriority?.enabled && accountConfig.priority !== null) body.priority = accountConfig.priority;
    if (changed.has("accountNameTemplate")) {
      const accountName = renderSub2ApiAccountName(accountConfig.accountNameTemplate, remoteAccount);
      if (accountName) body.name = accountName;
    }
    const resetCreditChanged = ["autoResetCreditEnabled", "autoResetCredit5hThresholdPercent", "autoResetCredit7dThresholdPercent"].some((field) => changed.has(field));
    if (changed.has("codexFingerprintMode") || changed.has("wsMode") || resetCreditChanged) {
      const originalExtra = normalizeSub2ApiExtra(remoteAccount.extra);
      body.extra = changed.has("codexFingerprintMode") || changed.has("wsMode")
        ? buildSub2ApiAccountExtra(originalExtra, accountConfig)
        : { ...originalExtra };
      delete body.extra.codex_auto_reset_credit_state;
      if (resetCreditChanged) {
        body.extra.auto_reset_credit_enabled = accountConfig.autoResetCreditEnabled === true;
        body.extra.auto_reset_credit_5h_threshold = accountConfig.autoResetCredit5hThresholdPercent / 100;
        body.extra.auto_reset_credit_7d_threshold = accountConfig.autoResetCredit7dThresholdPercent / 100;
      } else {
        for (const key of ["auto_reset_credit_enabled", "auto_reset_credit_5h_threshold", "auto_reset_credit_7d_threshold"]) {
          if (Object.hasOwn(originalExtra, key)) body.extra[key] = originalExtra[key];
          else delete body.extra[key];
        }
      }
      if (remoteAccount.parent_account_id != null) {
        for (const key of ["auto_reset_credit_enabled", "auto_reset_credit_5h_threshold", "auto_reset_credit_7d_threshold"]) delete body.extra[key];
      }
    }
    if (changed.has("modelWhitelist")) {
      body.credentials = {
        ...(remoteAccount.credentials && typeof remoteAccount.credentials === "object" ? remoteAccount.credentials : {}),
        model_mapping: Object.fromEntries(accountConfig.modelWhitelist.map((model) => [model, model])),
      };
    }
    return body;
  }

  /**
   * Push changed profile parameters to every pool account whose PlanType is
   * bound to the edited profile. Only the changed fields are written, so
   * per-account adjustments to other fields (for example a manually edited
   * priority) survive unrelated profile edits. The settings are already saved
   * when this runs; failures are reported back instead of failing the save.
   */
  async function syncSub2ApiProfileChanges(config, targets, profileState) {
    if (!targets.length) return null;
    const syncTargets = [];
    for (const target of targets) {
      const profile = profileState.profiles.get(target.profileId);
      const accountConfig = await resolveSub2ApiWriteConfig(profileConfig(profile, config));
      const skipped = unsyncableSub2ApiProfileFields(accountConfig, target.fields);
      syncTargets.push({ ...target, accountConfig, fields: target.fields.filter((field) => !skipped.includes(field)), skipped });
    }
    const fields = [...new Set(syncTargets.flatMap((target) => target.fields))];
    const skippedFields = [...new Set(syncTargets.flatMap((target) => target.skipped))];
    const result = {
      planTypes: syncTargets.map((target) => target.planType),
      fields,
      fieldLabels: fields.map((field) => SUB2API_PROFILE_FIELD_LABELS[field] || field),
      skippedFields,
      skippedFieldLabels: skippedFields.map((field) => SUB2API_PROFILE_FIELD_LABELS[field] || field),
      matched: 0,
      updated: 0,
      failed: 0,
      incomplete: false,
      error: null,
    };
    const pushTargets = new Map(syncTargets
      .filter((target) => target.fields.length)
      .map((target) => [target.planType.toLowerCase(), target]));
    if (!pushTargets.size) return result;
    if (!config?.baseUrl || !config?.adminApiKey) {
      result.error = "尚未配置 Sub2API 后端地址和管理员 API Key";
      return result;
    }

    let listing;
    try {
      listing = await listSub2ApiAccounts(config, { withMeta: true });
    } catch (error) {
      result.error = String(error?.message || error).slice(0, 500);
      return result;
    }
    result.incomplete = !listing.complete;
    const work = [];
    for (const account of listing.accounts) {
      if (accountSyncBlocked(account)) continue;
      const accountId = normalizeSub2ApiAccountId(account?.id);
      const planType = normalizePlanType(extractPlanTypeFromAccount(account, { preferJwt: false }) || "");
      const target = planType ? pushTargets.get(planType.toLowerCase()) : null;
      if (accountId && target) work.push({ accountId, account, target });
    }
    result.matched = work.length;

    let cursor = 0;
    const worker = async () => {
      while (cursor < work.length && !shuttingDown) {
        const { accountId, account, target } = work[cursor];
        cursor += 1;
        try {
          const body = await buildSub2ApiProfileSyncUpdate(account, target.accountConfig, target.fields);
          if (!Object.keys(body).length || accountSyncBlocked(account)) continue;
          await writePoolAccount(config, account, body, { profile: true });
          result.updated += 1;
        } catch (error) {
          result.failed += 1;
          result.error ||= String(error?.message || error).slice(0, 500);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(consoleSettings.current.monitoringSettings.profileSyncConcurrency, work.length) }, worker));
    if (result.updated) invalidateSub2ApiAccountStatusCache();
    return result;
  }

  async function updateSub2ApiAccountFromProfile(globalConfig, remoteAccount, profile) {
    if (accountSyncBlocked(remoteAccount)) return false;
    const accountId = normalizeSub2ApiAccountId(remoteAccount?.id);
    if (!accountId) return false;
    const accountConfig = await resolveSub2ApiWriteConfig(profileConfig(profile, globalConfig));
    const body = {};
    if (Array.isArray(accountConfig.groupIds) && accountConfig.groupIds.length) body.group_ids = fingerprintGroupIds(accountConfig, remoteAccount, accountConfig.groupIds, remoteAccount);
    const email = sub2ApiAccountEmail(remoteAccount);
    if (!findJobByEmail(email)?.proxyMoveFromIds?.length) {
      Object.assign(body, await sub2ApiProxyFieldsForAccount(accountConfig, email, remoteAccount));
    }
    if (accountConfig.concurrency !== null) body.concurrency = accountConfig.concurrency;
    if (accountConfig.loadFactor !== null) body.load_factor = accountConfig.loadFactor;
    if (accountConfig.priority !== null && !accountConfig.importDatePriority?.enabled) body.priority = accountConfig.priority;
    const accountName = renderSub2ApiAccountName(accountConfig.accountNameTemplate, remoteAccount);
    if (accountName) body.name = accountName;
    body.extra = buildSub2ApiAccountExtra(remoteAccount.extra, accountConfig, remoteAccount);
    if (accountConfig.modelWhitelist.length) {
      body.credentials = {
        ...(remoteAccount.credentials && typeof remoteAccount.credentials === "object" ? remoteAccount.credentials : {}),
        model_mapping: Object.fromEntries(accountConfig.modelWhitelist.map((model) => [model, model])),
      };
    }
    if (accountSyncBlocked(remoteAccount)) return false;
    await writePoolAccount(globalConfig, remoteAccount, body, { profile: true });
    return true;
  }

  async function buildSub2ApiAccountUpdate(localAccount, accountConfig, remoteAccount = {}) {
    const remarkJob = findJobByEmail(sub2ApiAccountEmail(localAccount));
    // Routine uploads/workspace changes must not overwrite a newer pool edit.
    // Explicit local changes remain pending until their notes write succeeds.
    const remark = remarkJob ? (remarkJob.remarkSyncPending ? pendingPoolRemark(remarkJob, remoteAccount) : undefined) : localAccount.notes;
    const remoteCredentials = remoteAccount?.credentials && typeof remoteAccount.credentials === "object"
      ? remoteAccount.credentials
      : {};
    const localCredentials = localAccount?.credentials && typeof localAccount.credentials === "object"
      ? localAccount.credentials
      : {};
    const credentials = {
      // Keep fields managed by Sub2API (usage snapshots, error metadata, or
      // provider-specific values) while letting the freshly selected workspace
      // OAuth bundle replace the credential values.
      ...remoteCredentials,
      ...localCredentials,
    };
    const targetPlanType = normalizePlanType(
      localAccount?.plan_type
        || localCredentials.plan_type
        || localAccount?.extra?.plan_type
        || extractPlanTypeFromAccount(localAccount, { preferJwt: false })
        || "",
    );
    if (targetPlanType) credentials.plan_type = targetPlanType;
    if (accountConfig.modelWhitelist.length) {
      credentials.model_mapping = Object.fromEntries(accountConfig.modelWhitelist.map((model) => [model, model]));
    }
    // Sub2API deployments may serialize `extra` as a JSON string. Normalize
    // both sides before merging so usage snapshots and provider metadata do
    // not disappear when a workspace switch updates the credentials.
    const remoteExtra = normalizeSub2ApiExtra(remoteAccount?.extra);
    const localExtra = normalizeSub2ApiExtra(localAccount?.extra);
    const mergedExtra = { ...remoteExtra, ...localExtra };
    if (targetPlanType) mergedExtra.plan_type = targetPlanType;
    const extra = buildSub2ApiAccountExtra(mergedExtra, accountConfig, remoteAccount);
    const accountId = normalizeSub2ApiAccountId(remoteAccount?.id || localAccount?.id);
    const accountName = renderSub2ApiAccountName(accountConfig.accountNameTemplate, {
      ...localAccount,
      id: accountId || localAccount?.id,
    });
    return {
      credentials,
      extra,
      ...(remark !== undefined ? { notes: remark } : {}),
      ...(targetPlanType ? { plan_type: targetPlanType } : {}),
      ...(accountName ? { name: accountName } : {}),
      ...(accountConfig.groupIds.length
        ? { group_ids: fingerprintGroupIds(accountConfig, localAccount, accountConfig.groupIds, remoteAccount) }
        : { group_ids: sub2ApiAccountGroupIds(remoteAccount) }),
      ...await sub2ApiProxyFieldsForAccount(accountConfig, sub2ApiAccountEmail(localAccount), remoteAccount),
      ...(accountConfig.concurrency !== null ? { concurrency: accountConfig.concurrency } : {}),
      ...(accountConfig.loadFactor !== null ? { load_factor: accountConfig.loadFactor } : {}),
      ...(accountConfig.priority !== null && !accountConfig.importDatePriority?.enabled ? { priority: accountConfig.priority } : {}),
    };
  }

  async function sub2ApiProxyFieldsForAccount(accountConfig, email, remoteAccount = {}) {
    if (accountAutomationBlocked(email)) return { proxy_id: 0 };
    const reset = accountSessionResets.get(email);
    if (sessionResetBlocksAutomation(reset)) return { proxy_id: reset.proxyId || 0 };
    if (consoleSettings.current.accountProxyMode === "plan") {
      const job = findJobByEmail(email);
      return hasPlanProxyBinding(job) ? { proxy_id: normalizeStoredProxyId(job.assignedProxyId) || 0 } : {};
    }
    if (consoleSettings.current.accountProxyMode !== "sub2api") {
      const fields=sub2ApiProxyFields(accountConfig);
      if(fields.proxy_id && Number(remoteAccount.proxy_id)!==Number(fields.proxy_id) && Number(findJobByEmail(email)?.assignedProxyId)!==Number(fields.proxy_id)) {
        const config = accountConfig.baseUrl ? accountConfig : sub2ApiSettingsConfig;
        await refreshProxyReuseActivity(config);
        const state = consoleSettings.current.proxyReuseCooldown.enabled ? await getSub2ApiProxyState(config, Number(fields.proxy_id)) : null;
        const proxy = state?.proxy ? normalizeSub2ApiProxyList([state.proxy])[0] : Number(fields.proxy_id);
        if (allocationBlocked(config,proxy)) throw httpError(409,"方案代理处于冷却或已停止新分配");
      }
      return fields;
    }
    const job = findJobByEmail(email);
    if (job?.manualProxyBinding) return { proxy_id: normalizeStoredProxyId(job.assignedProxyId) || 0 };
    const assignedProxyId = normalizeStoredProxyId(job?.assignedProxyId)
      || normalizeStoredProxyId(remoteAccount.proxy_id);
    if (!assignedProxyId) return Object.hasOwn(remoteAccount, "proxy_id") && Number(remoteAccount.proxy_id) === 0
      ? { proxy_id: 0 }
      : {};
    return { proxy_id: assignedProxyId };
  }

  function normalizeAccountRemark(value) {
    if (typeof value !== "string") throw httpError(400, "备注必须是文本");
    const editable = value.replace(/\n?\[接码固定成本\][\s\S]*?\[\/接码固定成本\]/g, "");
    if (editable.length > 2000 || value.includes("\u0000")) throw httpError(400, "备注最多 2000 字，不能包含空字符");
    return value;
  }

  function accountWithRemark(account, job) {
    return { ...account, notes: job.remark || "" };
  }

  function restoredRemarkState(metadata) {
    return {
      accountTagsCleared: metadata.account_tags_cleared === true,
      remarkTagsOnly: metadata.remark_tags_only === true,
      remarkSyncPending: metadata.remark_sync_pending === true,
      remarkSyncBackend: typeof metadata.remark_sync_backend === "string" ? metadata.remark_sync_backend : null,
      remarkRemoteSnapshot: metadata.remark_remote_snapshot && typeof metadata.remark_remote_snapshot === "object" ? metadata.remark_remote_snapshot : {},
      remarkRevision: metadata.remark_revision || null,
    };
  }

  function restoredAccountFinance(metadata) {
    return { accountBaseCostCny: restoredAccountCost(metadata.account_base_cost_cny ?? metadata.account_cost_cny),
      accountCostCny: restoredAccountCost(metadata.account_cost_cny),
      accountCostUpdatedAt: Number.isFinite(Date.parse(metadata.account_cost_updated_at)) ? metadata.account_cost_updated_at : null };
  }

  function validateAccountCostFloor(email, cost) {
    const fixedCost = smsExpenses.total(email);
    if (Math.round(cost * 100) < Math.round(fixedCost * 100)) throw httpError(400, `账号总成本不能低于固定接码成本 ¥${fixedCost.toFixed(2)}`);
    return fixedCost;
  }

  async function updateJobAccountCost(job, cost) {
    const matching = [...jobs.values()].filter(item => item.email.toLowerCase() === job.email.toLowerCase());
    const fixedCost = validateAccountCostFloor(job.email, cost);
    const before = matching.map(item => ({ item, cost: item.accountCostCny, base: item.accountBaseCostCny, at: item.accountCostUpdatedAt }));
    const at = new Date(Math.max(Date.now(), ...matching.map(item => (Date.parse(item.accountCostUpdatedAt) || 0) + 1))).toISOString();
    try {
      for (const item of matching) { item.accountCostCny = cost; item.accountBaseCostCny = (Math.round(cost * 100) - Math.round(fixedCost * 100)) / 100; item.accountCostUpdatedAt = at; }
      await Promise.all(matching.map(saveJobMetadata));
      const entry = matching.find(item => item.resultSaved || getSub2ApiAccountStatusForJob(item).inPool);
      if (entry) book.expense("account", entry.email.toLowerCase(), entry.createdAt, cents(entry.accountBaseCostCny ?? cost));
    } catch (error) {
      for (const old of before) { old.item.accountCostCny = old.cost; old.item.accountBaseCostCny = old.base; old.item.accountCostUpdatedAt = old.at; }
      await Promise.allSettled(matching.map(saveJobMetadata));
      throw error;
    }
  }

  async function updateJobRemark(job, value, tags = null) {
    const remark = smsExpenses.remark(job.email, normalizeAccountRemark(value));
    const previousTags = readAccountTags(job.remark, job.accountTagsCleared);
    const matching = [...jobs.values()].filter((item) => item.email.toLowerCase() === job.email.toLowerCase());
    const updates = matching.map(item => ({
      item,
      nextRemark: tags && item !== job ? normalizeAccountRemark(writeAccountTags(item.remark || "", tags)) : remark,
    }));
    await Promise.all(updates.map(async ({ item, nextRemark }) => {
      // A pending full-note edit still owns the entire next pool write.
      item.remarkTagsOnly = Boolean(tags && (!item.remarkSyncPending || item.remarkTagsOnly));
      if (tags) item.accountTagsCleared = !Object.values(tags).some(Boolean);
      item.remark = nextRemark;
      item.remarkRevision = crypto.randomUUID();
      item.remarkSyncPending = true;
      touch(item);
      await saveJobMetadata(item);
    }));
    const sync = await synchronizeSub2ApiRemark(job);
    await refreshPoolRuleAfterRemark(job, previousTags);
    return sync;
  }

  async function refreshPoolRuleAfterRemark(job, previousTags) {
    const currentTags = readAccountTags(job.remark, job.accountTagsCleared);
    if (previousTags.validity !== currentTags.validity) {
      await modelFingerprint.refreshPoolNumbers(job.email);
    }
  }

  function pendingPoolRemark(job, account) {
    if (!job.remarkTagsOnly) return job.remark || "";
    if (!Object.hasOwn(account, "notes")) return undefined;
    return normalizeAccountRemark(writeAccountTags(account.notes ?? "", readAccountTags(job.remark, job.accountTagsCleared)));
  }

  async function synchronizeSub2ApiRemark(job, context = {}) {
    const config = context.config || sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    const result = { configured: Boolean(config?.baseUrl && config?.adminApiKey), matched: 0, updated: 0, failed: 0, error: null };
    if (!result.configured || accountAutomationBlocked(job.email)) return result;
    const revision = job.remarkRevision;
    try {
      const listing = context.listing || await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("Sub2API 账号列表不完整，备注已保存在本地，请重试同步");
      const matching = new Map(listing.accounts
        .filter((account) => sub2ApiAccountEmail(account) === job.email.toLowerCase())
        .map((account) => [normalizeSub2ApiAccountId(account.id), account])
        .filter(([id]) => id));
      result.matched = matching.size;
      const backend = monitorBackendIdentity(config);
      const snapshot = job.remarkSyncBackend === backend ? job.remarkRemoteSnapshot || {} : {};
      let latestRemoteEdit;
      for (const [id, account] of matching) {
        if (accountSyncBlocked(account)) continue;
        try {
          const notes = pendingPoolRemark(job, account);
          if (notes === undefined) throw new Error("号池未返回原备注，标签已保存在本地");
          // A pool operator may edit free text between the last poll and this
          // tag click. Reflect that edit locally if both sides shared a base.
          if (job.remarkTagsOnly && Object.hasOwn(snapshot, id) && snapshot[id] !== (account.notes ?? "")
            && notes !== job.remark && pendingPoolRemark(job, { notes: snapshot[id] }) === job.remark) {
            const time = Date.parse(account.updated_at) || 0;
            if (!latestRemoteEdit || time >= latestRemoteEdit.time) latestRemoteEdit = { time, notes };
          }
          if (notes === account.notes) continue;
          await requestProfileSync(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, {
            method: "PUT", body: JSON.stringify({ notes }),
          });
          result.updated += 1;
          account.notes = notes;
        } catch (error) {
          result.failed += 1;
          result.error ||= String(error?.message || error).slice(0, 500);
        }
      }
      if (result.matched && !result.failed && job.remarkRevision === revision) {
        const previousRemark = job.remark;
        await Promise.all([...jobs.values()].filter((item) => item.email.toLowerCase() === job.email.toLowerCase()).map(async (item) => {
          if (latestRemoteEdit && item.remark === previousRemark) { item.remark = latestRemoteEdit.notes; touch(item); }
          item.remarkSyncPending = false;
          item.remarkTagsOnly = false;
          item.remarkSyncBackend = backend;
          item.remarkRemoteSnapshot = Object.fromEntries([...matching].map(([id, account]) => [id, account.notes ?? ""]));
          await saveJobMetadata(item);
        }));
      }
      if (result.updated) invalidateSub2ApiAccountStatusCache();
    } catch (error) {
      result.error = String(error?.message || error).slice(0, 500);
    }
    return result;
  }

  async function pullSub2ApiRemarks(listing, config, versions) {
    const backend = monitorBackendIdentity(config);
    const grouped = new Map();
    for (const account of listing.accounts) {
      const email = sub2ApiAccountEmail(account);
      if (!email || !normalizeSub2ApiAccountId(account.id)) continue;
      if (!grouped.has(email)) grouped.set(email, []);
      grouped.get(email).push(account);
    }
    for (const [email, remote] of grouped) {
      // Status refresh can run inside a workspace/delete operation holding this
      // same lock. Defer busy accounts until the next refresh instead of nesting.
      if (emailJobLocks.has(email) || accountAutomationBlocked(email)) continue;
      await withEmailJobLock(email, async () => {
        const job = findJobByEmail(email);
        if (!job || job.remarkRevision !== versions.get(job.id)) return;
        const previousTags = readAccountTags(job.remark, job.accountTagsCleared);
        if (job.remarkSyncPending) {
          await synchronizeSub2ApiRemark(job, { listing, config });
          await refreshPoolRuleAfterRemark(job, previousTags);
          return;
        }
        const candidates = remote.filter((account) => Object.hasOwn(account, "notes") && (typeof account.notes === "string" || account.notes === null));
        if (!candidates.length) return;
        const snapshot = job.remarkSyncBackend === backend ? job.remarkRemoteSnapshot || {} : {};
        const changed = candidates.filter((account) => snapshot[account.id] !== (account.notes ?? ""));
        // Prefer records changed since the last snapshot, then the latest remote
        // timestamp; ID makes conflicts deterministic when timestamps are absent.
        const source = (changed.length ? changed : candidates).sort((left, right) =>
          (Date.parse(right.updated_at || "") || 0) - (Date.parse(left.updated_at || "") || 0)
          || String(left.id).localeCompare(String(right.id), "en", { numeric: true })
        )[0];
        const remark = smsExpenses.remark(job.email, !changed.length && Object.keys(snapshot).length ? job.remark || "" : source.notes ?? "");
        const nextSnapshot = Object.fromEntries(candidates.map((account) => [account.id, account.notes ?? ""]));
        const matching = [...jobs.values()].filter((item) => item.email.toLowerCase() === email);
        await Promise.all(matching.map(async (item) => {
          if (item.remark === remark && item.remarkSyncBackend === backend && JSON.stringify(item.remarkRemoteSnapshot) === JSON.stringify(nextSnapshot)) return;
          item.remark = remark;
          item.remarkSyncBackend = backend;
          item.remarkRemoteSnapshot = nextSnapshot;
          touch(item);
          await saveJobMetadata(item);
        }));
        await refreshPoolRuleAfterRemark(job, previousTags);
      });
    }
  }

  /**
   * Update existing pool records after a workspace switch, retaining remote
   * IDs and updating historical duplicates matched by email without creation.
   */
  async function synchronizeSub2ApiWorkspaceAccount(job) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    if (!config?.baseUrl || !config?.adminApiKey) {
      return { configured: false, matched: 0, updated: 0, accountIds: [] };
    }
    const payload = await buildSub2ApiUploadPayload([job]);
    const localAccount = payload.accounts.find((account) => sub2ApiAccountEmail(account) === String(job.email || "").trim().toLowerCase())
      || payload.accounts[0];
    if (!localAccount?.credentials) throw new Error("授权文件中没有可同步的账号凭据");

    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) throw new Error("Sub2API 账号列表不完整，已停止工作空间同步以避免写错账号");
    const email = sub2ApiAccountEmail(localAccount) || String(job.email || "").trim().toLowerCase();
    const matches = listing.accounts.filter((account) => sub2ApiAccountEmail(account) === email);
    if (!matches.length) {
      invalidateSub2ApiAccountStatusCache();
      return { configured: true, matched: 0, updated: 0, accountIds: [] };
    }

    const profileState = snapshotSub2ApiProfileState();
    const accountIds = [];
    for (const remoteAccount of matches) {
      const accountId = normalizeSub2ApiAccountId(remoteAccount?.id);
      if (!accountId) continue;
      const accountConfig = await resolveSub2ApiWriteConfig(resolveSub2ApiConfigForAccount(config, localAccount, profileState));
      const accountUpdate = await buildSub2ApiAccountUpdate(localAccount, accountConfig, remoteAccount);
      await writePoolAccount(config, remoteAccount, accountUpdate);
      accountIds.push(accountId);
    }
    if (accountIds.length) invalidateSub2ApiAccountStatusCache();
    return { configured: true, matched: matches.length, updated: accountIds.length, accountIds };
  }

  function createSub2ApiAutoRepairOperation(config, accounts, profileState = snapshotSub2ApiProfileState()) {
    const validAccounts = accounts.filter((account) => {
      const id = Number(account?.id);
      return Number.isSafeInteger(id) && id > 0;
    });
    return {
      accountIds: validAccounts.map((account) => Number(account.id)),
      accounts: validAccounts,
      backend: monitorBackendIdentity(config),
      config,
      profileState,
      startedAt: new Date().toISOString(),
    };
  }

  async function retryPendingSub2ApiUploads(config, summary, profileState = snapshotSub2ApiProfileState()) {
    const backend = monitorBackendIdentity(config);
    const legacyBackend = legacyMonitorBackendIdentity(config);
    for (const candidate of listUniqueJobs().filter(job => !inspectionPaused(job.email) && job.autoRepairPendingAccountIds?.length)) {
      await withEmailJobLock(candidate.email, async () => {
        const job = findJobByEmail(candidate.email);
        const pendingIds = [...new Set(job?.autoRepairPendingAccountIds || [])]
          .map(Number)
          .filter((id) => Number.isSafeInteger(id) && id > 0);
        if (
          !job
          || pendingIds.length === 0
          || ![backend, legacyBackend].includes(job.autoRepairPendingBackend)
          || !job.resultSaved
          || job.status !== "completed"
          || job.autoRepairOperation
          || sessionResetAutomationPaused(job.email)
          || isAutoRepairCoolingDown(job)
        ) return;
        const accounts = [];
        const missingIds = [];
        const expectedEmail = String(job.email || "").trim().toLowerCase();
        try {
          for (const accountId of pendingIds) {
            const account = await getSub2ApiAccount(config, accountId);
            const remoteEmail = account && sub2ApiAccountEmail(account);
            if (account && remoteEmail === expectedEmail) accounts.push(account);
            else {
              missingIds.push(accountId);
              if (account) {
                appendJobLog(job, `[monitor] 待重传账号 ${accountId} 的邮箱与任务不一致，已停止更新以避免覆盖错误账号。\n`);
              }
            }
          }
        } catch (error) {
          job.autoRepairLastAttemptAt = new Date().toISOString();
          job.autoRepairLastError = String(error?.message || error).slice(0, 500);
          appendJobLog(job, `[monitor] 读取待重传的 Sub2API 账号失败：${job.autoRepairLastError}。\n`);
          touch(job);
          await saveJobMetadata(job);
          return;
        }

        if (missingIds.length) {
          const missing = new Set(missingIds);
          job.autoRepairPendingAccountIds = pendingIds.filter((id) => !missing.has(id));
          appendJobLog(job, `[monitor] ${missingIds.length} 条待重传账号已从 Sub2API 删除，已停止重试。\n`);
        }
        if (!accounts.length) {
          job.autoRepairPendingBackend = null;
          job.autoRepairLastError = null;
          touch(job);
          await saveJobMetadata(job);
          return;
        }

        job.autoRepairOperation = createSub2ApiAutoRepairOperation(config, accounts, profileState);
        job.autoRepairLastAttemptAt = new Date().toISOString();
        appendJobLog(job, `[monitor] 正在重传 ${accounts.length} 条上次未完成的 Sub2API 更新，不重复登录。\n`);
        if (await finishSub2ApiAutoRepairSuccess(job)) summary.updated += accounts.length;
      });
    }
  }

  async function getSub2ApiAccount(config, accountId) {
    try {
      const payload = await requestSub2Api(config, `/api/v1/admin/accounts/${accountId}`);
      const account = payload?.data && typeof payload.data === "object" ? payload.data : payload;
      if (!account || normalizeSub2ApiAccountId(account.id) !== normalizeSub2ApiAccountId(accountId)) {
        throw new Error(`Sub2API 账号 ${accountId} 返回数据不完整`);
      }
      return account;
    } catch (error) {
      if (error?.remoteStatus === 404) return null;
      throw error;
    }
  }

  function sub2ApiAccountEmail(account) {
    const direct = [
      account?.email,
      account?.account_email,
      account?.credentials?.email,
      account?.credentials?.account_email,
      account?.extra?.email,
    ]
      .map((value) => String(value || "").trim().toLowerCase())
      .find(isEmail);
    if (direct) return accountLoginEmails.key(direct);
    const match = String(account?.name || "").toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    return match && isEmail(match[0]) ? accountLoginEmails.key(match[0]) : null;
  }

  async function loadSub2ApiAccountStatus({ forceRefresh = false } = {}) {
    if (forceRefresh) boundProxyCatalog.fetchedAt = 0;
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    if (!config?.baseUrl || !config?.adminApiKey) {
      sub2ApiAccountStatusCache = { backend: null, fetchedAt: null, accounts: new Map() };
      return sub2ApiAccountStatusCache;
    }
    const backend = monitorBackendIdentity(config);
    const cacheAge = sub2ApiAccountStatusCache.fetchedAt
      ? Date.now() - Date.parse(sub2ApiAccountStatusCache.fetchedAt)
      : Number.POSITIVE_INFINITY;
    if (!forceRefresh && sub2ApiAccountStatusCache.backend === backend && cacheAge < consoleSettings.current.monitoringSettings.accountStatusIntervalSeconds * 1000) {
      return sub2ApiAccountStatusCache;
    }
    if (sub2ApiAccountStatusPromise) return sub2ApiAccountStatusPromise;
    sub2ApiAccountStatusPromise = (async () => {
      const versions = new Map([...jobs.values()].map((job) => [job.id, job.remarkRevision]));
      const observation = ++proxyObservationSequence;
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("Sub2API 账号列表不完整，已保留本地备注和状态");
      const remoteAccounts = listing.accounts;
      const proxies = await listSub2ApiProxies(config).catch(() => null);
      if (proxies) observePoolBindings(config, observation, remoteAccounts, new Map(proxies.map(proxy => [proxy.id, proxy])));
      await importSub2ApiPoolOnlyAccounts(remoteAccounts);
      await reconcileSub2ApiAccountBans(config, remoteAccounts);
      await reconcileSessionResetPoolPauses(config, remoteAccounts);
      await syncImportDatePriorities(config, listing);
      await pullSub2ApiRemarks(listing, config, versions);
      const accounts = new Map();
      const fetchedAt = new Date().toISOString();
      const previousAccounts = sub2ApiAccountStatusCache.backend === backend
        ? sub2ApiAccountStatusCache.accounts
        : new Map();
      for (const remoteAccount of remoteAccounts) {
        const email = sub2ApiAccountEmail(remoteAccount);
        const accountId = normalizeSub2ApiAccountId(remoteAccount?.id);
        if (!email || !accountId) continue;
        const groupIds = sub2ApiAccountGroupIds(remoteAccount);
        const enabled = sub2ApiAccountSchedulable(remoteAccount);
        const rateLimit = accountRateLimit(remoteAccount);
        const priority = sub2ApiAccountPriority(remoteAccount);
        const concurrency = sub2ApiAccountConcurrency(remoteAccount);
        const usage = normalizeSub2ApiUsage(remoteAccount, fetchedAt);
        const remoteStatus = String(remoteAccount?.status || "").trim().toLowerCase() || null;
        const current = accounts.get(email);
        const observedUsage = usage;
        if (!current) {
          const remarkJob = findJobByEmail(email);
          accounts.set(email, {
            email,
            remark: remarkJob?.remark ?? null,
            accountTags: remarkJob ? readAccountTags(remarkJob.remark, remarkJob.accountTagsCleared) : null,
            accountIds: [accountId],
            proxyIds: [normalizeStoredProxyId(remoteAccount.proxy_id)].filter(Boolean),
            groupIds,
            enabled,
            priority,
            concurrency,
            planType: extractPlanTypeFromAccount(remoteAccount, { preferJwt: false }) || null,
            remoteStatus,
            remoteErrors: [poolAccountError(remoteAccount)].filter(Boolean),
            rateLimited: rateLimit.limited,
            quotaRestricted: usageRestricted(observedUsage),
            rateLimitUntil: rateLimit.limited ? rateLimit.until : null,
            usage: observedUsage,
            fetchedAt,
          });
          continue;
        }
        current.accountIds = [...new Set([...current.accountIds, accountId])];
        current.proxyIds = [...new Set([...current.proxyIds, normalizeStoredProxyId(remoteAccount.proxy_id)].filter(Boolean))];
        current.groupIds = [...new Set([...current.groupIds, ...groupIds])];
        current.enabled = mergeSub2ApiBoolean(current.enabled, enabled);
        current.rateLimited ||= rateLimit.limited;
        current.quotaRestricted ||= usageRestricted(observedUsage);
        if (rateLimit.limited && rateLimit.until && (!current.rateLimitUntil || rateLimit.until > current.rateLimitUntil)) current.rateLimitUntil = rateLimit.until;
        current.priority = mergeSub2ApiPriority(current.priority, priority);
        // Different remote rows must not silently display one row's setting as
        // the shared concurrency. Editing this field updates every associated row.
        if (current.concurrency !== concurrency) current.concurrency = null;
        current.planType ||= extractPlanTypeFromAccount(remoteAccount, { preferJwt: false }) || null;
        if (remoteStatus === "error") current.remoteStatus = "error";
        else current.remoteStatus ||= remoteStatus;
        const remoteError = poolAccountError(remoteAccount);
        if (remoteError) current.remoteErrors.push(remoteError);
        current.usage = mergeSub2ApiUsage(current.usage, usage);
      }
      for (const [email, entry] of accounts) {
        const previous = previousAccounts.get(email);
        const sameIds = previous && [...entry.accountIds].sort().join(",") === [...previous.accountIds].sort().join(",");
        const cached = sameIds ? previous.usage : usageSnapshots.get(backend, email, entry.accountIds)?.usage;
        entry.usage = mergeSub2ApiUsage(cached, entry.usage);
        if (entry.usage) entry.usage = { ...entry.usage, cacheKey: usageSnapshotKey(backend, email, entry.accountIds) };
        // Preserve restrictions observed on any duplicate pool row; display-cache merging is not an admission override.
        entry.quotaRestricted ||= usageRestricted(entry.usage);
        if (entry.rateLimited || entry.quotaRestricted) await stopUnavailableCodexChecks(email, entry.rateLimited ? "429 限流" : "达到用量限额");
      }
      const state = { backend, fetchedAt, accounts };
      sub2ApiAccountStatusCache = state;
      pendingCodexBlocks.clear();
      for (const [email, pause] of pausedCodexChecks) {
        const job = findJobByEmail(email);
        if (pause.backend !== backend || accountAutomationBlocked(email)) { pausedCodexChecks.delete(email); continue; }
        if (!job || !codexMonitoringAllowed(job)) continue;
        pausedCodexChecks.delete(email);
        appendJobLog(job, "[codex-status] 限额或限流已解除，按原开关恢复检测；手动关闭的项目保持关闭。\n");
        overloadMonitor.trigger(); overloadCooldown.trigger(); modelFingerprint.trigger();
      }
      for (const job of jobs.values()) if (!codexMonitoringAllowed(job) && !(modelFingerprint.isManualCheck(job.email) && manualFingerprintAllowed(job))) modelFingerprint.invalidateAccount(job.email);
      state.usageIds = remoteAccounts.filter(account => account.platform === "openai" && account.type === "oauth" && sub2ApiAccountEmail(account) && !accountSyncBlocked(account))
        .map(account => normalizeSub2ApiAccountId(account.id)).filter(Boolean);
      await persistUsageSnapshots(state, { reconcile: true });
      void synchronizeCachedUsageTotals(config, state).catch(() => {});
      void synchronizeCachedResetCredits(config, state).catch(() => {});
      queueSub2ApiRecovery(listing, config);
      // Policy writes may invalidate the shared cache while snapshots are saved.
      // The caller still needs the complete result of this particular refresh.
      return state;
    })().finally(() => {
      sub2ApiAccountStatusPromise = null;
    });
    return sub2ApiAccountStatusPromise;
  }

  async function synchronizeCachedUsageTotals(config, state, options = {}) {
    const ids = state.usageIds || [];
    if (!config?.baseUrl || !ids.length || monitorBackendIdentity(config) !== state.backend) return;
    const records = await readUsageTotals(config, ids, options);
    if (sub2ApiAccountStatusCache !== state) return;
    const eligible = new Set(ids);
    for (const [email, entry] of state.accounts) {
      if (accountAutomationBlocked(email) || sessionResetAutomationPaused(email) || !entry.accountIds.every(id => eligible.has(id) && records.has(String(id)))) continue;
      entry.usage = { ...entry.usage, cacheKey: usageSnapshotKey(state.backend, email, entry.accountIds),
        totals: mergeUsageTotals(entry.usage?.totals, combineUsageTotals(entry.accountIds, records)) };
    }
    await persistUsageSnapshots(state);
  }

  async function synchronizeCachedResetCredits(config, state, options = {}) {
    const ids = state.usageIds || [];
    if (!config?.baseUrl || !ids.length || monitorBackendIdentity(config) !== state.backend) return;
    const records = await readResetCredits(config, ids, options);
    // A list poll may replace the state while a provider query is still running.
    // Apply only to the same backend and the same eligible remote account IDs.
    const current = sub2ApiAccountStatusCache;
    if (current.backend !== state.backend) return;
    const eligible = new Set(current.usageIds || []);
    for (const [email, entry] of current.accounts) {
      if (accountAutomationBlocked(email) || sessionResetAutomationPaused(email) || !entry.accountIds.every(id => eligible.has(id) && records.has(String(id)))) continue;
      const credits = entry.accountIds.map(id => records.get(String(id))).filter(Boolean).reduce((value, next) => mergeSub2ApiUsage(value, {
        source: "sub2api", resetCredits: next.resetCredits, resetCreditsObserved: true,
        resetCreditsFetchedAt: next.resetCreditsFetchedAt, resetCreditsStale: next.resetCreditsStale,
      }), null);
      if (credits) entry.usage = { ...mergeSub2ApiUsage(entry.usage, credits), cacheKey: usageSnapshotKey(current.backend, email, entry.accountIds) };
    }
    await persistUsageSnapshots(current);
  }

  async function persistUsageSnapshots(state, options) {
    try { await usageSnapshots.update(state.backend, [...state.accounts.values()], options); }
    catch { console.error("[usage-cache] 用量快照写入失败，保留内存数据并等待下次同步。"); }
    void refreshSubscriptionHistory().catch(() => console.error("[subscription-history] 数据同步待重试。"));
  }

  function scheduleAccountDataSync() {
    accountDataSyncGeneration++;
    for (const timer of accountDataSyncTimers) clearTimeout(timer);
    accountDataSyncTimers = [];
    if (shuttingDown) return;
    const generation = accountDataSyncGeneration;
    const schedule = (kind) => {
      if (shuttingDown || generation !== accountDataSyncGeneration) return;
      const seconds = [consoleSettings.current.monitoringSettings.accountStatusIntervalSeconds, consoleSettings.current.monitoringSettings.usageTotalsIntervalSeconds, consoleSettings.current.monitoringSettings.resetCreditsIntervalSeconds][kind];
      const timer = setTimeout(() => {
        if (shuttingDown || generation !== accountDataSyncGeneration) return;
        if (dispatchPaused()) { schedule(kind); return; }
        const operation = (async () => {
          const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
          // Read the upstream last_used_at along with this scheduled usage refresh.
          const state = await loadSub2ApiAccountStatus({ forceRefresh: kind === 1 });
          if (kind === 1) await synchronizeCachedUsageTotals(config, state, { forceRefresh: true });
          if (kind === 2) await synchronizeCachedResetCredits(config, state);
        })().catch(() => {}).finally(() => {
          accountDataSyncOperations.delete(operation);
          schedule(kind);
        });
        accountDataSyncOperations.add(operation);
      }, seconds * 1000);
      timer.unref?.();
      accountDataSyncTimers[kind] = timer;
    };
    // Independent cadences: 25s status + 60s totals must not turn into 75s totals.
    schedule(0); schedule(1); schedule(2);
  }
  function* taskSettingsRuntimeSteps(previous, next, { timeouts, webMonitor, cooldownRule }) {
    if (JSON.stringify(previous.proxyRotation) !== JSON.stringify(next.proxyRotation) || previous.accountProxyMode !== next.accountProxyMode) {
      yield ["proxyRotation", () => proxyRotation.reset()];
    }
    const differs = (...keys) => keys.some(key => previous.monitoringSettings[key] !== next.monitoringSettings[key]);
    const overloadChanged = differs("overloadIntervalSeconds", "overloadConcurrency");
    if (timeouts) yield ["timeouts", () => loginTimeouts.reschedule()];
    if (differs("webSessionScanIntervalSeconds")) yield ["webSessionTick", current => webSessionMonitor.setTickMs(current.monitoringSettings.webSessionScanIntervalSeconds * 1000)];
    if (differs("fingerprintScanIntervalSeconds")) yield ["fingerprintTick", current => modelFingerprint.setTickMs(current.monitoringSettings.fingerprintScanIntervalSeconds * 1000)];
    if (differs("usageTotalsIntervalSeconds", "usageTotalsConcurrency")) yield ["usageTotals", () => readUsageTotals.refreshSettings()];
    if (differs("resetCreditsIntervalSeconds", "resetCreditsConcurrency")) yield ["resetCredits", () => readResetCredits.refreshSettings()];
    if (differs("profileSyncConcurrency")) yield ["profileSync", () => requestProfileSync.drain()];
    if (overloadChanged) {
      yield ["overloadConcurrency", () => overloadMonitor.request.drain()];
      yield ["overloadScan", () => overloadMonitor.trigger()];
    }
    if (differs("overloadCooldownConcurrency")) yield ["cooldownConcurrency", () => overloadCooldown.request.drain()];
    if (differs("accountStatusIntervalSeconds", "usageTotalsIntervalSeconds", "resetCreditsIntervalSeconds")) yield ["accountSync", scheduleAccountDataSync];
    if (webMonitor) yield ["webSessionScan", () => webSessionMonitor.trigger(true)];
    if (cooldownRule || differs("overloadIntervalSeconds", "overloadCooldownConcurrency")) yield ["cooldownScan", () => overloadCooldown.trigger()];
    if (cooldownRule) yield ["overloadRule", () => overloadMonitor.trigger()];
    yield ["taskQueue", scheduleQueuedJobs];
  }

  function invalidateSub2ApiAccountStatusCache() {
    sub2ApiAccountStatusCache = { backend: null, fetchedAt: null, accounts: new Map() };
    boundProxyCatalog.fetchedAt = 0;
  }

  async function importSub2ApiPoolOnlyAccounts(remoteAccounts) {
    await syncCompletedOutputs();
    const knownEmails = new Set([...jobs.values()].map((job) => job.email.toLowerCase()));
    for (const account of remoteAccounts) {
      if (account?.platform !== "openai" || account?.type !== "oauth") continue;
      const email = sub2ApiAccountEmail(account);
      if (!email || knownEmails.has(email) || !normalizeSub2ApiAccountId(account.id)) continue;
      await withEmailJobLock(email, async () => {
        if (findJobByEmail(email)) return false;
        const id = crypto.randomUUID();
        const outputDir = path.join(OUTPUT_ROOT, id);
        const createdAt = new Date().toISOString();
        const planType = extractPlanTypeFromAccount(account, { preferJwt: false }) || null;
        const blockedReason = sub2ApiPermanentAccountFailure(account);
        await fs.mkdir(outputDir, { recursive: true });
        // OAuth tokens stay in the protected export file; status APIs expose only metadata.
        const proxy = !blockedReason && consoleSettings.current.accountProxyMode === "sub2api"
          ? (await assignSub2ApiProxies([{ email, assignedProxyId: normalizeStoredProxyId(account.proxy_id) }])).get(email)
          : null;
        if (account.credentials?.access_token || account.credentials?.refresh_token) {
          const { id: remoteId, ...oauthAccount } = account;
          await fs.writeFile(path.join(outputDir, "sub2api-import-oauth.json"), `${JSON.stringify({
            type: "sub2api-data",
            accounts: [{ ...oauthAccount, credentials: { ...account.credentials, email } }],
          }, null, 2)}\n`, { mode: 0o600 });
        }
        await fs.writeFile(path.join(outputDir, JOB_META_FILENAME), `${JSON.stringify({
          version: 1,
          email,
          remark: typeof account.notes === "string" ? account.notes : "",
          pool_only: true,
          status: blockedReason ? "banned" : "completed",
          auto_repair_blocked: Boolean(blockedReason),
          auto_repair_blocked_reason: blockedReason,
          prompt: "已从 Sub2API 号池同步",
          plan_type: planType,
          login_mode: "manual",
          created_at: createdAt,
          completed_at: createdAt,
          last_operation_at: createdAt,
          last_operation_type: "sub2api_sync",
          assigned_proxy_id: blockedReason ? null : proxy?.id || normalizeStoredProxyId(account.proxy_id),
        }, null, 2)}\n`, { mode: 0o600 });
        if (proxy?.url) await saveStoredLoginCredentials(email, { proxyUrl: proxy.url });
        await syncCompletedOutputs(true);
        knownEmails.add(email);
        return true;
      });
    }
  }

  function publicSub2ApiAccountStatusState(state = sub2ApiAccountStatusCache) {
    const accounts = {};
    for (const [, entry] of state.accounts || []) {
      const status = publicSub2ApiAccountStatusEntry(entry);
      accounts[status.email.toLowerCase()] = status;
    }
    return {
      configured: Boolean(state.backend && state.fetchedAt),
      fetchedAt: state.fetchedAt || null,
      accounts,
    };
  }

  function publicSub2ApiAccountStatusEntry(entry) {
    const blocked = accountAutomationBlocked(entry.email);
    const job = findJobByEmail(entry.email);
    return {
      email: job?.loginEmail || accountLoginEmails.email(entry.email),
      remark: entry.remark ?? null,
      accountId: entry.accountIds?.[0] || null,
      accountIds: [...(entry.accountIds || [])],
      proxyIds: [...(entry.proxyIds || [])],
      boundIps: publicBoundIps(entry.proxyIds || []),
      boundProxies: publicBoundProxies(entry.proxyIds || []),
      inPool: true,
      enabled: entry.enabled ?? null,
      priority: entry.priority ?? null,
      concurrency: entry.concurrency ?? null,
      planType: entry.planType || null,
      groupIds: [...(entry.groupIds || [])],
      remoteStatus: entry.remoteStatus || null,
      remoteErrors: entry.remoteErrors || [],
      rateLimited: entry.rateLimited === true,
      quotaRestricted: entry.quotaRestricted === true || usageRestricted(entry.usage),
      codexStatusEligible: !blocked && !sessionResetAutomationPaused(entry.email) && entry.enabled === true && entry.remoteStatus !== "error" && !entry.rateLimited && !entry.quotaRestricted && !usageRestricted(entry.usage),
      rateLimitUntil: entry.rateLimitUntil || null,
      accountBlocked: blocked,
      accountBlockReason: blocked ? job?.autoRepairBlockedReason || null : null,
      boundProxyStatus: blocked && !job?.banProxyReleasePending ? "unbound" : entry.proxyIds?.length ? "bound" : "direct",
      usage: publicSub2ApiUsage(entry.usage, entry.quotaRestricted),
      fetchedAt: entry.fetchedAt || null,
    };
  }

  function normalizeSub2ApiUsage(account, fallbackFetchedAt = null) {
    const extra = normalizeSub2ApiExtra(account?.extra);
    const primary = normalizeSub2ApiUsageWindow(extra, "5h");
    const secondary = normalizeSub2ApiUsageWindow(extra, "7d");
    const remoteUpdatedAt = normalizeSub2ApiUsageDate(extra.codex_usage_updated_at)
      || normalizeSub2ApiUsageDate(account?.usage_updated_at)
      || normalizeSub2ApiUsageDate(account?.usageUpdatedAt);
    const updatedAt = remoteUpdatedAt || fallbackFetchedAt;
    const creditsRaw = extra.codex_credits_snapshot?.credits;
    const resetCredits = normalizeResetCredits(extra.codex_reset_credit_snapshot, { cached: true });
    const credits = creditsRaw && typeof creditsRaw === "object"
      ? {
          hasCredits: typeof creditsRaw.has_credits === "boolean" ? creditsRaw.has_credits : null,
          unlimited: typeof creditsRaw.unlimited === "boolean" ? creditsRaw.unlimited : null,
          balance: creditsRaw.balance === null || creditsRaw.balance === undefined ? null : String(creditsRaw.balance),
          overageLimitReached: typeof creditsRaw.overage_limit_reached === "boolean" ? creditsRaw.overage_limit_reached : null,
        }
      : null;
    if (!primary && !secondary && !credits && !resetCredits) return null;
    const limitReached = [primary, secondary].some((window) => window?.usedPercent != null && window.usedPercent >= 100)
      ? true
      : [primary, secondary].some(Boolean) ? false : null;
    return {
      source: "sub2api",
      fetchedAt: updatedAt,
      stale: false,
      snapshotTimestamp: remoteUpdatedAt,
      planType: extractPlanTypeFromAccount(account, { preferJwt: false }) || null,
      allowed: limitReached === null ? null : !limitReached,
      limitReached,
      primary,
      secondary,
      credits,
      resetCredits,
      resetCreditsObserved: Object.hasOwn(extra, "codex_reset_credit_snapshot"),
      resetCreditsFetchedAt: normalizeSub2ApiUsageDate(extra.codex_reset_credit_snapshot?.updated_at ?? extra.codex_reset_credit_snapshot?.fetched_at)
        || remoteUpdatedAt || fallbackFetchedAt || updatedAt,
    };
  }

  function normalizeSub2ApiExtra(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string" || value.length > 256_000) return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function publicSub2ApiUsage(usage, quotaRestricted = false) {
    if (!usage || typeof usage !== "object") return null;
    return {
      source: "sub2api",
      cacheKey: usage.cacheKey || null,
      stale: usage.stale === true,
      fetchedAt: usage.fetchedAt || null,
      planType: usage.planType || null,
      allowed: usage.allowed ?? null,
      limitReached: usage.limitReached ?? null,
      ...(quotaRestricted || usageRestricted(usage) ? { quotaRestricted: true } : {}),
      primary: publicSub2ApiUsageWindow(usage.primary),
      secondary: publicSub2ApiUsageWindow(usage.secondary),
      credits: usage.credits ? { ...usage.credits } : null,
      totals: usage.totals ? { ...usage.totals } : null,
      resetCreditsObserved: usage.resetCreditsObserved === true,
      resetCreditsStale: usage.resetCreditsStale === true,
      resetCreditsFetchedAt: usage.resetCreditsFetchedAt || null,
      resetCredits: usage.resetCredits ? normalizeResetCredits({
        available_count: usage.resetCredits.availableCount,
        credits: usage.resetCredits.credits.map((credit) => ({ expires_at: credit.expiresAt })),
      }, { cached: usage.resetCredits.credits.length > 0 }) : null,
    };
  }

  function publicSub2ApiUsageWindow(window) {
    if (!window) return null;
    return { ...window };
  }

  function mergeSub2ApiUsage(current, next, { activeRefresh = false } = {}) {
    if (!current) return next || null;
    if (!next) return current;
    const currentTimestamp = Date.parse(current.snapshotTimestamp || current.fetchedAt || "") || 0;
    const nextTimestamp = Date.parse(next.snapshotTimestamp || next.fetchedAt || "") || 0;
    const currentHasRemoteTimestamp = Boolean(current.snapshotTimestamp);
    const nextHasRemoteTimestamp = Boolean(next.snapshotTimestamp);
    const activeObservation = activeRefresh && Boolean(next.primary || next.secondary || next.credits);
    // Active responses can use whole seconds while the account cache uses
    // milliseconds. Their timestamps overlap within that second; use the new
    // observation, while still rejecting responses from genuinely older seconds.
    const coarseActiveTie = activeObservation && nextHasRemoteTimestamp && nextTimestamp % 1000 === 0
      && nextTimestamp < currentTimestamp && Math.floor(nextTimestamp / 1000) === Math.floor(currentTimestamp / 1000);
    const preferNext = coarseActiveTie || (currentHasRemoteTimestamp !== nextHasRemoteTimestamp
      ? nextHasRemoteTimestamp
      : nextTimestamp >= currentTimestamp);
    const observedTimestamp = activeObservation && preferNext
      ? new Date(Math.max(Date.now(), currentTimestamp, nextTimestamp)).toISOString() : null;
    const primary = preferNext ? (next.primary || current.primary) : (current.primary || next.primary);
    const secondary = preferNext ? (next.secondary || current.secondary) : (current.secondary || next.secondary);
    const creditBefore = preferNext ? current.credits : next.credits;
    const creditAfter = preferNext ? next.credits : current.credits;
    const credits = !creditAfter ? creditBefore : !creditBefore ? creditAfter
      : Object.fromEntries([...new Set([...Object.keys(creditBefore), ...Object.keys(creditAfter)])].map(key => [key, creditAfter[key] ?? creditBefore[key]]));
    const preferNextReset = next.resetCreditsObserved === true && (current.resetCreditsObserved !== true
      || (Date.parse(next.resetCreditsFetchedAt || next.fetchedAt || "") || 0) >= (Date.parse(current.resetCreditsFetchedAt || current.fetchedAt || "") || 0));
    const resetCredits = preferNextReset ? (next.resetCredits ?? current.resetCredits ?? null) : (current.resetCredits ?? next.resetCredits ?? null);
    const resetCreditsStale = preferNextReset ? (!next.resetCredits && Boolean(resetCredits) || next.resetCreditsStale === true) : current.resetCreditsStale === true;
    return {
      ...current,
      ...next,
      fetchedAt: preferNext ? next.fetchedAt : current.fetchedAt,
      snapshotTimestamp: observedTimestamp || (preferNext ? (next.snapshotTimestamp || current.snapshotTimestamp || null) : (current.snapshotTimestamp || next.snapshotTimestamp || null)),
      planType: preferNext ? (next.planType || current.planType || null) : (current.planType || next.planType || null),
      allowed: preferNext ? (next.allowed ?? current.allowed ?? null) : (current.allowed ?? next.allowed ?? null),
      limitReached: preferNext ? (next.limitReached ?? current.limitReached ?? null) : (current.limitReached ?? next.limitReached ?? null),
      primary,
      secondary,
      credits,
      resetCredits,
      resetCreditsStale,
      totals: mergeUsageTotals(current.totals, next.totals),
      resetCreditsObserved: preferNextReset ? next.resetCreditsObserved : current.resetCreditsObserved,
      resetCreditsFetchedAt: preferNextReset ? next.resetCreditsFetchedAt : current.resetCreditsFetchedAt,
    };
  }

  function normalizeSub2ApiUsageWindow(extra, window) {
    const prefix = window === "5h" ? "codex_5h" : "codex_7d";
    const legacyPrefix = resolveSub2ApiLegacyWindowPrefix(extra, window);
    const usedPercent = firstSub2ApiUsageValue(
      [extra[`${prefix}_used_percent`], extra[`${legacyPrefix}_used_percent`]],
      normalizeSub2ApiUsagePercent,
    );
    const resetAt = firstSub2ApiUsageValue(
      [extra[`${prefix}_reset_at`], extra[`${legacyPrefix}_reset_at`]],
      normalizeSub2ApiUsageDate,
    );
    const resetAfterSeconds = firstSub2ApiUsageValue(
      [extra[`${prefix}_reset_after_seconds`], extra[`${legacyPrefix}_reset_after_seconds`]],
      normalizeSub2ApiUsageSeconds,
    );
    const windowMinutes = firstSub2ApiUsageValue(
      [extra[`${prefix}_window_minutes`], extra[`${legacyPrefix}_window_minutes`]],
      normalizeSub2ApiUsageSeconds,
    );
    if (usedPercent === null && !resetAt && resetAfterSeconds === null && windowMinutes === null) return null;
    return {
      usedPercent: usagePercentAfterReset(usedPercent, resetAt),
      resetAfterSeconds: resetAfterSeconds && resetAfterSeconds > 0 ? resetAfterSeconds : null,
      resetAt,
      limitWindowSeconds: windowMinutes && windowMinutes > 0 ? windowMinutes * 60 : null,
    };
  }

  function firstSub2ApiUsageValue(values, normalize) {
    for (const value of values) {
      const normalized = normalize(value);
      if (normalized !== null) return normalized;
    }
    return null;
  }

  function resolveSub2ApiLegacyWindowPrefix(extra, window) {
    const primaryMinutes = normalizeSub2ApiUsageSeconds(extra.codex_primary_window_minutes);
    const secondaryMinutes = normalizeSub2ApiUsageSeconds(extra.codex_secondary_window_minutes);
    if (primaryMinutes !== null && secondaryMinutes !== null) {
      if (primaryMinutes <= 360 && secondaryMinutes > 360) return window === "5h" ? "codex_primary" : "codex_secondary";
      if (secondaryMinutes <= 360 && primaryMinutes > 360) return window === "5h" ? "codex_secondary" : "codex_primary";
    }
    if (primaryMinutes !== null) return primaryMinutes <= 360
      ? (window === "5h" ? "codex_primary" : "codex_secondary")
      : (window === "5h" ? "codex_secondary" : "codex_primary");
    if (secondaryMinutes !== null) return secondaryMinutes <= 360
      ? (window === "5h" ? "codex_secondary" : "codex_primary")
      : (window === "5h" ? "codex_primary" : "codex_secondary");
    // Sub2API's legacy fallback treats primary as 7d and secondary as 5h.
    return window === "5h" ? "codex_secondary" : "codex_primary";
  }

  function normalizeSub2ApiUsagePercent(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : null;
  }

  function normalizeSub2ApiUsageSeconds(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 31_536_000 ? Math.round(number) : null;
  }

  function normalizeSub2ApiUsageDate(value) {
    if (value === null || value === undefined || value === "") return null;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric <= 0) return null;
    const timestamp = Number.isFinite(numeric)
      ? (numeric < 10_000_000_000 ? numeric * 1_000 : numeric)
      : Date.parse(String(value));
    if (!Number.isFinite(timestamp)) return null;
    const date = new Date(timestamp);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }

  function getSub2ApiAccountStatusForJob(job, state = sub2ApiAccountStatusCache) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    const expectedBackend = config?.baseUrl ? monitorBackendIdentity(config) : null;
    if (!state?.fetchedAt || state.backend !== expectedBackend) {
      return { inPool: null, enabled: null, priority: null, concurrency: null, accountId: null, accountIds: [], groupIds: [], remoteStatus: null, planType: null,
        usage: expectedBackend ? usageSnapshots.get(expectedBackend, job.email)?.usage || null : null };
    }
    const entry = state.accounts.get(String(job.email || "").toLowerCase());
    if (!entry) return { inPool: false, enabled: null, priority: null, concurrency: null, accountId: null, accountIds: [], groupIds: [], remoteStatus: null, planType: null, usage: null };
    return {
      inPool: true,
      enabled: entry.enabled ?? null,
      priority: entry.priority ?? null,
      concurrency: entry.concurrency ?? null,
      accountId: entry.accountIds?.[0] || null,
      accountIds: [...(entry.accountIds || [])],
      proxyIds: [...(entry.proxyIds || [])],
      groupIds: [...(entry.groupIds || [])],
      remoteStatus: entry.remoteStatus || null,
      remoteErrors: entry.remoteErrors || [],
      planType: entry.planType || null,
      rateLimited: entry.rateLimited === true,
      quotaRestricted: entry.quotaRestricted === true || usageRestricted(entry.usage),
      rateLimitUntil: entry.rateLimitUntil || null,
      usage: entry.usage || null,
    };
  }

  function getJobPlanType(job, state = sub2ApiAccountStatusCache, pool = null) {
    return job.workspacePlanType || job.planType || (pool || getSub2ApiAccountStatusForJob(job, state)).planType || null;
  }

  function normalizeSub2ApiAccountId(value) {
    const id = String(value ?? "").trim();
    return id
      && id.length <= 128
      && !/[/?#]/.test(id)
      && !["__proto__", "constructor", "prototype"].includes(id.toLowerCase())
      ? id
      : null;
  }

  function normalizeSub2ApiPlanTypeState(value) {
    const normalized = Object.create(null);
    if (!value || typeof value !== "object" || Array.isArray(value)) return normalized;
    for (const [rawId, rawPlanType] of Object.entries(value)) {
      const accountId = normalizeSub2ApiAccountId(rawId);
      if (!accountId) continue;
      normalized[accountId] = normalizePlanType(rawPlanType) || null;
    }
    return normalized;
  }

  function sub2ApiAccountGroupIds(account) {
    const values = [
      ...(Array.isArray(account?.group_ids) ? account.group_ids : []),
      ...(Array.isArray(account?.groupIds) ? account.groupIds : []),
      ...(Array.isArray(account?.account_groups) ? account.account_groups.map((item) => item?.group_id ?? item?.groupId ?? item?.id) : []),
      ...(Array.isArray(account?.groups) ? account.groups.map((item) => item?.id ?? item?.group_id ?? item?.groupId) : []),
    ];
    return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))];
  }

  function sub2ApiAccountSchedulable(account) {
    for (const value of [account?.schedulable, account?.is_schedulable, account?.enabled, account?.is_enabled]) {
      if (typeof value === "boolean") return value;
      if (value === 1 || value === "1" || String(value).toLowerCase() === "true") return true;
      if (value === 0 || value === "0" || String(value).toLowerCase() === "false") return false;
    }
    return null;
  }

  function sub2ApiAccountPriority(account) {
    for (const value of [account?.priority, account?.extra?.priority, account?.credentials?.priority, account?.settings?.priority]) {
      if (value === null || value === undefined || String(value).trim() === "") continue;
      const number = Number(value);
      if (Number.isSafeInteger(number) && number >= 0) return number;
      const text = String(value).trim();
      if (text.length <= 64 && !/[\r\n]/.test(text)) return text;
    }
    return null;
  }

  function sub2ApiAccountConcurrency(account) {
    const value = account?.concurrency;
    if (value === null || value === undefined || typeof value === "boolean" || String(value).trim() === "") return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 && number <= 10000 ? number : null;
  }

  function mergeSub2ApiPriority(current, next) {
    return current === null || current === undefined ? (next ?? null) : current;
  }

  function mergeSub2ApiBoolean(current, next) {
    if (current === null || current === undefined) return next ?? null;
    if (next === null || next === undefined) return current;
    return current === true && next === true;
  }

  async function listSub2ApiAccounts(config, options = {}) {
    const accounts = [];
    const withMeta = options?.withMeta === true;
    let complete = true;
    const pageSize = 100;
    let page = 1;
    let pages = 1;
    do {
      const query = new URLSearchParams({
        page: String(page),
        page_size: String(pageSize),
        platform: "openai",
      });
      const payload = await requestSub2Api(config, `/api/v1/admin/accounts?${query}`);
      const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
      const items = Array.isArray(data)
        ? data
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.data)
            ? data.data
            : Array.isArray(data?.list)
              ? data.list
              : Array.isArray(data?.records)
                ? data.records
                : Array.isArray(data?.accounts)
                  ? data.accounts
                  : Array.isArray(payload?.accounts)
                    ? payload.accounts
                    : null;
      if (!items) complete = false;
      const pageItems = items || [];
      accounts.push(...pageItems.filter((account) => account && typeof account === "object"));
      const reportedPages = Number(data?.pages ?? data?.total_pages ?? data?.totalPages);
      const reportedTotal = Number(data?.total ?? data?.total_count ?? data?.count);
      pages = Number.isSafeInteger(reportedPages) && reportedPages > 0
        ? reportedPages
        : Number.isSafeInteger(reportedTotal) && reportedTotal >= 0
          ? Math.max(page, Math.ceil(reportedTotal / pageSize))
          : pageItems.length >= pageSize ? page + 1 : page;
      page += 1;
    } while (page <= pages && page <= 1_000);
    if (page <= pages) complete = false;
    return withMeta ? { accounts, complete } : accounts;
  }

  async function listSub2ApiTargetGroups(config) {
    const results = await Promise.allSettled(SUB2API_TARGET_GROUP_PLATFORMS.map(async (platform) => {
      const payload = await requestSub2Api(config, `/api/v1/admin/groups/all?platform=${platform}`);
      const groups = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.data)
          ? payload.data
          : [];
      return groups
        .filter((group) => group && Number.isInteger(Number(group.id)))
        .map((group) => ({
          id: Number(group.id),
          name: String(group.name || `号池 ${group.id}`),
          platform: String(group.platform || platform).trim().toLowerCase() || platform,
          status: String(group.status || "active"),
        }));
    }));
    const successfulResults = results.filter((result) => result.status === "fulfilled");
    const successful = successfulResults.flatMap((result) => result.value);
    if (!successfulResults.length) {
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    }
    const groups = new Map();
    for (const group of successful) {
      const key = String(group.id);
      if (!groups.has(key)) groups.set(key, group);
    }
    return [...groups.values()].sort((left, right) => (
      String(left.platform).localeCompare(String(right.platform))
        || left.id - right.id
        || String(left.name).localeCompare(String(right.name), "zh-CN")
    ));
  }

  async function prepareAccountProxyModeChange(nextMode, { maxAccountsPerIp } = {}) {
    if (nextMode === consoleSettings.current.accountProxyMode) return null;
    if ([...jobs.values()].some((job) => isActive(job.status) || job.poolRefreshAction)) {
      throw httpError(409, "请等待登录、冷却和号池同步任务完成后再切换代理模式");
    }
    if (nextMode === "global") return { nextMode, pending: [], assignments: new Map() };

    const config = sub2ApiSettingsConfig;
    if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
    if (nextMode === "plan") return { nextMode, pending: [], assignments: new Map() };
    const proxies = await listSub2ApiProxies(config);
    if (!proxies.some((proxy) => proxy.url && !isSub2ApiProxyExpired(proxy))) {
      throw httpError(409, "Sub2API 中没有可用且包含连接地址的代理");
    }
    const pending = listUniqueJobs();
    const assignments = pending.length ? await assignSub2ApiProxies(pending, { maxAccountsPerIp }) : new Map();
    return { nextMode, pending, assignments };
  }

  async function applyAccountProxyModeChange(change) {
    if (!change) return;
    for (const job of jobs.values()) job.fixedProxy = change.nextMode === "sub2api" || (change.nextMode === "plan" && hasPlanProxyBinding(job));
    const results = await Promise.allSettled(change.pending.map((job) => withEmailJobLock(job.email, async () => {
      const proxy = change.assignments.get(job.id);
      if (!proxy) return;
      job.assignedProxyId = proxy.id;
      await updateJobProxy(job, proxy.url);
      await saveJobMetadata(job);
    })));
    change.pending = change.pending.filter((_, index) => results[index].status === "rejected");
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  function effectiveAccountProxyUrl(assignedUrl, globalUrl, requestedUrl = null) {
    if (consoleSettings.current.accountProxyMode === "plan") return assignedUrl || null;
    return consoleSettings.current.accountProxyMode === "sub2api" ? (assignedUrl || null) : (globalUrl || requestedUrl || assignedUrl || null);
  }

  function normalizeStoredProxyId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function normalizePoolRefreshAction(value) {
    return ["cooldown", "switch-proxy", "relogin", "reauthorize", "session-reset", "workspace-switch"].includes(value) ? value : null;
  }

  function normalizeSub2ApiProxyList(payload) {
    const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
    const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Array.isArray(data?.proxies) ? data.proxies : [];
    const directList = list.some((proxy) => Object.hasOwn(proxy || {}, "id"));
    return list.flatMap((proxy) => {
      const id = normalizeStoredProxyId(proxy?.id);
      if (!id) return [];
      const protocol = String(proxy.protocol || "http").replace(/:\/\/$/, "").toLowerCase();
      const explicitUrl = String(proxy.proxy_url || proxy.url || "").trim();
      let url = null;
      try {
        if (explicitUrl) url = normalizeProxyUrl(explicitUrl);
        else if (proxy.host && Number(proxy.port) > 0 && ["http", "https", "socks5", "socks5h"].includes(protocol)) {
          const host = String(proxy.host).replace(/^\[([^\]]+)\]$/, "$1");
          const parsed = new URL(`${protocol}://${host.includes(":") ? `[${host}]` : host}:${Number(proxy.port)}`);
          const username = String(proxy.username || proxy.user || proxy.auth?.username || "");
          const password = String(proxy.password || proxy.auth?.password || "");
          if (username) parsed.username = username;
          if (password) parsed.password = password;
          url = normalizeProxyUrl(parsed.toString());
        }
      } catch {}
      return [{
        ...proxy,
        id,
        name: String(proxy.name || `代理 ${id}`),
        protocol,
        host: String(proxy.host || ""),
        port: Number(proxy.port || 0),
        ipAddress: String(proxy.ip_address || proxy.ipAddress || proxy.exit_ip || proxy.ip || proxy.host || "").trim(),
        status: String(proxy.status || "active"),
        url,
        hasUrl: Boolean(url),
        directList,
      }];
    });
  }

  function publicSub2ApiProxy(proxy, config = sub2ApiSettingsConfig) {
    const expiresAt = proxyExpiryTime(proxy.expires_at);
    return {
      id: proxy.id,
      name: proxy.name,
      protocol: proxy.protocol,
      host: proxy.host,
      port: proxy.port,
      ipAddress: proxy.ipAddress,
      status: proxy.status,
      expiresAt: Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null,
      ...proxyDiagnostics.summary(monitorBackendIdentity(config), proxy),
    };
  }

  async function listSub2ApiProxies(config = sub2ApiSettingsConfig) {
    if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
    const proxies = normalizeSub2ApiProxyList(await requestSub2Api(config, "/api/v1/admin/proxies/all"));
    publicProxyCatalog = { backend: monitorBackendIdentity(config), proxies: new Map(proxies.map((proxy) => [proxy.id, publicSub2ApiProxy(proxy, config)])) };
    return proxies;
  }

  function publicBoundIps(proxyIds, job = null) {
    return [...new Set(publicBoundProxies(proxyIds, job).map((proxy) => proxy.ipAddress).filter(Boolean))];
  }

  async function loadBoundProxyCatalog(allJobs, poolState) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    if (!config?.baseUrl || !config?.adminApiKey) {
      boundProxyCatalog = { backend: null, fetchedAt: 0, proxies: new Map() };
      return;
    }
    if (!allJobs.some(job => normalizeStoredProxyId(job.assignedProxyId))
      && ![...(poolState?.accounts?.values() || [])].some(account => account.proxyIds?.length)) return;
    const backend = monitorBackendIdentity(config);
    if (boundProxyCatalog.backend === backend && Date.now() - boundProxyCatalog.fetchedAt < consoleSettings.current.monitoringSettings.accountStatusIntervalSeconds * 1000) return;
    if (boundProxyCatalogPromise) {
      await boundProxyCatalogPromise;
      return loadBoundProxyCatalog(allJobs, poolState);
    }
    const pending = (async () => {
      const proxies = normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api, config));
      boundProxyCatalog = { backend, fetchedAt: Date.now(), proxies: new Map(proxies.map(proxy => [proxy.id, publicSub2ApiProxy(proxy, config)])) };
    })();
    boundProxyCatalogPromise = pending;
    try { await pending; }
    catch (error) {
      if (boundProxyCatalog.backend === backend) boundProxyCatalog = { backend, fetchedAt: 0, proxies: new Map() };
      throw error;
    } finally { if (boundProxyCatalogPromise === pending) boundProxyCatalogPromise = null; }
  }

  function boundProxyFilters(job, pool) {
    const backend = monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig);
    const catalog = boundProxyCatalog.backend === backend ? boundProxyCatalog.proxies : new Map();
    const ids = pool.inPool === true ? pool.proxyIds || [] : [job.assignedProxyId].filter(Boolean);
    return publicBoundProxies(ids, job).map(binding => {
      const proxy = catalog.get(binding.id);
      return { ipAddress: String(proxy?.detectedIpAddress || proxy?.ipAddress || binding.ipAddress || "").trim().toLowerCase(),
        status: boundIpStatus(proxy ? { ...proxy, iproyal: iproyal.lookup(backend, addressOf(proxy)) } : null) };
    });
  }

  function publicBoundProxies(proxyIds, job = null) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    const catalog = config && publicProxyCatalog.backend === monitorBackendIdentity(config) ? publicProxyCatalog.proxies : new Map();
    return [...new Set(proxyIds.map(normalizeStoredProxyId).filter(Boolean))].map((id) => {
      const proxy = catalog.get(id) || (config && boundProxyCatalog.backend === monitorBackendIdentity(config) ? boundProxyCatalog.proxies.get(id) : null);
      const local = normalizeStoredProxyId(job?.assignedProxyId) === id ? job : null;
      return { id, name: proxy?.name || local?.boundProxyName || `代理 ${id}`, ipAddress: proxy?.detectedIpAddress || proxy?.ipAddress || local?.boundIp || null,
        city: proxy?.city || null, region: proxy?.region || null, country: proxy?.country || null, quality: proxy?.quality || null };
    });
  }

  // Queue preparation applies the current plan; provider settings reuse that frozen route.
  async function codexOAuthSettingsForJob(job) {
    const selectedMode = consoleSettings.current.codexAuthMode;
    if (consoleSettings.current.accountProxyMode === "plan") {
      const route = hasPlanProxyBinding(job) ? planCodexProxyRoute(job, job.workspaceAccountId)
        : await preparePlanCodexProxy(job, getJobPlanType(job), job.workspaceAccountId);
      return { ...route, loginProxyUrl: route.proxyUrl };
    }
    if (!["sub2api", "cli"].includes(selectedMode)) return { codexAuthMode: "local" };
    const config = sub2ApiSettingsConfig;
    if (!config?.baseUrl || !config?.adminApiKey) throw new Error("请先配置 Sub2API 后端地址和管理员 API Key");
    if (selectedMode === "cli") return { codexAuthMode: "cli", loginProxyUrl: job.proxyUrl,
      sub2ApiOAuth: { baseUrl: config.baseUrl, adminApiKey: config.adminApiKey, proxyId: normalizeStoredProxyId(job.assignedProxyId) } };
    let proxyId = null;
    if (consoleSettings.current.accountProxyMode === "sub2api") {
      proxyId = normalizeStoredProxyId(job.assignedProxyId);
      if (!proxyId && !job.manualProxyBinding) throw new Error("账号缺少已分配的 Sub2API 代理");
    } else if (job.proxyUrl) {
      const proxies = await listSub2ApiProxies(config);
      proxyId = proxies.find((proxy) => proxy.url === job.proxyUrl && !isSub2ApiProxyExpired(proxy))?.id || null;
      if (!proxyId) throw new Error("Sub2API 授权需要使用号池中已有的同一代理，请选择 Sub2API 账号代理模式或同步全局代理配置");
    }
    return { codexAuthMode: selectedMode, loginProxyUrl: job.proxyUrl,
      sub2ApiOAuth: { baseUrl: config.baseUrl, adminApiKey: config.adminApiKey, proxyId } };
  }

  function jobSub2ApiProxyConfig(job, planType = getJobPlanType(job)) {
    return resolveSub2ApiConfigForAccount(sub2ApiSettingsConfig, { credentials: { email: job.email, plan_type: planType } });
  }

  function jobProxySwitchMode(job) {
    if (consoleSettings.current.accountProxyMode === "sub2api") return SUB2API_PROXY_BALANCED;
    if (consoleSettings.current.accountProxyMode !== "plan") return null;
    const proxyId = jobSub2ApiProxyConfig(job)?.proxyId;
    if ([SUB2API_PROXY_BALANCED, SUB2API_PROXY_DIRECT].includes(proxyId)) return proxyId;
    return normalizeStoredProxyId(proxyId) ? "fixed" : null;
  }

  function jobCanSwitchProxy(job) {
    return Boolean(jobProxySwitchMode(job));
  }

  // Manual switching reapplies the current plan; automatic allocation stays sticky.
  async function resolveManualProxySwitch(job) {
    const mode = jobProxySwitchMode(job);
    if (mode === SUB2API_PROXY_DIRECT) return null;
    if (mode === SUB2API_PROXY_BALANCED) {
      const proxy = (await assignSub2ApiProxies([job], { reassign: true })).get(job.id);
      if (!proxy) throw httpError(409, "没有可用的切换代理");
      return proxy;
    }
    if (mode === "fixed") {
      const proxyId = normalizeStoredProxyId(jobSub2ApiProxyConfig(job)?.proxyId);
      const proxy = (await listSub2ApiProxies()).find((item) => item.id === proxyId);
      await refreshProxyReuseActivity(sub2ApiSettingsConfig);
      if (allocationBlocked(sub2ApiSettingsConfig,proxy || proxyId) && Number(job.assignedProxyId)!==proxyId) throw httpError(409,"此代理处于冷却或已停止新分配");
      if (!proxy?.url || isSub2ApiProxyExpired(proxy)) throw httpError(409, "当前方案指定的代理已失效，原绑定保持不变");
      await reserveFixedProxy(job, proxy);
      return proxy;
    }
    throw httpError(409, "当前方案未指定切换目标，请选择直连、固定代理或均衡分配");
  }

  function hasPlanProxyBinding(job) {
    return Boolean(job && (job.authorizationProxySelected || normalizeStoredProxyId(job.assignedProxyId)));
  }

  function assertBoundProxyIp(job, proxy) {
    if (job.boundIp && proxy?.ipAddress && job.boundIp !== proxy.ipAddress) {
      throw httpError(409, "账号绑定节点的出口 IP 已变化，请修复代理或手动切换 IP");
    }
  }

  async function restorePlanProxyBinding(job) {
    const proxyId = normalizeStoredProxyId(job.assignedProxyId);
    let proxy = null;
    if (proxyId) {
      proxy = (await listSub2ApiProxies()).find((item) => item.id === proxyId);
      if (!proxy?.url || isSub2ApiProxyExpired(proxy)) throw httpError(409, "账号绑定代理已失效，请修复代理或手动切换 IP");
      assertBoundProxyIp(job, proxy);
    }
    await saveJobProxyBinding(job, proxy);
    job.proxyFallbackActive = false;
  }

  async function saveJobProxyBinding(job, proxy, { force = false } = {}) {
    if (proxy && Number(job.assignedProxyId) !== proxy.id) await refreshProxyReuseActivity(sub2ApiSettingsConfig);
    if (proxy && Number(job.assignedProxyId) !== proxy.id && proxyBindingUnavailable(sub2ApiSettingsConfig, proxy, { force })) {
      const state = getSub2ApiAccountStatusForJob(job);
      if (force || !(state.proxyIds || []).map(Number).includes(proxy.id)) throw httpError(409, "此代理已不可用或停止新分配，原绑定保持不变");
    }
    if (proxy && !force && Number(job.assignedProxyId) !== proxy.id) {
      const config = sub2ApiSettingsConfig;
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw httpError(409, "号池账号列表不完整，已停止代理分配");
      const counts = bindingCounts(config, await listSub2ApiProxies(config), listing.accounts, new Set([job.email.toLowerCase()]));
      if ((counts.get(proxyIpKey(proxy)) || 0) >= consoleSettings.current.maxAccountsPerIp) throw httpError(409, "所选 IP 已达到绑定账号上限");
    }
    job.authorizationProxySelected = true;
    job.assignedProxyId = proxy?.id || null;
    job.boundIp = proxy?.ipAddress || null;
    job.boundProxyName = proxy?.name || null;
    job.proxyUrl = proxy?.url || null;
    job.fixedProxy = consoleSettings.current.accountProxyMode === "plan" || Boolean(proxy);
    accountProxyReservations.delete(job.email.toLowerCase());
    await saveStoredLoginCredentials(job.email, job);
    await saveJobMetadata(job);
    if (proxy && sub2ApiSettingsConfig) {
      const pool = monitorBackendIdentity(sub2ApiSettingsConfig);
      proxyDiagnostics.enqueue(pool, [proxy]);
      book.proxyActivity.noteBinding(pool, proxyHistoryIp(sub2ApiSettingsConfig, proxy), accountLoginEmails.key(job.email));
    }
  }

  function wakeOverloadResumeChecks() {
    if (![...modelFingerprint.accounts.keys()].some(email => modelFingerprint.assumedDegraded(email))) return;
    // Pause/resume callbacks invalidate the old account cache. Refill it before
    // the fingerprint scheduler enumerates enabled jobs for policy sync/recheck.
    void loadSub2ApiAccountStatus({ forceRefresh: true }).then(() => {
      if (modelFingerprint.ticking) void modelFingerprint.ticking.then(() => modelFingerprint.trigger());
      else modelFingerprint.trigger();
    }).catch(() => {});
  }

  function rotationEligible(job, settings, locked = false) {
    const email = accountLoginEmails.key(job.email);
    if (job.deleted || !job.resultSaved || !canStartAccountTask(job) || job.child || job.proxyBindingInProgress
      || accountAutomationBlocked(email) || inspectionPaused(email) || sessionResetAutomationPaused(email)
      || overloadCooldown.isPaused(email) || degradationCooldown.isPaused(email) || (!locked && emailJobLocks.has(email))
      || modelFingerprint.inFlight.has(email) || job.poolRefreshAction || webSessionCheckPending(job)
      || ["pending", "queued", "running"].includes(job.autoTaskStatus)) return false;
    if ([...jobs.forAccount(email)].some(j => !j.deleted && (isActive(j.status) || j.child || j.poolRefreshAction || webSessionCheckPending(j)))) return false;
    if (settings.relogin && (!canLogoutAllSessions(job) || automaticLoginBlocked(job, "oauth") || automaticLoginBlocked(job, "web"))) return false;
    const verdict = modelFingerprint.groupResult(email, getJobPlanType(job) || "unknown")?.status;
    return verdict === "match" ? settings.rotateMatched : verdict === "mismatch" && settings.rotateMismatched;
  }

  async function selectRotationProxy(config, job) {
    const sequence = ++proxyObservationSequence;
    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) throw httpError(409, "Sub2API 账号列表不完整，已停止轮换");
    const proxies = normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api, config));
    const byId = new Map(proxies.map(p => [p.id, p]));
    observePoolBindings(config, sequence, listing.accounts, byId);
    const currentIps = new Set(), occupiedIps = new Set(), currentCities = new Set();
    const counts = bindingCounts(config, proxies, listing.accounts);
    const email = accountLoginEmails.key(job.email), backend = monitorBackendIdentity(config);
    const add = (id, current) => {
      const proxy = byId.get(normalizeStoredProxyId(id));
      if (proxy) {
        const ip = proxyHistoryIp(config, proxy); occupiedIps.add(ip);
        if (current) { currentIps.add(ip); currentCities.add(rotationCityKey(proxyDiagnostics.summary(backend, proxy))); }
      } else if (current && id) currentCities.add(null);
    };
    // Count every remote reference, including disabled rows and protocol aliases.
    for (const row of listing.accounts) add(row.proxy_id, accountLoginEmails.key(sub2ApiAccountEmail(row)) === email);
    for (const local of jobs.values()) if (!local.deleted) add(local.assignedProxyId, accountLoginEmails.key(local.email) === email);
    for (const [owner, reservation] of accountProxyReservations) {
      if (reservation.backend === backend && reservation.expiresAt > Date.now()) add(reservation.proxyId, owner === email);
    }
    const available = proxy => {
      const expiry = Date.parse(iproyal.lookup(backend, proxyIpKey(proxy))?.expiresAt);
      return !proxyBindingUnavailable(config, proxy) && (counts.get(proxyIpKey(proxy)) || 0) < consoleSettings.current.maxAccountsPerIp
        && (!Number.isFinite(expiry) || expiry > Date.now());
    };
    proxyDiagnostics.enqueue(backend, proxies.filter(available));
    return rankRotationExits({ proxies, currentIps, occupiedIps, bindingCounts: counts, activity: book.proxyActivity.byIp(backend),
      ipOf: proxy => proxyHistoryIp(config, proxy), available, currentCities,
      cityOf: proxy => rotationCityKey(proxyDiagnostics.summary(backend, proxy)) })[0] || null;
  }

  async function switchJobProxyBinding(job, proxyId, { relogin = true, force = false, automatic = false, current = () => true } = {}) {
    if (!["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)) {
      throw httpError(409, "请先保存 Sub2API 或按 PlanType 授权的代理模式");
    }
    const config = sub2ApiSettingsConfig;
    if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
    // Status refresh may import pool-only accounts and enter the assignment
    // queue itself. Complete it before taking that queue for the switch.
    const poolState = await loadSub2ApiAccountStatus({ forceRefresh: true }).catch(() => {
      throw httpError(502, "号池状态读取失败，请稍后重试");
    });
    const operation = accountProxyAssignmentPromise.catch(() => {}).then(async () => {
      if (automatic && (!current() || !rotationEligible(job, consoleSettings.current.proxyRotation, true))) return false;
      if (!poolState.fetchedAt || poolState.backend !== monitorBackendIdentity(config)) {
        throw httpError(409, "号池后端已变化，请重新选择");
      }
      const pool = getSub2ApiAccountStatusForJob(job, poolState);
      if (!(relogin ? canLogoutAllSessions(job) : canForceRelogin(job)) || job.child || job.poolRefreshAction || webSessionCheckPending(job)
        || ["pending", "queued", "running"].includes(job.autoTaskStatus)) {
        throw httpError(409, "请先完成当前任务，并确认账号有可用的登录会话");
      }
      if (pool.accountBlocked || pool.rateLimited || pool.quotaRestricted || usageRestricted(pool.usage)
        || overloadCooldown.isPaused(job.email) || degradationCooldown.isPaused(job.email)) {
        throw httpError(409, "账号当前受限，请在账号状态恢复后再更换绑定");
      }
      if (automatic && pool.inPool && pool.enabled === false) return false;
      const previous = [...new Set([job.assignedProxyId, ...(pool.proxyIds || [])].map(normalizeStoredProxyId).filter(Boolean))];
      const proxy = automatic ? await selectRotationProxy(config, job)
        : proxyId ? (await listSub2ApiProxies(config)).find(item => item.id === proxyId) : null;
      if (automatic && !proxy) {
        appendJobLog(job, '[proxy-rotation] 暂无已确认城市相同的可用出口，保留当前 IP 绑定。\n');
        return false;
      }
      if (automatic) proxyId = proxy.id;
      if ((proxyId && previous.length === 1 && previous[0] === proxyId) || (!proxyId && !previous.length)) {
        throw httpError(409, "请选择一个不同的绑定");
      }
      const forceBinding = force && !automatic;
      if (proxyId && proxyBindingUnavailable(config, proxy, { force: forceBinding })) throw httpError(409, "所选代理已不可用、到期、用量耗尽或暂停分配；冷却中的 IP 可勾选强制指定");
      if (proxyId && !forceBinding) {
        const listing = await listSub2ApiAccounts(config, { withMeta: true });
        if (!listing.complete) throw httpError(409, "号池账号列表不完整，已停止换绑");
        const counts = bindingCounts(config, await listSub2ApiProxies(config), listing.accounts, new Set([job.email.toLowerCase()]));
        if ((counts.get(proxyIpKey(proxy)) || 0) >= consoleSettings.current.maxAccountsPerIp) throw httpError(409, "所选 IP 已达到绑定账号上限，可勾选强制指定");
      }
      if (monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，请重新选择");
      if (automatic && (!current() || !rotationEligible(job, consoleSettings.current.proxyRotation, true))) return false;
      if (!relogin) {
        await switchBindingOnly(job, proxy, config, { force: forceBinding });
        return true;
      }
      await revokeAllAccountSessions({ ...job, proxyUrl: proxy?.url || null, fixedProxy: true });
      job.manualProxyBinding = true;
      job.proxyMoveFromIds = previous.filter(id => id !== proxyId);
      job.proxyFallbackActive = false;
      await saveJobProxyBinding(job, proxy, { force: forceBinding });
      appendJobLog(job, `[proxy-switch] 已选择${proxy ? `代理 #${proxy.id}` : "直连（解除绑定）"}，开始重新登录。\n`);
      await forceReloginJob(job, { proxyUrl: job.proxyUrl }, { poolRefreshAction: "switch-proxy", automatic });
      await saveJobMetadata(job);
      return true;
    });
    accountProxyAssignmentPromise = operation;
    return operation;
  }

  async function switchBindingOnly(job, proxy, config, { force = false } = {}) {
    const related = [...jobs.forAccount(job.email)].filter(j => !j.deleted);
    const fields = ["authorizationProxySelected", "assignedProxyId", "boundIp", "boundProxyName", "proxyUrl", "fixedProxy", "manualProxyBinding", "proxyMoveFromIds", "proxyFallbackActive"];
    const previous = related.map(j => [j, Object.fromEntries(fields.map(key => [key, j[key]]))]);
    const backend = monitorBackendIdentity(config), ids = [];
    for (const j of related) j.proxyBindingInProgress = true;
    try {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw httpError(409, "Sub2API 账号列表不完整，已停止换绑");
      const rows = listing.accounts.filter(a => a.platform === "openai" && a.type === "oauth"
        && accountLoginEmails.key(sub2ApiAccountEmail(a)) === accountLoginEmails.key(job.email));
      for (const row of rows) { const key = `${backend}:${row.id}`; ids.push(key); proxyBindingPoolIds.add(key); }
      await Promise.allSettled([...profileProxyWrites]);
      if (backend !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，已停止换绑");
      // Refresh after existing profile writes have settled.
      const fresh = await Promise.all(rows.map(row => getSub2ApiAccount(config, row.id)));
      if (fresh.some(row => !row || accountLoginEmails.key(sub2ApiAccountEmail(row)) !== accountLoginEmails.key(job.email)
        || row.platform !== "openai" || row.type !== "oauth")) throw httpError(409, "号池账号已删除或身份变化，已停止换绑");
      await rebindPoolProxies({
        rows: fresh, proxyId: proxy?.id || 0,
        identityOf: sub2ApiAccountEmail,
        read: id => getSub2ApiAccount(config, id),
        write: (id, target) => requestSub2Api(config, `/api/v1/admin/accounts/${id}`, { method: "PUT", body: JSON.stringify({ proxy_id: target }) }),
        saveLocal: async () => {
          if (backend !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，绑定已回退");
          for (const j of related) {
            j.manualProxyBinding = true; j.proxyMoveFromIds = []; j.proxyFallbackActive = false;
            await saveJobProxyBinding(j, proxy, { force });
          }
        },
        restoreLocal: async () => {
          for (const [j, saved] of previous) { Object.assign(j, saved); await saveStoredLoginCredentials(j.email, j); await saveJobMetadata(j); }
        },
      });
      appendJobLog(job, `[proxy-switch] 已${proxy ? `换绑到代理 #${proxy.id}` : "解除代理绑定"}，本地与号池后续请求使用新出口，登录凭据保持不变。\n`);
      touch(job);
    } finally {
      for (const j of related) j.proxyBindingInProgress = false;
      for (const id of ids) proxyBindingPoolIds.delete(id);
      invalidateSub2ApiAccountStatusCache();
    }
  }

  // Resolve a discovered plan, or reapply a known plan before any relogin request.
  // The dynamic login proxy never becomes the pool binding.
  async function preparePlanCodexProxy(job, rawPlanType, workspaceId, { reapply = false } = {}) {
    if (hasPlanProxyBinding(job) && (!reapply || job.manualProxyBinding)) {
      await restorePlanProxyBinding(job);
      return planCodexProxyRoute(job, workspaceId);
    }
    const planType = normalizePlanType(rawPlanType);
    if (!planType) throw httpError(409, "网页登录后未识别到 PlanType，已停止授权，请重试");
    const config = sub2ApiSettingsConfig;
    if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
    const accountConfig = reapply ? jobSub2ApiProxyConfig(job, planType)
      : await resolveSub2ApiWriteConfig(jobSub2ApiProxyConfig(job, planType));
    let proxy = null;
    if (accountConfig.proxyId === SUB2API_PROXY_BALANCED) {
      if (hasPlanProxyBinding(job) && job.assignedProxyId) {
        await restorePlanProxyBinding(job);
        return planCodexProxyRoute(job, workspaceId);
      }
      proxy = (await assignSub2ApiProxies([job])).get(job.id);
    } else {
      let proxyId = normalizeStoredProxyId(accountConfig.proxyId);
      if (!accountConfig.proxyId) {
        if (hasPlanProxyBinding(job)) {
          await restorePlanProxyBinding(job);
          return planCodexProxyRoute(job, workspaceId);
        }
        const listing = await listSub2ApiAccounts(config, { withMeta: true });
        if (!listing.complete) throw httpError(409, "Sub2API 账号列表不完整，已停止授权代理选择");
        const remote = listing.accounts.find((account) => sub2ApiAccountEmail(account) === job.email.toLowerCase());
        proxyId = remote ? normalizeStoredProxyId(remote.proxy_id) : normalizeStoredProxyId(job.assignedProxyId);
      }
      if (proxyId) {
        proxy = (await listSub2ApiProxies(config)).find((item) => item.id === proxyId);
        if (!proxy?.url || isSub2ApiProxyExpired(proxy)) throw httpError(409, "授权代理已失效，请检查当前 PlanType 的 Sub2API 方案");
        if (normalizeStoredProxyId(job.assignedProxyId) === proxy.id) assertBoundProxyIp(job, proxy);
      }
    }
    job.planType = planType;
    job.proxyFallbackActive = false;
    if (proxy && accountConfig.proxyId !== SUB2API_PROXY_BALANCED) await reserveFixedProxy(job, proxy);
    await saveJobProxyBinding(job, proxy);
    touch(job);
    return planCodexProxyRoute(job, workspaceId);
  }

  // A PlanType that resolves to direct would send the phone binding and OAuth
  // steps out of the shared host IP although the Web login already used the
  // configured dynamic proxy. Keep that same proxy for the authorization phase,
  // but pin one deterministic session per account: several accounts authorizing
  // through one exit IP is exactly what upstream reads as "similar phone
  // numbers" risk control. The pool binding itself stays direct, and an explicit
  // manual direct binding is never overridden.
  function directPlanProxySessionId(email) {
    return crypto.createHash("sha256").update(`direct-plan\0${String(email || "").toLowerCase()}`).digest("hex").slice(0, 8);
  }

  function authorizationPhaseProxyUrl(job) {
    if (job.proxyUrl || job.manualProxyBinding || job.proxyFallbackActive) return job.proxyUrl || null;
    if (consoleSettings.current.accountProxyMode !== "plan") return null;
    const template = consoleSettings.current.globalProxyUrl;
    if (!template) return null;
    return proxySupportsSessionRotation(template) ? proxySessionWithId(template, directPlanProxySessionId(job.email)) : template;
  }

  function planCodexProxyRoute(job, workspaceId) {
    const config = sub2ApiSettingsConfig;
    const proxyUrl = authorizationPhaseProxyUrl(job);
    const dynamicProxy = Boolean(proxyUrl) && !job.proxyUrl && !job.manualProxyBinding;
    if (dynamicProxy && job.authorizationPhaseProxyRunId !== job.runId) {
      job.authorizationPhaseProxyRunId = job.runId;
      appendJobLog(job, "[proxy-plan] 该 PlanType 的方案为直连，授权阶段改用网页登录使用的同一个动态代理（本账号独立会话）；号池绑定保持直连。\n");
    }
    return { proxyUrl, helperLoginProxy: helperLoginProxyRoute(job, proxyUrl, { dynamic: dynamicProxy }), codexAuthMode: consoleSettings.current.codexAuthMode,
      workspaceId: typeof workspaceId === "string" ? workspaceId : null,
      sub2ApiOAuth: ["sub2api", "cli"].includes(consoleSettings.current.codexAuthMode) ? { baseUrl: config.baseUrl, adminApiKey: config.adminApiKey, proxyId: normalizeStoredProxyId(job.assignedProxyId) } : null };
  }

  async function refreshJobProxyBinding(job) {
    if (activeSessionReset(job)) { await validateSessionResetRoute(job, activeSessionReset(job)); return; }
    if (accountAutomationBlocked(job.email)) { job.assignedProxyId = null; job.proxyUrl = null; job.boundIp = null; job.boundProxyName = null; return; }
    if (consoleSettings.current.accountProxyMode === "plan") {
      if (hasPlanProxyBinding(job)) await restorePlanProxyBinding(job);
      else job.fixedProxy = false;
      return;
    }
    job.fixedProxy = consoleSettings.current.accountProxyMode === "sub2api";
    if (!job.fixedProxy) return;
    if (job.manualProxyBinding && !job.assignedProxyId) {
      job.proxyUrl = null;
      return;
    }
    if (!job.assignedProxyId) {
      const assignment = (await assignSub2ApiProxies([job])).get(job.id);
      if (assignment) job.assignedProxyId = assignment.id;
    }
    const proxy = (await listSub2ApiProxies()).find((item) => item.id === job.assignedProxyId);
    if (!proxy?.url || isSub2ApiProxyExpired(proxy)) throw httpError(409, "账号绑定代理已失效，请在 Sub2API 修复代理或手动切换 IP");
    job.proxyUrl = proxy.url;
    job.boundIp = proxy.ipAddress;
    job.boundProxyName = proxy.name;
    job.proxyFallbackActive = false;
    proxyDiagnostics.enqueue(monitorBackendIdentity(sub2ApiSettingsConfig), [proxy]);
    await saveStoredLoginCredentials(job.email, job);
    await saveJobMetadata(job);
  }

  function proxyIpKey(proxy) {
    return String(proxy.ipAddress || proxy.host || proxy.id).trim().toLowerCase();
  }

  function proxyHistoryRange(search) {
    const from = search.has('from') ? Date.parse(search.get('from')) : undefined;
    const to = search.has('to') ? Date.parse(search.get('to')) : undefined;
    const offset = Number(search.get('offset') || 0);
    if ((from !== undefined && !Number.isFinite(from)) || (to !== undefined && !Number.isFinite(to)) ||
        (from !== undefined && (to ?? Date.now()) - from > 90 * 86400000) || from > (to ?? Date.now()) ||
        !Number.isSafeInteger(offset) || offset < 0) throw httpError(400, '请选择有效日期范围（最多 90 天）');
    return { from, to, offset };
  }

  function proxyHistoryIp(config, proxy) {
    return confirmedExit(proxyDiagnostics.get(monitorBackendIdentity(config), proxy))?.ip || proxyIpKey(proxy);
  }

  async function refreshProxyReuseActivity(config, proxies = null) {
    if (!consoleSettings.current.proxyReuseCooldown.enabled) return;
    const sequence = ++proxyObservationSequence;
    const listing = await listSub2ApiAccounts(config, { withMeta: true });
    if (!listing.complete) throw httpError(409, '号池账号列表不完整，已停止新分配');
    const catalog = proxies || normalizeSub2ApiProxyList(await listAllSub2ApiProxies(requestSub2Api, config));
    observePoolBindings(config, sequence, listing.accounts, new Map(catalog.map(p => [p.id, p])));
  }

  function observePoolBindings(config, sequence, accounts, proxiesById) {
    const pool = monitorBackendIdentity(config);
    const rows = [];
    for (const account of accounts) {
      if (account.platform !== "openai" || account.type !== "oauth" || !normalizeSub2ApiAccountId(account.id)) continue;
      const proxy = proxiesById.get(normalizeStoredProxyId(account.proxy_id));
      rows.push({
        id: account.id, email: sub2ApiAccountEmail(account), ip: proxy ? proxyHistoryIp(config, proxy) : null,
        bindingUnknown: Boolean(normalizeStoredProxyId(account.proxy_id) && !proxy),
        lastUsedAt: account.last_used_at, accountUpdatedAt: account.updated_at, proxyUpdatedAt: proxy?.updated_at,
      });
    }
    const localBindings = [];
    if (["sub2api", "plan"].includes(consoleSettings.current.accountProxyMode)
        && pool === monitorBackendIdentity(sub2ApiSettingsConfig)) {
      for (const job of listUniqueJobs()) {
        const proxy = proxiesById.get(normalizeStoredProxyId(job.assignedProxyId));
        if (job.resultSaved && proxy) localBindings.push({ ref: job.id, ip: proxyHistoryIp(config, proxy), email: accountLoginEmails.key(job.email) });
        else if (job.resultSaved && normalizeStoredProxyId(job.assignedProxyId)) localBindings.push({ bindingUnknown: true });
      }
    }
    book.proxyActivity.observe(pool, sequence, rows, Date.now(), localBindings, [...proxiesById.values()].map(proxy => proxyHistoryIp(config, proxy)));
    const boundIds = new Set(accounts.filter(account => account.platform === 'openai' && account.type === 'oauth')
      .map(account => normalizeStoredProxyId(account.proxy_id)));
    if (pool === monitorBackendIdentity(sub2ApiSettingsConfig)) {
      for (const job of jobs.values()) if (!job.deleted) boundIds.add(normalizeStoredProxyId(job.assignedProxyId));
    }
    proxyDiagnostics.enqueue(pool, [...proxiesById.values()].filter(proxy => boundIds.has(proxy.id) || !isSub2ApiProxyExpired(proxy)));
  }

  async function proxyRemovalContext(config, proxyId) {
    const sequence = ++proxyObservationSequence;
    const [listing, raw] = await Promise.all([listSub2ApiAccounts(config, { withMeta: true }), listAllSub2ApiProxies(requestSub2Api, config)]);
    if (!listing.complete) throw httpError(409, "号池账号列表不完整，请重新读取后再删除");
    if (monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，请重新读取代理");
    const proxies = normalizeSub2ApiProxyList(raw);
    observePoolBindings(config, sequence, listing.accounts, new Map(proxies.map(proxy => [proxy.id, proxy])));
    const accounts = proxyRemovalAccounts(proxyId, listing.accounts, [...jobs.values()], row => accountLoginEmails.key(sub2ApiAccountEmail(row)), email => accountLoginEmails.key(email));
    const removed = proxies.find(proxy => proxy.id === proxyId);
    const available = proxies.filter(proxy => proxy.id !== proxyId && proxyIpKey(proxy) !== proxyIpKey(removed || {})
      && proxy.status === 'active' && !proxyBindingUnavailable(config, proxy)
      && !(Date.parse(iproyal.lookup(monitorBackendIdentity(config), proxyIpKey(proxy))?.expiresAt) <= Date.now()));
    return { accounts, available, rows: listing.accounts, revision: proxyRemovalRevision(accounts) };
  }

  async function previewProxyRemoval(config, proxyId) {
    const state = await proxyRemovalContext(config, proxyId);
    return { revision: state.revision, availableIpCount: new Set(state.available.map(proxyIpKey)).size,
      accounts: state.accounts.map(account => {
        const job = account.managed && account.email && findJobByEmail(account.email);
        return { key: account.key, email: account.email || `号池账号 #${account.rows[0]?.id}`, canRelogin: Boolean(job && canLogoutAllSessions(job)) };
      }) };
  }

  async function migrateProxyRemovalAccounts(config, proxyId, body) {
    if (!['binding', 'relogin', 'pause'].includes(body.accountAction)) throw httpError(400, "请选择绑定账号的处理方式");
    let state = await proxyRemovalContext(config, proxyId);
    if (body.accountsRevision !== state.revision) throw httpError(409, "代理绑定账号已变化，请重新读取后确认");
    const backend = monitorBackendIdentity(config);
    const outcomes = [];
    const lockAccounts = index => {
      if (index === state.accounts.length) return migrate();
      const key = state.accounts[index].key;
      if (emailJobLocks.has(key)) throw httpError(409, "绑定账号正在执行操作，请完成后重试");
      return withEmailJobLock(key, () => lockAccounts(index + 1));
    };
    const migrate = async () => {
      const related = state.accounts.flatMap(account => account.jobs);
      for (const job of related) {
        if (isActive(job.status) || job.child || job.proxyBindingInProgress || job.poolRefreshAction || webSessionCheckPending(job)
          || sessionResetAutomationPaused(job.email) || ['pending', 'queued', 'running'].includes(job.autoTaskStatus)) {
          throw httpError(409, "绑定账号正在执行任务，请完成后重试");
        }
      }
      const ids = state.accounts.flatMap(account => account.rows.map(row => `${backend}:${row.id}`));
      for (const job of related) job.proxyBindingInProgress = true;
      for (const id of ids) proxyBindingPoolIds.add(id);
      try {
        await Promise.allSettled([...profileProxyWrites]);
        state = await proxyRemovalContext(config, proxyId);
        if (body.accountsRevision !== state.revision) throw httpError(409, "代理绑定账号已变化，请重新读取后确认");
        if (body.accountAction === 'relogin' && state.available.length && state.accounts.some(account => {
          const job = account.managed && account.email && findJobByEmail(account.email);
          return !job || !canLogoutAllSessions({ ...job, proxyBindingInProgress: false });
        })) throw httpError(409, "部分账号没有可用登录会话，请选择仅切换绑定 IP 或暂停账号");
        const counts = bindingCounts(config, state.available, state.rows);
        for (const account of state.accounts) {
          if (backend !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，已停止删除");
          const available = state.available.filter(proxy => !proxyBindingUnavailable(config, proxy)
            && (counts.get(proxyIpKey(proxy)) || 0) < consoleSettings.current.maxAccountsPerIp);
          available.sort((a, b) => (counts.get(proxyIpKey(a)) || 0) - (counts.get(proxyIpKey(b)) || 0) || a.id - b.id);
          const proxy = body.accountAction === 'pause' ? null : available[0] || null;
          const fields = ["authorizationProxySelected", "assignedProxyId", "boundIp", "boundProxyName", "proxyUrl", "fixedProxy", "manualProxyBinding", "proxyMoveFromIds", "proxyFallbackActive"];
          const previous = account.jobs.map(job => [job, Object.fromEntries(fields.map(key => [key, job[key]]))]);
          const outcome = await moveProxyRemovalAccount({
            account, proxy, identityOf: sub2ApiAccountEmail,
            read: id => getSub2ApiAccount(config, id),
            write: (id, target) => requestSub2Api(config, `/api/v1/admin/accounts/${id}`, { method: "PUT", body: JSON.stringify({ proxy_id: target }) }),
            pause: async () => {
              if (account.managed && account.email) { book.pause(account.email, true); modelFingerprint.invalidateAccount(account.email); }
              for (const row of account.rows) {
                const current = await getSub2ApiAccount(config, row.id);
                if (!current || current.platform !== row.platform || current.type !== row.type || sub2ApiAccountEmail(current) !== sub2ApiAccountEmail(row)
                  || Number(current.proxy_id || 0) !== Number(row.proxy_id || 0)) throw httpError(409, "号池账号已变化，已停止删除");
                await requestSub2Api(config, `/api/v1/admin/accounts/${row.id}/schedulable`, { method: "POST", body: JSON.stringify({ schedulable: false }) });
                const saved = await getSub2ApiAccount(config, row.id);
                if (saved?.schedulable !== false) throw httpError(502, "号池停用尚未确认，保留原 IP 绑定");
              }
            },
            saveLocal: async () => {
              for (const job of account.jobs) {
                job.manualProxyBinding = true; job.proxyMoveFromIds = []; job.proxyFallbackActive = false;
                await saveJobProxyBinding(job, proxy);
                touch(job);
              }
            },
            restoreLocal: async () => {
              for (const [job, saved] of previous) { Object.assign(job, saved); await saveStoredLoginCredentials(job.email, job); await saveJobMetadata(job); }
            },
          });
          outcomes.push(outcome);
          if (proxy) counts.set(proxyIpKey(proxy), (counts.get(proxyIpKey(proxy)) || 0) + 1);
          if (proxy && body.accountAction === 'relogin') {
            const job = findJobByEmail(account.email);
            await revokeAllAccountSessions({ ...job, proxyUrl: proxy.url, fixedProxy: true });
            await forceReloginJob(job, { proxyUrl: proxy.url }, { poolRefreshAction: "switch-proxy", proxyRemoval: true });
            await saveJobMetadata(job);
            outcome.relogin = true;
          }
          for (const job of account.jobs) appendJobLog(job, `[proxy-delete] ${proxy ? `已迁移至代理 #${proxy.id}` : "已暂停巡检并停用号池账号，等待分配新 IP"}。\n`);
        }
        return outcomes;
      } catch (error) {
        if (outcomes.length) error.message += `；已处理 ${outcomes.length} 个账号，原代理保留，请重新读取后继续`;
        throw error;
      } finally {
        for (const job of related) job.proxyBindingInProgress = false;
        for (const id of ids) proxyBindingPoolIds.delete(id);
        invalidateSub2ApiAccountStatusCache();
      }
    };
    return lockAccounts(0);
  }

  async function deleteUnusedSub2ApiProxy(config, proxyId, body) {
    let accounts;
    const operation = accountProxyAssignmentPromise.catch(() => {}).then(() =>
      sub2ApiProxyEditor.remove(config, proxyId, body, async (target, id) => {
        const backend = monitorBackendIdentity(target);
        const proxies = await listAllSub2ApiProxies(requestSub2Api, target).catch(() => {
          throw httpError(502, "无法检查备用代理引用，请稍后重试");
        });
        if (backend !== monitorBackendIdentity(sub2ApiSettingsConfig)) throw httpError(409, "号池后端已变化，请重新读取代理");
        if (proxies.some(proxy => normalizeStoredProxyId(proxy.id) !== id && normalizeStoredProxyId(proxy.backup_proxy_id) === id)) {
          throw httpError(409, "此节点是其他代理的备用代理，请先更换备用代理");
        }
        if ([...sub2ApiProfiles.values()].some(profile => normalizeStoredProxyId(profile.proxyId) === id)) {
          throw httpError(409, "配置方案仍指定此代理，请先更改方案的代理设置");
        }
        const reserved = [...accountProxyReservations.values()].some(reservation =>
          reservation.backend === backend && reservation.expiresAt > Date.now() && reservation.proxyId === id);
        if ([...jobs.values()].some(job => job.proxyMoveFromIds?.includes(id))) {
          throw httpError(409, "正在等待原绑定账号重新登录并同步号池，完成后可删除代理");
        }
        if (reserved) throw httpError(409, "代理正在分配，请完成后再删除");
        if (body.accountAction !== undefined) accounts = await migrateProxyRemovalAccounts(config, id, body);
        if ([...jobs.values()].some(job => !job.deleted && normalizeStoredProxyId(job.assignedProxyId) === id)) {
          throw httpError(409, "本地账号已绑定或正在分配此代理，请先更换绑定");
        }
        // Sub2API checks its own account bindings when handling the DELETE.
      }));
    accountProxyAssignmentPromise = operation;
    const result = await operation;
    return accounts ? { ...result, accounts } : result;
  }

  async function reserveFixedProxy(job, proxy) {
    if (Number(job.assignedProxyId) === proxy.id) return;
    const run = accountProxyAssignmentPromise.catch(() => {}).then(async () => {
      const config = sub2ApiSettingsConfig, backend = monitorBackendIdentity(config);
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw httpError(409, "号池账号列表不完整，已停止代理分配");
      const proxies = await listSub2ApiProxies(config);
      observePoolBindings(config, ++proxyObservationSequence, listing.accounts, new Map(proxies.map(p => [p.id, p])));
      if (proxyBindingUnavailable(config, proxy)) throw httpError(409, "方案代理已不可用或停止新分配");
      const email = job.email.toLowerCase();
      const counts = bindingCounts(config, proxies, listing.accounts, new Set([email]));
      if ((counts.get(proxyIpKey(proxy)) || 0) >= consoleSettings.current.maxAccountsPerIp) throw httpError(409, "方案 IP 已达到绑定账号上限");
      accountProxyReservations.set(email, { proxyId: proxy.id, backend, expiresAt: Date.now() + 300_000 });
    });
    accountProxyAssignmentPromise = run;
    return run;
  }

  async function assignSub2ApiProxies(accounts, { reassign = false, maxAccountsPerIp = consoleSettings.current.maxAccountsPerIp } = {}) {
    if (accounts.some(account => accountAutomationBlocked(account.email))) throw httpError(409, "账号已确认封禁，不再分配代理 IP");
    const run = accountProxyAssignmentPromise.catch(() => {}).then(async () => {
      const config = sub2ApiSettingsConfig;
      if (!config?.baseUrl || !config?.adminApiKey) throw httpError(409, "请先配置 Sub2API 后端和管理员 API Key");
      const observation = ++proxyObservationSequence;
      const allProxies = await listSub2ApiProxies(config);
      const allProxiesById = new Map(allProxies.map((proxy) => [proxy.id, proxy]));
      const proxies = allProxies.filter((proxy) => proxy.url && !isSub2ApiProxyExpired(proxy));
      const ipGroups = new Map();
      for (const proxy of proxies) {
        const ip = proxyIpKey(proxy);
        if (!ipGroups.has(ip)) ipGroups.set(ip, { ip, accountCount: 0, proxyCounts: new Map(), proxies: [] });
        ipGroups.get(ip).proxies.push(proxy);
      }
      if (!ipGroups.size) throw httpError(409, "Sub2API 中没有可用且包含连接地址的代理");
      const targets = new Set(accounts.map((account) => String(account.email || "").toLowerCase()));
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw httpError(409, "Sub2API 账号列表不完整，已停止代理分配");
      observePoolBindings(config, observation, listing.accounts, allProxiesById);
      const proxyById = new Map(proxies.map((proxy) => [proxy.id, proxy]));
      const backend = monitorBackendIdentity(config);
      for (const [email, reservation] of accountProxyReservations) {
        if (reservation.expiresAt < Date.now() || reservation.backend !== backend) accountProxyReservations.delete(email);
      }
      const targetByEmail = new Map(accounts.map(account => [account.email.toLowerCase(), account]));
      const counts = bindingCounts(config, allProxies, listing.accounts, targets);
      for (const group of ipGroups.values()) group.accountCount = counts.get(group.ip) || 0;
      const assignments = new Map();
      // Existing bindings survive a reduced limit and cooling periods.
      for (const remote of listing.accounts) {
        if (remote.platform !== 'openai' || remote.type !== 'oauth' || sub2ApiPermanentAccountFailure(remote)) continue;
        const email = sub2ApiAccountEmail(remote), target = targetByEmail.get(email);
        if (reassign || !target || target.assignedProxyId || assignments.has(target.id || email)) continue;
        const local = findJobByEmail(email);
        const id = consoleSettings.current.accountProxyMode === 'sub2api'
          ? local?.assignedProxyId || remote.proxy_id || accountProxyReservations.get(email)?.proxyId
          : remote.proxy_id || accountProxyReservations.get(email)?.proxyId || local?.assignedProxyId;
        const proxy = proxyById.get(normalizeStoredProxyId(id));
        if (!proxy) continue;
        assignments.set(target.id || email, proxy);
        ipGroups.get(proxyIpKey(proxy)).accountCount += 1;
      }
      const nodeOwners = new Map();
      const countNode = (id, email) => {
        if (targets.has(email) || !proxyById.has(Number(id)) || accountAutomationBlocked(email)) return;
        if (!nodeOwners.has(Number(id))) nodeOwners.set(Number(id), new Set());
        nodeOwners.get(Number(id)).add(email);
      };
      for (const row of listing.accounts) if (row.platform === 'openai' && row.type === 'oauth' && !sub2ApiPermanentAccountFailure(row)) countNode(row.proxy_id, sub2ApiAccountEmail(row) || 'pool:' + row.id);
      for (const local of jobs.values()) if (!local.deleted) countNode(local.assignedProxyId, local.email.toLowerCase());
      for (const [email, reservation] of accountProxyReservations) countNode(reservation.proxyId, email);
      for (const [id, owners] of nodeOwners) ipGroups.get(proxyIpKey(proxyById.get(id))).proxyCounts.set(id, owners.size);
      // Reserve every preserved target before choosing any new assignment.
      // Batch order must not hide an existing binding from the capacity check.
      for (const account of accounts) {
        const key = account.id || account.email.toLowerCase();
        if (reassign || assignments.has(key) || !account.assignedProxyId) continue;
        const proxy = proxyById.get(normalizeStoredProxyId(account.assignedProxyId));
        if (!proxy) throw httpError(409, `${account.email} 绑定的代理已失效，请修复代理或手动切换 IP`);
        assignments.set(key, proxy);
        const group = ipGroups.get(proxyIpKey(proxy));
        group.accountCount += 1;
        group.proxyCounts.set(proxy.id, (group.proxyCounts.get(proxy.id) || 0) + 1);
      }
      for (const account of accounts) {
        const key = String(account.email || "").toLowerCase();
        if (!reassign && assignments.has(account.id || key)) continue;
        const previousProxy = allProxiesById.get(account.assignedProxyId);
        const previousIp = previousProxy ? proxyIpKey(previousProxy) : null;
        const alternatives = [...ipGroups.values()].filter((group) => !reassign || !previousIp || group.ip !== previousIp);
        if (reassign && previousIp && !alternatives.length) throw httpError(409, `${account.email} 当前 Sub2API 代理没有不同的出口 IP`);
        const allow = proxy => !proxyBindingUnavailable(config, proxy);
        const candidates = alternatives.filter(group => group.accountCount < maxAccountsPerIp && group.proxies.some(allow));
        if (!candidates.length) throw httpError(409, "没有允许新分配的代理或 IP 已达到绑定账号上限；现有绑定保持不变");
        candidates.sort((left, right) => left.accountCount - right.accountCount || left.ip.localeCompare(right.ip));
        const group = candidates[0];
        const proxy = group.proxies.filter(allow).sort((left, right) => (group.proxyCounts.get(left.id) || 0) - (group.proxyCounts.get(right.id) || 0) || left.id - right.id)[0];
        assignments.set(account.id || key, proxy);
        group.accountCount += 1;
        group.proxyCounts.set(proxy.id, (group.proxyCounts.get(proxy.id) || 0) + 1);
      }
      for (const account of accounts) {
        const email = String(account.email || "").toLowerCase();
        const proxy = assignments.get(account.id || email);
        if (proxy) accountProxyReservations.set(email, { proxyId: proxy.id, backend, expiresAt: Date.now() + 300_000 });
      }
      return assignments;
    });
    accountProxyAssignmentPromise = run;
    return run;
  }

  async function assignNextSub2ApiProxy() {
    return (await assignSub2ApiProxies([{ email: crypto.randomUUID() }])).values().next().value;
  }

  function isSub2ApiAccountInMonitoredGroups(account, groupIds) {
    if (!groupIds.length) return true;
    const accountGroupIds = sub2ApiAccountGroupIds(account)
      .map(Number)
      .filter(Number.isSafeInteger);
    return groupIds.some((id) => accountGroupIds.includes(Number(id)));
  }

  function sub2ApiMonitorGroupIds(activeConfig, profileState = null) {
    const profiles = [...(profileState?.profiles || sub2ApiProfiles).values()];
    if (!profiles.length) return [...(activeConfig?.groupIds || [])];
    // An empty group selection means "all OpenAI accounts". Keep that meaning
    // when any profile is configured that way; otherwise monitor the union so a
    // plan bound to a non-active profile is not skipped.
    if (profiles.some((profile) => !Array.isArray(profile.groupIds) || profile.groupIds.length === 0)) return [];
    return [...new Set(profiles.flatMap((profile) => profile.groupIds).map(Number).filter(Number.isSafeInteger))];
  }

  function snapshotSub2ApiProfileState() {
    return {
      profiles: new Map([...sub2ApiProfiles.entries()].map(([id, profile]) => [id, { ...profile }])),
      bindings: { ...sub2ApiPlanTypeBindings },
    };
  }

  function monitorBackendIdentity(config) {
    // Include the key fingerprint so a tenant/key rotation cannot reuse an
    // account-ID PlanType baseline from a different Sub2API installation.
    return crypto.createHash("sha256")
      .update(`${String(config?.baseUrl || "")}\0${String(config?.adminApiKey || "")}`)
      .digest("hex")
      .slice(0, 24);
  }

  function legacyMonitorBackendIdentity(config) {
    return crypto.createHash("sha256")
      .update(String(config?.baseUrl || ""))
      .digest("hex")
      .slice(0, 24);
  }

  function isAutoRepairCoolingDown(job) {
    if (!job.autoRepairLastAttemptAt || consoleSettings.current.monitoringSettings.poolRepairRetrySeconds <= 0) return false;
    return Date.now() - new Date(job.autoRepairLastAttemptAt).getTime() < consoleSettings.current.monitoringSettings.poolRepairRetrySeconds * 1000;
  }

  function codexChecksBlocked(email) {
    if (findJobByEmail(email)?.proxyBindingInProgress || degradationCooldown.isPaused(email)) return true;
    if (sessionResetAutomationPaused(email)) return true;
    if (pendingCodexBlocks.has(String(email).toLowerCase()) || accountAutomationBlocked(email)) return true;
    const state = getSub2ApiAccountStatusForJob({ email });
    // Before a cache exists, the schedulers' fresh account mappings remain the
    // admission check. A known missing/disabled pool member is always blocked.
    return state.inPool !== null && (state.inPool !== true || state.enabled !== true || state.remoteStatus === "error" || state.rateLimited || state.quotaRestricted || usageRestricted(state.usage));
  }
  async function stopUnavailableCodexChecks(email, reason = "达到用量限额") {
    if (!email) return;
    email = String(email).toLowerCase();
    pendingCodexBlocks.add(email);
    modelFingerprint.invalidateAccount(email);
    // Admission gates pause actual requests. Keep the user's durable switches and
    // inherited fingerprint policy intact, so recovery and restarts can resume.
    const backend = monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig);
    const previous = pausedCodexChecks.get(email);
    pausedCodexChecks.set(email, { backend, reason });
    const job = (!previous || previous.backend !== backend || previous.reason !== reason) && findJobByEmail(email);
    if (job) appendJobLog(job, `[codex-status] ${reason}，已暂停过载、冷却统计与降智检测；保留原开关，解除限制后自动恢复。\n`);
  }

  function codexMonitoringAllowed(job, poolState = sub2ApiAccountStatusCache) {
    if (sessionResetAutomationPaused(job.email) || degradationCooldown.isPaused(job.email)) return false;
    const state = getSub2ApiAccountStatusForJob(job, poolState);
    return !pendingCodexBlocks.has(String(job.email).toLowerCase()) && !accountAutomationBlocked(job.email) && state.remoteStatus !== "error" && !state.rateLimited && !state.quotaRestricted && !usageRestricted(state.usage) && state.inPool === true && state.enabled === true;
  }
  function manualFingerprintAllowed(job, poolState = sub2ApiAccountStatusCache) {
    if (job && sessionResetAutomationPaused(job.email)) return false;
    if (!job || job.deleted || pendingCodexBlocks.has(String(job.email).toLowerCase()) || accountAutomationBlocked(job.email)) return false;
    const state = getSub2ApiAccountStatusForJob(job, poolState);
    if (state.inPool !== true || state.remoteStatus === "error" || state.rateLimited || state.quotaRestricted || usageRestricted(state.usage)) return false;
    return state.enabled === true || state.remoteStatus === "active" && (state.accountIds || []).some(id => overloadCooldown.ownsPause(job.email, id) || degradationCooldown.ownsPause(job.email, id));
  }
  async function assertCodexMonitoringAllowed(job) {
    const poolState = await loadSub2ApiAccountStatus({ forceRefresh: true });
    if (!codexMonitoringAllowed(job, poolState)) throw httpError(409, "账号需已加入号池并启用，且未达到用量限额、不处于 429 限流中，才能开启 Codex 检测");
  }

  function setCodexEmailGate(job, required) {
    const state = { required, at: new Date().toISOString() };
    for (const related of jobs.forAccount(job.email)) {
      if (related.deleted) continue;
      related.codexEmailGate = state;
      touch(related);
      void saveJobMetadata(related).catch(error => console.error("[email-gate] 保存状态失败", error.code));
    }
  }
  function accountLoginPause(job) {
    return baseLoginPause(job) || (job.codexEmailGate?.required ? { reason: "codex_email_verification", at: job.codexEmailGate.at } : null);
  }
  function baseLoginPause(job) {
    const entries = [...jobs.forAccount(job.email)].filter(j => !j.deleted);
    return entries.map(j => normalizeLoginAutomationPause(j.loginAutomationPause)).find(p => p?.reason === "mfa_failed")
      || entries.map(j => normalizeLoginAutomationPause(j.loginAutomationPause)).find(Boolean) || null;
  }
  function automaticLoginBlocked(job, kind) {
    return loginAutomationBlocked(accountLoginPause(job), kind);
  }
  function pauseAutomaticLogin(job, reason) {
    const old = baseLoginPause(job);
    const pause = old?.reason === "mfa_failed" || old?.reason === reason ? old : { reason, at: new Date().toISOString() };
    for (const related of jobs.values()) {
      if (related.deleted || related.email.toLowerCase() !== job.email.toLowerCase()) continue;
      if (JSON.stringify(related.loginAutomationPause) === JSON.stringify(pause)) continue;
      related.loginAutomationPause = pause;
      if (reason === "phone_unverified") related.phoneVerificationPending = true;
      appendJobLog(related, `[login-pause] ${loginAutomationPauseMessage(pause)}\n`);
      void saveJobMetadata(related).catch(() => {});
    }
  }
  function clearAutomaticLoginPause(job) {
    for (const related of jobs.values()) {
      if (related.deleted || related.email.toLowerCase() !== job.email.toLowerCase()) continue;
      related.loginAutomationPause = null;
      related.awaitingMfa = false;
      related.phoneVerificationPending = false;
      void saveJobMetadata(related).catch(() => {});
    }
  }

  function getAutoRepairEligibility(job, { degradationRequestId = null } = {}) {
    const ownDegradationReset = degradationRequestId && degradationCooldown.accounts.get(job.email.toLowerCase())?.resetRequestId === degradationRequestId;
    if (inspectionPaused(job.email) || degradationCooldown.isPaused(job.email) && !ownDegradationReset) return {eligible:false,reason:"账号已暂停巡检或正在降智冷却"};
    if (job.autoRepairBlocked) return { eligible: false, reason: "账号已确认封禁、删除或永久停用" };
    if (automaticLoginBlocked(job, "oauth")) return { eligible: false, reason: loginAutomationPauseMessage(accountLoginPause(job)) };
    if (!job.lastAuthAutomated) return { eligible: false, reason: job.lastAuthAutomationReason || "上次授权不是全自动完成" };
    const requirements = job.lastAuthRequirements || {};
    if (requirements.password && !job.password) return { eligible: false, reason: "已保存的密码无法读取" };
    if (requirements.emailOtp && !job.mailApiUrl) return { eligible: false, reason: "缺少可自动收取邮箱验证码的 API" };
    if (requirements.mfa && !job.totpSecret) return { eligible: false, reason: "已保存的 2FA 密钥无法读取" };
    if (!job.password && !job.mailApiUrl) return { eligible: false, reason: "缺少可自动登录的密码或邮件收码 API" };
    if (job.hasTotpCredential && !job.totpSecret) return { eligible: false, reason: "2FA 密钥在当前系统上无法恢复" };
    return { eligible: true, reason: "上次完整登录全自动完成，所需资料仍可用" };
  }

  function finishSub2ApiAutoRepairSuccess(job) {
    const operationPromise = performSub2ApiAutoRepairSuccess(job);
    sub2ApiAutoRepairPromises.add(operationPromise);
    void operationPromise.then(
      () => sub2ApiAutoRepairPromises.delete(operationPromise),
      () => sub2ApiAutoRepairPromises.delete(operationPromise),
    );
    return operationPromise;
  }

  async function performSub2ApiAutoRepairSuccess(job) {
    const operation = job.autoRepairOperation;
    if (!operation) return false;
    job.autoRepairPendingAccountIds = [...new Set(operation.accountIds)];
    job.autoRepairPendingBackend = operation.backend;
    try {
      const payload = await buildSub2ApiUploadPayload([job]);
      const localAccount = payload.accounts.find((account) => sub2ApiAccountEmail(account) === job.email.toLowerCase())
        || payload.accounts[0];
      if (!localAccount?.credentials) throw new Error("新授权文件中没有可更新的账号凭据");

      const pendingIds = new Set(job.autoRepairPendingAccountIds);
      for (const remoteAccount of operation.accounts) {
        const accountId = Number(remoteAccount.id);
        if (!Number.isSafeInteger(accountId) || accountId <= 0) continue;
        // Prefer the newly issued OAuth plan; the remote error row may still carry
        // the old Team plan after a workspace downgrade.
        const remotePlanType = extractPlanTypeFromAccount(remoteAccount, { preferJwt: false });
        const localPlanType = extractPlanTypeFromAccount(localAccount, { preferJwt: false });
        const profileAccount = {
          ...localAccount,
          ...remoteAccount,
          id: remoteAccount.id,
          name: remoteAccount.name,
          credentials: {
            ...(localAccount.credentials && typeof localAccount.credentials === "object" ? localAccount.credentials : {}),
            ...(remoteAccount.credentials && typeof remoteAccount.credentials === "object" ? remoteAccount.credentials : {}),
          },
          extra: {
            ...(localAccount.extra && typeof localAccount.extra === "object" ? localAccount.extra : {}),
            ...(remoteAccount.extra && typeof remoteAccount.extra === "object" ? remoteAccount.extra : {}),
          },
        };
        if (localPlanType || remotePlanType) profileAccount.plan_type = localPlanType || remotePlanType;
        const accountConfig = await resolveSub2ApiWriteConfig(resolveSub2ApiConfigForAccount(operation.config, profileAccount, operation.profileState));
        const credentials = {
          ...(remoteAccount.credentials && typeof remoteAccount.credentials === "object" ? remoteAccount.credentials : {}),
          ...localAccount.credentials,
        };
        if (accountConfig.modelWhitelist.length) {
          credentials.model_mapping = Object.fromEntries(accountConfig.modelWhitelist.map((model) => [model, model]));
        }
        const extra = buildSub2ApiAccountExtra(remoteAccount.extra, accountConfig, remoteAccount);
        const accountName = renderSub2ApiAccountName(accountConfig.accountNameTemplate, {
          ...localAccount,
          id: remoteAccount.id,
          name: remoteAccount.name,
        });
        const accountUpdate = {
          credentials,
          extra,
          ...(job.remarkSyncPending ? { notes: pendingPoolRemark(job, remoteAccount) } : {}),
          ...(accountName ? { name: accountName } : {}),
          ...(accountConfig.groupIds.length ? { group_ids: fingerprintGroupIds(accountConfig, profileAccount, accountConfig.groupIds, remoteAccount) } : {}),
          ...await sub2ApiProxyFieldsForAccount(accountConfig, job.email, remoteAccount),
          ...(accountConfig.concurrency !== null ? { concurrency: accountConfig.concurrency } : {}),
          ...(accountConfig.loadFactor !== null ? { load_factor: accountConfig.loadFactor } : {}),
          ...(accountConfig.priority !== null && !accountConfig.importDatePriority?.enabled ? { priority: accountConfig.priority } : {}),
        };
        await writePoolAccount(operation.config, remoteAccount, accountUpdate);
        await recoverSub2ApiAuthorization(operation.config, accountId, job.email, { monitorRepair: true });
        pendingIds.delete(accountId);
        job.autoRepairPendingAccountIds = [...pendingIds];
      }

      job.autoRepairLastSuccessAt = new Date().toISOString();
      job.autoRepairLastError = null;
      job.autoRepairPendingAccountIds = [];
      job.autoRepairPendingBackend = null;
      job.autoRepairOperation = null;
      clearAutoRepairBlock(job);
      appendJobLog(job, `[monitor] 已用新授权覆盖更新 Sub2API 中的 ${operation.accountIds.length} 条账号记录。\n`);
      touch(job);
      await saveJobMetadata(job);
      await resumePostAuthorizationAfterSync(job);
      return true;
    } catch (error) {
      job.autoRepairLastAttemptAt = new Date().toISOString();
      job.autoRepairLastError = String(error?.message || error).slice(0, 500);
      job.autoRepairOperation = null;
      appendJobLog(job, `[monitor] 新授权已生成，但更新 Sub2API 失败：${job.autoRepairLastError}。下次巡检会优先重传，不会重复登录。\n`);
      touch(job);
      await saveJobMetadata(job);
      return false;
    }
  }

  async function finishSub2ApiAutoRepairFailure(job) {
    if (!job.autoRepairOperation) return;
    const operation = job.autoRepairOperation;
    job.autoRepairOperation = null;
    job.autoRepairLastAttemptAt = new Date().toISOString();
    job.autoRepairLastError = job.autoRepairBlockedReason || job.lastError || "自动重新登录并授权未完成";
    appendJobLog(job, job.autoRepairBlocked
      ? "[monitor] 自动授权确认账号已永久不可用，已停止后续巡检。\n"
      : `[monitor] 本次自动授权未完成，${consoleSettings.current.monitoringSettings.poolRepairRetrySeconds} 秒内不会重复启动。\n`);
    if (!job.autoRepairBlocked) {
      job.autoRepairPendingAccountIds = [];
      job.autoRepairPendingBackend = operation.backend;
    }
    touch(job);
    await saveJobMetadata(job);
  }

  async function accountCredentialsForCopy(ids) {
    const selected = resolveSelectedJobs(ids);
    const lines = [];
    for (const job of selected) {
      let password = job.password || "";
      let totpSecret = job.totpSecret || "";
      if ((!password && job.hasPasswordCredential) || (!totpSecret && job.hasTotpCredential)) {
        const stored = await loadStoredLoginCredentials(job.email);
        if (job.hasPasswordCredential) password ||= stored.password;
        if (job.hasTotpCredential) totpSecret ||= stored.totpSecret;
      }
      if ((job.hasPasswordCredential || job.loginMode === "password") && !password) {
        throw httpError(409, `${job.email} 的密码未能从系统安全凭据存储读取，请重新导入该账号资料`);
      }
      if (job.hasTotpCredential && !totpSecret) {
        throw httpError(409, `${job.email} 的 2FA 密钥未能从系统安全凭据存储读取，请重新导入该账号资料`);
      }
      if ([job.loginEmail, password, totpSecret].some(value => /[\r\n]|----/.test(value))) {
        throw httpError(409, `${job.email} 的凭据包含换行或分隔符，请在账号凭据中单独复制`);
      }
      lines.push([job.loginEmail, password, totpSecret].join("----"));
    }
    return { text: lines.join("\n"), count: lines.length };
  }

  async function exportSourceAccounts(res, ids) {
    const selected = resolveSelectedJobs(ids);
    const lines = [];
    for (const job of selected) {
      let password = job.password || "";
      let totpSecret = job.totpSecret || "";
      if ((!password && job.hasPasswordCredential) || (!totpSecret && job.hasTotpCredential)) {
        const storedCredentials = await loadStoredLoginCredentials(job.email);
        password ||= storedCredentials.password;
        totpSecret ||= storedCredentials.totpSecret;
      }
      if ((job.loginMode === "password" || job.hasPasswordCredential) && !password) {
        throw httpError(409, `${job.email} 的密码未能从系统安全凭据存储读取，请重新导入该账号资料`);
      }
      if (job.hasTotpCredential && !totpSecret) {
        throw httpError(409, `${job.email} 的 2FA 密钥未能从系统安全凭据存储读取，请重新导入该账号资料`);
      }
      if (totpSecret && job.remark) {
        if (/[\r\n]/.test(job.remark)) throw httpError(409, `${job.email} 的备注包含换行，请使用 JSON 下载保留完整备注`);
        totpSecret += `(${job.remark})`;
      }
      if (password) {
        const parts = [job.loginEmail, password];
        if (job.mailRequestBody) parts.push(job.mailRequestBody);
        else if (job.mailApiUrl) parts.push(job.mailApiUrl);
        if (totpSecret) parts.push(totpSecret);
        lines.push(parts.join("----"));
        continue;
      }
      if (job.mailRequestBody) {
        lines.push(totpSecret
          ? `${job.loginEmail}----${job.mailRequestBody}----${totpSecret}`
          : `${job.loginEmail}----${job.mailRequestBody}`);
        continue;
      }
      if (job.mailApiUrl) {
        lines.push(totpSecret
          ? `${job.loginEmail}----${job.mailApiUrl}----${totpSecret}`
          : `${job.loginEmail}----${job.mailApiUrl}`);
        continue;
      }
      if (job.loginMode === "manual") {
        throw httpError(409, `${job.email} 是旧版本任务，原始登录资料未保存，请重新导入该账号资料后再导出`);
      }
      lines.push(totpSecret ? `${job.loginEmail}--------${totpSecret}` : job.loginEmail);
    }
    const payload = Buffer.from(`\uFEFF${lines.join("\n")}\n`, "utf8");
    res.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="chatgpt-account-source-${lines.length}-accounts-${downloadTimestamp()}.txt"`,
      "content-length": payload.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(payload);
  }

  function publicJob(job) {
    const poolState = sub2ApiAccountStatusCache;
    const row = readJobListRow(job, poolState);
    return publicJobDetails(row, publicSelectionJob(row), poolState);
  }

  function publicJobDetails({ job, pool: sub2ApiStatus, planType, blocked }, selection, poolState) {
    const autoRepair = getAutoRepairEligibility(job);
    const queuePosition = job.status === "queued" ? getQueuePosition(job) : 0;
    const codexEligible = codexMonitoringAllowed(job, poolState);
    const overloadState = overloadMonitor.snapshot(job.email), cooldownState = overloadCooldown.snapshot(job.email);
    const fingerprintState = modelFingerprint.snapshot(job.email, planType || "unknown");
    return {
      ...selection,
      remark: job.remark || "",
      accountTags: readAccountTags(job.remark, job.accountTagsCleared),
      remarkSyncPending: Boolean(job.remarkSyncPending),
      accountCostCny: restoredAccountCost(job.accountCostCny),
      smsFixedCostCny: smsExpenses.total(job.email),
      accountBaseCostCny: restoredAccountCost(job.accountBaseCostCny ?? job.accountCostCny),
      accountCostUpdatedAt: job.accountCostUpdatedAt || null,
      prompt: activeSessionReset(job)?.status === "cooling" ? "设备已登出，等待冷却结束后重新登录"
        : job.status === "queued"
        ? `排队中，前方还有 ${Math.max(0, queuePosition - 1)} 条任务`
        : job.status === "failed" && /^CODEX_AUTH_/.test(job.lastError || "") ? "Codex 授权未完成，原 Web 会话状态独立保留" : job.prompt,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      lastOperationAt: job.lastOperationAt || job.createdAt,
      lastOperationType: job.lastOperationType || "initial_authorization",
      completedAt: job.completedAt,
      startedAt: job.startedAt,
      durationMs: getJobDurationMs(job),
      sub2apiGroupIds: sub2ApiStatus.groupIds,
      sub2apiRemoteStatus: sub2ApiStatus.remoteStatus,
      sub2apiRemoteErrors: sub2ApiStatus.remoteErrors || [],
      sub2apiUsage: publicSub2ApiUsage(sub2ApiStatus.usage, sub2ApiStatus.quotaRestricted),
      codexStatusEligible: codexEligible,
      canCheckModelFingerprint: manualFingerprintAllowed(job, poolState),
      sub2apiRateLimited: sub2ApiStatus.rateLimited === true,
      sub2apiQuotaRestricted: sub2ApiStatus.quotaRestricted === true || usageRestricted(sub2ApiStatus.usage),
      overloadDetection: { ...overloadState, enabled: codexEligible && overloadState.enabled },
      overloadAutoCooldown: { ...cooldownState, enabled: codexEligible && cooldownState.enabled },
      degradationCooldown: degradationCooldown.snapshot(job.email),
      modelFingerprint: { ...fingerprintState, enabled: codexEligible && fingerprintState.enabled },
      lastError: oauthErrorMessage(job.lastError),
      poolOnly: Boolean(job.poolOnly),
      loginMode: job.loginMode || (job.mailApiUrl ? "email_otp" : "manual"),
      hasTotpKey: hasJobTotpKey(job),
      securityState: publicSecurityState(job),
      loginAutomationPause: accountLoginPause(job),
      phoneVerificationPending: job.phoneVerificationPending === true,
      autoEmailOtp: Boolean(job.mailApiUrl),
      mailStatus: job.mailStatus,
      mailApiError: job.mailApiError,
      currentPhone: job.currentPhone,
      phoneError: job.phoneError,
      totpSetupSecret: job.status === "totp_setup_otp" ? job.totpSetupSecret : null,
      totpSetupUri: job.status === "totp_setup_otp" ? job.totpSetupUri : null,
      totpSetupError: job.totpSetupError || null,
      totpSetupReplaceExisting: Boolean(job.totpSetupReplaceExisting),
      totpRotationRemoteDisabled: Boolean(job.totpRotationRemoteDisabled),
      totpRotationStage: job.totpRotationStage || null,
      totpRotationIncomplete: Boolean(job.totpRotationIncomplete),
      passwordAddError: job.passwordAddError || null,
      passwordAddedAt: job.passwordAddedAt || null,
      smsProviderId: job.smsProviderId,
      smsProviderName: job.smsProviderName,
      smsServiceLabel: job.smsServiceLabel,
      smsStatus: job.smsStatus,
      smsPendingCancellationCount: smsCancellations.count(job.id),
      smsError: job.smsError,
      securityCheckRequired: Boolean(job.securityCheckRequired),
      webSessionAvailable: Boolean(job.webSessionAvailable),
      workspaceOAuthPending: job.workspaceOAuthPending || null,
      webSessionVerifiedAt: job.webSessionVerifiedAt || null,
      webCredentialSync: publicWebCredentialSync(job, planType, { blocked }),
      webSessionReadError: job.webSessionReadError || null,
      webLoginAttemptId: job.webLoginAttemptId || null,
      webLoginPending: Boolean(job.webLoginPreviousState),
      webLoginCompletedAt: job.webLoginCompletedAt || null,
      webLoginError: job.webLoginError || null,
      webSessionRepairRetryAt: webSessionRepairRetryAt(job),
      restartRequired: job.restartRequired,
      proxyConfigured: Boolean(job.proxyUrl),
      assignedProxyId: normalizeStoredProxyId(job.assignedProxyId),
      boundIps: publicBoundIps(sub2ApiStatus.inPool === true ? sub2ApiStatus.proxyIds || [] : [job.assignedProxyId].filter(Boolean), job),
      boundProxies: publicBoundProxies(sub2ApiStatus.inPool === true ? sub2ApiStatus.proxyIds || [] : [job.assignedProxyId].filter(Boolean), job),
      boundProxyStatus: blocked && !job.banProxyReleasePending ? "unbound" : sub2ApiStatus.inPool === true ? (sub2ApiStatus.proxyIds?.length ? "bound" : "direct")
        : job.assignedProxyId ? "bound" : job.authorizationProxySelected ? "direct" : "unbound",
      poolRefreshReady: Boolean(job.poolRefreshReady),
      poolRefreshAction: normalizePoolRefreshAction(job.poolRefreshAction),
      poolRefreshDueAt: job.poolRefreshDueAt || null,
      poolRefreshError: oauthErrorMessage(job.poolRefreshError) || null,
      poolRefreshFailure: job.poolRefreshFailure || null,
      autoRepairEligible: autoRepair.eligible,
      autoRepairEligibilityReason: autoRepair.reason,
      autoRepairBlocked: Boolean(job.autoRepairBlocked),
      autoRepairBlockedReason: job.autoRepairBlockedReason || null,
      banProxyReleasePending: Boolean(job.banProxyReleasePending),
      banProxyReleaseError: job.banProxyReleaseError || null,
      banProxyReleasedAt: job.banProxyReleasedAt || null,
      autoRepairLastAttemptAt: job.autoRepairLastAttemptAt || null,
      autoRepairLastSuccessAt: job.autoRepairLastSuccessAt || null,
      autoRepairLastError: job.autoRepairLastError || null,
      autoTaskActions: Array.isArray(job.autoTaskActions) ? [...job.autoTaskActions] : [],
      autoTaskStatus: job.autoTaskStatus || "idle",
      autoTaskIndex: Number(job.autoTaskIndex || 0),
      autoTaskError: job.autoTaskError || null,
      autoTaskErrorAt: job.autoTaskErrorAt || null,
      autoTaskEligible: job.autoTaskEligible === true,
      attempt: job.attempt,
      queuePosition,
    };
  }

  async function getAccountUsage(job, forceRefresh = false) {
    // Normal reads use the low-cost snapshot synchronized with the Sub2API account list.
    // An explicit refresh delegates the upstream probe to Sub2API for this account only.
    if (!job?.email) throw new Error("ACCOUNT_USAGE_CREDENTIALS_UNAVAILABLE: 账号标识无效");
    const state = await loadSub2ApiAccountStatus({ forceRefresh });
    let status = getSub2ApiAccountStatusForJob(job, state);
    if (forceRefresh && status.inPool === true && status.accountIds.length) {
      const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
      const [refreshed, totals] = await Promise.all([
        refreshSub2ApiAccountUsage(config, status.accountIds),
        readUsageTotals(config, status.accountIds, { forceRefresh: true, manual: true }),
      ]);
      if (refreshed || totals.size) {
        const entry = state.accounts.get(String(job.email || "").toLowerCase());
        const previousUsage = entry?.usage || status.usage || null;
        const merged = { ...mergeSub2ApiUsage(previousUsage, refreshed, { activeRefresh: true }), cacheKey: usageSnapshotKey(state.backend, job.email, status.accountIds),
          totals: mergeUsageTotals(previousUsage?.totals, combineUsageTotals(status.accountIds, totals)) };
        if (entry) {
          entry.usage = merged;
          entry.quotaRestricted = usageRestricted(merged);
          entry.fetchedAt = new Date().toISOString();
          state.fetchedAt = entry.fetchedAt;
        }
        status = { ...status, usage: merged, quotaRestricted: usageRestricted(merged) };
        if (!job.deleted) await persistUsageSnapshots(state);
        if (usageRestricted(merged)) {
          await stopUnavailableCodexChecks(job.email);
          pendingCodexBlocks.delete(String(job.email).toLowerCase());
        } else if (codexMonitoringAllowed(job) && pausedCodexChecks.has(String(job.email).toLowerCase())) {
          pausedCodexChecks.delete(String(job.email).toLowerCase());
          appendJobLog(job, "[codex-status] 用量同步确认限额已解除，按原开关恢复检测。\n");
          overloadMonitor.trigger(); overloadCooldown.trigger(); modelFingerprint.trigger();
        }
      }
    }
    const usage = publicSub2ApiUsage(status.usage, status.quotaRestricted);
    return usage || {
      source: "sub2api",
      fetchedAt: state.fetchedAt || null,
      planType: getJobPlanType(job, state),
      allowed: null,
      limitReached: null,
      primary: null,
      secondary: null,
      credits: null,
      resetCredits: null,
    };
  }

  async function refreshSub2ApiAccountUsage(config, accountIds) {
    if (!config?.baseUrl || !config?.adminApiKey) return null;
    const ids = [...new Set(accountIds.map((value) => normalizeSub2ApiAccountId(value)).filter(Boolean))].slice(0, 8);
    if (!ids.length) return null;
    const [responses, resetCredits] = await Promise.all([Promise.allSettled(ids.map((accountId) =>
      requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/usage?source=active&force=true`).then((payload) => normalizeSub2ApiUsagePayload(payload)),
    )), readResetCredits(config, ids, { forceRefresh: true, manual: true })]);
    const usages = responses
      .filter((result) => result.status === "fulfilled")
      .map((result) => result.value)
      .filter(Boolean);
    // Card refreshes have their own clock. They must not make an old usage
    // response appear newer merely because a card request completed later.
    usages.push(...[...resetCredits.values()].filter(Boolean).map(next => ({
      source: "sub2api", resetCredits: next.resetCredits, resetCreditsObserved: true,
      resetCreditsFetchedAt: next.resetCreditsFetchedAt, resetCreditsStale: next.resetCreditsStale,
    })));
    if (!usages.length) return null;
    return usages.reduce((current, next) => mergeSub2ApiUsage(current, next), null);
  }

  function normalizeSub2ApiUsagePayload(payload, { resetCreditsRefreshed = false } = {}) {
    const envelope = payload?.data && typeof payload.data === "object" ? payload.data : payload;
    const data = envelope?.usage && typeof envelope.usage === "object" ? envelope.usage : envelope;
    if (!data || typeof data !== "object") return null;
    const rateLimit = data.rate_limit && typeof data.rate_limit === "object" ? data.rate_limit : {};
    const primary = normalizeSub2ApiResponseWindow(
      data.five_hour ?? data.fiveHour ?? rateLimit.primary_window ?? rateLimit.primaryWindow,
      "5h",
    );
    const secondary = normalizeSub2ApiResponseWindow(
      data.seven_day ?? data.sevenDay ?? rateLimit.secondary_window ?? rateLimit.secondaryWindow,
      "7d",
    );
    const snapshotTimestamp = normalizeSub2ApiUsageDate(data.updated_at ?? data.updatedAt ?? data.fetched_at ?? data.fetchedAt);
    const fetchedAt = snapshotTimestamp || new Date().toISOString();
    const credits = normalizeSub2ApiCredits(data.credits);
    const resetCredits = normalizeResetCredits(data.rate_limit_reset_credits);
    const explicitStatus = [data.allowed, data.limit_reached, rateLimit.allowed, rateLimit.limit_reached].some(value => typeof value === "boolean");
    if (!primary && !secondary && !credits && !resetCredits && !resetCreditsRefreshed && !explicitStatus) return null;
    const inferredLimitReached = [primary, secondary].some((window) => window?.usedPercent != null && window.usedPercent >= 100);
    const limitReached = typeof data.limit_reached === "boolean"
      ? data.limit_reached
      : typeof rateLimit.limit_reached === "boolean"
        ? rateLimit.limit_reached
        : inferredLimitReached;
    const explicitAllowed = typeof data.allowed === "boolean"
      ? data.allowed
      : typeof data.limit_reached === "boolean"
        ? !data.limit_reached
        : typeof rateLimit.allowed === "boolean"
          ? rateLimit.allowed
          : typeof rateLimit.limit_reached === "boolean"
            ? !rateLimit.limit_reached
            : null;
    return {
      source: "sub2api",
      fetchedAt,
      // Active force-refresh responses without a provider timestamp are newer
      // observations than a dated account-list snapshot, not "unknown age".
      snapshotTimestamp: snapshotTimestamp || fetchedAt,
      ...(primary || secondary || credits ? { stale: false } : {}),
      planType: null,
      allowed: explicitAllowed ?? (primary || secondary ? !limitReached : null),
      limitReached: primary || secondary || typeof data.limit_reached === "boolean" || typeof rateLimit.limit_reached === "boolean" ? limitReached : null,
      primary,
      secondary,
      credits,
      resetCredits,
      resetCreditsObserved: resetCreditsRefreshed || Object.hasOwn(data, "rate_limit_reset_credits"),
      resetCreditsFetchedAt: new Date().toISOString(),
    };
  }

  function normalizeSub2ApiResponseWindow(value, fallbackWindow) {
    if (!value || typeof value !== "object") return null;
    const usedPercent = firstSub2ApiUsageValue(
      [value.utilization, value.used_percent, value.usedPercent],
      normalizeSub2ApiUsagePercent,
    );
    const resetAt = firstSub2ApiUsageValue(
      [value.resets_at, value.reset_at, value.resetAt],
      normalizeSub2ApiUsageDate,
    );
    const resetAfterSeconds = firstSub2ApiUsageValue(
      [value.remaining_seconds, value.reset_after_seconds, value.resetAfterSeconds],
      normalizeSub2ApiUsageSeconds,
    );
    if (usedPercent === null && !resetAt && resetAfterSeconds === null) return null;
    return {
      usedPercent: usagePercentAfterReset(usedPercent, resetAt),
      resetAfterSeconds: resetAfterSeconds && resetAfterSeconds > 0 ? resetAfterSeconds : null,
      resetAt,
      limitWindowSeconds: firstSub2ApiUsageValue(
        [value.limit_window_seconds, value.limitWindowSeconds],
        normalizeSub2ApiUsageSeconds,
      ) || (fallbackWindow === "5h" ? 18_000 : 604_800),
    };
  }

  function usagePercentAfterReset(usedPercent, resetAt) {
    if (usedPercent === null || !resetAt) return usedPercent;
    return Date.parse(resetAt) <= Date.now() ? 0 : usedPercent;
  }

  function normalizeSub2ApiCredits(value) {
    if (!value || typeof value !== "object") return null;
    return {
      hasCredits: typeof value.has_credits === "boolean" ? value.has_credits : typeof value.hasCredits === "boolean" ? value.hasCredits : null,
      unlimited: typeof value.unlimited === "boolean" ? value.unlimited : null,
      balance: value.balance === null || value.balance === undefined ? null : String(value.balance),
      overageLimitReached: typeof value.overage_limit_reached === "boolean" ? value.overage_limit_reached : null,
    };
  }

  async function publicCredentialDetails(job, persisted = null) {
    let sub2apiJson = "";
    try {
      const raw = await fs.readFile(job.outputPath, "utf8");
      sub2apiJson = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {}
    return {
      email: job.loginEmail,
      password: job.password || "",
      totpSecret: job.totpSecret || "",
      hasPassword: Boolean(job.password || job.hasPasswordCredential),
      hasTotpKey: hasJobTotpKey(job),
      passwordAvailable: Boolean(job.password),
      totpSecretAvailable: Boolean(job.totpSecret),
      sub2apiJson,
      hasSub2apiJson: Boolean(sub2apiJson),
      persisted,
    };
  }

  function normalizePlanType(value) {
    const text = String(value || "").trim();
    return text.length > 0 && text.length <= 128 ? text : "";
  }

  function extractPlanTypeFromAccount(account, { preferJwt = true } = {}) {
    const fromJwt = extractPlanTypeFromJwt(account?.credentials?.id_token);
    const direct = normalizePlanType(
      account?.plan_type
        || account?.planType
        || account?.credentials?.plan_type
        || account?.credentials?.planType
        || account?.extra?.plan_type
        || account?.extra?.planType,
    );
    return preferJwt ? (fromJwt || direct) : (direct || fromJwt);
  }

  function extractPlanTypeFromJwt(jwt) {
    if (!jwt) return "";
    try {
      const [, payload] = String(jwt).split(".");
      if (!payload) return "";
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      const authClaims = claims?.["https://api.openai.com/auth"];
      return normalizePlanType(
        authClaims?.plan_type
          || claims?.plan_type
          || authClaims?.chatgpt_plan_type
          || claims?.["https://api.openai.com/auth.chatgpt_plan_type"]
          || claims?.chatgpt_plan_type,
      );
    } catch {
      return "";
    }
  }

  async function readPlanTypeFromOutput(outputPath) {
    try {
      const data = JSON.parse(await fs.readFile(outputPath, "utf8"));
      return extractPlanTypeFromAccount(data?.accounts?.[0]) || null;
    } catch {
      return null;
    }
  }

  function publicSelectionJob({ job, pool: sub2ApiStatus, planType, blocked, displayStatus }) {
    return {
      id: job.id,
      email: job.loginEmail,
      inspectionPaused: inspectionPaused(job.email),
      status: job.status,
      displayStatus: displayStatus || (inspectionPaused(job.email)?"inspection_paused":displayLoginStatus(job)),
      planType,
      isMotherAccount: Boolean(job.teamOwnerWorkspaceIds?.length),
      teamOwnerWorkspaceIds: job.teamOwnerWorkspaceIds || [],
      teamParentJobId: job.teamParentJobId || null,
      teamWorkspaceId: job.teamWorkspaceId || null,
      workspaceFallback: job.workspaceFallback || null,
      teamOwnerEmail: job.teamOwnerEmail || null,
      workspaceInvitation: job.workspaceInvitation || null,
      teamPoolUploadStatus: job.teamPoolUploadStatus || null,
      teamPoolUploadError: job.teamPoolUploadError || null,
      sub2apiInPool: sub2ApiStatus.inPool,
      sub2apiEnabled: sub2ApiStatus.enabled,
      sub2apiPriority: sub2ApiStatus.priority,
      sub2apiConcurrency: sub2ApiStatus.concurrency,
      sub2apiAccountId: sub2ApiStatus.accountId,
      sub2apiAccountIds: sub2ApiStatus.accountIds,
      canDownload: Boolean(job.resultSaved && !job.workspaceOAuthPending),
      canCancel: isActive(job.status) || Boolean(activeSessionReset(job) || job.poolRefreshAction),
      sub2apiPlanType: sub2ApiStatus.planType,
      canRetry: !blocked && ["failed", "mfa_failed", "canceled", "reauth_required", "resume_available"].includes(job.status),
      canResume: canResumeAuthorization(job),
      canRegenerate: !blocked && !job.workspaceOAuthPending && job.status === "completed" && job.resultSaved,
      canForceRelogin: canForceRelogin(job) && !activeSessionReset(job),
      canResetSessions: canResetAccountSessions(job),
      sessionReset: accountSessionResets.publicState(job.email),
      canLoginWeb: canLoginWeb(job),
      webSessionCheckAttemptId: manualWebSessionChecks.get(job.id)?.attemptId || null,
      webSessionCheckPending: webSessionCheckPending(job),
      webSessionMaintenancePause: job.webSessionMaintenancePause || null,
      webSessionCheckStatus: manualWebSessionChecks.get(job.id)?.phase || null,
      webSessionCheckError: manualWebSessionChecks.get(job.id)?.error || null,
      webSessionStatus: blocked ? "banned" : job.webSessionStatus || "absent",
      canLogoutAllSessions: canLogoutAllSessions(job),
      canSwitchProxy: jobCanSwitchProxy(job),
      canSetupTotp: canSetupTotp(job),
      canReplaceTotp: canReplaceTotp(job),
      canAddPassword: canAddPassword(job),
      canReplacePassword: canReplacePassword(job),
    };
  }

  function canResumeAuthorization(job) {
    return !accountAutomationBlocked(job.email) && ["failed", "mfa_failed", "canceled", "reauth_required", "resume_available"].includes(job.status)
      && Boolean(job.loginCheckpointAvailable);
  }

  function canLogoutAllSessions(job) {
    return !activeSessionReset(job) && !accountAutomationBlocked(job.email) && Boolean(job.webSessionAvailable || (job.resultSaved && !job.webSessionStatus)) && canForceRelogin(job);
  }

  function canLoginWeb(job, { maintenance = false, checking = false } = {}) {
    // A failed, finished refresh is not a running operation. Keep manual controls
    // unchanged, but let maintenance re-check it under the existing retry cooldown.
    const failedRefresh = maintenance && !job.child && !job.poolRefreshReady && Boolean(job.poolRefreshError)
      && ["failed", "mfa_failed", "reauth_required", "resume_available"].includes(job.status);
    const failedReset = job.poolRefreshAction === "session-reset" && !job.child && !job.poolRefreshReady
      && accountSessionResets.get(job.email)?.status === "failed";
    const poolOperationIdle = !job.poolRefreshAction || failedRefresh || failedReset || accountAutomationBlocked(job.email);
    return !activeSessionReset(job) && (checking || !webSessionCheckPending(job)) && (!maintenance || !accountAutomationBlocked(job.email)) && canStartAccountTask(job) && poolOperationIdle && !job.autoRepairOperation
      && !["pending", "queued", "running"].includes(job.autoTaskStatus);
  }

  function canStartAccountTask(job) {
    return !job.proxyBindingInProgress && !job.webLoginPreviousState && ["completed", "failed", "mfa_failed", "banned", "canceled", "reauth_required", "resume_available"].includes(job.status);
  }

  function canForceRelogin(job) {
    return !accountAutomationBlocked(job.email) && canStartAccountTask(job);
  }

  function canSetupTotp(job) {
    if (accountAutomationBlocked(job.email)) return false;
    if (hasJobTotpKey(job) || job.totpKnownEnabled) return false;
    if (job.status === "completed" && (job.resultSaved || job.webSessionAvailable)) return true;
    return Boolean(job.loginCheckpointAvailable)
      && ["phone", "phone_otp", "resume_available", "failed", "mfa_failed", "canceled", "reauth_required"].includes(job.status);
  }

  function canAddPassword(job) {
    if (accountAutomationBlocked(job.email)) return false;
    if (job.password || job.hasPasswordCredential) return false;
    if (job.status === "completed" && (job.resultSaved || job.webSessionAvailable)) return true;
    return Boolean(job.loginCheckpointAvailable)
      && ["phone", "phone_otp", "resume_available", "failed", "mfa_failed", "canceled", "reauth_required"].includes(job.status);
  }

  function canReplacePassword(job) {
    return !accountAutomationBlocked(job.email) && canForceRelogin(job)
      && Boolean(job.resultSaved || job.loginCheckpointAvailable || job.webSessionAvailable)
      && !["pending", "running"].includes(job.autoTaskStatus);
  }

  function setStage(job, status, prompt) {
    if (isTerminalStatus(job.status)) return;
    job.status = status;
    job.prompt = prompt;
    job.lastError = null;
    touch(job);
  }

  function failJob(job, message) {
    if (isTerminalStatus(job.status)) return;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    const permanentAccountFailure = isPermanentAccountFailure(message);
    job.status = permanentAccountFailure ? "banned" : "failed";
    job.prompt = permanentAccountFailure ? "账号已封禁，号池监控已永久跳过" : "流程失败";
    job.lastError = message;
    if (job.webSessionMonitorRepair) {
      job.webSessionMonitorRepair = false;
      void webSessionMonitor.repairFinished(job.email, { success: false }).catch(() => {});
    }
    if (permanentAccountFailure) markAutoRepairBlocked(job, message);
    touch(job);
    void saveJobMetadata(job).catch(() => {});
  }

  function markMfaFailed(job, reason = "2FA 验证未完成") {
    pauseAutomaticLogin(job, "mfa_failed");
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.status = "mfa_failed";
    job.prompt = "2FA 未通过，流程已停止";
    job.lastError = reason;
    job.child = null;
    touch(job);
  }

  function beginAuthorizationAutomationAttempt(job, source) {
    job.authAutomationAttempt = {
      source,
      startedAt: new Date().toISOString(),
      requirements: { password: false, emailOtp: false, mfa: false },
      automatic: { password: false, emailOtp: false, mfa: false },
      manual: { password: false, emailOtp: false, mfa: false },
    };
  }

  function markAuthorizationRequirement(job, field) {
    if (job.runMode === "web_login") return;
    if (!job.authAutomationAttempt?.requirements || !Object.hasOwn(job.authAutomationAttempt.requirements, field)) return;
    job.authAutomationAttempt.requirements[field] = true;
  }

  function markAuthorizationAutomatic(job, field) {
    if (job.runMode === "web_login") return;
    if (!job.authAutomationAttempt?.automatic || !Object.hasOwn(job.authAutomationAttempt.automatic, field)) return;
    job.authAutomationAttempt.automatic[field] = true;
  }

  function markAuthorizationManual(job, field) {
    if (job.runMode === "web_login") return;
    if (!job.authAutomationAttempt?.manual || !Object.hasOwn(job.authAutomationAttempt.manual, field)) return;
    job.authAutomationAttempt.manual[field] = true;
  }

  function completeAuthorizationAutomationAttempt(job) {
    const attempt = job.authAutomationAttempt;
    if (!attempt) return;
    const reasons = [];
    for (const [field, label] of [["password", "密码"], ["emailOtp", "邮箱验证码"], ["mfa", "登录 2FA 验证码"]]) {
      if (attempt.manual[field]) reasons.push(`${label}由用户手动输入`);
      else if (attempt.requirements[field] && !attempt.automatic[field]) reasons.push(`${label}未记录为自动完成`);
    }
    const hasAutomaticLoginSource = attempt.requirements.password
      || attempt.requirements.emailOtp
      || Boolean(job.password || job.mailApiUrl);
    if (!hasAutomaticLoginSource) reasons.push("没有可用于下次自动登录的密码或邮件收码接口");

    job.lastAuthAutomated = reasons.length === 0;
    job.lastAuthAutomationReason = reasons.length ? reasons.join("；") : "上次完整登录未需要人工输入密码、邮箱码或登录 2FA";
    job.lastAuthAutomatedAt = new Date().toISOString();
    job.lastAuthRequirements = { ...attempt.requirements };
    job.authAutomationAttempt = null;
    appendJobLog(job, job.lastAuthAutomated
      ? "[automation] 本次完整登录已记录为可自动修复。\n"
      : `[automation] 本次完整登录不可自动修复：${job.lastAuthAutomationReason}。\n`);
  }

  function clearAutoRepairBlock(job) {
    job.autoRepairBlocked = false;
    job.autoRepairBlockedReason = null;
    job.autoRepairBlockedAt = null;
    job.banProxyReleasePending = false;
    job.banProxyReleaseError = null;
  }

  function markAutoRepairBlocked(job, reason, context = {}) {
    const alreadyBlocked = job.autoRepairBlocked;
    job.autoRepairBlocked = true;
    job.autoRepairBlockedReason = String(reason || "账号已被永久停用").slice(0, 500);
    job.autoRepairBlockedAt ||= new Date().toISOString();
    job.autoRepairLastError = job.autoRepairBlockedReason;
    job.autoRepairPendingAccountIds = [];
    job.autoRepairPendingBackend = null;
    job.autoRepairOperation = null;
    if (!alreadyBlocked) appendJobLog(job, "[monitor] 已确认账号被封禁、删除或永久停用，已停止该账号自动化。\n");
    const email = job.email.toLowerCase();
    modelFingerprint.invalidateAccount(email);
    if (automationBlockRunning.has(email)) return;
    automationBlockRunning.add(email);
    const operation = (automationBlockWrites.get(email) || Promise.resolve()).catch(() => {}).then(async () => {
      for (const related of jobs.values()) {
        if (related.email.toLowerCase() !== email) continue;
        related.autoRepairBlocked = true;
        related.autoRepairBlockedReason = job.autoRepairBlockedReason;
        related.autoRepairBlockedAt = job.autoRepairBlockedAt;
        const manualWeb = related.manualBannedWebLogin && (related.runMode === "web_login" || related.queuedMode === "web_login");
        if (!manualWeb && !isTerminalStatus(related.status)) {
          related.child?.kill("SIGTERM");
          related.queuedMode = null;
          related.queueRunId = null;
        }
        if (!manualWeb) related.status = "banned";
        related.banProxyReleasePending = true;
        related.banProxyReleaseError = null;
        related.assignedProxyId = null;
        related.authorizationProxySelected = false;
        related.proxyUrl = null;
        related.boundIp = null;
        related.boundProxyName = null;
        related.fixedProxy = false;
        if (!manualWeb) related.prompt = "账号已确认封禁，已停止自动化；正在解除 IP 绑定";
        clearPoolRefreshTimer(related);
        related.poolRefreshAction = null; related.poolRefreshDueAt = null; related.poolRefreshReady = false;
        if (["pending", "running"].includes(related.autoTaskStatus)) {
          related.autoTaskStatus = "failed"; related.autoTaskError = "账号已确认永久停用，自动任务已停止";
          related.autoTaskErrorAt = new Date().toISOString();
        }
        await saveJobMetadata(related);
      }
      accountProxyReservations.delete(email);
      if (overloadMonitor.snapshot(email).enabled) await overloadMonitor.setEnabled(email, false);
      const cooldown = overloadCooldown.accounts.get(email);
      if (cooldown?.enabled || cooldown?.resumeAccountIds?.length) await overloadCooldown.blockAccount(email);
      await degradationCooldown.blockAccount(email);
      const override = modelFingerprint.snapshot(email).override;
      if (override.enabled !== false) await modelFingerprint.saveOverride(email, { ...override, enabled: false });
      try {
        await releaseBlockedAccountProxies(email, context);
        for (const related of jobs.values()) {
          if (related.email.toLowerCase() !== email || !related.autoRepairBlocked) continue;
          related.banProxyReleasePending = false;
          related.banProxyReleasedAt = new Date().toISOString();
          related.prompt = "账号已确认封禁，已停止自动化并解除 IP 绑定";
          await saveJobMetadata(related);
        }
      } catch (error) {
        for (const related of jobs.values()) {
          if (related.email.toLowerCase() !== email || !related.autoRepairBlocked) continue;
          related.banProxyReleaseError = String(error?.message || error).slice(0, 300);
          related.prompt = "账号已确认封禁，IP 解绑待重试";
          await saveJobMetadata(related);
        }
      }
    }).finally(() => automationBlockRunning.delete(email));
    automationBlockWrites.set(email, operation);
    void operation.catch(error => console.warn(`[warn] 自动化关闭状态保存失败：${error.message}`));
  }

  async function releaseBlockedAccountProxies(email, { config = sub2ApiSettingsConfig || sub2ApiMonitorConfig, accounts = null } = {}) {
    // Clear only the proxy field; preserve saved password and 2FA credentials.
    const stored = await credentialStore.load(email);
    if (stored.proxyUrl) await credentialStore.save(email, { ...stored, proxyUrl: "" });
    if (!config?.baseUrl || !config?.adminApiKey) return;
    if (!accounts) {
      const listing = await listSub2ApiAccounts(config, { withMeta: true });
      if (!listing.complete) throw new Error("号池账号列表不完整，IP 解绑待重试");
      accounts = listing.accounts;
    }
    for (const account of accounts) {
      if (account.platform !== "openai" || account.type !== "oauth" || sub2ApiAccountEmail(account) !== email) continue;
      const id = normalizeSub2ApiAccountId(account.id);
      if (!id || !accountAutomationBlocked(email)) continue;
      if (monitorBackendIdentity(config) !== monitorBackendIdentity(sub2ApiSettingsConfig || sub2ApiMonitorConfig)) throw new Error("号池后端已变化，IP 解绑待重试");
      if (normalizeStoredProxyId(account.proxy_id)) {
        await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ proxy_id: 0 }) });
        account.proxy_id = 0;
      }
      if (account.schedulable !== false) {
        await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}/schedulable`, { method: "POST", body: JSON.stringify({ schedulable: false }) });
        account.schedulable = false;
      }
    }
    if (sub2ApiAccountStatusCache.backend === monitorBackendIdentity(config)) {
      const cached = sub2ApiAccountStatusCache.accounts.get(email);
      if (cached) { cached.proxyIds = []; cached.enabled = false; }
    }
  }

  function accountSyncBlocked(account) {
    return accountAutomationBlocked(sub2ApiAccountEmail(account)) || sessionResetAutomationPaused(sub2ApiAccountEmail(account))
      || Boolean(findJobByEmail(sub2ApiAccountEmail(account))?.proxyBindingInProgress) || Boolean(sub2ApiPermanentAccountFailure(account));
  }

  function sub2ApiPermanentAccountFailure(account) {
    if (account.platform !== "openai" || account.type !== "oauth") return null;
    const reason = typeof account.error_message === "string" ? account.error_message : JSON.stringify(account.error_message || account.error || "");
    if (String(account.status).toLowerCase() === "banned") return reason || "Sub2API 账号已标记封禁";
    return isPermanentAccountFailure(reason) ? reason : null;
  }

  async function reconcileSub2ApiAccountBans(config, accounts) {
    const emails = new Map();
    for (const account of accounts) {
      const email = sub2ApiAccountEmail(account), job = findJobByEmail(email);
      if (!job) continue;
      const reason = sub2ApiPermanentAccountFailure(account);
      if ((reason && (!job.autoRepairBlocked || !job.banProxyReleasedAt))
        || (accountAutomationBlocked(email) && (job.banProxyReleasePending || normalizeStoredProxyId(account.proxy_id) || account.schedulable !== false))) {
        emails.set(email, { job, reason: reason || job.autoRepairBlockedReason });
      }
    }
    for (const job of jobs.values()) {
      const email = job.email.toLowerCase();
      if (job.autoRepairBlocked && job.banProxyReleasePending && !emails.has(email)) emails.set(email, { job, reason: job.autoRepairBlockedReason });
    }
    for (const [email, { job, reason }] of emails) {
      markAutoRepairBlocked(job, reason, { config, accounts });
      await automationBlockWrites.get(email);
    }
  }

  function assertAccountWebActionsAllowed(job) {
    if (!accountAutomationBlocked(job.email)) return;
    const reason = job.autoRepairBlockedReason || [...jobs.values()].find(item => item.email.toLowerCase() === job.email.toLowerCase() && item.autoRepairBlockedReason)?.autoRepairBlockedReason;
    throw httpError(409, `账号已封禁，已停止读取设备、会话和工作空间${reason ? `：${String(reason).replace(/[\r\n]+/g, " ").slice(0, 320)}` : ""}`);
  }

  function webSessionRepairRetryAt(job) {
    if (!consoleSettings.current.webSessionMonitorSettings.enabled || !consoleSettings.current.webSessionMonitorSettings.autoRelogin || accountAutomationBlocked(job.email)
      || automaticLoginBlocked(job, "web")
      || job.webSessionMaintenancePause || job.webLoginPreviousState || (!["expired", "absent"].includes(job.webSessionStatus) && !job.webLoginError)) return null;
    const entry = webSessionMonitor.accounts[job.email.toLowerCase()];
    if (!entry?.repairReason || entry.webRecoveryPending) return null;
    const at = Date.parse(entry.lastRepairAt) + consoleSettings.current.webSessionMonitorSettings.retryMinutes * 60_000;
    return at > Date.now() ? new Date(at).toISOString() : null;
  }

  function accountAutomationBlocked(email) {
    for (const job of jobs.forAccount(email)) {
      if (!job.deleted && (job.status === "banned" || job.autoRepairBlocked)) return true;
    }
    return false;
  }

  function isPermanentAccountFailure(message) {
    const text = String(message || "");
    return /(?:account|user)_(?:deactivated|deleted|suspended|disabled|banned)|(?:your|this) account (?:has been|is) (?:deleted|deactivated|suspended|disabled|banned)|account has been (?:deleted|deactivated|suspended|disabled|banned)|do not have an account because it has been deleted/i.test(text);
  }

  function requireStage(job, expected) {
    if (job.status !== expected) {
      throw httpError(409, `The flow is currently at ${job.status}, not ${expected}`);
    }
  }

  function touch(job) {
    if (job.status === "queued") loginTimeouts.pause(job);
    else if (!occupiesActiveSlot(job)) loginTimeouts.stop(job);
    job.updatedAt = new Date().toISOString();
  }

  function getJobDurationMs(job, now = Date.now()) {
    if (job.status === "queued") return null;
    const startedAt = Date.parse(job.startedAt || "");
    if (!Number.isFinite(startedAt)) return null;
    const completedAt = Date.parse(job.completedAt || "");
    const end = isTerminalStatus(job.status)
      ? (completedAt >= startedAt ? completedAt : Date.parse(job.updatedAt || ""))
      : now;
    if (!Number.isFinite(end)) return null;
    return Math.max(0, end - startedAt);
  }

  function recordJobOperation(job, type, at = new Date().toISOString()) {
    job.lastOperationAt = at;
    job.lastOperationType = type;
    beginAccountLogOperation(job, type, at);
  }

  function clearPoolRefreshTimer(job) {
    clearTimeout(poolRefreshTimers.get(job.id));
    poolRefreshTimers.delete(job.id);
  }

  function beginPoolRefresh(job, action, dueAt = null) {
    clearPoolRefreshTimer(job);
    job.poolRefreshCancellationRequested = false;
    job.poolRefreshAction = action;
    job.poolRefreshDueAt = dueAt;
    job.poolRefreshError = null;
    job.poolRefreshFailure = null;
    job.poolRefreshReady = false;
  }

  function recordPoolRefreshFailure(job, stage, error) {
    const detail = sanitizeLog(error?.message || error)
      .replace(/("(?:access_token|refresh_token|id_token|password|api_key|cookie)"\s*:\s*)"(?:[^"\\]|\\.)*"/gi, '$1"<redacted>"')
      .slice(0, 500);
    if (job.poolRefreshFailure?.stage === stage && job.poolRefreshError === detail) return;
    const at = new Date().toISOString();
    job.poolRefreshError = detail;
    job.poolRefreshFailure = { at, stage };
    const summary = stage === "sync" ? "重新授权成功，但号池凭据同步失败" : "Codex 授权未完成，号池同步未执行";
    appendAccountLogResult(job, "pool_refresh", "failed", at, `[pool-refresh] ${summary}：${detail}\n`);
  }

  function schedulePoolRefresh(job, delayMs) {
    clearPoolRefreshTimer(job);
    if (shuttingDown || job.deleted || job.poolRefreshCancellationRequested || accountAutomationBlocked(job.email) || !job.poolRefreshAction) return;
    const timer = setTimeout(() => {
      poolRefreshTimers.delete(job.id);
      if (shuttingDown || job.deleted || jobs.get(job.id) !== job || !job.poolRefreshAction) return;
      const operation = withEmailJobLock(job.email, () => runPoolRefresh(job));
      poolRefreshOperations.add(operation);
      void operation.catch(async (error) => {
        if (shuttingDown || job.deleted) return;
        job.poolRefreshError = String(error?.message || error).slice(0, 500);
        appendJobLog(job, `[pool-refresh] 自动恢复失败：${job.poolRefreshError}\n`);
        touch(job);
        await saveJobMetadata(job).catch(() => {});
        schedulePoolRefresh(job, 60_000);
      }).finally(() => poolRefreshOperations.delete(operation));
    }, Math.min(2_147_483_647, Math.max(0, Number(delayMs) || 0)));
    timer.unref?.();
    poolRefreshTimers.set(job.id, timer);
  }

  async function runPoolRefresh(job) {
    if (dispatchPaused() && !activeSessionReset(job) && !job.poolRefreshReady) {
      if (!shuttingDown && !job.deleted) schedulePoolRefresh(job, 5000);
      return;
    }
    if (shuttingDown || job.deleted || accountAutomationBlocked(job.email) || !job.poolRefreshAction) return;
    if (job.poolRefreshReady && job.status === "completed" && job.resultSaved) {
      await synchronizePoolRefresh(job);
      return;
    }
    if (job.poolRefreshAction === "session-reset") {
      const reset = activeSessionReset(job);
      if (reset?.status !== "cooling") return;
      if (job.codexEmailGate?.required) {
        await accountSessionResets.fail(job.email, "邮箱二验：已停止冷却后的自动授权，请手动重新授权");
        job.queuedMode = null;
        job.poolRefreshDueAt = null;
        failJob(job, "邮箱二验：已停止冷却后的自动授权，请手动重新授权");
        await saveJobMetadata(job);
        return;
      }
      const remaining = Date.parse(reset.resumeAt) - Date.now();
      if (remaining > 0) { schedulePoolRefresh(job, remaining); return; }
      await validateSessionResetRoute(job, reset);
      await accountSessionResets.save(job.email, { status: "queued" });
      job.poolRefreshDueAt = null;
      enqueueJob(job, "full", "冷却结束，正在重新登录 Web 并完成 Codex 授权");
      await saveJobMetadata(job);
      return;
    }
    if (automaticLoginBlocked(job, "oauth")) return;
    if (job.poolRefreshAction === "cooldown" && job.poolRefreshDueAt) {
      const remaining = Date.parse(job.poolRefreshDueAt) - Date.now();
      if (remaining > 0) {
        schedulePoolRefresh(job, remaining);
        return;
      }
      if (!canForceRelogin(job)) {
        schedulePoolRefresh(job, 60_000);
        return;
      }
      await forceReloginJob(job, {}, { poolRefreshAction: "cooldown", automatic: true });
      await saveJobMetadata(job);
    } else if (!job.poolRefreshReady && !job.poolRefreshError && canForceRelogin(job)) {
      await forceReloginJob(job, {}, { poolRefreshAction: job.poolRefreshAction, automatic: true });
      await saveJobMetadata(job);
    }
  }

  // Only call after fresh OAuth credentials have been accepted by the backend.
  // Serialize with manual scheduling and automatic cooldown changes for this email.
  async function recoverSub2ApiAuthorization(config, accountId, email, { monitorRepair = false, recoveryJob = null, freshCredentials = false } = {}) {
    return overloadCooldown.lock(email.toLowerCase(), async () => {
      if (accountAutomationBlocked(email)) return;
      const response = await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`);
      const account = response?.data || response;
      if (sub2ApiAccountEmail(account) !== email.toLowerCase()) throw new Error("号池账号身份发生变化，已停止恢复启用状态");
      if (["disabled", "inactive", "banned"].includes(account.status)) return;
      const authError = account.status === "error"
        && /token|oauth|\b401\b|unauthoriz|invalid_grant|认证|授权|凭据/i.test(String(account.error_message || account.last_error || ""));
      const recoveryKey = `${monitorBackendIdentity(config)}:${accountId}`;
      const intent = recoveryJob?.poolRefreshRecovery?.[recoveryKey];
      const pending = intent === true || typeof intent?.schedulable === 'boolean';
      // A durable intent covers partial clear-error success across retries/restarts.
      if (!freshCredentials && !monitorRepair && !authError && !pending) return;
      const keepDisabled = intent?.schedulable === false || freshCredentials && !monitorRepair && !authError && !pending
        && sub2ApiAccountSchedulable(account) === false;
      const schedulable = !keepDisabled && !sessionResetAutomationPaused(email) && !overloadCooldown.isPaused(email) && !degradationCooldown.isPaused(email)
        && !overloadCooldown.isManuallyDisabled(email, accountId, config);
      if (recoveryJob) {
        recoveryJob.poolRefreshRecovery = { ...recoveryJob.poolRefreshRecovery, [recoveryKey]: schedulable ? true : { schedulable: false } };
        await saveJobMetadata(recoveryJob);
      }
      const signal = recoveryJob?.poolRefreshAbortController?.signal;
      await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/clear-error`, { method: "POST", body: "{}", signal });
      if (sub2ApiAccountSchedulable(account) !== schedulable) await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/schedulable`, {
        method: "POST", body: JSON.stringify({ schedulable }), signal,
      });
      if (recoveryJob) {
        delete recoveryJob.poolRefreshRecovery[recoveryKey];
        if (!Object.keys(recoveryJob.poolRefreshRecovery).length) recoveryJob.poolRefreshRecovery = null;
        await saveJobMetadata(recoveryJob);
      }
    });
  }

  async function synchronizePoolRefresh(job) {
    const action = normalizePoolRefreshAction(job.poolRefreshAction);
    if (!action || !job.poolRefreshReady || job.status !== "completed" || shuttingDown || job.deleted || job.poolRefreshCancellationRequested) return null;
    const abort = job.poolRefreshAbortController = new AbortController();
    try {
      const config = sub2ApiSettingsConfig;
      if (!config?.baseUrl || !config?.adminApiKey) throw new Error("尚未配置 Sub2API 后端和管理员 API Key");
      if (action === "session-reset") await synchronizeSessionResetCredentials(job);
      else if (action === "workspace-switch") {
        await synchronizeSub2ApiWorkspaceAccount(job);
        await loadSub2ApiAccountStatus({ forceRefresh: true });
      }
      else await uploadJobsToSub2Api([job], config, snapshotSub2ApiProfileState(), { recoverAuthorization: true });
      if (job.poolRefreshCancellationRequested) return false;
      job.poolRefreshAction = null;
      job.poolRefreshRecovery = null;
      job.poolRefreshDueAt = null;
      job.poolRefreshError = null;
      job.poolRefreshFailure = null;
      job.poolRefreshReady = false;
      job.proxyMoveFromIds = [];
      clearPoolRefreshTimer(job);
      appendJobLog(job, `[pool-refresh] ${action === "cooldown" ? "冷却后重新授权" : action === "switch-proxy" ? "切换代理后重新授权" : "重新授权"}已完成，号池凭据已同步。\n`);
      touch(job);
      await saveJobMetadata(job);
      await resumePostAuthorizationAfterSync(job);
      return true;
    } catch (error) {
      if (job.poolRefreshCancellationRequested) return false;
      recordPoolRefreshFailure(job, "sync", error);
      if (action === "session-reset" && activeSessionReset(job)) await accountSessionResets.save(job.email, { error: job.poolRefreshError });
      touch(job);
      await saveJobMetadata(job);
      schedulePoolRefresh(job, 60_000);
      return false;
    } finally { if (job.poolRefreshAbortController === abort) job.poolRefreshAbortController = null; }
  }

  function sanitizeLog(text) {
    return String(text)
      .replace(/([?&](?:code|token|state|csrf|nonce|otp|login_hint|code_challenge)=)[^&\s]+/gi, "$1<redacted>")
      .replace(/(access_token|refresh_token|id_token|password|totp_secret|2fa_key)\s*[=:]\s*[^\s,}]+/gi, "$1=<redacted>");
  }

  function isActive(status) {
    return !isTerminalStatus(status);
  }

  function occupiesActiveSlot(job) {
    return isActive(job.status) && job.status !== "queued";
  }

  function getQueuePosition(job) {
    if (job.status !== "queued") return 0;
    return [...jobs.values()]
      .filter((item) => item.status === "queued" && activeSessionReset(item)?.status !== "cooling")
      .sort((a, b) => String(a.queuedAt || a.createdAt).localeCompare(String(b.queuedAt || b.createdAt)))
      .findIndex((item) => item.id === job.id) + 1;
  }

  function isTerminalStatus(status) {
    return ["completed", "failed", "mfa_failed", "banned", "canceled", "reauth_required", "resume_available"].includes(status);
  }

  function uniqueByJson(items) {
    const seen = new Set();
    return items.filter((item) => {
      const key = JSON.stringify(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function listUniqueJobs() {
    const seen = new Set();
    return [...jobs.values()].sort(sortNewestFirst).filter((job) => {
      const key = job.email.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function findJobByEmail(email) {
    const key = accountLoginEmails.key(email);
    return listUniqueJobs().find((job) => job.email.toLowerCase() === key) || null;
  }

  async function withEmailJobLock(email, operation) {
    const key = accountLoginEmails.key(email);
    const previous = emailJobLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    emailJobLocks.set(key, current);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      if (emailJobLocks.get(key) === current) emailJobLocks.delete(key);
    }
  }

  function resolveSelectedJobs(ids) {
    if (!Array.isArray(ids) || ids.length === 0) throw httpError(400, "请至少选择一条任务");
    const uniqueIds = [...new Set(ids.map((id) => String(id)))];
    if (uniqueIds.length > MAX_BATCH_JOBS) throw httpError(400, `一次最多操作 ${MAX_BATCH_JOBS} 条任务`);
    const selected = uniqueIds.map((id) => jobs.get(id));
    if (selected.some((job) => !job)) throw httpError(404, "部分任务不存在，请刷新页面后重试");
    return selected;
  }

  async function deleteSub2ApiAccountsByEmail(email) {
    const config = sub2ApiSettingsConfig || sub2ApiMonitorConfig;
    if (!config?.baseUrl || !config?.adminApiKey) {
      return { configured: false, deleted: 0, accountIds: [] };
    }

    const normalizedEmail = String(email || "").trim().toLowerCase();
    const state = await loadSub2ApiAccountStatus({ forceRefresh: true });
    const entry = state.accounts.get(normalizedEmail);
    const accountIds = [...new Set((entry?.accountIds || []).map(normalizeSub2ApiAccountId).filter(Boolean))];
    if (!accountIds.length) return { configured: true, deleted: 0, accountIds: [] };

    const deletedAccountIds = [];
    for (const accountId of accountIds) {
      try {
        await requestSub2Api(config, `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" });
      } catch (error) {
        if (error?.remoteStatus !== 404) throw error;
      }
      deletedAccountIds.push(accountId);
    }
    invalidateSub2ApiAccountStatusCache();
    return { configured: true, deleted: deletedAccountIds.length, accountIds: deletedAccountIds };
  }

  async function deleteJobsByEmail(email) {
    email = accountLoginEmails.key(email);
    if(chatStore.work.has(email))throw httpError(409,"账号对话正在后台生成，请稍后删除");
    const costRecord=[...jobs.forAccount(email)].filter(j=>j.resultSaved).sort((x,y)=>String(x.createdAt).localeCompare(y.createdAt))[0];
    if(costRecord)book.expense("account",email,costRecord.createdAt,cents(costRecord.accountBaseCostCny ?? costRecord.accountCostCny ?? 0));
    // Take a new snapshot before removing the source files, even if an older scan is pending.
    await refreshSubscriptionHistory();
    const sub2api = await deleteSub2ApiAccountsByEmail(email);
    await usageSnapshots.removeEmail(email).catch(() => console.error("[usage-cache] 账号用量缓存清理待重试，账号删除流程继续。"));
    await poolUploadIntents.forgetEmail(email);
    await overloadMonitor.remove(email);
    await overloadCooldown.remove(email);
    await degradationCooldown.remove(email);
    await accountSessionResets.remove(email);
    await modelFingerprint.remove(email);
    const matching = [...jobs.values()].filter((job) => job.email.toLowerCase() === email);
    book.db.prepare("DELETE FROM chats WHERE account=?").run(email);
    if(book.paused(email))book.pause(email,false);
    const directories = new Set();
    const reaping = [];
    matching.forEach((job) => {
      job.deleted = true;
      clearPoolRefreshTimer(job);
      accountProxyReservations.delete(job.email.toLowerCase());
      stopMailPolling(job);
      releaseSmsNumber(job, "idle");
      job.runId = crypto.randomUUID();
      reaping.push(waitForChildExit(job.child, 1_000));
      job.child?.kill("SIGTERM");
      job.child = null;
      directories.add(path.dirname(job.outputPath));
      jobs.delete(job.id);
    });
    if (matching.length) historySync.invalidate();
    await Promise.all(reaping);
    await Promise.allSettled(matching.map((job) => job.metadataWritePromise).filter(Boolean));
    await Promise.all([
      ...[...directories].map((directory) => fs.rm(directory, { recursive: true, force: true })),
      deleteStoredLoginCredentials(email),
    ]);
    await refreshSubscriptionHistory();
    for (const job of matching) historySync.forgetExport(job.outputPath);
    await accountLoginEmails.remove(email);
    scheduleQueuedJobs();
    return { email, sub2api };
  }

  function downloadTimestamp(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  async function syncCompletedOutputs(force = false) {
    if (outputSyncPromise) return outputSyncPromise;
    if (!force && Date.now() - lastOutputSyncAt < 2_000) return;
    outputSyncPromise = (async () => {
      lastOutputSyncAt = Date.now();
      let entries = [];
      try {
        entries = await fs.readdir(OUTPUT_ROOT, { withFileTypes: true });
      } catch {
        return;
      }
      await Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
        if (jobs.has(entry.name)) return;
        const outputDir = path.join(OUTPUT_ROOT, entry.name);
        const outputPath = path.join(outputDir, "sub2api-import-oauth.json");
        const checkpointPath = path.join(outputDir, LOGIN_CHECKPOINT_FILENAME);
        const totpResultPath = path.join(outputDir, TOTP_SETUP_RESULT_FILENAME);
        const passwordAddResultPath = path.join(outputDir, PASSWORD_ADD_RESULT_FILENAME);
        let metadata = {};
        try {
          metadata = JSON.parse(await fs.readFile(path.join(outputDir, JOB_META_FILENAME), "utf8"));
        } catch {}

        try {
          const [raw, stat] = await Promise.all([fs.readFile(outputPath, "utf8"), fs.stat(outputPath)]);
          const data = JSON.parse(raw);
          if (data.type !== "sub2api-data" || !Array.isArray(data.accounts) || !data.accounts.length) throw new Error("invalid output");
          const account = data.accounts[0];
          const email = metadata.email || account?.credentials?.email || account?.extra?.email || account?.name || `restored-${entry.name}`;
          const mailApiUrl = validateMailApiUrl(metadata.mail_api_url) ? metadata.mail_api_url : null;
          let storedCredentials = await loadStoredLoginCredentials(email);
          const completedAt = stat.mtime.toISOString();
          const updatedAt = metadata.updated_at || completedAt;
          const passwordRecovery = await recoverAddedPasswordCredential({
            email,
            resultPath: passwordAddResultPath,
            credentials: storedCredentials,
            skipRecovery: metadata.password_manual_override === true,
          });
          storedCredentials = passwordRecovery.credentials;
          const totpRecovery = await recoverActivatedTotpCredential({
            email,
            resultPath: totpResultPath,
            credentials: storedCredentials,
            skipRecovery: metadata.totp_manual_override === true,
          });
          storedCredentials = totpRecovery.credentials;
          const restoredOperation = restoredOutputOperationState(metadata, completedAt, totpRecovery, passwordRecovery);
          registerJob(entry.name, {
            codexEmailGate: metadata.codex_email_gate,
            id: entry.name,
            email,
            status: restoredOperation.status,
            prompt: restoredOperation.prompt,
            createdAt: metadata.created_at || completedAt,
            updatedAt,
            lastOperationAt: metadata.last_operation_at || metadata.created_at || completedAt,
            lastOperationType: metadata.last_operation_type || "initial_authorization",
            completedAt: metadata.completed_at || completedAt,
            startedAt: metadata.started_at || null,
            outputPath,
            checkpointPath,
            totpResultPath,
            passwordAddResultPath,
            logs: restoredOperation.log,
            lastError: restoredOperation.lastError,
            child: null,
            parserTail: "",
            resultSaved: true,
            poolOnly: Boolean(metadata.pool_only),
            remark: typeof metadata.remark === "string" ? metadata.remark : "",
            ...restoredRemarkState(metadata),
            ...restoredAccountFinance(metadata),
            planType: extractPlanTypeFromAccount(account) || normalizePlanType(metadata.plan_type),
            workspacePlanType: normalizePlanType(metadata.workspace_plan_type),
            planAutomationPlanType: normalizePlanType(metadata.plan_automation_plan_type),
            loginMode: metadata.login_mode === "password" || storedCredentials.password ? "password" : (mailApiUrl ? "email_otp" : metadata.login_mode || "manual"),
            password: storedCredentials.password,
            totpSecret: storedCredentials.totpSecret,
            ...restoredCredentialFlags(metadata, storedCredentials),
            mailApiUrl,
            mailRequestBody: typeof metadata.mail_request_body === "string" ? metadata.mail_request_body : "",
            proxyUrl: storedCredentials.proxyUrl,
            assignedProxyId: normalizeStoredProxyId(metadata.assigned_proxy_id),
            authorizationProxySelected: metadata.authorization_proxy_selected === true,
            manualProxyBinding: metadata.manual_proxy_binding === true,
            proxyMoveFromIds: Array.isArray(metadata.proxy_move_from_ids) ? metadata.proxy_move_from_ids.map(normalizeStoredProxyId).filter(Boolean) : [],
            boundIp: metadata.bound_ip || null,
            boundProxyName: metadata.bound_proxy_name || null,
            fixedProxy: consoleSettings.current.accountProxyMode === "sub2api" || (consoleSettings.current.accountProxyMode === "plan" && (metadata.authorization_proxy_selected === true || Boolean(metadata.assigned_proxy_id))),
            poolRefreshReady: metadata.pool_refresh_ready === true,
            poolRefreshAction: normalizePoolRefreshAction(metadata.pool_refresh_action),
            poolRefreshDueAt: metadata.pool_refresh_due_at || null,
            poolRefreshError: metadata.pool_refresh_error || null,
            poolRefreshFailure: metadata.pool_refresh_failure || null,
            poolRefreshRecovery: metadata.pool_refresh_recovery && typeof metadata.pool_refresh_recovery === "object" ? metadata.pool_refresh_recovery : null,
            mailSeenCandidateKeys: new Set(),
            mailCandidateCounts: new Map(),
            mailStatus: mailApiUrl ? "ready" : "manual",
            mailApiError: null,
            mailPollRunning: false,
            mailPollToken: null,
            currentPhone: metadata.sms_number || metadata.luban_number || null,
            phoneError: null,
            restartRequired: false,
            attempt: Math.max(1, Number(metadata.attempt || 1)),
            runId: null,
            runMode: null,
            fallbackInProgress: false,
            ...restoredTotpSetupState(metadata, storedCredentials),
            ...restoredProxyRiskState(metadata),
            ...restoredAutoRepairState(metadata),
            ...restoredTaskAutoState(metadata),
            ...restoredWebSessionMaintenanceState(metadata),
            totpSetupError: restoredOperation.totpSetupError,
            passwordAddError: restoredOperation.passwordAddError,
            passwordAddedAt: metadata.password_added_at || passwordRecovery.addedAt || null,
            pendingNewPassword: null,
            totpSetupResumesAuthorization: false,
            passwordAddResumesAuthorization: false,
            loginCheckpointAvailable: await fileExists(checkpointPath),
            securityCheckRequired: Boolean(metadata.security_check_required),
            ...newSmsState(),
          });
          const restored = jobs.get(entry.name);
          restoreWebLoginState(restored, metadata);
          restored.webSessionAvailable = await fileExists(webSessionPathForJob(restored));
          if (restored.poolRefreshAction) {
            schedulePoolRefresh(restored, restored.poolRefreshAction === "cooldown" && restored.poolRefreshDueAt
              ? Math.max(0, Date.parse(restored.poolRefreshDueAt) - Date.now())
              : 0);
          }
          return;
        } catch {}

        try {
          const [raw, stat] = await Promise.all([fs.readFile(checkpointPath, "utf8"), fs.stat(checkpointPath)]);
          const checkpoint = JSON.parse(raw);
          if (checkpoint?.version !== 1 || typeof checkpoint.email !== "string" || !checkpoint.email) return;
          const mailApiUrl = validateMailApiUrl(metadata.mail_api_url) ? metadata.mail_api_url : null;
          const email = metadata.email || checkpoint.email;
          let storedCredentials = await loadStoredLoginCredentials(email);
          const passwordRecovery = await recoverAddedPasswordCredential({
            email,
            resultPath: passwordAddResultPath,
            credentials: storedCredentials,
            skipRecovery: metadata.password_manual_override === true,
          });
          storedCredentials = passwordRecovery.credentials;
          const totpRecovery = await recoverActivatedTotpCredential({
            email,
            resultPath: totpResultPath,
            credentials: storedCredentials,
            skipRecovery: metadata.totp_manual_override === true,
          });
          storedCredentials = totpRecovery.credentials;
          const restoredAt = stat.mtime.toISOString();
          const savedStatus = String(metadata.status || "");
          const restoredStatus = passwordRecovery.recovered || totpRecovery.recovered
            ? "resume_available"
            : isTerminalStatus(savedStatus) ? savedStatus : "resume_available";
          registerJob(entry.name, {
            codexEmailGate: metadata.codex_email_gate,
            id: entry.name,
            email,
            status: restoredStatus,
            prompt: totpRecovery.recovered
              ? "已恢复成功激活的 2FA 密钥，可以继续未完成的 Codex 授权"
              : passwordRecovery.recovered
                ? "已恢复成功添加的新密码，可以继续未完成的 Codex 授权"
              : metadata.prompt || (restoredStatus === "resume_available"
                ? "检测到邮箱登录检查点，可以继续手机号绑定"
                : "已恢复上次操作状态，登录检查点仍然保留"),
            createdAt: metadata.created_at || restoredAt,
            updatedAt: metadata.updated_at || restoredAt,
            lastOperationAt: metadata.last_operation_at || metadata.created_at || restoredAt,
            lastOperationType: metadata.last_operation_type || "initial_authorization",
            completedAt: null,
            startedAt: metadata.started_at || null,
            outputPath,
            checkpointPath,
            totpResultPath,
            passwordAddResultPath,
            logs: totpRecovery.recovered
              ? "[restore] 已从中断的 2FA 设置流程恢复并安全保存密钥。\n"
              : passwordRecovery.recovered
                ? "[restore] 已从中断的添加密码流程恢复并安全保存新密码。\n"
              : `[restore] 已恢复 ${checkpoint.stage || "unknown"} 阶段的登录检查点。\n`,
            lastError: passwordRecovery.recovered || totpRecovery.recovered
              ? "ChatGPT 登录状态已保留，点击“继续授权”即可重新开始 Codex 授权"
              : metadata.last_error || (restoredStatus === "resume_available"
                ? "上次流程在生成授权文件前中断"
                : null),
            child: null,
            parserTail: "",
            resultSaved: false,
            poolOnly: Boolean(metadata.pool_only),
            remark: typeof metadata.remark === "string" ? metadata.remark : "",
            ...restoredRemarkState(metadata),
            ...restoredAccountFinance(metadata),
            planType: normalizePlanType(metadata.plan_type),
            workspacePlanType: normalizePlanType(metadata.workspace_plan_type),
            planAutomationPlanType: normalizePlanType(metadata.plan_automation_plan_type),
            loginMode: metadata.login_mode === "password" || storedCredentials.password ? "password" : (mailApiUrl ? "email_otp" : metadata.login_mode || "manual"),
            password: storedCredentials.password,
            totpSecret: storedCredentials.totpSecret,
            ...restoredCredentialFlags(metadata, storedCredentials),
            mailApiUrl,
            mailRequestBody: typeof metadata.mail_request_body === "string" ? metadata.mail_request_body : "",
            proxyUrl: storedCredentials.proxyUrl,
            assignedProxyId: normalizeStoredProxyId(metadata.assigned_proxy_id),
            authorizationProxySelected: metadata.authorization_proxy_selected === true,
            manualProxyBinding: metadata.manual_proxy_binding === true,
            proxyMoveFromIds: Array.isArray(metadata.proxy_move_from_ids) ? metadata.proxy_move_from_ids.map(normalizeStoredProxyId).filter(Boolean) : [],
            boundIp: metadata.bound_ip || null,
            boundProxyName: metadata.bound_proxy_name || null,
            fixedProxy: consoleSettings.current.accountProxyMode === "sub2api" || (consoleSettings.current.accountProxyMode === "plan" && (metadata.authorization_proxy_selected === true || Boolean(metadata.assigned_proxy_id))),
            poolRefreshReady: metadata.pool_refresh_ready === true,
            poolRefreshAction: normalizePoolRefreshAction(metadata.pool_refresh_action),
            poolRefreshDueAt: metadata.pool_refresh_due_at || null,
            poolRefreshError: metadata.pool_refresh_error || null,
            poolRefreshFailure: metadata.pool_refresh_failure || null,
            poolRefreshRecovery: metadata.pool_refresh_recovery && typeof metadata.pool_refresh_recovery === "object" ? metadata.pool_refresh_recovery : null,
            mailSeenCandidateKeys: new Set(),
            mailCandidateCounts: new Map(),
            mailStatus: mailApiUrl ? "ready" : "manual",
            mailApiError: null,
            mailPollRunning: false,
            mailPollToken: null,
            currentPhone: checkpoint.oauth?.phone || metadata.sms_number || metadata.luban_number || null,
            phoneError: null,
            restartRequired: false,
            attempt: Math.max(1, Number(metadata.attempt || 1)),
            runId: null,
            runMode: null,
            fallbackInProgress: false,
            ...restoredTotpSetupState(metadata, storedCredentials),
            ...restoredProxyRiskState(metadata),
            ...restoredAutoRepairState(metadata),
            ...restoredTaskAutoState(metadata),
            ...restoredWebSessionMaintenanceState(metadata),
            totpSetupError: totpRecovery.error || null,
            passwordAddError: passwordRecovery.error || metadata.password_add_error || null,
            passwordAddedAt: metadata.password_added_at || passwordRecovery.addedAt || null,
            pendingNewPassword: null,
            totpSetupResumesAuthorization: false,
            passwordAddResumesAuthorization: false,
            loginCheckpointAvailable: true,
            securityCheckRequired: Boolean(metadata.security_check_required),
            ...restoredSmsState(metadata),
          });
        } catch {
          if (
            !metadata.email
            || !isEmail(metadata.email)
          ) return;
          const storedCredentials = await loadStoredLoginCredentials(metadata.email);
          const mailApiUrl = validateMailApiUrl(metadata.mail_api_url) ? metadata.mail_api_url : null;
          const restoredAt = metadata.updated_at || new Date().toISOString();
          const missingStoredCredentials = restoredMissingCredentials(metadata, storedCredentials);
          const storedCredentialsMissing = missingStoredCredentials.length > 0;
          const savedStatus = String(metadata.status || "");
          const restartable = ["queued", "starting"].includes(savedStatus);
          const interrupted = Boolean(savedStatus) && !isTerminalStatus(savedStatus) && !restartable;
          const restoredStatus = storedCredentialsMissing && restartable
            ? "reauth_required"
            : restartable
              ? "queued"
              : interrupted || !savedStatus
                ? "failed"
                : savedStatus;
          const restoredPrompt = storedCredentialsMissing && restartable
            ? "登录资料需要重新确认"
            : restartable
              ? "服务重启后已恢复，等待任务槽位"
              : interrupted || !savedStatus
                ? "上次流程因服务重启中断，可以重新授权"
                : metadata.prompt || "已恢复上次任务状态";
          const restoredError = storedCredentialsMissing && restartable
            ? `请重新导入或填写${missingStoredCredentials.join("、")}后重试，任务不会使用缺失的资料自动登录`
            : interrupted || !savedStatus
              ? metadata.last_error || `上次 ${savedStatus || "未知"} 阶段未完成`
              : metadata.last_error || null;
          registerJob(entry.name, {
            codexEmailGate: metadata.codex_email_gate,
            id: entry.name,
            email: metadata.email,
            status: restoredStatus,
            prompt: restoredPrompt,
            createdAt: metadata.created_at || restoredAt,
            updatedAt: restoredAt,
            lastOperationAt: metadata.last_operation_at || metadata.created_at || restoredAt,
            lastOperationType: metadata.last_operation_type || "initial_authorization",
            completedAt: metadata.completed_at || null,
            startedAt: metadata.started_at || null,
            outputPath,
            checkpointPath,
            totpResultPath,
            passwordAddResultPath,
            logs: storedCredentialsMissing && restartable
              ? `[restore] 系统安全凭据存储中无法恢复${missingStoredCredentials.join("、")}，已停止自动启动。\n`
              : restartable
                ? "[restore] 已恢复排队任务，等待可用任务槽位。\n"
                : interrupted || !savedStatus
                  ? "[restore] 上次任务在生成授权文件前中断，已恢复为可重试状态。\n"
                  : "[restore] 已恢复上次任务状态。\n",
            lastError: restoredError,
            child: null,
            parserTail: "",
            resultSaved: false,
            planType: normalizePlanType(metadata.plan_type),
            poolOnly: Boolean(metadata.pool_only),
            remark: typeof metadata.remark === "string" ? metadata.remark : "",
            ...restoredRemarkState(metadata),
            ...restoredAccountFinance(metadata),
            workspacePlanType: normalizePlanType(metadata.workspace_plan_type),
            planAutomationPlanType: normalizePlanType(metadata.plan_automation_plan_type),
            loginMode: metadata.login_mode === "password" || storedCredentials.password ? "password" : (mailApiUrl ? "email_otp" : metadata.login_mode || "manual"),
            password: storedCredentials.password,
            totpSecret: storedCredentials.totpSecret,
            ...restoredCredentialFlags(metadata, storedCredentials),
            mailApiUrl,
            mailRequestBody: typeof metadata.mail_request_body === "string" ? metadata.mail_request_body : "",
            proxyUrl: storedCredentials.proxyUrl,
            assignedProxyId: normalizeStoredProxyId(metadata.assigned_proxy_id),
            authorizationProxySelected: metadata.authorization_proxy_selected === true,
            manualProxyBinding: metadata.manual_proxy_binding === true,
            proxyMoveFromIds: Array.isArray(metadata.proxy_move_from_ids) ? metadata.proxy_move_from_ids.map(normalizeStoredProxyId).filter(Boolean) : [],
            boundIp: metadata.bound_ip || null,
            boundProxyName: metadata.bound_proxy_name || null,
            fixedProxy: consoleSettings.current.accountProxyMode === "sub2api" || (consoleSettings.current.accountProxyMode === "plan" && (metadata.authorization_proxy_selected === true || Boolean(metadata.assigned_proxy_id))),
            poolRefreshReady: metadata.pool_refresh_ready === true,
            poolRefreshAction: normalizePoolRefreshAction(metadata.pool_refresh_action),
            poolRefreshDueAt: metadata.pool_refresh_due_at || null,
            poolRefreshError: metadata.pool_refresh_error || null,
            poolRefreshFailure: metadata.pool_refresh_failure || null,
            poolRefreshRecovery: metadata.pool_refresh_recovery && typeof metadata.pool_refresh_recovery === "object" ? metadata.pool_refresh_recovery : null,
            mailSeenCandidateKeys: new Set(),
            mailCandidateCounts: new Map(),
            mailStatus: mailApiUrl ? "baseline" : "manual",
            mailApiError: null,
            mailPollRunning: false,
            mailPollToken: null,
            currentPhone: metadata.sms_number || null,
            phoneError: null,
            restartRequired: restoredStatus === "reauth_required",
            attempt: Math.max(1, Number(metadata.attempt || 1)),
            runId: null,
            runMode: null,
            queuedMode: restoredStatus === "queued" && ["refresh", "web_login"].includes(metadata.queued_mode) ? metadata.queued_mode : "full",
            queuedAt: restoredStatus === "queued" ? metadata.queued_at || restoredAt : null,
            queuedStartPrompt: metadata.queued_mode === "refresh"
              ? "正在使用已有刷新令牌直接生成新授权"
              : "正在建立登录会话",
            fallbackInProgress: false,
            ...restoredTotpSetupState(metadata, storedCredentials),
            ...restoredProxyRiskState(metadata),
            ...restoredAutoRepairState(metadata),
            ...restoredTaskAutoState(metadata),
            ...restoredWebSessionMaintenanceState(metadata),
            passwordAddError: metadata.password_add_error || null,
            passwordAddedAt: metadata.password_added_at || null,
            pendingNewPassword: null,
            totpSetupResumesAuthorization: false,
            passwordAddResumesAuthorization: false,
            loginCheckpointAvailable: Boolean(metadata.login_checkpoint_available),
            securityCheckRequired: Boolean(metadata.security_check_required),
            ...newSmsState(),
          });
        }
        const restored = jobs.get(entry.name);
        if (restored) {
          hydrateAccountLog(restored);
          restoreWebLoginState(restored, metadata);
          restored.webSessionAvailable = await fileExists(webSessionPathForJob(restored));
        }
      }));
    })().finally(() => {
      outputSyncPromise = null;
    });
    return outputSyncPromise;
  }

  async function recoverActivatedTotpCredential({ email, resultPath, credentials, skipRecovery = false }) {
    if (skipRecovery) return { credentials, recovered: false, error: null };
    let result;
    try {
      result = JSON.parse(await fs.readFile(resultPath, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return { credentials, recovered: false, error: null };
      return { credentials, recovered: false, error: `2FA 结果文件无法读取：${error.message}` };
    }
    if (result?.activation_succeeded !== true || !result?.secret) {
      return { credentials, recovered: false, error: null };
    }
    try {
      const secret = normalizeTotpSecret(result.secret);
      const nextCredentials = { ...credentials, totpSecret: secret };
      const persisted = await saveStoredLoginCredentials(email, nextCredentials);
      if (!persisted) {
        return {
          credentials: nextCredentials,
          recovered: false,
          error: "2FA 已激活，但当前系统不支持持久凭据存储；结果文件已保留",
        };
      }
      await removePrivateFile(resultPath);
      return { credentials: nextCredentials, recovered: true, error: null };
    } catch (error) {
      return {
        credentials,
        recovered: false,
        error: `2FA 已激活，但密钥恢复失败：${error.message}；结果文件已保留`,
      };
    }
  }

  async function recoverAddedPasswordCredential({ email, resultPath, credentials, skipRecovery = false }) {
    if (skipRecovery) return { credentials, recovered: false, error: null, addedAt: null };
    let result;
    try {
      result = JSON.parse(await fs.readFile(resultPath, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return { credentials, recovered: false, error: null, addedAt: null };
      return { credentials, recovered: false, error: `添加密码结果文件无法读取：${error.message}`, addedAt: null };
    }
    if (result?.activation_succeeded === false || result?.operation && result.activation_succeeded !== true) return { credentials, recovered: false, error: null, addedAt: null };
    if (
      result?.version !== 1
      || !accountLoginEmails.emails(email).includes(String(result.email || "").toLowerCase())
      || typeof result.password !== "string"
      || result.password.length < 12
    ) {
      return { credentials, recovered: false, error: "添加密码结果文件格式不正确", addedAt: null };
    }
    const nextCredentials = { ...credentials, password: result.password };
    try {
      const persisted = await saveStoredLoginCredentials(email, nextCredentials);
      if (!persisted) {
        return {
          credentials: nextCredentials,
          recovered: false,
          error: "密码已经添加，但当前系统不支持持久凭据存储；结果文件已保留",
          addedAt: result.added_at || null,
        };
      }
      await removePrivateFile(resultPath);
      return { credentials: nextCredentials, recovered: true, error: null, addedAt: result.added_at || null };
    } catch (error) {
      return {
        credentials,
        recovered: false,
        error: `密码已经添加，但新密码恢复失败：${error.message}；结果文件已保留`,
        addedAt: result.added_at || null,
      };
    }
  }

  function restoredOutputOperationState(metadata, completedAt, totpRecovery, passwordRecovery) {
    const savedStatus = String(metadata.status || "");
    const interrupted = savedStatus && !isTerminalStatus(savedStatus);
    const status = !savedStatus || savedStatus === "completed"
      ? "completed"
      : interrupted ? "failed" : savedStatus;
    if (passwordRecovery.recovered) {
      return {
        status: "completed",
        prompt: "已恢复上次成功添加的新密码，原授权文件仍可下载",
        lastError: null,
        totpSetupError: null,
        passwordAddError: null,
        log: "[restore] 已从中断的添加密码流程恢复并安全保存新密码。\n",
      };
    }
    if (passwordRecovery.error) {
      return {
        status: "completed",
        prompt: "原授权文件仍可下载，新密码需要重试恢复",
        lastError: null,
        totpSetupError: null,
        passwordAddError: passwordRecovery.error,
        log: `[restore] ${passwordRecovery.error}\n`,
      };
    }
    if (savedStatus.startsWith("password_add") || metadata.queued_mode === "password_add") {
      return {
        status: "completed",
        prompt: "服务重启中断了添加密码，原授权文件仍可下载",
        lastError: null,
        totpSetupError: null,
        passwordAddError: "添加密码尚未完成，请重新点击添加密码",
        log: "[restore] 添加密码被服务重启中断，旧授权文件未受影响。\n",
      };
    }
    if (totpRecovery.recovered) {
      return {
        status: "completed",
        prompt: "已恢复上次成功激活的 2FA 密钥，原授权文件仍可下载",
        lastError: null,
        totpSetupError: null,
        passwordAddError: null,
        log: "[restore] 已从中断的 2FA 设置流程恢复并安全保存密钥。\n",
      };
    }
    if (totpRecovery.error) {
      return {
        status: "completed",
        prompt: "原授权文件仍可下载，2FA 密钥需要重试恢复",
        lastError: metadata.last_error || null,
        totpSetupError: totpRecovery.error,
        passwordAddError: null,
        log: `[restore] ${totpRecovery.error}\n`,
      };
    }
    if (interrupted) {
      return {
        status,
        prompt: "上次操作因服务重启中断，旧授权文件仍可下载",
        lastError: metadata.last_error || `上次 ${savedStatus} 阶段未完成`,
        totpSetupError: savedStatus.startsWith("totp_") ? "服务重启时 2FA 设置未完成" : null,
        passwordAddError: savedStatus.startsWith("password_add") ? "服务重启时添加密码未完成，请重新发起" : null,
        log: "[restore] 检测到旧授权文件，同时保留了上次中断的操作状态。\n",
      };
    }
    return {
      status,
      prompt: metadata.prompt || (status === "completed"
        ? "已从本地输出目录恢复，可以下载导入文件"
        : "旧授权文件仍可下载，已恢复最近一次操作状态"),
      lastError: metadata.last_error || null,
      totpSetupError: savedStatus.startsWith("totp_") ? "服务重启时 2FA 设置未完成" : null,
      passwordAddError: metadata.password_add_error || null,
      log: `[restore] 已恢复任务状态，旧授权文件时间 ${completedAt}。\n`,
    };
  }

  function isEmail(value) {
    const text = String(value || "");
    if (!text || text.length > 254 || /\s/.test(text)) return false;
    const at = text.lastIndexOf("@");
    if (at <= 0 || at !== text.indexOf("@")) return false;
    const local = text.slice(0, at);
    const domain = text.slice(at + 1);
    if (local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
    if (!/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) return false;
    const labels = domain.split(".");
    if (labels.length < 2 || labels.some((label) => (
      !label
      || label.length > 63
      || label.startsWith("-")
      || label.endsWith("-")
      || !/^[A-Z0-9-]+$/i.test(label)
    ))) return false;
    const topLevelDomain = labels.at(-1);
    if (!/^(?:[A-Z]{2,63}|XN--[A-Z0-9-]{2,59})$/i.test(topLevelDomain)) return false;
    return true;
  }

  function normalizeProxyUrl(value) {
    const text = String(value || "").trim();
    if (!text) return null;
    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      throw httpError(400, "账号代理必须是完整的 http://、https://、socks5:// 或 socks5h:// 地址");
    }
    if (!["http:", "https:", "socks5:", "socks5h:"].includes(parsed.protocol) || !parsed.hostname) {
      throw httpError(400, "账号代理只支持 http、https、socks5 和 socks5h 协议");
    }
    return parsed.toString();
  }

  function normalizeLoginCredentials(value = {}) {
    const password = typeof value.password === "string" ? value.password : "";
    const mailRequestBody = typeof value.mailRequestBody === "string" ? value.mailRequestBody : "";
    const configuredPostUrl = mailRequestConfig.method === "POST" && validateMailApiUrl(mailRequestConfig.url)
      ? mailRequestConfig.url
      : null;
    const mailApiUrl = validateMailApiUrl(value.mailApiUrl)
      ? String(value.mailApiUrl).trim()
      : mailRequestBody && configuredPostUrl
        ? configuredPostUrl
        : null;
    const totpSecret = value.totpSecret ? normalizeTotpSecret(value.totpSecret) : "";
    const loginMode = password ? "password" : "email_otp";
    return { loginMode, mailApiUrl, mailRequestBody, password, totpSecret };
  }

  function restoredCredentialFlags(metadata = {}, credentials = {}) {
    const hasExplicitPasswordFlag = Object.hasOwn(metadata, "has_password");
    const hasExplicitTotpFlag = Object.hasOwn(metadata, "has_totp_key");
    return {
      hasPasswordCredential: Boolean(
        credentials.password
        || (hasExplicitPasswordFlag ? metadata.has_password : metadata.login_mode === "password" && metadata.has_stored_credentials),
      ),
      hasTotpCredential: Boolean(
        credentials.totpSecret
        || (hasExplicitTotpFlag ? metadata.has_totp_key : metadata.has_stored_credentials),
      ),
    };
  }

  function restoredTotpSetupState(metadata = {}, credentials = {}) {
    return {
      securityState: normalizeSecurityState(metadata.security_state),
      passwordManualOverride: metadata.password_manual_override === true,
      passwordReplaceExisting: metadata.password_replace_existing === true,
      totpManualOverride: metadata.totp_manual_override === true,
      totpSetupSecret: null,
      totpSetupUri: null,
      totpSetupError: null,
      totpSetupReplaceExisting: Boolean(metadata.totp_setup_replace_existing),
      totpRotationRemoteDisabled: Boolean(metadata.totp_rotation_remote_disabled),
      totpRotationStage: typeof metadata.totp_rotation_stage === "string" ? metadata.totp_rotation_stage : null,
      totpRotationIncomplete: Boolean(metadata.totp_rotation_incomplete || metadata.totp_rotation_remote_disabled),
      totpKnownEnabled: Boolean(
        metadata.totp_known_enabled
        || (credentials.totpSecret && !metadata.totp_rotation_remote_disabled),
      ),
      totpSetupAttempt: 0,
      totpResultLoading: false,
    };
  }

  function restoredProxyRiskState(metadata = {}) {
    const count = Number(metadata.proxy_risk_retry_count || 0);
    const connectionFailures = Number(metadata.proxy_connection_failure_count || 0);
    return {
      proxyRiskRetryCount: Number.isInteger(count) && count >= 0 ? Math.min(count, MAX_PROXY_RISK_RETRIES) : 0,
      proxyConnectionFailureCount: Number.isInteger(connectionFailures) && connectionFailures >= 0
        ? Math.min(connectionFailures, MAX_PROXY_CONNECTION_FAILURES)
        : 0,
      proxyRiskRestarting: false,
      proxySessionAttemptIds: new Set(),
      proxyAttemptParserTail: "",
    };
  }

  function restoredAutoRepairState(metadata = {}) {
    const requirements = metadata.last_auth_requirements;
    const pendingIds = Array.isArray(metadata.auto_repair_pending_account_ids)
      ? metadata.auto_repair_pending_account_ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0)
      : [];
    return {
      lastAuthAutomated: metadata.last_auth_automated === true,
      lastAuthAutomationReason: String(metadata.last_auth_automation_reason || "旧任务没有自动化参与记录"),
      lastAuthAutomatedAt: metadata.last_auth_automated_at || null,
      lastAuthRequirements: requirements && typeof requirements === "object"
        ? {
            password: Boolean(requirements.password),
            emailOtp: Boolean(requirements.emailOtp),
            mfa: Boolean(requirements.mfa),
          }
        : null,
      authAutomationAttempt: null,
      autoRepairBlocked: metadata.auto_repair_blocked === true,
      autoRepairBlockedReason: metadata.auto_repair_blocked_reason || null,
      banProxyReleasePending: metadata.ban_proxy_release_pending === true,
      banProxyReleaseError: metadata.ban_proxy_release_error || null,
      banProxyReleasedAt: metadata.ban_proxy_released_at || null,
      autoRepairBlockedAt: metadata.auto_repair_blocked_at || null,
      autoRepairLastAttemptAt: metadata.auto_repair_last_attempt_at || null,
      autoRepairLastSuccessAt: metadata.auto_repair_last_success_at || null,
      autoRepairLastError: metadata.auto_repair_last_error || null,
      autoRepairPendingAccountIds: [...new Set(pendingIds)],
      autoRepairPendingBackend: metadata.auto_repair_pending_backend || null,
      autoRepairOperation: null,
    };
  }

  function restoredWebSessionMaintenanceState(metadata = {}) {
    const value = metadata.web_session_maintenance_pause;
    return { webSessionMaintenancePause: value && ["logout", "canceled"].includes(value.reason)
      ? { reason: value.reason, at: typeof value.at === "string" && Number.isFinite(Date.parse(value.at)) ? value.at : null } : null };
  }

  function restoredTaskAutoState(metadata = {}) {
    const actions = Array.isArray(metadata.auto_task_actions)
      ? metadata.auto_task_actions.filter((action) => TASK_AUTO_ACTIONS.has(action))
      : [];
    const status = ["idle", "pending", "running", "completed", "failed"].includes(metadata.auto_task_status)
      ? metadata.auto_task_status
      : "idle";
    return {
      autoTaskActions: actions,
      autoTaskStatus: status,
      autoTaskIndex: Math.max(0, Math.min(actions.length, Number(metadata.auto_task_index) || 0)),
      autoTaskError: metadata.auto_task_error || null,
      autoTaskErrorAt: metadata.auto_task_error_at || null,
      autoTaskEligible: metadata.auto_task_eligible === true,
      autoTaskFingerprintRunId: metadata.auto_task_fingerprint_run_id || null,
    };
  }

  function restoredMissingCredentials(metadata = {}, credentials = {}) {
    const missing = [];
    const passwordRequired = Object.hasOwn(metadata, "has_password")
      ? metadata.has_password
      : metadata.login_mode === "password" && metadata.has_stored_credentials;
    const totpRequired = Object.hasOwn(metadata, "has_totp_key")
      ? metadata.has_totp_key
      : metadata.has_stored_credentials && !passwordRequired;
    if (passwordRequired && !credentials.password) missing.push("密码");
    if (totpRequired && !credentials.totpSecret) missing.push("2FA 密钥");
    if (metadata.proxy_configured && !credentials.proxyUrl) missing.push("代理 IP");
    return missing;
  }

  function normalizeTotpSecret(value, lineNumber = null) {
    const normalized = String(value || "").toUpperCase().replace(/[\s=]/g, "");
    if (!/^[A-Z2-7]{16,128}$/.test(normalized)) {
      const prefix = lineNumber ? `第 ${lineNumber} 行` : "";
      throw httpError(400, `${prefix}2FA 密钥格式错误，只能包含 Base32（基础三十二进制）的 A-Z 和 2-7`);
    }
    return normalized;
  }

  function parseBatchEntries(value, requestConfig = {}) {
    const lines = String(value || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) throw httpError(400, "请至少输入一行账号信息");
    if (lines.length > MAX_BATCH_JOBS) throw httpError(400, `一次最多添加 ${MAX_BATCH_JOBS} 条任务`);

    const entries = lines.map((line, index) => {
      // Only a parenthesized suffix attached to a 2FA field is a remark;
      // parentheses inside passwords and mail request bodies remain literal.
      const match = /----([A-Z2-7][A-Z2-7=\s]{15,127})(?:\((.*)\)|（(.*)）)$/i.exec(line);
      const accountLine = match ? line.slice(0, match.index) + `----${match[1].trim()}` : line;
      const entry = requestConfig.method === "POST" && !isEmail(accountLine)
        ? parsePostMailAccountLine(accountLine, index + 1, requestConfig)
        : parseSmartAccountLine(accountLine, index + 1);
      if (match) {
        if (!entry.totpSecret) throw httpError(400, `第 ${index + 1} 行备注必须放在 2FA 密钥后`);
        entry.remark = normalizeAccountRemark(match[2] ?? match[3]);
      }
      return entry;
    });

    const unique = new Map();
    entries.forEach((entry) => unique.set(entry.email.toLowerCase(), entry));
    return [...unique.values()];
  }

  function parsePostMailAccountLine(line, lineNumber, requestConfig) {
    if (!validateMailApiUrl(requestConfig.url)) {
      throw httpError(400, "POST 邮件接码模式需要先在控制台配置统一请求 URL");
    }
    const fields = line.split("----").map((value) => value.trim());
    if (fields.length < 2) {
      throw httpError(400, `第 ${lineNumber} 行格式错误，POST 邮件接码请使用 邮箱----编码请求体`);
    }
    const emailFields = fields.map((value, index) => ({ value, index })).filter((field) => isEmail(field.value));
    if (emailFields.length !== 1) throw httpError(400, `第 ${lineNumber} 行必须包含一个独立邮箱`);
    const emailField = emailFields[0];
    const remaining = fields
      .map((value, index) => ({ value, index }))
      .filter((field) => field.index !== emailField.index && field.value);
    if (!remaining.length) throw httpError(400, `第 ${lineNumber} 行缺少 POST 请求体`);

    let totpField = null;
    if (remaining.length >= 2) {
      const totpCandidates = remaining.filter((field) => isTotpSecretCandidate(field.value));
      if (totpCandidates.length === 1) totpField = totpCandidates[0];
    }
    const bodyAndPassword = remaining.filter((field) => field !== totpField);
    const recognizableBodies = bodyAndPassword.filter((field) => looksLikeEncodedMailRequestBody(field.value));
    const bodyField = recognizableBodies.length === 1 ? recognizableBodies[0] : bodyAndPassword.at(-1);
    const passwordFields = bodyAndPassword.filter((field) => field !== bodyField);
    if (passwordFields.length > 1) {
      throw httpError(400, `第 ${lineNumber} 行无法区分密码和 POST 请求体，请将编码请求体放在最后`);
    }
    const mailRequestBody = bodyField?.value || "";
    const password = passwordFields[0]?.value || "";
    if (Buffer.byteLength(mailRequestBody) > MAX_MAIL_REQUEST_BODY_BYTES) {
      throw httpError(400, `第 ${lineNumber} 行 POST 请求体不能超过 64 KB`);
    }
    return {
      email: emailField.value,
      loginMode: password ? "password" : "email_otp",
      mailApiUrl: requestConfig.url,
      mailRequestBody,
      password,
      totpSecret: totpField ? normalizeTotpSecret(totpField.value, lineNumber) : "",
    };
  }

  function looksLikeEncodedMailRequestBody(value) {
    const text = String(value || "").trim();
    if (!text) return false;
    if (/^[{\[]/.test(text)) {
      try {
        JSON.parse(text);
        return true;
      } catch {}
    }
    if (/(?:^|&)[^=&\s]+=[^&]*(?:&|$)/.test(text) || /%[0-9A-F]{2}/i.test(text)) return true;
    const compact = text.replace(/\s+/g, "");
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) && compact.length >= 12) {
      try {
        const decoded = Buffer.from(compact.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8").trim();
        return /^[{\[]/.test(decoded) || /(?:^|&)[^=&\s]+=[^&]*(?:&|$)/.test(decoded);
      } catch {}
    }
    return false;
  }

  function parseSmartAccountLine(line, lineNumber) {
    if (isEmail(line)) {
      return {
        email: line,
        loginMode: "email_otp",
        mailApiUrl: null,
        password: "",
        totpSecret: "",
        preserveExistingCredentials: true,
      };
    }

    // In the explicit email----password----2FA format, a trailing password
    // hyphen belongs to the password. Split the final four hyphens, preserving
    // the prefix, instead of leaving the entire secret appended to the password.
    const runs = [...line.matchAll(/-+/g)];
    const leading = runs.find(match => match[0].length === 4 && isEmail(line.slice(0, match.index).trim()));
    const tail = runs.at(-1);
    if (leading && tail.index > leading.index && tail[0].length >= 5 && tail[0].length <= 7
      && line.slice(leading.index + 4, tail.index).trim() && isTotpSecretCandidate(line.slice(tail.index + tail[0].length).trim())) {
      const split = splitWithSelectedMatches(line, runs.flatMap(match => match === tail
        ? [{ index: match.index + match[0].length - 4, value: '----' }]
        : match[0].length === 4 ? [{ index: match.index, value: '----' }] : []));
      const canonical = parseAccountLineWithDelimiter(line, { id: 'hyphen-4', split: () => split, priority: 110 }, lineNumber);
      if (canonical?.entry && !passwordContainsStructuredField(canonical.entry.password)) return canonical.entry;
    }
    const parsed = accountDelimiterCandidates(line)
      .map((delimiter) => parseAccountLineWithDelimiter(line, delimiter, lineNumber))
      .filter(Boolean);
    const ambiguity = parsed.find((candidate) => candidate.ambiguity);
    if (ambiguity) throw httpError(400, `第 ${lineNumber} 行${ambiguity.ambiguity}`);

    const candidates = parsed
      .sort(compareAccountParseCandidates);
    if (!candidates.length) {
      const unsupportedHyphenRun = [...line.matchAll(/-+/g)].find((match) => (
        match[0].length === 5 || match[0].length > 8
      ));
      if (unsupportedHyphenRun) {
        throw httpError(400, `第 ${lineNumber} 行存在 ${unsupportedHyphenRun[0].length} 个连续短横线，无法确定是分隔符还是字段内容，请改用 | 或 Tab 分隔`);
      }
      throw httpError(400, `第 ${lineNumber} 行无法识别出独立邮箱和账号字段`);
    }
    const best = candidates[0];
    const conflicting = candidates.find((candidate) => (
      candidate.recognizedCount === best.recognizedCount
      && accountParseSignature(candidate) !== accountParseSignature(best)
    ));
    if (conflicting) {
      throw httpError(400, `第 ${lineNumber} 行存在多种可能的字段分隔方式，请改用 ---- 明确分隔`);
    }
    if (passwordContainsStructuredField(best.entry.password)) {
      throw httpError(400, `第 ${lineNumber} 行似乎混用了多种分隔符，密码中又识别到 URL 或 2FA 密钥，请统一改用 ---- 分隔`);
    }
    return best.entry;
  }

  function accountDelimiterCandidates(line) {
    const candidates = [
      { id: "hyphen-4", split: (value) => splitHyphenDelimitedLine(value, 4), priority: 110 },
      { id: "hyphen-3", split: (value) => splitHyphenDelimitedLine(value, 3), priority: 105 },
      { id: "hyphen-mixed", split: (value) => splitMixedHyphenDelimitedLine(value), priority: 100 },
      { id: "tab", pattern: /\t+/g, priority: 80 },
      { id: "pipe", pattern: /\|+/g, priority: 70 },
      { id: "double-colon", pattern: /:{2,}/g, priority: 65 },
      { id: "semicolon", pattern: /[;；]+/g, priority: 60 },
      { id: "comma", pattern: /[,，]+/g, priority: 55 },
      { id: "spaces", pattern: / {2,}/g, priority: 40 },
    ];
    const repeated = line.match(/([#~^*])\1+/g) || [];
    for (const delimiter of new Set(repeated)) {
      candidates.push({
        id: `repeated-${delimiter[0].codePointAt(0)}`,
        pattern: new RegExp(escapeRegExp(delimiter), "g"),
        priority: 35 + delimiter.length,
      });
    }
    return candidates;
  }

  function parseAccountLineWithDelimiter(line, delimiter, lineNumber) {
    const split = delimiter.split ? delimiter.split(line) : splitPreservingDelimiters(line, delimiter.pattern);
    if (split.separators.length === 0) return null;
    if (split.segments.length > 64) return null;
    const fields = split.segments.map((raw, index) => ({ raw, value: raw.trim(), index, type: "plain" }));
    if (fields.filter((field) => isEmail(field.value)).length > 1) {
      return { ambiguity: "中识别到多个完整邮箱，无法确定哪个是账号" };
    }
    const emailRange = findLongestEmailRange(split);
    if (!emailRange) return null;
    for (let index = emailRange.start; index <= emailRange.end; index += 1) fields[index].type = "email";

    const urls = fields.filter((field) => field.type === "plain" && validateMailApiUrl(field.value));
    if (urls.length > 1) return null;
    if (["comma", "semicolon"].includes(delimiter.id) && urls.some((field) => (
      adjacentPlainFieldCanExtendUrl(fields, split, field)
    ))) {
      return { ambiguity: "中的 URL 可能包含逗号或分号，请改用 ---- 分隔字段" };
    }
    for (const field of urls) field.type = "mail_api";

    const remaining = fields.filter((field) => field.type === "plain" && field.value);
    const totpCandidates = remaining.filter((field) => isTotpSecretCandidate(field.value));
    const emptyFieldPresent = fields.some((field) => !field.value);
    let totp = null;
    let totpValue = "";
    if (totpCandidates.length === 1) {
      const candidate = totpCandidates[0];
      const otherPlain = remaining.filter((field) => field !== candidate);
      const followsMailApi = urls.some((field) => field.index < candidate.index);
      if (otherPlain.length > 0 || followsMailApi || emptyFieldPresent) {
        totp = candidate;
        totp.type = "totp";
        totpValue = totp.value;
      }
    } else if (totpCandidates.length > 1) {
      const conventionalPasswordTotp = delimiter.id.startsWith("hyphen-")
        && split.separators.length === 2
        && fields.length === 3
        && emailRange.start === 0
        && emailRange.end === 0
        && urls.length === 0
        && totpCandidates.length === 2
        && totpCandidates[0].index === 1
        && totpCandidates[1].index === 2;
      if (!conventionalPasswordTotp) return null;
      // A 16-character password can also look like Base32; in email----password----2FA, the final field is 2FA.
      totp = totpCandidates[1];
      totp.type = "totp";
      totpValue = totp.value;
    }
    if (!totp && delimiter.id === "spaces") {
      const groupedTotp = findGroupedTotpCandidate(fields, split);
      if (groupedTotp) {
        const outsidePlain = remaining.filter((field) => (
          field.index < groupedTotp.start || field.index > groupedTotp.end
        ));
        if (outsidePlain.length > 0 || urls.length > 0 || emptyFieldPresent) {
          for (let index = groupedTotp.start; index <= groupedTotp.end; index += 1) fields[index].type = "totp";
          totp = fields[groupedTotp.start];
          totpValue = groupedTotp.value;
        }
      }
    }

    const passwordFields = fields.filter((field) => field.type === "plain" && field.value);
    if (passwordFields.length && !indexesAreContiguous(passwordFields.map((field) => field.index))) return null;
    const password = passwordFields.length
      ? reconstructSegmentRange(split, passwordFields[0].index, passwordFields.at(-1).index).trim()
      : "";
    if (!password && !urls.length && !totp) return null;

    const recognizedCount = 1 + urls.length + Number(Boolean(totp));
    const score = recognizedCount * 1_000
      + Number(Boolean(password)) * 100
      + delimiter.priority
      - Math.max(0, split.separators.length - 3);
    return {
      score,
      recognizedCount,
      delimiter: delimiter.id,
      entry: {
        email: emailRange.value,
        loginMode: password ? "password" : "email_otp",
        mailApiUrl: urls[0]?.value || null,
        password,
        totpSecret: totp ? normalizeTotpSecret(totpValue, lineNumber) : "",
      },
    };
  }

  function splitHyphenDelimitedLine(line, width) {
    return splitWithSelectedMatches(line, [...line.matchAll(/-+/g)].flatMap((match) => {
      if (match[0].length === width) return [{ index: match.index, value: match[0] }];
      if (match[0].length === width * 2) {
        return [
          { index: match.index, value: "-".repeat(width) },
          { index: match.index + width, value: "-".repeat(width) },
        ];
      }
      return [];
    }));
  }

  function splitMixedHyphenDelimitedLine(line) {
    return splitWithSelectedMatches(line, [...line.matchAll(/-+/g)].flatMap((match) => {
      const length = match[0].length;
      if (length === 3 || length === 4) return [{ index: match.index, value: match[0] }];
      if (length >= 6 && length <= 8) {
        const firstLength = length === 6 ? 3 : 4;
        return [
          { index: match.index, value: "-".repeat(firstLength) },
          { index: match.index + firstLength, value: "-".repeat(length - firstLength) },
        ];
      }
      return [];
    }));
  }

  function splitWithSelectedMatches(line, matches) {
    const segments = [];
    const separators = [];
    let cursor = 0;
    for (const match of matches) {
      segments.push(line.slice(cursor, match.index));
      separators.push(match.value);
      cursor = match.index + match.value.length;
    }
    segments.push(line.slice(cursor));
    return { segments, separators };
  }

  function splitPreservingDelimiters(line, pattern) {
    const segments = [];
    const separators = [];
    pattern.lastIndex = 0;
    let cursor = 0;
    for (const match of line.matchAll(pattern)) {
      segments.push(line.slice(cursor, match.index));
      separators.push(match[0]);
      cursor = match.index + match[0].length;
    }
    segments.push(line.slice(cursor));
    return { segments, separators };
  }

  function reconstructSegmentRange(split, start, end) {
    let result = split.segments[start];
    for (let index = start; index < end; index += 1) {
      result += split.separators[index] + split.segments[index + 1];
    }
    return result;
  }

  function findLongestEmailRange(split) {
    const candidates = [];
    for (let start = 0; start < split.segments.length; start += 1) {
      for (let end = start; end < split.segments.length; end += 1) {
        const value = reconstructSegmentRange(split, start, end).trim();
        const atCount = (value.match(/@/g) || []).length;
        if (atCount > 1) break;
        if (atCount === 1 && isEmail(value)) candidates.push({ start, end, value });
      }
    }
    if (!candidates.length) return null;
    const leadingCandidates = candidates.filter((candidate) => candidate.start === 0);
    const standaloneCandidates = candidates.filter((candidate) => candidate.start === candidate.end);
    // A complete segment is a stronger signal than a longer range. Otherwise a
    // dotted password can be appended to a valid email and still look like a
    // valid domain (for example, email----r7.UjRUWVVS).
    const preferred = standaloneCandidates.length ? standaloneCandidates : leadingCandidates;
    if (!preferred.length) return null;
    preferred.sort((left, right) => (
      right.value.length - left.value.length
      || (right.end - right.start) - (left.end - left.start)
      || left.start - right.start
    ));
    const best = preferred[0];
    const conflicting = preferred.find((candidate) => (
      candidate.value.length === best.value.length && candidate.value.toLowerCase() !== best.value.toLowerCase()
    ));
    return conflicting ? null : best;
  }

  function adjacentPlainFieldCanExtendUrl(fields, split, urlField) {
    for (const adjacentIndex of [urlField.index - 1, urlField.index + 1]) {
      const adjacent = fields[adjacentIndex];
      if (!adjacent || adjacent.type !== "plain" || !adjacent.value) continue;
      const start = Math.min(urlField.index, adjacentIndex);
      const end = Math.max(urlField.index, adjacentIndex);
      if (validateMailApiUrl(reconstructSegmentRange(split, start, end).trim())) return true;
    }
    return false;
  }

  function findGroupedTotpCandidate(fields, split) {
    const candidates = [];
    for (let start = 0; start < fields.length; start += 1) {
      if (fields[start].type !== "plain" || !/^[A-Z2-7=]{4,8}$/i.test(fields[start].value)) continue;
      for (let end = start + 1; end < fields.length; end += 1) {
        if (fields[end].type !== "plain" || !/^[A-Z2-7=]{4,8}$/i.test(fields[end].value)) break;
        const value = reconstructSegmentRange(split, start, end);
        if (isTotpSecretCandidate(value)) candidates.push({ start, end, value });
      }
    }
    if (!candidates.length) return null;
    candidates.sort((left, right) => (right.end - right.start) - (left.end - left.start));
    const best = candidates[0];
    return candidates.some((candidate) => (
      candidate !== best
      && candidate.end - candidate.start === best.end - best.start
      && (candidate.start !== best.start || candidate.end !== best.end)
    )) ? null : best;
  }

  function isTotpSecretCandidate(value) {
    const normalized = String(value || "").toUpperCase().replace(/[\s=]/g, "");
    return /^[A-Z2-7]{16,128}$/.test(normalized);
  }

  function passwordContainsStructuredField(password) {
    const text = String(password || "");
    if (!text) return false;
    const patterns = [/-{3,}/g, /\|+/g, /:{2,}/g, /[;；]+/g, /[,，]+/g, / {2,}/g];
    return patterns.some((pattern) => {
      const split = splitPreservingDelimiters(text, pattern);
      return split.separators.length > 0 && split.segments.some((segment) => (
        validateMailApiUrl(segment.trim()) || isTotpSecretCandidate(segment.trim())
      ));
    });
  }

  function indexesAreContiguous(indexes) {
    return indexes.every((value, index) => index === 0 || value === indexes[index - 1] + 1);
  }

  function compareAccountParseCandidates(left, right) {
    return right.score - left.score || left.delimiter.localeCompare(right.delimiter);
  }

  function accountParseSignature(candidate) {
    const { email, mailApiUrl, mailRequestBody, password, totpSecret } = candidate.entry;
    return JSON.stringify({ email: email.toLowerCase(), mailApiUrl, mailRequestBody, password, totpSecret });
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  async function updateJobCredentials(job, credentials, options = {}) {
    if (credentials.preserveExistingCredentials) await reloadMissingJobCredentials(job);
    const normalized = credentials.preserveExistingCredentials
      ? normalizeLoginCredentials({
          password: job.password,
          mailApiUrl: job.mailApiUrl,
          mailRequestBody: job.mailRequestBody,
          totpSecret: job.totpSecret,
        })
      : normalizeLoginCredentials(credentials);
    const nextProxyUrl = options.hasProxyUpdate ? normalizeProxyUrl(options.proxyUrl) : job.proxyUrl;
    const changed = job.loginMode !== normalized.loginMode
      || (job.poolOnly && Boolean(normalized.password || normalized.totpSecret || normalized.mailApiUrl))
      || job.mailApiUrl !== normalized.mailApiUrl
      || job.mailRequestBody !== normalized.mailRequestBody
      || job.password !== normalized.password
      || job.totpSecret !== normalized.totpSecret
      || job.proxyUrl !== nextProxyUrl;
    await saveStoredLoginCredentials(job.email, { ...normalized, proxyUrl: nextProxyUrl });
    if (!changed) return;
    stopMailPolling(job);
    job.loginMode = normalized.loginMode;
    job.mailApiUrl = normalized.mailApiUrl;
    job.mailRequestBody = normalized.mailRequestBody;
    job.password = normalized.password;
    job.totpSecret = normalized.totpSecret;
    job.hasPasswordCredential = Boolean(normalized.password);
    job.hasTotpCredential = Boolean(normalized.totpSecret);
    if (normalized.password || normalized.totpSecret || normalized.mailApiUrl) job.poolOnly = false;
    job.proxyUrl = nextProxyUrl;
    job.mailSeenCandidateKeys.clear();
    job.mailCandidateCounts.clear();
    job.mailStatus = job.mailApiUrl ? "baseline" : "manual";
    job.mailApiError = null;
    recordJobOperation(job, "account_update");
    appendJobLog(job, "[account] 登录方式与验证资料已按邮箱唯一键更新，敏感字段未写入日志。\n");
    if (isActive(job.status) && job.status !== "queued") {
      restartJobAfterConfigurationUpdate(job);
    } else {
      touch(job);
      await saveJobMetadata(job);
      finishAccountLogOperation(job);
    }
  }

  function canReplaceTotp(job) {
    if (accountAutomationBlocked(job.email)) return false;
    if (isActive(job.status)) return false;
    if ((job.totpRotationIncomplete || job.totpRotationRemoteDisabled) && job.resultSaved) return true;
    if (!(job.status === "completed" && (job.resultSaved || job.webSessionAvailable))) return false;
    return Boolean(job.totpKnownEnabled || hasJobTotpKey(job));
  }

  async function resumePostAuthorizationAfterSync(job) {
    const recovered = await preparePostAuthorizationRecovery(job, { poolSynchronized: true }).catch(() => {
      appendJobLog(job, "[auto] 号池同步已成功，后置任务恢复保存失败，等待重启后核对恢复。\n");
      return false;
    });
    if (recovered) void runConfiguredTaskActions(job);
  }

  async function preparePostAuthorizationRecovery(job, { poolSynchronized = false } = {}) {
    if (shuttingDown || job.deleted || inspectionPaused(job.email) || accountAutomationBlocked(job.email)
      || sessionResetAutomationPaused(job.email)) return false;
    const actions = postAuthorizationRecoveryActions(job, taskAutoActionsForPlanType(getJobPlanType(job)));
    if (!actions.length) return false;
    if (!poolSynchronized) {
      // On restart, an old successful export alone does not prove that the pool
      // received it. Compare the saved credential with the actual pool rows.
      const config = sub2ApiSettingsConfig;
      if (!config?.baseUrl || !config?.adminApiKey) return false;
      const state = await loadSub2ApiAccountStatus({ forceRefresh: true });
      const status = getSub2ApiAccountStatusForJob(job, state);
      if (!status.inPool || !status.accountIds.length) return false;
      const saved = await privateJsonIfPresent(job.outputPath);
      const local = saved?.accounts?.find(account => sub2ApiAccountEmail(account) === job.email.toLowerCase());
      const token = local?.credentials?.refresh_token;
      if (typeof token !== "string" || !token) return false;
      for (const id of status.accountIds) {
        const remote = await fingerprintAccountReader(config, id);
        if (sub2ApiAccountEmail(remote) !== job.email.toLowerCase() || remote.credentials?.refresh_token !== token) return false;
      }
      if (config !== sub2ApiSettingsConfig) return false;
    }
    // The caller owns the email lock. Recheck mutable plan/pause settings after
    // the read-only pool requests, then persist before admitting any work.
    if (shuttingDown || inspectionPaused(job.email) || accountAutomationBlocked(job.email)) return false;
    const remaining = postAuthorizationRecoveryActions(job, taskAutoActionsForPlanType(getJobPlanType(job)));
    if (!remaining.length) return false;
    appendJobLog(job, `[auto] 授权与号池凭据已确认，恢复未完成的后置规则：${formatTaskAutoActions(remaining)}。原失败：${job.autoTaskError || "授权流程中断"}；已完成的安全与授权步骤不重复执行。\n`);
    job.autoTaskActions = remaining;
    job.autoTaskIndex = 0;
    job.autoTaskStatus = "pending";
    job.autoTaskError = null;
    job.autoTaskErrorAt = null;
    job.autoTaskEligible = false;
    if (remaining.includes(IMPORT_FINGERPRINT_ACTION)) job.autoTaskFingerprintRunId ||= crypto.randomUUID();
    touch(job);
    await saveJobMetadata(job);
    return true;
  }

  async function restorePostAuthorizationActions() {
    for (const job of jobs.values()) {
      if (!postAuthorizationRecoveryActions(job, taskAutoActionsForPlanType(getJobPlanType(job))).length) continue;
      try { await withEmailJobLock(job.email, () => preparePostAuthorizationRecovery(job)); }
      catch { appendJobLog(job, "[auto] 后置规则恢复尚未确认号池凭据，保留原失败状态。\n"); }
    }
  }

  async function recoverTeamTaskActions(job, startup = false) {
    if (!job.teamParentJobId || job.status !== "completed" || !job.resultSaved || job.totpRotationIncomplete || job.totpRotationRemoteDisabled || !["failed", "completed"].includes(job.autoTaskStatus)
      || shuttingDown || job.deleted || inspectionPaused(job.email) || accountAutomationBlocked(job.email) || sessionResetAutomationPaused(job.email) || job.poolRefreshAction || job.poolRefreshError) return;
    if (startup) {
      const config = sub2ApiSettingsConfig;
      if (!config?.baseUrl || !config?.adminApiKey) return;
      const state = await loadSub2ApiAccountStatus({ forceRefresh: true });
      const status = getSub2ApiAccountStatusForJob(job, state);
      if (!status.inPool || !status.accountIds.length) return;
      const saved = await privateJsonIfPresent(job.outputPath);
      const token = saved?.accounts?.find(a => sub2ApiAccountEmail(a) === job.email.toLowerCase())?.credentials?.refresh_token;
      if (!token) return;
      for (const id of status.accountIds) {
        const remote = await fingerprintAccountReader(config, id);
        if (sub2ApiAccountEmail(remote) !== job.email.toLowerCase() || remote.credentials?.refresh_token !== token) return;
      }
      if (config !== sub2ApiSettingsConfig || inspectionPaused(job.email) || accountAutomationBlocked(job.email)) return;
      await recordTeamPoolUpload(job, "completed");
    }
    const configured = taskAutoActionsForPlanType(getJobPlanType(job) || "team");
    const previous = job.autoTaskActions || [], done = previous.slice(0, job.autoTaskStatus === "completed" ? previous.length : job.autoTaskIndex || 0);
    if (job.autoTaskStatus === "failed" && previous[job.autoTaskIndex || 0] === "rotate-logout-reauthorize-upload") return;
    const missing = configured.filter(a => ["enable-overload-detection", "enable-overload-cooldown", IMPORT_FINGERPRINT_ACTION].includes(a) && !done.includes(a));
    if (job.autoTaskStatus === "failed" && previous.slice(job.autoTaskIndex || 0).some(a => ["authorize-codex", "upload"].includes(a)) && job.teamPoolUploadStatus !== "completed") missing.unshift("upload");
    if (!missing.length) {
      if (job.autoTaskStatus === "failed" && job.teamPoolUploadStatus === "completed") { job.autoTaskStatus = "completed"; job.autoTaskError = null; job.autoTaskErrorAt = null; await saveJobMetadata(job); }
      return;
    }
    job.autoTaskActions = [...done, ...missing]; job.autoTaskIndex = done.length;
    job.autoTaskStatus = "pending"; job.autoTaskError = null; job.autoTaskErrorAt = null;
    appendJobLog(job, `[auto] 子号继续 team 预设：${formatTaskAutoActions(missing)}。\n`);
    await saveJobMetadata(job);
    if (!startup) void runConfiguredTaskActions(job);
  }

  async function queueConfiguredTaskActions(job) {
    if ((!job.autoTaskEligible && !["initial_authorization", "initial_web_login"].includes(job.lastOperationType)) || (!job.resultSaved && !job.webSessionAvailable) || job.autoTaskStatus !== "idle") return;
    const actions = job.teamParentJobId
      ? workspaceMemberAutoActions(true, taskAutoActionsForPlanType(getJobPlanType(job) || "team"))
      : taskAutoActionsForPlanType(getJobPlanType(job));
    job.autoTaskEligible = false;
    if (!actions.length) { job.autoTaskStatus = "completed"; await saveJobMetadata(job); return; }
    job.autoTaskActions = actions;
    job.autoTaskStatus = "pending";
    job.autoTaskIndex = 0;
    job.autoTaskError = null;
    job.autoTaskErrorAt = null;
    job.autoTaskFingerprintRunId = actions.includes(IMPORT_FINGERPRINT_ACTION) ? crypto.randomUUID() : null;
    job.prompt = `Web 登录完成，正在准备自动任务：${formatTaskAutoActions(actions)}`;
    appendJobLog(job, `[auto] ${formatTaskAutoActions(actions)} 已按 PlanType ${getJobPlanType(job) || "未知"} 排队执行。\n`);
    touch(job);
    await saveJobMetadata(job);
    void runConfiguredTaskActions(job);
  }

  function resumePendingTaskAutoActions() {
    for (const job of jobs.values()) {
      if ((!job.resultSaved && !job.webSessionAvailable) || (!job.autoTaskEligible && !["initial_authorization", "initial_web_login"].includes(job.lastOperationType) && !["pending", "running"].includes(job.autoTaskStatus))) continue;
      if (job.autoTaskStatus === "idle") {
        void queueConfiguredTaskActions(job);
        continue;
      }
      if (!Array.isArray(job.autoTaskActions) || !job.autoTaskActions.length) continue;
      if (!["pending", "running"].includes(job.autoTaskStatus)) continue;
      job.autoTaskStatus = "pending";
      void runConfiguredTaskActions(job);
    }
  }

  function formatTaskAutoActions(actions) {
    return actions.map((action) => TASK_AUTO_ACTION_LABELS[action] || action).join("、");
  }

  async function runConfiguredTaskActions(job) {
    if (job.autoTaskStatus !== "pending") return;
    try {
      job.autoTaskStatus = "running";
      touch(job);
      await saveJobMetadata(job);
      for (let index = job.autoTaskIndex || 0; index < job.autoTaskActions.length; index += 1) {
        if (accountAutomationBlocked(job.email)) throw new Error("账号已确认永久停用，自动任务已停止");
        const action = job.autoTaskActions[index];
        job.autoTaskIndex = index;
        touch(job);
        await saveJobMetadata(job);
        if (isRedundantTaskAuthorization(action, job.autoTaskActions)) {
          appendJobLog(job, "[auto] 一键轮换已包含重新登录与授权，跳过轮换前的重复 Codex 授权。\n");
        } else if (isRedundantTaskUpload(action, job.autoTaskActions)) {
          appendJobLog(job, "[auto] 一键轮换已包含上传，跳过重复的普通上传。\n");
        } else if (action === "authorize-codex") {
          if (!job.resultSaved) {
            if (!isActive(job.status)) await withEmailJobLock(job.email, () => authorizeJob(job, {}, { automatic: true, authorizeOnly: true }));
            await waitForConfiguredTaskJob(job, isReauthorizationComplete, "Codex 授权");
          }
        } else if (action === "upload") {
          await runConfiguredUploadAction(job);
        } else if (action === "rotate-logout-reauthorize-upload") {
          await runConfiguredRotateAndUploadAction(job);
        } else if (action === "enable-overload-detection") {
          try { await assertCodexMonitoringAllowed(job); } catch (error) { if (error.status === 409) { appendJobLog(job, `[auto] 跳过过载检测：${error.message}\n`); job.autoTaskIndex = index + 1; continue; } throw error; }
          await withEmailJobLock(job.email, () => {
            if (taskAutoActionsForPlanType(getJobPlanType(job)).includes(action)) return overloadMonitor.setEnabled(job.email, true);
          });
          overloadMonitor.trigger();
        } else if (action === "enable-overload-cooldown") {
          try { await assertCodexMonitoringAllowed(job); } catch (error) { if (error.status === 409) { appendJobLog(job, `[auto] 跳过过载冷却：${error.message}\n`); job.autoTaskIndex = index + 1; continue; } throw error; }
          await withEmailJobLock(job.email, () => {
            if (taskAutoActionsForPlanType(getJobPlanType(job)).includes(action)) return overloadCooldown.setEnabled(job.email, true);
          });
        } else if (action === IMPORT_FINGERPRINT_ACTION) {
          await runImportFingerprintCheck(job);
          if (shuttingDown) return;
        }
        job.autoTaskIndex = index + 1;
        touch(job);
        await saveJobMetadata(job);
      }
      job.autoTaskStatus = "completed";
      job.autoTaskError = null;
      job.autoTaskErrorAt = null;
      if (job.status === "completed") job.prompt = "自动任务已完成";
      appendJobLog(job, `[auto] 已完成：${formatTaskAutoActions(job.autoTaskActions)}。\n`);
    } catch (error) {
      job.autoTaskStatus = "failed";
      job.autoTaskError = String(error?.message || error).slice(0, 500);
      job.autoTaskErrorAt = new Date().toISOString();
      if (job.status === "completed") job.prompt = `自动任务失败：${job.autoTaskError}`;
      appendJobLog(job, `[auto] 自动任务失败：${job.autoTaskError}。可在任务列表中手动重试对应命令。\n`);
    }
    touch(job);
    await saveJobMetadata(job);
  }

  async function runConfiguredUploadAction(job) {
    const config = sub2ApiSettingsConfig;
    if (job.teamParentJobId) await recordTeamPoolUpload(job, "running");
    try {
      if (!config?.baseUrl || !config?.adminApiKey) throw new Error("尚未配置 Sub2API 后端地址和管理员 API Key");
      await uploadJobsToSub2Api([job], config, snapshotSub2ApiProfileState());
      if (job.teamParentJobId) await recordTeamPoolUpload(job, "completed");
    } catch (error) {
      if (job.teamParentJobId) await recordTeamPoolUpload(job, "failed", error);
      throw error;
    }
  }

  async function recordTeamPoolUpload(job, status, error = null) {
    if (!job?.teamParentJobId) return;
    if (job.teamPoolUploadStatus === status && job.teamPoolUploadError === (error ? String(error?.message || error).slice(0, 500) : null)) return;
    job.teamPoolUploadStatus = status;
    job.teamPoolUploadError = error ? String(error?.message || error).slice(0, 500) : null;
    if (status === "completed") appendJobLog(job, "[workspace-members] OAuth 凭据已同步到 Sub2API 号池。\n");
    else if (status === "failed") appendJobLog(job, `[workspace-members] 号池同步待重试：${job.teamPoolUploadError}\n`);
    touch(job);
    await saveJobMetadata(job);
  }

  async function uploadTeamChildToPool(job) {
    if (["running", "completed"].includes(job.teamPoolUploadStatus) || job.deleted) return;
    await recordTeamPoolUpload(job, "running");
    try {
      const config = sub2ApiSettingsConfig;
      if (!config?.baseUrl || !config?.adminApiKey) throw new Error("未配置 Sub2API 后端和管理员 API Key");
      await uploadJobsToSub2Api([job], config, snapshotSub2ApiProfileState());
      await recordTeamPoolUpload(job, "completed");
    } catch (error) {
      await recordTeamPoolUpload(job, "failed", error);
    }
  }

  async function runImportFingerprintCheck(job) {
    if (shuttingDown || job.deleted) return;
    const poolState = await loadSub2ApiAccountStatus({ forceRefresh: true });
    const plan = getJobPlanType(job, poolState);
    if (!taskAutoActionsForPlanType(plan).includes(IMPORT_FINGERPRINT_ACTION)) return;
    const state = modelFingerprint.snapshot(job.email, plan);
    if (!codexMonitoringAllowed(job, poolState) || state.override.enabled === false || !state.models.length) {
      const reason = !state.models.length ? "未配置检测模型" : state.override.enabled === false ? "账号已关闭降智检测"
        : "账号尚未加入并启用号池，或当前状态不符合检测条件";
      appendJobLog(job, `[auto] 跳过导入后降智检测：${reason}。\n`);
      return;
    }
    if (!job.autoTaskFingerprintRunId) {
      job.autoTaskFingerprintRunId = crypto.randomUUID();
      await saveJobMetadata(job);
    }
    const checked = await modelFingerprint.run(job.email, plan, { importRunId: job.autoTaskFingerprintRunId });
    if (!shuttingDown) {
      const summary = checked.lastError ? `检测未完成：${checked.lastError}` : checked.result ? "结果已记录" : "当前没有检测结果";
      appendJobLog(job, `[auto] 导入后降智检测：${summary}。\n`);
    }
  }

  async function runConfiguredRotateAndUploadAction(job) {
    if (automaticLoginBlocked(job, "oauth")) throw new Error(loginAutomationPauseMessage(accountLoginPause(job)));
    const config = sub2ApiSettingsConfig;
    if (!config?.baseUrl || !config?.adminApiKey) throw new Error("尚未配置 Sub2API 后端地址和管理员 API Key");
    await withEmailJobLock(job.email, async () => {
      if (!canReplaceTotp(job)) throw new Error("当前账号不满足自动轮换 2FA 条件");
      await startTotpSetup(job, { replaceExisting: true });
      appendJobLog(job, "[auto] 一键流程 1/4：轮换 2FA；本阶段不进行 Codex 授权。\n");
    });
    await waitForConfiguredTaskJob(job, isTotpRotationComplete, "2FA 轮换");
    await withEmailJobLock(job.email, async () => {
      recordJobOperation(job, "logout_all");
      appendJobLog(job, "[auto] 一键流程 2/4：2FA 已保存，开始登出所有设备与会话。\n");
      try { await revokeAllAccountSessions(job); }
      catch (error) { finishAccountLogOperation(job, job.logOperation, "failed"); throw error; }
      appendJobLog(job, "[auto] 已登出所有设备，已移除失效的旧 Web 会话；下一步重新登录 Web。\n");
      finishAccountLogOperation(job);
    });
    await withEmailJobLock(job.email, async () => {
      if (!canForceRelogin(job)) throw new Error("轮换 2FA 后账号当前不能重新授权");
      await forceReloginJob(job, {}, { automatic: true });
      appendJobLog(job, "[auto] 一键流程 3/4：使用新 2FA 重新登录 Web，再完成 Codex OAuth 授权。\n");
    });
    await waitForConfiguredTaskJob(job, isReauthorizationComplete, "重新授权");
    // The login completion already synchronizes fresh credentials to the pool
    // while holding this email lock. Wait for that upload rather than starting
    // a second list-before-create request from the outer rotation pipeline.
    await withEmailJobLock(job.email, async () => {
      if (job.poolRefreshAction || job.poolRefreshError) throw new Error(job.poolRefreshError || "重新授权的号池同步尚未完成");
      appendJobLog(job, "[auto] 一键流程 4/4：新授权已同步到号池；不再重复上传。\n");
    });
  }

  async function waitForConfiguredTaskJob(job, predicate, label) {
    const deadline = Date.now() + TASK_AUTO_PIPELINE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (shuttingDown) throw new Error("服务正在关闭，已停止自动任务");
      if (predicate(job)) return;
      if (job.status === "completed" && (job.totpRotationIncomplete || job.passwordAddError)) throw new Error(`${label}未完成：${job.totpSetupError || job.passwordAddError || job.prompt}`);
      if (["failed", "mfa_failed", "banned", "canceled", "reauth_required", "resume_available"].includes(job.status)) {
        throw new Error(`${label}未完成：${job.lastError || job.prompt || "任务失败"}`);
      }
      await delay(TASK_AUTO_POLL_INTERVAL_MS);
    }
    throw new Error(`${label}超时`);
  }

  async function updateStoredCredentialFields(job, body = {}) {
    if (isActive(job.status)) throw httpError(409, "任务正在运行，请等待完成后再修改凭据");
    const hasPassword = Object.hasOwn(body, "password");
    const hasTotpSecret = Object.hasOwn(body, "totpSecret");
    if (!hasPassword && !hasTotpSecret) throw httpError(400, "至少需要提供 password 或 totpSecret");

    await reloadMissingJobCredentials(job);
    if (!hasPassword && job.hasPasswordCredential && !job.password) {
      throw httpError(409, "现有密码无法从系统凭据存储读取，请同时提交密码后再修改其他字段");
    }
    if (!hasTotpSecret && job.hasTotpCredential && !job.totpSecret) {
      throw httpError(409, "现有 2FA 密钥无法从系统凭据存储读取，请同时提交 2FA 密钥后再修改其他字段");
    }
    const password = hasPassword ? String(body.password ?? "") : job.password || "";
    const totpInput = String(body.totpSecret ?? "").toUpperCase().replace(/[\s=]/g, "");
    const totpSecret = hasTotpSecret ? (totpInput ? normalizeTotpSecret(totpInput) : "") : job.totpSecret || "";
    if (password.length > 128) throw httpError(400, "密码长度不能超过 128 个字符");
    if (hasTotpSecret && totpSecret && !/^[A-Z2-7]{16,128}$/.test(totpSecret)) {
      throw httpError(400, "2FA 密钥必须是 16 到 128 位 Base32 字符");
    }

    if (hasTotpSecret) {
      await archiveTotpResult(job, "before_manual_update");
      await recordCredentialHistory(path.dirname(job.outputPath), { type: "2fa", stage: totpSecret ? "manual_update_prepared" : "local_key_delete_prepared",
        email: job.email, before: { totpSecret: job.totpSecret || "" }, after: { totpSecret } });
    }
    if (hasPassword) {
      await archivePasswordResult(job, "before_manual_update");
      await recordCredentialHistory(path.dirname(job.outputPath), { type: "password", stage: password ? "manual_update_prepared" : "local_password_delete_prepared",
        email: job.email, before: { password: job.password || "" }, after: { password } });
    }
    const persisted = await saveStoredLoginCredentials(job.email, {
      password: hasPassword ? password : job.password,
      totpSecret: hasTotpSecret ? totpSecret : job.totpSecret,
      proxyUrl: job.proxyUrl,
    });
    if (persisted) {
      const saved = await credentialStore.load(job.email);
      if (saved.password !== password || saved.totpSecret !== totpSecret) {
        throw httpError(500, '凭据保存后读取校验失败，请重新读取并核对后重试');
      }
    }
    if (hasPassword) {
      job.password = password;
      job.passwordManualOverride = true;
      job.hasPasswordCredential = Boolean(password);
      job.loginMode = password ? "password" : (job.mailApiUrl ? "email_otp" : "manual");
    }
    if (hasTotpSecret) {
      job.totpSecret = totpSecret;
      job.hasTotpCredential = Boolean(totpSecret);
      if (totpSecret) job.totpKnownEnabled = true;
      job.totpManualOverride = true;
    }
    if (password || totpSecret) job.poolOnly = false;
    recordJobOperation(job, "credential_update");
    appendJobLog(job, hasTotpSecret
      ? "[account] 本地 2FA 凭据已更新，原值和新值已存入完整日志的凭据历史；远端 MFA 状态未改动。\n"
      : "[account] 本地登录凭据已更新；原值和新值保存在完整凭据历史，远端密码状态未改动。\n");
    touch(job);
    await saveJobMetadata(job);
    if (hasTotpSecret) {
      // The durable manual-override marker prevents crash recovery of a stale
      // activated result from resurrecting a key the user replaced or deleted.
      await removePrivateFile(job.totpResultPath).catch(() => {});
    }
    if (hasPassword) await removePrivateFile(job.passwordAddResultPath).catch(() => {});
    finishAccountLogOperation(job);
    return persisted;
  }

  async function updateJobProxy(job, proxyUrl) {
    if (job.proxyUrl === proxyUrl) return;
    job.proxyUrl = proxyUrl;
    await saveStoredLoginCredentials(job.email, job);
    recordJobOperation(job, "proxy_update");
    appendJobLog(job, "[proxy] 账号代理配置已更新。\n");
    if (isActive(job.status) && job.status !== "queued") {
      restartJobAfterConfigurationUpdate(job);
    } else {
      touch(job);
      await saveJobMetadata(job);
      finishAccountLogOperation(job);
    }
  }

  function restartJobAfterConfigurationUpdate(job) {
    job.proxyFallbackAttempted = false;
    job.proxyFallbackActive = false;
    stopMailPolling(job);
    releaseSmsNumber(job, "idle");
    job.queueRunId = null;
    job.runId = crypto.randomUUID();
    job.child?.kill("SIGTERM");
    job.child = null;
    job.lastError = null;
    job.parserTail = "";
    job.currentPhone = null;
    job.phoneError = null;
    job.securityCheckRequired = false;
    job.restartRequired = false;
    job.attempt += 1;
    beginAuthorizationAutomationAttempt(job, "configuration_update");
    appendJobLog(job, "[account] 已停止使用旧配置的登录进程，并使用新配置重新排队。\n");
    enqueueJob(job, "full", "账号资料已更新，正在重新建立登录会话");
  }

  async function saveJobMetadata(job) {
    if (job.deleted) return;
    job.metadataWritePromise = (job.metadataWritePromise || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (job.deleted) return;
        const metadataPath = path.join(path.dirname(job.outputPath), JOB_META_FILENAME);
        const data = {
          version: 1,
          email: job.email,
          remark: job.remark || "",
          account_tags_cleared: Boolean(job.accountTagsCleared),
          remark_tags_only: Boolean(job.remarkTagsOnly),
          account_cost_cny: restoredAccountCost(job.accountCostCny),
          account_base_cost_cny: restoredAccountCost(job.accountBaseCostCny ?? job.accountCostCny),
          account_cost_updated_at: job.accountCostUpdatedAt || null,
          remark_sync_pending: Boolean(job.remarkSyncPending),
          remark_sync_backend: job.remarkSyncBackend || null,
          remark_remote_snapshot: job.remarkRemoteSnapshot || {},
          remark_revision: job.remarkRevision || null,
          status: job.status,
          prompt: job.prompt || null,
          last_error: job.lastError || null,
          result_saved: Boolean(job.resultSaved),
          pool_only: Boolean(job.poolOnly),
          plan_type: job.planType || null,
          workspace_plan_type: job.workspacePlanType || null,
          workspace_account_id: job.workspaceAccountId || null,
          team_owner_workspace_ids: job.teamOwnerWorkspaceIds || [],
          team_parent_job_id: job.teamParentJobId || null,
          team_workspace_id: job.teamWorkspaceId || null,
          workspace_fallback: job.workspaceFallback || null,
          team_owner_email: job.teamOwnerEmail || null,
          workspace_invitation: job.workspaceInvitation || null,
          team_pool_upload_status: job.teamPoolUploadStatus || null,
          team_pool_upload_error: job.teamPoolUploadError || null,
          workspace_oauth_pending: job.workspaceOAuthPending || null,
          plan_automation_plan_type: job.planAutomationPlanType || null,
          completed_at: job.completedAt || null,
          started_at: job.startedAt || null,
          attempt: Number(job.attempt || 1),
          security_check_required: Boolean(job.securityCheckRequired),
          queued_mode: job.queuedMode || null,
          queued_at: job.queuedAt || null,
          created_at: job.createdAt,
          last_operation_at: job.lastOperationAt || job.createdAt,
          last_operation_type: job.lastOperationType || "initial_authorization",
          web_login_previous_state: job.webLoginPreviousState || null,
          web_login_completed_at: job.webLoginCompletedAt || null,
          web_login_error: job.webLoginError || null,
          initial_web_import: job.initialWebImport === true,
          web_login_attempt_id: job.webLoginAttemptId || null,
          web_login_original_hash: job.webLoginOriginalHash,
          web_session_monitor_repair: job.webSessionMonitorRepair === true,
          manual_banned_web_login: job.manualBannedWebLogin === true,
          web_session_maintenance_pause: job.webSessionMaintenancePause || null,
          login_mode: job.loginMode || null,
          mail_api_url: job.mailApiUrl || null,
          mail_request_body: job.mailRequestBody || null,
          has_stored_credentials: Boolean(job.password || job.totpSecret),
          has_password: Boolean(job.password || job.hasPasswordCredential),
          security_state: publicSecurityState(job),
          login_automation_pause: baseLoginPause(job),
          codex_email_gate: job.codexEmailGate,
          phone_verification_pending: job.phoneVerificationPending === true,
          phone_verified_at: job.phoneVerifiedAt || null,
          login_waiting_mfa: job.awaitingMfa === true,
          password_manual_override: Boolean(job.passwordManualOverride),
          password_replace_existing: Boolean(job.passwordReplaceExisting),
          has_totp_key: hasJobTotpKey(job),
          totp_manual_override: Boolean(job.totpManualOverride),
          totp_known_enabled: Boolean(
            !job.totpRotationRemoteDisabled && (job.totpKnownEnabled || hasJobTotpKey(job)),
          ),
          totp_setup_replace_existing: Boolean(job.totpSetupReplaceExisting),
          totp_rotation_remote_disabled: Boolean(job.totpRotationRemoteDisabled),
          totp_rotation_stage: job.totpRotationStage || null,
          totp_rotation_incomplete: Boolean(job.totpRotationIncomplete),
          password_add_error: job.passwordAddError || null,
          password_added_at: job.passwordAddedAt || null,
          login_checkpoint_available: Boolean(job.loginCheckpointAvailable),
          proxy_risk_retry_count: Number(job.proxyRiskRetryCount || 0),
          proxy_connection_failure_count: Number(job.proxyConnectionFailureCount || 0),
          proxy_configured: Boolean(job.proxyUrl),
          assigned_proxy_id: normalizeStoredProxyId(job.assignedProxyId),
          authorization_proxy_selected: Boolean(job.authorizationProxySelected),
          manual_proxy_binding: job.manualProxyBinding === true,
          proxy_move_from_ids: job.proxyMoveFromIds || [],
          bound_ip: job.boundIp || null,
          bound_proxy_name: job.boundProxyName || null,
          pool_refresh_ready: Boolean(job.poolRefreshReady),
          pool_refresh_action: normalizePoolRefreshAction(job.poolRefreshAction),
          pool_refresh_due_at: job.poolRefreshDueAt || null,
          pool_refresh_error: job.poolRefreshError || null,
          pool_refresh_failure: job.poolRefreshFailure || null,
          pool_refresh_recovery: job.poolRefreshRecovery || null,
          sms_provider_id: job.smsProviderId || null,
          sms_provider_name: job.smsProviderName || null,
          sms_service_label: job.smsServiceLabel || null,
          sms_order_id: job.smsOrderId || null,
          sms_order_route: job.smsOrderRoute || null,
          sms_order_details: job.smsOrderDetails || null,
          sms_pool_policy: restoreSmsPoolPolicy(job.smsPoolPolicy),
          sms_number: job.smsNumber || null,
          sms_status: job.smsStatus || null,
          last_auth_automated: Boolean(job.lastAuthAutomated),
          last_auth_automation_reason: job.lastAuthAutomationReason || null,
          last_auth_automated_at: job.lastAuthAutomatedAt || null,
          last_auth_requirements: job.lastAuthRequirements || null,
          auto_repair_blocked: Boolean(job.autoRepairBlocked),
          auto_repair_blocked_reason: job.autoRepairBlockedReason || null,
          ban_proxy_release_pending: Boolean(job.banProxyReleasePending),
          ban_proxy_release_error: job.banProxyReleaseError || null,
          ban_proxy_released_at: job.banProxyReleasedAt || null,
          auto_repair_blocked_at: job.autoRepairBlockedAt || null,
          auto_repair_last_attempt_at: job.autoRepairLastAttemptAt || null,
          auto_repair_last_success_at: job.autoRepairLastSuccessAt || null,
          auto_repair_last_error: job.autoRepairLastError || null,
          auto_repair_pending_account_ids: job.autoRepairPendingAccountIds || [],
          auto_repair_pending_backend: job.autoRepairPendingBackend || null,
          auto_task_actions: Array.isArray(job.autoTaskActions) ? job.autoTaskActions : [],
          auto_task_status: job.autoTaskStatus || "idle",
          auto_task_index: Number(job.autoTaskIndex || 0),
          auto_task_error: job.autoTaskError || null,
          auto_task_error_at: job.autoTaskErrorAt || null,
          auto_task_eligible: job.autoTaskEligible === true,
          auto_task_fingerprint_run_id: job.autoTaskFingerprintRunId || null,
          updated_at: new Date().toISOString(),
        };
        const tempPath = `${metadataPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
        await fs.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
        try {
          for (let attempt = 0; ; attempt += 1) {
            try { await fs.rename(tempPath, metadataPath); break; }
            catch (error) {
              // Windows scanners/readers can briefly hold the destination open.
              if (process.platform !== "win32" || attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
              await delay(25 * 2 ** attempt);
            }
          }
        } finally { await fs.rm(tempPath, { force: true }); }
      });
    void job.metadataWritePromise.then(() => {
      if (!job.deleted) return refreshSubscriptionHistory();
    }).catch(() => console.error("[subscription-history] 账号数据同步待重试。"));
    return job.metadataWritePromise;
  }

  async function saveStoredLoginCredentials(email, credentials = {}) {
    const password = typeof credentials.password === "string" ? credentials.password : "";
    const totpSecret = credentials.totpSecret ? normalizeTotpSecret(credentials.totpSecret) : "";
    const proxyUrl = credentials.proxyUrl ? normalizeProxyUrl(credentials.proxyUrl) : "";
    if (!password && !totpSecret && !proxyUrl) {
      await deleteStoredLoginCredentials(email);
      return true;
    }
    try {
      await credentialStore.save(email, { password, totpSecret, proxyUrl });
    } catch (error) {
      if (error?.status === 501) return false;
      throw error;
    }
    return true;
  }

  async function loadStoredLoginCredentials(email) {
    try {
      const data = await credentialStore.load(email);
      return {
        password: typeof data.password === "string" ? data.password : "",
        totpSecret: data.totpSecret ? normalizeTotpSecret(data.totpSecret) : "",
        proxyUrl: data.proxyUrl ? normalizeProxyUrl(data.proxyUrl) : null,
      };
    } catch {
      return { password: "", totpSecret: "", proxyUrl: null };
    }
  }

  async function deleteStoredLoginCredentials(email) {
    await credentialStore.delete(email);
  }

  async function loadMailboxBaseline(job) {
    try {
      const candidates = await fetchMailboxOtpCandidates(mailApiUrlForJob(job), {
        request: mailRequestForJob(job),
      });
      candidates.forEach((candidate) => job.mailSeenCandidateKeys.add(candidate.key));
      job.mailStatus = "ready";
      job.mailApiError = null;
      appendJobLog(job, `[mail] 已记录收码接口中的 ${candidates.length} 个旧邮件验证码标识，等待新邮件。\n`);
    } catch (error) {
      job.mailStatus = "error";
      job.mailApiError = safeMailError(error);
      appendJobLog(job, `[mail] 首次读取收码接口失败：${job.mailApiError}\n`);
    }
    touch(job);
  }

  async function beginMailPolling(job) {
    if (!mailApiUrlForJob(job) || job.mailPollRunning || job.status !== "email_otp") return;
    job.mailPollRunning = true;
    job.mailStatus = "polling";
    job.mailApiError = null;
    const pollToken = crypto.randomUUID();
    const startedAt = Date.now();
    job.mailPollToken = pollToken;
    touch(job);

    try {
      while (
        job.mailPollToken === pollToken &&
        job.status === "email_otp" &&
        job.child &&
        Date.now() - startedAt < MAIL_POLL_TIMEOUT_MS
      ) {
        try {
          const candidates = filterMailboxOtpCandidatesByRequestTime(
            await fetchMailboxOtpCandidates(mailApiUrlForJob(job), {
              request: mailRequestForJob(job),
            }),
            job.mailOtpRequestedAt,
          );
          if (job.mailPollToken !== pollToken || job.status !== "email_otp" || !job.child) return;
          const unseen = candidates.filter((candidate) => !job.mailSeenCandidateKeys.has(candidate.key));
          let fresh = unseen.find((candidate) => candidate.score >= 12);
          if (!fresh) {
            unseen.forEach((candidate) => {
              job.mailCandidateCounts.set(candidate.key, (job.mailCandidateCounts.get(candidate.key) || 0) + 1);
            });
            fresh = unseen.find((candidate) => (job.mailCandidateCounts.get(candidate.key) || 0) >= 2);
          }
          job.mailApiError = null;
          if (fresh) {
            job.mailSeenCandidateKeys.add(fresh.key);
            job.mailCandidateCounts.delete(fresh.key);
            job.mailStatus = "found";
            markAuthorizationRequirement(job, "emailOtp");
            markAuthorizationAutomatic(job, "emailOtp");
            job.parserTail = "";
            appendJobLog(job, "[mail] 已从收码接口自动取得新验证码并提交。\n");
            setStage(job, "working", "已自动获取邮箱验证码，正在验证");
            job.child.stdin.write(`${fresh.code}\n`);
            return;
          }
        } catch (error) {
          if (job.mailPollToken !== pollToken) return;
          job.mailStatus = "error";
          job.mailApiError = safeMailError(error);
          touch(job);
        }
        await delay(MAIL_POLL_INTERVAL_MS);
      }

      if (job.mailPollToken === pollToken && job.status === "email_otp") {
        job.mailStatus = "timeout";
        job.mailApiError = "自动收码等待超时，请手动输入或重新发送";
        job.prompt = "自动收码等待超时，请手动输入邮箱验证码";
        touch(job);
      }
    } finally {
      if (job.mailPollToken === pollToken) {
        job.mailPollRunning = false;
        job.mailPollToken = null;
        touch(job);
      }
    }
  }

  function stopMailPolling(job) {
    if (!job.mailApiUrl) return;
    job.mailPollToken = null;
    job.mailPollRunning = false;
    if (job.mailStatus === "polling") job.mailStatus = "stopped";
  }

  function appendJobLog(job, text) {
    markAccountLogSms(job, text);
    appendTimestampedAccountLog(job, sanitizeLog(text));
  }

  function safeMailError(error) {
    const message = String(error?.message || "读取收码接口失败");
    return message.replace(/https?:\/\/\S+/gi, "<已隐藏接口地址>").slice(0, 180);
  }

  function normalizeMailRequestConfig(value) {
    const config = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const method = String(config.method || "GET").trim().toUpperCase();
    if (!["GET", "POST"].includes(method)) throw httpError(400, "邮件接码请求方式只支持 GET 或 POST");

    const sourceHeaders = config.headers == null ? {} : config.headers;
    if (!sourceHeaders || typeof sourceHeaders !== "object" || Array.isArray(sourceHeaders)) {
      throw httpError(400, "邮件接码请求头必须是 JSON 对象");
    }
    const entries = Object.entries(sourceHeaders);
    if (entries.length > MAX_MAIL_REQUEST_HEADERS) {
      throw httpError(400, `邮件接码请求头最多配置 ${MAX_MAIL_REQUEST_HEADERS} 项`);
    }
    const headers = {};
    for (const [rawName, rawValue] of entries) {
      const name = String(rawName || "").trim().toLowerCase();
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) throw httpError(400, `无效的请求头名称：${rawName}`);
      if (FORBIDDEN_MAIL_REQUEST_HEADERS.has(name)) throw httpError(400, `请求头 ${rawName} 由请求库自动管理，不能手动配置`);
      if (typeof rawValue !== "string" && typeof rawValue !== "number" && typeof rawValue !== "boolean") {
        throw httpError(400, `请求头 ${rawName} 的值必须是文本或数字`);
      }
      const headerValue = String(rawValue);
      if (/\r|\n/.test(headerValue)) throw httpError(400, `请求头 ${rawName} 不能包含换行符`);
      if (Buffer.byteLength(headerValue) > 8 * 1024) throw httpError(400, `请求头 ${rawName} 的值过长`);
      headers[name] = headerValue;
    }

    const url = String(config.url || "").trim();
    if (method === "POST" && !validateMailApiUrl(url)) {
      throw httpError(400, "POST 邮件接码模式必须配置有效的 HTTP 或 HTTPS 请求 URL");
    }
    return { method, url: validateMailApiUrl(url) ? url : null, headers };
  }

  function mailRequestForJob(job) {
    return {
      method: mailRequestConfig.method,
      headers: mailRequestConfig.headers,
      body: mailRequestConfig.method === "POST" ? job.mailRequestBody || "" : "",
    };
  }

  function mailApiUrlForJob(job) {
    return mailRequestConfig.method === "POST" && validateMailApiUrl(mailRequestConfig.url)
      ? mailRequestConfig.url
      : job.mailApiUrl;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function sortNewestFirst(a, b) {
    return b.createdAt.localeCompare(a.createdAt);
  }

  async function fileExists(filePath) {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async function readJson(req) {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 1_000_000) throw httpError(413, "Request body is too large");
    }
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      throw httpError(400, "Invalid JSON body");
    }
  }

  function sendJson(res, status, data) {
    if (res.headersSent) return;
    const body = JSON.stringify(data);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(body);
  }

  function httpError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
  }

  function sessionApiError(error, job) {
    if (job && isPermanentAccountFailure(error?.message)) markAutoRepairBlocked(job, error.message);
    if (job) {
      try { assertAccountWebActionsAllowed(job); }
      catch (blocked) { return blocked; }
    }
    if (error?.status) return error;
    const message = String(error?.message || "SESSION_PROVIDER_ERROR: 会话服务请求失败")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 320);
    const status = /SESSION_(?:CREDENTIALS_UNAVAILABLE|TOKEN_EXPIRED|WORKSPACE_UNAVAILABLE)/.test(message)
      ? 409
      : /SESSION_(?:TARGET_INVALID|CURRENT_DEVICE)/.test(message)
        ? 400
        : /SESSION_TARGET_NOT_FOUND/.test(message)
          ? 404
          : /SESSION_TOKEN_REFRESH_FAILED/.test(message)
            ? 502
            : /SESSION_PROVIDER_ERROR: HTTP 401/.test(message)
              ? 401
              : /SESSION_PROVIDER_ERROR: HTTP 403/.test(message)
                ? 403
                : 502;
    return httpError(status, message.replace(/^SESSION_[A-Z_]+:\s*/, ""));
  }

  function accountUsageApiError(error) {
    if (error?.status) return error;
    const message = String(error?.message || "ACCOUNT_USAGE_PROVIDER_ERROR: Sub2API 用量同步失败")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 320);
    const status = /ACCOUNT_USAGE_CREDENTIALS_UNAVAILABLE|SESSION_CREDENTIALS_UNAVAILABLE|SESSION_TOKEN_EXPIRED|SESSION_WORKSPACE_UNAVAILABLE/.test(message)
      ? 409
      : /SESSION_PROVIDER_ERROR: HTTP 401/.test(message)
        ? 401
        : /SESSION_PROVIDER_ERROR: HTTP 403/.test(message)
          ? 403
          : 502;
    return httpError(status, message.replace(/^(?:ACCOUNT_USAGE|SESSION)_[A-Z_]+:\s*/, ""));
  }

  async function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      shuttingDown = true;
      await workspaceInvitations.stop();
      stopProxyUsage();
      clearTimeout(financeTimer);
      await iproyal.stop();
      await proxyRotation.stop();
      await Promise.allSettled([financeWork, chatStore.stop()].filter(Boolean));
      clearTimeout(startupDispatchTimer);
      loginTimeouts.close();
      accountDataSyncGeneration++;
      for (const timer of accountDataSyncTimers) clearTimeout(timer);
      for (const timer of poolRefreshTimers.values()) clearTimeout(timer);
      poolRefreshTimers.clear();
      queueSchedulingPaused = true;
      sub2ApiRecoveryPending = null;
      for (const controller of sub2ApiRequestControllers) controller.abort();
      await Promise.allSettled([
        cliRuntimeUpdates.stop(),
        overloadMonitor.stop(),
        overloadCooldown.stop(),
        degradationCooldown.stop(),
        modelFingerprint.stop(),
        webSessionMonitor.stop(),
        ...manualWebSessionCheckOperations,
        proxyDiagnostics.close(),
        sub2ApiMonitorPromise,
        ...accountDataSyncOperations,
        ...accountSecurityChecks,
        consoleSettings.close(),
        ...sub2ApiRequestPromises,
        ...sub2ApiAutoRepairPromises,
        ...poolRefreshOperations,
        ...sessionResetStarts.values(),
        accountSessionResets.writes,
        ...automationBlockWrites.values(),
      ].filter(Boolean));
      const activeJobs = [...jobs.values()].filter((job) => isActive(job.status));
      const childWaits = activeJobs
        .map((job) => job.child)
        .filter(Boolean)
        .map((child) => waitForChildExit(child, 3_000));
      await Promise.allSettled(activeJobs.map((job) => cancelJob(job)));
      await smsCancellations.stop();
      await smsPoolHealth.write.catch(() => {});
      await workspaceInvitations.stop();
      await Promise.allSettled(smsCostWrites.values());
      await Promise.allSettled([
        ...childWaits,
        ...[...jobs.values()].map((job) => job.metadataWritePromise).filter(Boolean),
      ]);
      await usageSnapshots.flush().catch(() => {});
      try {
        await vite?.close();
      } finally {
        try {
          await closeConsoleHttpServer(server);
        } finally {
          await historySync.waitForIdle()?.catch(() => {});
          await subscriptionHistory.flush().catch(() => {});
        }
      }
    })();
    return shutdownPromise.finally(() => book.close());
  }

  function waitForChildExit(child, timeoutMs) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      let timer;
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      child.once("close", finish);
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish();
      }, timeoutMs);
    });
  }

  async function startRuntime() {
    await fs.mkdir(OUTPUT_ROOT, { recursive: true });
    book.open();
    smsExpenses.open();
    await workspaceInvitations.load();
    await childAccountPool.load(workspaceInvitations.tasks);
    await smsPoolHealth.load();
    proxyDiagnostics.load(book.db);
    proxyRotation.load(book.db);
    smsProviderSettingsState = await loadSmsSettings(SMS_SETTINGS_PATH);
    await smsCancellations.load();
    await consoleSettings.load();
    await loadPlanTypeLabelMapping();
    await loadSub2ApiSettingsConfiguration();
    await iproyal.load();
    await loadSub2ApiMonitorConfiguration();
    await usageSnapshots.load().catch(() => console.error("[usage-cache] 用量快照暂不可读，等待上游同步恢复；其他功能继续运行。"));
    await subscriptionHistory.load();
    await accountLoginEmails.load();
    await overloadMonitor.load();
    await overloadCooldown.load();
    await degradationCooldown.load();
    await accountSessionResets.load();
    await modelFingerprint.load();
    for (const [email, entry] of modelFingerprint.accounts) {
      for (const round of modelFingerprint.latestRounds(entry).reverse()) {
        book.recordQuality(email, round.checkedAt, round.status, round);
      }
    }
    await syncCompletedOutputs(true);
    for (const job of jobs.values()) {
      const parent = jobs.get(job.teamParentJobId);
      if (job.teamWorkspaceId && !job.teamOwnerEmail && parent?.teamOwnerWorkspaceIds?.includes(job.teamWorkspaceId)) job.teamOwnerEmail = parent.email;
      const task = workspaceInvitations.latest(job.id); if (task) job.workspaceInvitation = task;
      let activeOrder = null;
      for (const line of (await readAccountLog(job, { full: true })).logs.split("\n")) {
        const order = /\[sms-order\].*?平台 ([^；]+).*?订单 ([^；]+).*?手机号 ([^；]+).*?金额 ([0-9.]+) (USD|CNY)/.exec(line);
        if (order) {
          activeOrder = { provider: order[1] === "SMSBower" ? "smsbower" : order[1] === "LubanSMS" ? "luban" : null, requestId: order[2], number: order[3], cost: { amount: order[4], currency: order[5] } };
          if (activeOrder.provider) smsExpenses.track(job, activeOrder.provider, activeOrder, smsProviderSettingsState.settings.usdCnyRate, /\[([^\]]+)\]/.exec(line)?.[1] || job.createdAt);
        }
        if (activeOrder?.provider && /获取短信验证码并自动提交|手机验证码已通过/.test(line)) smsExpenses.settle(activeOrder.provider, activeOrder.requestId, "charged", /\[(\d{4}-\d{2}-\d{2}T[^\]]+)\]/.exec(line)?.[1] || job.createdAt);
      }
      await syncSmsCost(job.email);
    }
    await Promise.allSettled(smsCostWrites.values());
    for (const job of jobs.values()) {
      try {
        await historySync.backfillJob(job);
      }
      catch (error) { appendJobLog(job, `[history] 凭据历史整理待重试：${error.code || "READ_FAILED"}\n`); }
    }
    await webSessionMonitor.load();
    // Restore durable per-account login restrictions before starting any automation.
    const restoredLoginMetadata = new Map();
    for (const job of jobs.values()) {
      let metadata = {};
      try { metadata = JSON.parse(await fs.readFile(path.join(path.dirname(job.outputPath), "job-meta.json"), "utf8")); } catch {}
      restoredLoginMetadata.set(job.id, metadata);
      job.loginAutomationPause = normalizeLoginAutomationPause(metadata.login_automation_pause);
      job.phoneVerificationPending = metadata.phone_verification_pending === true;
      job.phoneVerifiedAt = typeof metadata.phone_verified_at === "string" && Number.isFinite(Date.parse(metadata.phone_verified_at)) ? metadata.phone_verified_at : null;
    }
    // A later successful OAuth supersedes a challenge on a sibling record.
    // Restore this before timers run; a separate field survives manual/Web login starts.
    const emailGateStates = new Map();
    for (const job of jobs.values()) {
      const metadata = restoredLoginMetadata.get(job.id);
      const gate = Object.hasOwn(metadata, "codex_email_gate") ? metadata.codex_email_gate : await legacyCodexEmailGate(path.dirname(job.outputPath));
      const key = job.email.toLowerCase();
      if (typeof gate?.required === "boolean" && Number.isFinite(Date.parse(gate.at)) &&
          (!emailGateStates.has(key) || Date.parse(gate.at) > Date.parse(emailGateStates.get(key).at))) emailGateStates.set(key, gate);
    }
    for (const job of jobs.values()) {
      job.codexEmailGate = emailGateStates.get(job.email.toLowerCase()) || null;
      if (JSON.stringify(restoredLoginMetadata.get(job.id).codex_email_gate) !== JSON.stringify(job.codexEmailGate)) await saveJobMetadata(job);
    }
    // Load every same-email entry before propagating/writing a pause; otherwise a
    // migration write could overwrite a sibling's not-yet-read restriction.
    for (const job of jobs.values()) {
      const metadata = restoredLoginMetadata.get(job.id);
      const interruptedOrder = job.smsOrderId || metadata.sms_order_id;
      const interruptedProvider = job.smsProviderId || metadata.sms_provider_id;
      if (interruptedOrder && interruptedProvider && metadata.sms_status !== "completed" && !isActive(job.status)) {
        void smsCancellations.cancel({ jobId: job.id, providerId: interruptedProvider, requestId: interruptedOrder }).catch(() => {});
        job.smsOrderId = null; job.smsClient = null;
      }
      const mfaLog = job.logs || "";
      const unresolvedMfa = /LOGIN_TIMEOUT/.test(job.lastError || job.webLoginError || "")
        && Math.max(mfaLog.lastIndexOf("2FA OTP (6 digits"), mfaLog.lastIndexOf("[mfa] TOTP 2FA challenge reached."))
          > Math.max(mfaLog.lastIndexOf("[ok] 2FA verification accepted"), mfaLog.lastIndexOf("[ok] Phone OTP validated"), mfaLog.lastIndexOf("Phone number, E.164 format"));
      if (job.status === "mfa_failed" || metadata.login_waiting_mfa === true || unresolvedMfa || job.loginAutomationPause?.reason === "mfa_failed") pauseAutomaticLogin(job, "mfa_failed");
      else {
        let checkpoint;
        if (!isActive(job.status) && (!job.resultSaved || job.status !== "completed")) {
          try { checkpoint = JSON.parse(await fs.readFile(job.checkpointPath, "utf8")); } catch {}
        }
        if (job.phoneVerificationPending || job.loginAutomationPause?.reason === "phone_unverified"
          || !job.phoneVerifiedAt && ["phone_required", "phone_otp"].includes(checkpoint?.stage)) pauseAutomaticLogin(job, "phone_unverified");
      }
    }
    // Migrate both existing bans and Web-only failures before starting any timers.
    for (const job of jobs.values()) {
      const failure = [job.lastError, job.webLoginError].find(isPermanentAccountFailure);
      if (job.status === "banned" || job.autoRepairBlocked || failure) {
        markAutoRepairBlocked(job, failure || job.autoRepairBlockedReason);
        await automationBlockWrites.get(job.email.toLowerCase());
      }
    }
    await ensureSubscriptionHistoryFresh();
    const startDispatch = async () => {
      if (shuttingDown) return;
      if (dispatchPaused()) {
        startupDispatchTimer = setTimeout(() => { void startDispatch().catch(error => console.error("[dispatch] 延迟启动失败", error.message)); }, 1000);
        startupDispatchTimer.unref?.();
        return;
      }
      await restoreAccountSessionResets();
      if (shuttingDown) return;
      for (const job of jobs.values()) {
        try { await withEmailJobLock(job.email, () => recoverTeamTaskActions(job, true)); }
        catch { appendJobLog(job, "[auto] 子号后置规则尚未核对号池凭据，保留原状态等待重试。\n"); }
      }
      await restorePostAuthorizationActions();
      if (shuttingDown) return;
      for (const job of jobs.values()) {
        if (job.poolRefreshAction) {
          schedulePoolRefresh(job, job.poolRefreshAction === "cooldown" && job.poolRefreshDueAt
            ? Math.max(0, Date.parse(job.poolRefreshDueAt) - Date.now())
            : 0);
        }
      }
      smsCancellations.start();
      workspaceInvitations.start();
      queueSchedulingPaused = false;
      scheduleQueuedJobs();
      requestSub2ApiStatusRefresh();
      overloadMonitor.start();
      overloadCooldown.start();
      degradationCooldown.start();
      modelFingerprint.setTickMs(consoleSettings.current.monitoringSettings.fingerprintScanIntervalSeconds * 1000);
      modelFingerprint.start();
      // Pending import checks suppress scheduled scans; start their runner only
      // after the fingerprint service can accept the recovered one-shot check.
      resumePendingTaskAutoActions();
      webSessionMonitor.setTickMs(consoleSettings.current.monitoringSettings.webSessionScanIntervalSeconds * 1000);
      webSessionMonitor.start();
      scheduleAccountDataSync();
      scheduleFinance();
      iproyal.start();
      proxyRotation.start();
      dispatchStarted = true;
    };
    await startDispatch();

    let staticFrontend;
    if (production) {
      staticFrontend = await createStaticFrontend(path.join(WEB_ROOT, "dist"));
    } else {
      const [{ createServer }, { default: react }] = await Promise.all([import("vite"), import("@vitejs/plugin-react")]);
      vite = await createServer({
        root: WEB_ROOT, configFile: false, cacheDir: path.join(OUTPUT_ROOT, ".vite"),
        appType: "spa", plugins: [react()],
        server: { middlewareMode: true, hmr: { port: hmrPort, clientPort: hmrPort } },
      });
    }
    server = createConsoleHttpServer({ host: requestedHost, port: requestedPort, handleApi, staticFrontend, vite, sendJson });
    const address = await listenConsoleHttpServer(server, requestedPort, requestedHost);
    return { address, urls: getConsoleUrls(requestedHost, address.port), outputRoot: OUTPUT_ROOT, wildcard: isWildcardHost(requestedHost) };
  }

  return createConsoleLifecycle(startRuntime, shutdown);
}

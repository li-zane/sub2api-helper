import assert from "node:assert/strict";
import { poolRefreshFeedback, recentOperation } from "../web/src/recent-operation.mjs";
import { isUpstreamPhoneRefusal, smsCompactLabel } from "../web/src/sms-feedback.mjs";
import { setDisplayTimeZone } from "../web/src/display-time.mjs";

const labels = { completed: "已完成", canceled: "授权已取消", phone: "待手机号", working: "处理中", failed: "失败" };
const base = { createdAt: "2026-11-01T01:00:00Z", lastOperationAt: "2026-11-05T01:00:00Z", lastOperationType: "reauthorize", status: "phone", prompt: "请输入需要绑定的手机号" };
assert.equal(recentOperation(base, labels).result, "待手机号");
assert.equal(recentOperation(base, labels).tone, "pending");
assert.equal(recentOperation({ ...base, status: "working" }, labels).tone, "running");
assert.equal(recentOperation({ ...base, status: "completed" }, labels).tone, "success");
const raw = { error: { code: "account_deactivated", message: "provider response with full details", trace: "fixture-trace" } };
const failed = recentOperation({ ...base, status: "failed", lastError: JSON.stringify(raw) }, labels);
assert.equal(failed.result, "失败"); assert.equal(failed.tone, "error");
assert(failed.text.includes('"code": "account_deactivated"')); assert(failed.text.includes('"trace": "fixture-trace"'));

const web = { ...base, lastOperationType: "web_login", status: "canceled", webLoginCompletedAt: "2026-11-05T01:00:30Z", webLoginError: null };
assert.equal(recentOperation(web, labels).result, "已完成", "new Web success must not inherit canceled Codex status");
assert(!recentOperation(web, labels).text.includes("请输入需要绑定的手机号"));
assert.equal(recentOperation({ ...web, status: "completed", webLoginError: "HTTP 503: fixture" }, labels).result, "失败");
assert.equal(recentOperation({ ...web, webLoginCompletedAt: "2026-11-02T01:00:00Z" }, labels).result, "待确认", "old Web success is not this operation's result");
assert.equal(recentOperation({ ...web, webLoginPending: true, status: "phone" }, labels).result, "待手机号");
const legacyPoolFailure = { ...web, poolRefreshAction: "session-reset", poolRefreshError: "UNEXPECTED_LOGIN_PAGE: /workspace" };
assert.equal(recentOperation(legacyPoolFailure, labels).result, "已完成");
assert.equal(poolRefreshFeedback(legacyPoolFailure).label, "号池同步待授权");
assert.match(poolRefreshFeedback(legacyPoolFailure).text, /号池同步未执行[\s\S]*UNEXPECTED_LOGIN_PAGE/);
assert.equal(poolRefreshFeedback(legacyPoolFailure).at, null);
const syncAt = "2026-11-05T01:04:00Z";
const syncFailure = { ...legacyPoolFailure, poolRefreshReady: true, poolRefreshError: "HTTP 503: fixture sync rejected",
  poolRefreshFailure: { at: syncAt, stage: "sync" } };
assert.equal(poolRefreshFeedback(syncFailure).label, "号池同步失败");
assert.equal(poolRefreshFeedback(syncFailure).at, syncAt);
assert.match(poolRefreshFeedback(syncFailure).text, /HTTP 503: fixture sync rejected/);
assert.equal(poolRefreshFeedback({ ...syncFailure, poolRefreshAction: null }), null);
for (const type of ["credential_update", "proxy_update", "account_update", "workspace_switch"]) {
  const update = recentOperation({ ...base, lastOperationType: type, status: "failed", lastError: "unrelated prior failure" }, labels);
  assert.equal(update.result, "已更新"); assert(!update.text.includes("unrelated prior failure"));
}
assert.equal(recentOperation({ ...base, lastOperationType: "replace_2fa", status: "completed", totpSetupError: "fixture 2FA failure" }, labels).result, "失败");
assert.equal(recentOperation({ ...base, lastOperationType: "add_password", status: "completed", passwordAddError: raw }, labels).result, "失败");
const diagnostics = recentOperation({ ...base, webSessionMaintenancePause: { reason: "logout" }, webSessionRepairRetryAt: "2026-11-05T02:00:00Z", webSessionCheckError: "HTTP 503" }, labels);
assert.equal(recentOperation({ ...base, lastOperationType: "session_reset", status: "queued", sessionReset: { status: "cooling" } }, labels).result, "冷却中");
assert(diagnostics.text.includes("已主动登出")); assert(diagnostics.text.includes("Web 自动重登冷却中")); assert(diagnostics.text.includes("HTTP 503"));
const cooldown = { id: "cooldown-fixture", startedAt: "2026-11-16T03:13:00Z", until: "2026-11-16T09:13:00Z",
  cooldownMinutes: 360, status: "cooling", windowMinutes: 15, windowCount: 4, threshold: 4,
  historyCount: 7, historyMinutes: 90, historyThreshold: 12, triggerReason: "current", finishedAt: null };
const coolingJob = { ...base, status: "completed", lastError: "old unrelated login failure", overloadAutoCooldown: { operation: cooldown } };
let op = recentOperation(coolingJob, labels);
assert.equal(op.label, "过载冷却", "automatic overload cooling must appear as the recent operation");
assert.equal(op.result, "冷却中"); assert.equal(op.at, cooldown.startedAt); assert.equal(op.tone, "pending");
assert.equal(op.cooldown.duration, "360 分钟"); assert.equal(op.cooldown.timeLabel, "至"); assert.equal(op.cooldown.time, cooldown.until);
assert(op.text.includes("11:13:00") && op.text.includes("17:13:00") && op.text.includes("4 / 4"));
assert(!op.text.includes("old unrelated login failure"));
const loggingOut = recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: { ...cooldown, status: "logging_out", until: null } } }, labels);
assert.equal(loggingOut.result, "登出设备中"); assert.equal(loggingOut.tone, "running"); assert.equal(loggingOut.cooldown.time, null);
const confirmedStart = "2026-11-16T03:13:30Z";
assert(recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: { ...cooldown, coolingStartedAt: confirmedStart } } }, labels)
  .text.includes("冷却开始\n2026/11/16 11:13:30"), "recent operation did not show the confirmed post-logout start");
setDisplayTimeZone("UTC");
assert(recentOperation(coolingJob, labels).text.includes("03:13:00"), "cooldown detail ignored display time zone");
setDisplayTimeZone("Asia/Shanghai");
const completed = { ...cooldown, status: "completed", finishedAt: "2026-11-16T09:14:00Z", resumedAt: "2026-11-16T09:14:00Z", completionReason: "automatic" };
op = recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: completed } }, labels);
assert.equal(op.result, "已恢复"); assert.equal(op.at, completed.resumedAt); assert.equal(op.tone, "success");
assert.equal(op.cooldown.timeLabel, "恢复于"); assert(op.text.includes("17:14:00"));
assert.equal(recentOperation({ ...coolingJob, lastOperationType: "credential_update", lastOperationAt: "2026-11-16T04:00:00Z" }, labels).type, "credential_update", "cooldown masked a newer unrelated operation");
const refreshing = { ...cooldown, status: "refreshing", resetRequestId: "reset-fixture", error: "CODEX_AUTH_FAILED" };
op = recentOperation({ ...coolingJob, lastOperationType: "automatic_relogin", lastOperationAt: "2026-11-16T09:13:01Z",
  sessionReset: { source: "cooldown", id: "reset-fixture" }, overloadAutoCooldown: { operation: refreshing } }, labels);
assert.equal(op.label, "过载冷却"); assert.equal(op.result, "恢复待重试"); assert.equal(op.tone, "error"); assert(op.text.includes("CODEX_AUTH_FAILED"));
assert.equal(recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: { ...cooldown, status: "resuming" } } }, labels).result, "恢复中");
assert.equal(recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: { ...completed, status: "manual_paused" } } }, labels).result, "保持暂停");
assert.equal(recentOperation({ ...coolingJob, overloadAutoCooldown: { operation: { ...completed, status: "blocked" } } }, labels).result, "封禁停用");

const adjustment = { id: 'reduction-fixture', startedAt: '2026-11-16T03:13:00Z', status: 'completed',
  concurrency: 2, reductionMinutes: 5, restoreAt: '2026-11-16T03:18:00Z', results: { '1': { previous: 10, value: 2 } } };
const intent = { previous: 10, value: 2, until: adjustment.restoreAt, status: 'pending' };
const reductionJob = { ...base, overloadAutoCooldown: { concurrencyAdjustment: adjustment,
  concurrencyRestoration: { id: adjustment.id, results: { '1': intent } } } };
op = recentOperation(reductionJob, labels);
assert.equal(op.result, '降并发中'); assert.equal(op.tone, 'pending');
assert.deepEqual(op.cooldown, { duration: '5 分钟', timeLabel: '预计恢复', time: adjustment.restoreAt });
const recoveryAt = '2026-11-16T03:18:01Z';
const reductionWithResults = results => ({ ...reductionJob, overloadAutoCooldown: { ...reductionJob.overloadAutoCooldown,
  concurrencyRestoration: { id: adjustment.id, results } } });
op = recentOperation(reductionWithResults({ '1': { ...intent, status: 'restored', finishedAt: recoveryAt } }), labels);
assert.equal(op.result, '已恢复'); assert.equal(op.tone, 'success'); assert.equal(op.at, recoveryAt);
assert.deepEqual(op.cooldown, { duration: '5 分钟', timeLabel: '恢复于', time: recoveryAt });
assert(op.text.includes('实际恢复时间\n2026/11/16 11:18:01'));
op = recentOperation(reductionWithResults({ '1': { ...intent, status: 'manual', finishedAt: recoveryAt } }), labels);
assert.equal(op.result, '保留新并发'); assert.equal(op.cooldown.timeLabel, '结束于');
op = recentOperation(reductionWithResults({ '1': { ...intent, status: 'restored', finishedAt: recoveryAt }, '2': intent }), labels);
assert.equal(op.result, '降并发中'); assert.equal(op.cooldown.time, intent.until);
op = recentOperation(reductionWithResults({ '1': { ...intent, status: 'restored', finishedAt: recoveryAt }, '2': { ...intent, status: 'superseded', finishedAt: recoveryAt } }), labels);
assert.equal(op.result, '部分恢复'); assert.equal(op.cooldown.timeLabel, '结束于');
for (const reductionMinutes of [undefined, 0]) {
  const untimed = { ...reductionJob, overloadAutoCooldown: { concurrencyAdjustment: { ...adjustment, reductionMinutes, restoreAt: undefined } } };
  op = recentOperation(untimed, labels);
  assert.equal(op.result, '已完成'); assert.equal(op.cooldown.duration, '不自动恢复'); assert.equal(op.cooldown.time, null);
}
op = recentOperation({ ...reductionJob, overloadAutoCooldown: { concurrencyAdjustment: adjustment } }, labels);
assert.equal(op.cooldown.duration, '无需恢复'); assert.equal(op.cooldown.time, null);
op = recentOperation({ ...reductionJob, overloadAutoCooldown: { ...reductionJob.overloadAutoCooldown, lastError: 'fixture retry' } }, labels);
assert.equal(op.result, '等待重试'); assert.equal(op.tone, 'error'); assert.equal(op.cooldown.time, intent.until);
setDisplayTimeZone('UTC');
assert(recentOperation(reductionJob).text.includes('03:18:00'));
setDisplayTimeZone('Asia/Shanghai');
assert.equal(recentOperation({ ...reductionJob, lastOperationAt: '2026-11-16T04:00:00Z', lastOperationType: 'credential_update' }, labels).type, 'credential_update');
// 接码反馈：上游风控不属于接码平台故障，过期的自动任务错误不得冒充本次原因。
const riskPhone = recentOperation({ ...base, status: "phone", phoneError: "上游把本次号码验证判为风控（账号/出口 IP 级），本轮继续换号；略" }, labels);
assert.match(riskPhone.text, /上游风控反馈/);
assert.doesNotMatch(riskPhone.text, /手机验证反馈/);
const platformPhone = recentOperation({ ...base, status: "phone", phoneError: "该手机号不可用或已被使用，正在更换手机号" }, labels);
assert.match(platformPhone.text, /手机验证反馈/);
const staleAuto = recentOperation({ ...base, status: "failed", lastError: "PHONE_SEND_STOPPED: 短信发送失败", autoTaskStatus: "failed",
  autoTaskError: "重新授权未完成：SMS_TIMEOUT: 接码超时（10 分钟）", autoTaskErrorAt: "2026-11-01T00:00:00Z" }, labels);
assert(!staleAuto.text.includes("SMS_TIMEOUT"), "a stale auto-task error must not be reported as this operation's cause");
const freshAuto = recentOperation({ ...base, status: "failed", lastError: "PHONE_SEND_STOPPED: 短信发送失败", autoTaskStatus: "failed",
  autoTaskError: "重新授权未完成：fixture 新失败", autoTaskErrorAt: "2026-11-05T01:30:00Z" }, labels);
assert.match(freshAuto.text, /自动任务失败[\s\S]*fixture 新失败/);
assert.equal(isUpstreamPhoneRefusal("上游提示该账号/出口 IP 验证请求过多"), true);
assert.equal(isUpstreamPhoneRefusal("SMSBower：余额不足"), false);
assert.equal(smsCompactLabel({ smsError: "上游风控拒绝", smsStatus: "error" }), "上游风控");
assert.equal(smsCompactLabel({ smsError: "余额不足", smsStatus: "error" }), "接码异常");
assert.equal(smsCompactLabel({ phoneError: "该手机号不可用或已被使用" }), "号码异常");
console.log('OVERLOAD_REDUCTION_UI_PASS duration/deadline; pending tone; actual recovery time; manual/partial preservation; legacy/zero duration; no-op reduction; retry; timezone; newer-operation precedence');
console.log("RECENT_OPERATION_PASS scoped Web/auth/security/update results; original response codes and JSON; stale-feedback isolation; diagnostics preserved");
console.log("COOLDOWN_OPERATION_UI_PASS cooling/duration/deadline; completed/resume time; original thresholds; display timezone; unrelated newer operation; linked reauthorization; failure and manual/ban outcomes");

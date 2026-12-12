// Shared wording for phone/sms feedback. An upstream risk-control or throttling
// verdict belongs to the account or exit IP, not to the 接码 platform, so the UI
// must never present a retried refusal as a provider failure.
const UPSTREAM_PHONE_REFUSAL = /风控|验证请求过多|过于频繁|频率限制|suspicious behavior|phone_suspicious_behavior|too many|rate.?limit|HTTP 429/i;

export function isUpstreamPhoneRefusal(text) {
  return UPSTREAM_PHONE_REFUSAL.test(String(text || ""));
}

export function phoneFeedbackLabel(text) {
  return isUpstreamPhoneRefusal(text) ? "上游风控反馈" : "手机验证反馈";
}

export function smsCompactLabel(job) {
  if (isUpstreamPhoneRefusal(job?.smsError) || isUpstreamPhoneRefusal(job?.phoneError)) return "上游风控";
  if (job?.phoneError && !job?.smsError && job?.smsStatus !== "error") return "号码异常";
  return "接码异常";
}

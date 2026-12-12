// Phone-verification refusal policy for the 接码 flow.
//
// An upstream send or OTP-verify refusal ends the authorization only when the
// account or its session is gone: no other purchased number can repair that.
// Risk control and throttling belong to the account and its exit IP, so they are
// retried with the remaining number budget instead of stopping after the first
// paid number. Only a number-scoped refusal blames the supplier's pool.

const TERMINAL_PHONE_REJECTION = /account_(?:deactivated|suspended|banned|disabled)|account\s+(?:is|was|has been)\s+(?:deactivated|suspended|banned|disabled)|invalid_auth|session[^.]*\bexpired\b|账号已(?:停用|封禁)|登录态已失效|会话已失效/i;
// Refusals that describe the number the supplier just sold us.
const NUMBER_SCOPED_PHONE_REJECTION = /voip_phone_disallowed|phone_recently_used|phone number was recently used|phone_number_in_use|phone number already in use|already linked to (?:a |an )?(?:suspended|deactivated) account|phone.*already.*used|invalid phone|unsupported.*phone|phone.*unsupported/i;
// Refusals that belong to the account/session/exit IP, not to the number.
export const ACCOUNT_SCOPED_PHONE_REFUSAL = /suspicious behavior|phone_suspicious_behavior|too many|rate.?limit|HTTP 429|风控|验证请求过多/i;
// Of those, the ones that never describe the number even when the reply is a 429.
const ACCOUNT_ONLY_PHONE_REFUSAL = /suspicious behavior|phone_suspicious_behavior|too many phone verification|验证请求过多/i;

export function isTerminalPhoneRejection(message) {
  return TERMINAL_PHONE_REJECTION.test(String(message || ""));
}

export function shouldReplaceRejectedPhone(message) {
  return !isTerminalPhoneRejection(message);
}

// A plain wrong or expired code must keep the manual retry opportunity; only a
// refusal that names the number, the account or the exit IP moves to a new one.
export function shouldReplaceRejectedOtp(message) {
  const text = String(message || "");
  if (isTerminalPhoneRejection(text)) return false;
  return NUMBER_SCOPED_PHONE_REJECTION.test(text) || ACCOUNT_SCOPED_PHONE_REFUSAL.test(text);
}

export function blamesSmsPool(message) {
  const text = String(message || "");
  return !isTerminalPhoneRejection(text)
    && NUMBER_SCOPED_PHONE_REJECTION.test(text)
    && !ACCOUNT_ONLY_PHONE_REFUSAL.test(text);
}

export function friendlyPhoneError(message) {
  const text = String(message || "");
  if (/voip_phone_disallowed/i.test(text)) return "上游不接受虚拟/VoIP 号码，本轮更换非虚拟号码继续";
  if (/suspicious behavior|phone_suspicious_behavior/i.test(text)) return "上游把本次号码验证判为风控（账号/出口 IP 级），本轮继续换号；反复出现时先更换出口 IP 或稍后再试";
  if (/too many phone verification/i.test(text)) return "上游提示该账号/出口 IP 验证请求过多，本轮继续换号并放慢节奏";
  if (/too many|rate.?limit|HTTP 429/i.test(text)) return "短信发送过于频繁，本轮继续换号并稍后重试";
  if (/already|used|unsupported|invalid phone/i.test(text)) return "该手机号不可用或已被使用，正在更换手机号";
  return "短信验证码发送失败，正在更换手机号后重试";
}

export function friendlyPhoneOtpError(message) {
  const text = String(message || "");
  if (/suspicious behavior|phone_suspicious_behavior/i.test(text)) return "上游把验证码校验判为风控（账号/出口 IP 级），本轮继续换号；反复出现时先更换出口 IP 或稍后再试";
  if (/phone number is already linked to (?:a |an )?(?:suspended|deactivated) account/i.test(text)) return "该手机号已关联停用账号，正在更换手机号";
  if (/phone_recently_used|phone number was recently used/i.test(text)) return "该手机号近期已被使用，正在更换手机号";
  if (/phone_number_in_use|phone number already in use/i.test(text)) return "该手机号已绑定其他账号，正在更换手机号";
  if (/expired/i.test(text)) return "手机验证码已过期，请重新发送；也可以更换手机号";
  if (/too many|rate.?limit|HTTP 429/i.test(text)) return "验证次数过多，本轮继续换号后重试";
  return "手机验证码不正确，请重新输入；也可以重新发送或更换手机号";
}

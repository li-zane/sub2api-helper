import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Upstream refusals are classified by scope: only a dead account/session may end
// the authorization, and only a number-scoped refusal may blame the supplier pool.
const moduleUrl = pathToFileURL(path.resolve(process.argv[2] || "src/sms-phone-policy.mjs")).href;
const {
  blamesSmsPool, friendlyPhoneError, friendlyPhoneOtpError, isTerminalPhoneRejection,
  shouldReplaceRejectedOtp, shouldReplaceRejectedPhone,
} = await import(moduleUrl);

const cases = [
  { name: "number_linked_to_suspended_account", input: 'POST https://auth.openai.com/api/accounts/phone-otp/validate failed with HTTP 403: {"error":{"message":"This phone number is already linked to a suspended account. If this is an error, please contact us through our help center at help.openai.com.","type":"invalid_request_error"}}', replace: true, blame: true, terminal: false, replaceOtp: true },
  { name: "number_in_use", input: 'HTTP 400: {"message":"Phone number already in use. Please use a different phone number.","code":"phone_number_in_use"}', replace: true, blame: true, terminal: false, replaceOtp: true },
  { name: "voip_disallowed", input: 'HTTP 400: {"code":"voip_phone_disallowed"}', replace: true, blame: true, terminal: false, replaceOtp: true },
  { name: "recently_used_number", input: 'HTTP 429: This phone number was recently used. Please try again later.', replace: true, blame: true, terminal: false, replaceOtp: true },
  { name: "suspicious_number_risk", input: "HTTP 400: We've detected suspicious behavior from phone numbers similar to yours.", replace: true, blame: false, terminal: false, replaceOtp: true },
  { name: "structured_suspicious_number_risk", input: 'HTTP 400: {"message":"rejected","code":"phone_suspicious_behavior"}', replace: true, blame: false, terminal: false, replaceOtp: true },
  { name: "phone_verification_throttle", input: "HTTP 400: You've made too many phone verification requests. Please try again later.", replace: true, blame: false, terminal: false, replaceOtp: true },
  { name: "global_throttle", input: "HTTP 429: Too many requests", replace: true, blame: false, terminal: false, replaceOtp: true },
  { name: "account_suspended", input: "HTTP 403: account_suspended", replace: false, blame: false, terminal: true },
  { name: "session_expired", input: "HTTP 401: your session has expired, please sign in again", replace: false, blame: false, terminal: true },
  { name: "wrong_otp", input: "HTTP 400: Invalid verification code", replace: true, blame: false, terminal: false, replaceOtp: false },
  { name: "expired_otp", input: "HTTP 400: verification code expired", replace: true, blame: false, terminal: false, replaceOtp: false },
  { name: "otp_number_rejection", input: 'HTTP 429: phone_recently_used', replace: true, blame: true, terminal: false, replaceOtp: true },
  { name: "otp_risk_rejection", input: 'HTTP 400: phone_suspicious_behavior', replace: true, blame: false, terminal: false, replaceOtp: true },
];

let failures = 0;
const check = (label, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label} expected=${expected} actual=${actual}`);
};

for (const item of cases) {
  check(`${item.name}.replace`, shouldReplaceRejectedPhone(item.input), item.replace);
  check(`${item.name}.blame`, blamesSmsPool(item.input), item.blame);
  check(`${item.name}.terminal`, isTerminalPhoneRejection(item.input), item.terminal);
  check(`${item.name}.replaceOtp`, shouldReplaceRejectedOtp(item.input), item.replaceOtp ?? false);
}

// The operator-facing wording must not promise a stop that no longer happens,
// and an account-level refusal must be named as such.
const riskMessage = friendlyPhoneError("HTTP 400: We've detected suspicious behavior from phone numbers similar to yours.");
assert.match(riskMessage, /风控/);
assert.doesNotMatch(riskMessage, /已停止/, "risk wording must not claim the acquisition stopped");
console.log(`PASS risk_message_keeps_switching message=${riskMessage}`);
const throttleMessage = friendlyPhoneError("HTTP 400: You've made too many phone verification requests.");
assert.match(throttleMessage, /验证请求过多/);
assert.doesNotMatch(throttleMessage, /已停止/);
console.log(`PASS throttle_message_keeps_switching message=${throttleMessage}`);
const otpRisk = friendlyPhoneOtpError("HTTP 400: phone_suspicious_behavior");
assert.doesNotMatch(otpRisk, /已停止/);
console.log(`PASS otp_risk_message_keeps_switching message=${otpRisk}`);
console.log(`PHONE_REJECTION_CHECK cases=${cases.length * 4} failed=${failures}`);
process.exitCode = failures ? 1 : 0;

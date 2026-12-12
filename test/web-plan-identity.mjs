import assert from "node:assert/strict";
import { identifyWebPlan } from "../src/protocol-login.mjs";

let token = `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "team" } })).toString("base64url")}.signature`;
let payload = { accounts: { personal: { account: { account_id: "personal", plan_type: "free" } }, team: { account: { account_id: "team", plan_type: "self_serve_business_prolite" } } } };
const client = { async getJson(method, url, options) {
  if (url.endsWith("/api/auth/session")) return { data: { accessToken: token } };
  assert.equal(options.headers.authorization, `Bearer ${token}`);
  return { data: payload };
} };
assert.deepEqual(await identifyWebPlan(client, { chatgptBase: "http://fixture" }), { planType: "self_serve_business_prolite", workspaceId: "team" });
assert.deepEqual(await identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "personal" } }), { planType: "free", workspaceId: "personal" });
token = `e30.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "team", plan_type: "self_serve_business_usage_based" } })).toString("base64url")}.signature`;
assert.equal((await identifyWebPlan(client, { chatgptBase: "http://fixture" })).planType, "self_serve_business_usage_based", "same workspace uses the precise token PlanType, as the OAuth export does");
assert.equal((await identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "personal" } })).planType, "free", "another workspace never inherits the token's plan");
payload.accounts.team.account.is_deactivated = true;
await assert.rejects(identifyWebPlan(client, { chatgptBase: "http://fixture" }), /WEB_PLAN_UNAVAILABLE/);
payload.accounts.personal.account.structure = "personal";
assert.deepEqual(await identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "team" }, allowPersonalFallback: true }),
  { planType: "free", workspaceId: "personal", fallback: { from: "team", to: "personal", reason: "degraded" } },
  "monitor repair may use the single verified available personal space, never a stale business JWT");
await assert.rejects(identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "team" } }), /WEB_PLAN_UNAVAILABLE/, "manual flows do not silently change workspace");
payload = { accounts: [{ id: "only", plan_type: "plus" }] };
assert.equal((await identifyWebPlan(client, { chatgptBase: "http://fixture" })).planType, "plus");
await assert.rejects(identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "missing" } }), /WEB_PLAN_UNAVAILABLE/);
payload = { accounts: [{ id: "only", plan_type: "plus", structure: "personal" }] };
assert.deepEqual(await identifyWebPlan(client, { chatgptBase: "http://fixture", web: { workspaceId: "removed-team" }, allowPersonalFallback: true }),
  { planType: "plus", workspaceId: "only", fallback: { from: "removed-team", to: "only", reason: "missing" } },
  "a pinned workspace that disappeared from the list falls back to the single personal space");
payload = { accounts: [{ id: "first", plan_type: "plus" }, { id: "other", plan_type: "free" }] };
await assert.rejects(identifyWebPlan(client, { chatgptBase: "http://fixture" }), /WEB_PLAN_UNAVAILABLE/);
payload = { accounts: [{ id: "only" }] };
await assert.rejects(identifyWebPlan(client, { chatgptBase: "http://fixture" }), /WEB_PLAN_UNAVAILABLE/);
console.log("PASS: web PlanType identity uses selected workspace, JWT account, object/array responses and rejects ambiguous, inactive or missing plans");

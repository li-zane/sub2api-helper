import assert from "node:assert/strict";
import { assertWorkspaceOAuthIdentity } from "../src/workspace-oauth-identity.mjs";

const jwt = (workspaceId, planType) => `header.${Buffer.from(JSON.stringify({
  "https://api.openai.com/auth": { chatgpt_account_id: workspaceId, chatgpt_plan_type: planType },
})).toString("base64url")}.signature`;
const team = { credentials: { id_token: jwt("team-id", "team"), access_token: jwt("team-id", "team"), plan_type: "team" } };

assert.deepEqual(assertWorkspaceOAuthIdentity(team, { workspaceId: "team-id", planType: "team", selectedWorkspaceId: "team-id" }),
  { workspaceId: "team-id", planType: "team" });
assert.deepEqual(assertWorkspaceOAuthIdentity({ credentials: { id_token: jwt("org-id", "self_serve_business_usage_based"),
  access_token: jwt("org-id", "business") } }, { workspaceId: "org-id", planType: "team" }),
  { workspaceId: "org-id", planType: "team" });
assert.throws(() => assertWorkspaceOAuthIdentity({ credentials: { ...team.credentials,
  id_token: jwt("personal-id", "free"), access_token: jwt("personal-id", "free") } }, { workspaceId: "team-id", planType: "team" }),
/signed OAuth account ID does not match/);
assert.throws(() => assertWorkspaceOAuthIdentity({ credentials: { ...team.credentials,
  id_token: jwt("team-id", "free"), access_token: jwt("team-id", "free") } }, { workspaceId: "team-id", planType: "team" }),
/signed OAuth plan does not match/);
assert.throws(() => assertWorkspaceOAuthIdentity({ credentials: { plan_type: "team", chatgpt_account_id: "team-id" } },
  { workspaceId: "team-id", planType: "team" }), /do not identify/);
assert.throws(() => assertWorkspaceOAuthIdentity(team, { workspaceId: "team-id", planType: "team", selectedWorkspaceId: "personal-id" }),
/selected a different workspace/);

console.log("WORKSPACE_OAUTH_IDENTITY_PASS signed workspace and plan required; stale personal JWT and unsigned metadata rejected; business aliases normalized");

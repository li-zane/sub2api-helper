const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

function jwtAuth(token) {
  try {
    const payload = String(token || "").split(".")[1];
    if (!payload) return {};
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return { claims, auth: record(claims["https://api.openai.com/auth"]) };
  } catch { return {}; }
}

function planFamily(value) {
  const plan = String(value || "").trim().toLowerCase();
  if (/^(?:team|business|enterprise|self_serve_business)(?:$|[_-])/.test(plan)) return "team";
  return plan;
}

function mismatch(message) {
  return new Error(`WORKSPACE_OAUTH_MISMATCH: ${message}`);
}

// A workspace switch is complete only when the newly issued signed OAuth tokens
// describe the selected workspace. Editable plan/workspace metadata cannot prove it.
export function assertWorkspaceOAuthIdentity(account, { workspaceId, planType, selectedWorkspaceId = null } = {}) {
  const expectedId = String(workspaceId || "").trim();
  const selectedId = String(selectedWorkspaceId || "").trim();
  const expectedPlan = planFamily(planType);
  if (!expectedId || !expectedPlan) throw mismatch("missing selected workspace identity");
  if (selectedId && selectedId !== expectedId) throw mismatch("OAuth authorization selected a different workspace");

  const credentials = record(account?.credentials);
  const idToken = jwtAuth(credentials.id_token);
  const accessToken = jwtAuth(credentials.access_token);
  const signedIds = [idToken.auth?.chatgpt_account_id, accessToken.auth?.chatgpt_account_id]
    .filter(value => typeof value === "string" && value.trim());
  if (!signedIds.length) throw mismatch("OAuth tokens do not identify the selected workspace");
  if (signedIds.some(value => value.trim() !== expectedId)) throw mismatch("signed OAuth account ID does not match the selected workspace");

  const signedPlans = [
    idToken.auth?.chatgpt_plan_type || idToken.auth?.plan_type || idToken.claims?.chatgpt_plan_type || idToken.claims?.plan_type,
    accessToken.auth?.chatgpt_plan_type || accessToken.auth?.plan_type || accessToken.claims?.chatgpt_plan_type || accessToken.claims?.plan_type,
  ].filter(value => typeof value === "string" && value.trim());
  if (!signedPlans.length) throw mismatch("OAuth tokens do not identify the selected workspace plan");
  if (signedPlans.some(value => planFamily(value) !== expectedPlan)) throw mismatch("signed OAuth plan does not match the selected workspace");

  return { workspaceId: expectedId, planType: expectedPlan };
}

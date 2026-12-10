import fs from "node:fs/promises";
import path from "node:path";

const arg = flag => process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null;
const email = arg("--email") || JSON.parse(await fs.readFile(arg("--refresh-sub2api"), "utf8")).accounts[0].credentials.email;
const output = arg("--sub2api-out");
const expectedWorkspaceId = process.env.TOSUB2_EXPECTED_WORKSPACE_ID || "";
const expectedPlanType = process.env.TOSUB2_EXPECTED_WORKSPACE_PLAN_TYPE || "";
const trace = process.env.WORKSPACE_SWITCH_TRACE;
await fs.appendFile(trace, JSON.stringify({ mode: process.argv.includes("--refresh-sub2api") ? "refresh" : "full",
  expectedWorkspaceId, expectedPlanType }) + "\n");
if (process.env.WORKSPACE_SWITCH_GATE) {
  while (!(await fs.stat(process.env.WORKSPACE_SWITCH_GATE).catch(() => null))) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const scenario = await fs.readFile(process.env.WORKSPACE_SWITCH_SCENARIO, "utf8");
const workspaceId = scenario === "mismatch" ? process.env.WORKSPACE_SWITCH_STALE_ID : expectedWorkspaceId;
const metadataId = process.argv.includes("--refresh-sub2api") ? "auth-session-id-not-workspace" : workspaceId;
const planType = scenario === "mismatch" ? "free" : expectedPlanType;
const token = `header.${Buffer.from(JSON.stringify({
  exp: Math.floor(Date.now() / 1000) + 3600,
  "https://api.openai.com/auth": { chatgpt_account_id: workspaceId, chatgpt_plan_type: planType },
})).toString("base64url")}.signature`;
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, JSON.stringify({ type: "sub2api-data", version: 1, accounts: [{
  name: `oauth---${email}`, account_id: metadataId, plan_type: planType, platform: "openai", type: "oauth",
  credentials: { email, access_token: token, id_token: token, refresh_token: "new-workspace-refresh", chatgpt_account_id: metadataId, plan_type: planType },
  extra: { email, account_id: metadataId, chatgpt_account_id: metadataId, workspace_id: metadataId, plan_type: planType },
}] }));
console.log(`[ok] Saved sub2api import: ${output}`);

import assert from "node:assert/strict";
import { selectChatgptLoginWorkspaceIfNeeded } from "../src/protocol-login.mjs";
let reads = 0, selections = [], html = "<h1>Preparing workspaces</h1>", rejected = false;
const client = {
  follow: async url => { reads++; return { finalUrl: url, last: { text: html, res: { headers: new Headers() } } }; },
  getJson: async (method, url, options) => { selections.push(options.json.workspace_id); if (rejected) throw Error("HTTP 403 workspace_access_denied"); return { data: { continue_url: "https://chatgpt.com/" } }; },
};
const options = { authBase: "https://auth.openai.com", requestedWorkspaceId: "invited-team", payload: { continue_url: "https://auth.openai.com/workspace" } };
const result = await selectChatgptLoginWorkspaceIfNeeded(client, options);
assert.equal(reads, 3); assert.deepEqual(selections, ["invited-team"]); assert.equal(result.workspaceId, "invited-team");
reads = 0; selections = []; rejected = true;
await assert.rejects(selectChatgptLoginWorkspaceIfNeeded(client, options), /workspace_access_denied/);
assert.deepEqual(selections, ["invited-team"], "never silently falls back to a different workspace");
html = '<script type="application/json">{"workspaces":[{"id":"other-team"}]}</script>'; selections = [];
await assert.rejects(selectChatgptLoginWorkspaceIfNeeded(client, options), /WORKSPACE_TARGET_UNAVAILABLE/); assert.equal(selections.length, 0);
// The invited team space can disappear; authorizing the account's own personal
// space beats failing every login on a target that no longer exists.
html = '<script type="application/json">{"workspaces":[{"id":"personal","structure":"personal"}]}</script>'; selections = []; rejected = false;
const fallback = await selectChatgptLoginWorkspaceIfNeeded(client, options);
assert.equal(fallback.workspaceId, "personal"); assert.deepEqual(selections, ["personal"]);
html = '<script type="application/json">{"workspaces":[{"id":"p1","structure":"personal"},{"id":"p2","structure":"personal"}]}</script>'; selections = [];
await assert.rejects(selectChatgptLoginWorkspaceIfNeeded(client, options), /WORKSPACE_TARGET_UNAVAILABLE/, "ambiguous personal spaces must not be guessed");
assert.deepEqual(selections, [], "an ambiguous fallback selects nothing");
html = '<title>Just a moment</title>'; reads = 0;
await assert.rejects(selectChatgptLoginWorkspaceIfNeeded(client, options), /WEB_AUTH_CHALLENGE_REQUIRED/); assert.equal(reads, 1);
console.log("INVITED_WORKSPACE_PASS bounded same-session reads; exact invited target; upstream membership rejection; no unrelated fallback; disappeared team falls back to the single personal space; ambiguous fallback refused; verification interstitial preserved");

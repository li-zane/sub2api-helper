import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { WorkspaceInvitations } from "../src/workspace-invitations.mjs";
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-invite-"));
let release, entered;
const gate = new Promise(r => release = r), started = new Promise(r => entered = r);
const service = new WorkspaceInvitations({ directory: dir, execute: async (task, save) => { entered(); await gate; task.results.push({ email: task.entries[0].email, invited: true }); await save(); } });
try {
  await service.load(); service.start();
  const accepted = await service.submit({ jobId: "parent", workspaceId: "team", mode: "quick", entries: [{ email: "child@example.test", password: "private-fixture", totpSecret: "private-totp" }] });
  assert.equal(accepted.status, "pending"); assert(!JSON.stringify(accepted).includes("private"));
  await started;
  await assert.rejects(service.submit({ jobId: "parent", entries: [] }), /已有后台邀请任务/);
  assert.equal(service.latest("parent").status, "running");
  release(); await service.stop();
  // A stop during a batch keeps the durable continuation; a new service resumes it.
  const restored = new WorkspaceInvitations({ directory: dir, execute: async (task) => { assert.equal(task.results.length, 1); } });
  await restored.load(); restored.start();
  for (let i = 0; i < 200 && restored.latest("parent").status !== "completed"; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(restored.latest("parent").status, "completed");
  await restored.stop();
  const disk = await fs.readFile(path.join(dir, accepted.id + ".json"), "utf8"); assert(!disk.includes("private-fixture")); assert(!disk.includes("private-totp"));
  console.log("WORKSPACE_INVITATIONS_PASS durable acceptance before upstream completion; same-parent dedupe; progress; restart continuation; terminal credential cleanup");
} finally { release(); await service.stop(); await fs.rm(dir, { recursive: true, force: true }); }

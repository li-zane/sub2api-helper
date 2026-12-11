import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChildAccountPool } from "../src/child-account-pool.mjs";
import { WorkspaceInvitations } from "../src/workspace-invitations.mjs";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "child-account-pool-"));
const file = path.join(directory, "pool.json");
const credential = email => ({ email, password: "Fixture-Password!", totpSecret: "JBSWY3DPEHPK3PXP" });
try {
  const pool = new ChildAccountPool(file);
  await pool.load();
  await assert.rejects(pool.add([{ email: "incomplete@example.test" }]), /完整/);
  const added = await pool.add([credential("a@example.test"), credential("A@example.test"), credential("b@example.test"), credential("c@example.test"), credential("excluded@example.test")], ["excluded@example.test"]);
  assert.deepEqual(added, { added: 3, skipped: 2 });
  assert(!JSON.stringify(pool.summary()).includes("Fixture-Password!"));
  assert(!JSON.stringify(pool.summary()).includes("JBSWY3DPEHPK3PXP"));
  const task = { id: "first", jobId: "parent", workspaceId: "team", ownerEmail: "parent@example.test", status: "running", results: [] };
  const second = { ...task, id: "second" };
  const claims = await Promise.all([pool.reserve(task, 2), pool.reserve(second, 2)]);
  assert.equal(claims[0].length, 2); assert.equal(claims[1].length, 1);
  assert.equal(new Set(claims.flat().map(e => e.email)).size, 3);
  await assert.rejects(pool.edit(pool.summary().entries[0].id, "delete"), /不能修改/);
  await assert.rejects(pool.reserve({ ...task, id: "empty" }, 1), /暂无可用/);
  const restored = new ChildAccountPool(file);
  await restored.load(new Map([[task.id, task], [second.id, second]]));
  assert.deepEqual(await restored.reserve(task, 2), claims[0]);
  task.status = "partial";
  task.results = [{ email: claims[0][0].email, invited: true, imported: true, jobId: "child" }, { email: claims[0][1].email, invited: false, error: "fixture invitation failed" }];
  await restored.settle(task);
  assert.deepEqual(restored.summary().counts, { available: 0, reserved: 1, used: 1, failed: 1 });
  const used = JSON.parse(await fs.readFile(file, "utf8")).entries.find(e => e.status === "used");
  assert.equal(used.password, undefined); assert.equal(used.totpSecret, undefined);
  const failed = restored.summary().entries.find(e => e.status === "failed");
  await restored.edit(failed.id, "retry");
  assert.equal(restored.summary().counts.available, 1);
  await restored.edit(failed.id, "delete");
  second.status = "failed"; second.error = "fixture crash";
  const terminal = new ChildAccountPool(file);
  await terminal.load(new Map([[task.id, task], [second.id, second]]));
  assert.equal(terminal.summary().counts.reserved, 0);
  assert.equal(terminal.summary().counts.failed, 1);
  // A failed disk commit leaves the in-memory inventory unchanged.
  const invalid = new ChildAccountPool(path.join(file, "invalid"));
  await assert.rejects(invalid.add([credential("disk@example.test")]));
  assert.equal(invalid.summary().total, 0);
  let releaseSettlement, enteredSettlement;
  const settlement = new Promise(resolve => { releaseSettlement = resolve; });
  const entered = new Promise(resolve => { enteredSettlement = resolve; });
  const invitations = new WorkspaceInvitations({ directory: path.join(directory, "invitations"), execute: async () => {},
    onChange: async task => { if (task.status === "completed") { enteredSettlement(); await settlement; } },
  });
  await invitations.load(); invitations.start();
  await invitations.submit({ jobId: "publication", workspaceId: "team", mode: "pool", entries: [] });
  await entered;
  assert.equal(invitations.latest("publication").status, "running", "terminal status waits for inventory settlement");
  releaseSettlement(); await invitations.stop();
  assert.equal(invitations.latest("publication").status, "completed");
  console.log("CHILD_ACCOUNT_POOL_PASS validation; dedupe; atomic concurrent reservation; redacted responses; restart continuation; settlement; retry; deletion; disk failure recovery");
} finally { await fs.rm(directory, { recursive: true, force: true }); }

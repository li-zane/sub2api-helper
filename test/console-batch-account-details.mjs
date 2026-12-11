import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.env.BATCH_DETAILS_ROOT || path.join(import.meta.dirname, ".."));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-batch-details-"));
const baseline = process.argv.includes("--baseline");
const official = http.createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end("{}"); });
await new Promise(resolve => official.listen(0, "127.0.0.1", resolve));
Object.assign(process.env, {
  NODE_ENV: "test", TOSUB2_TEST_LEGACY_IMPORT: "1", ONBOARDING_OUTPUT_ROOT: temp,
  ONBOARDING_PROTOCOL_SCRIPT: path.join(root, "test/mock-protocol-login.mjs"),
  LOCALAPPDATA: temp, TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"),
  TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_CREDENTIAL_KEY: "ab".repeat(32),
  SUB2API_MONITOR_ENABLED: "0", TOSUB2_SESSION_NATIVE_HTTP: "1", CHATGPT_BASE: `http://127.0.0.1:${official.address().port}`,
});
const { createConsoleApp } = await import(pathToFileURL(path.join(root, "src/console-app.mjs")));
let app, base, headers;
async function start() {
  app = createConsoleApp({ production: true, port: 0, outputRoot: temp });
  base = (await app.start()).urls[0];
  const bootstrap = await (await fetch(base + "/api/bootstrap")).json();
  headers = { "x-console-token": bootstrap.token, "content-type": "application/json" };
}
async function api(route, body) {
  const response = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() };
}
const emails = ["first@example.test", "second@example.test", "third@example.test"];
const line = email => `${email}----Fixture-Password!----JBSWY3DPEHPK3PXP(原备注)`;
const payload = { text: [...emails, emails[0].toUpperCase()].map(line).join("\n"),
  price: { mode: "total", amount: "10.01" }, tags: { merchant: "统一商家", trip: "晚班车", validity: "轮转", stopAt: "2027-01-23T10:45" } };
try {
  await start();
  const imported = await api("/api/jobs/batch", payload);
  assert.equal(imported.status, 201, JSON.stringify(imported));
  assert.equal(imported.data.jobs.length, 3);
  if (baseline) {
    assert.deepEqual(imported.data.jobs.map(job => job.accountCostCny), [0, 0, 0]);
    assert(imported.data.jobs.every(job => job.accountTags.merchant === ""));
    console.log("BATCH_DETAILS_BASELINE costs=[0,0,0] merchant=empty uniqueAccounts=3");
  } else {
    assert.deepEqual(imported.data.jobs.map(job => job.accountCostCny), [3.34, 3.34, 3.33]);
    for (const job of imported.data.jobs) {
      assert.deepEqual(job.accountTags, payload.tags);
      assert(job.remark.startsWith("原备注 "));
    }
    const updated = await api("/api/jobs/batch", { text: emails.join("\n"), price: { mode: "average", amount: "8.25" }, tags: { validity: "长效" } });
    assert.equal(updated.status, 201);
    assert(updated.data.jobs.every(job => job.accountCostCny === 8.25 && job.accountTags.stopAt === "" && job.accountTags.merchant === "统一商家"));
    const unchanged = await api("/api/jobs/batch", { text: emails.join("\n") });
    assert(unchanged.data.jobs.every(job => job.accountCostCny === 8.25 && job.accountTags.validity === "长效"));
    for (const invalid of [
      { price: { mode: "total", amount: "-1" } }, { price: { mode: "total", amount: "1.001" } },
      { tags: { merchant: "[invalid]" } }, { tags: { validity: "轮转", stopAt: "2027-02-30T10:45" } },
    ]) assert.equal((await api("/api/jobs/batch", { text: "not-created@example.test", ...invalid })).status, 400);
    assert(!(await api("/api/jobs")).data.jobs.some(job => job.email === "not-created@example.test"));
    await app.stop(); await start();
    const restored = (await api("/api/jobs")).data.jobs;
    assert.equal(restored.length, 3);
    assert(restored.every(job => job.accountCostCny === 8.25 && job.accountTags.validity === "长效" && job.accountTags.trip === "晚班车"));
    const zero = await api("/api/jobs/batch", { text: emails.join("\n"), price: { mode: "total", amount: "0" } });
    assert(zero.data.jobs.every(job => job.accountCostCny === 0));
    console.log("BATCH_DETAILS_HTTP_PASS total=[3.34,3.34,3.33] average=8.25 uniqueAccounts=3 tags=preserved restart=preserved invalid=400 zero=0");
  }
} finally {
  await app?.stop();
  official.closeAllConnections?.(); await new Promise(resolve => official.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}

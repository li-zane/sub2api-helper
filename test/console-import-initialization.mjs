import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "helper-import-init-"));
const trace = path.join(temp, "trace.jsonl"), release = path.join(temp, "release");
const upstream = http.createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end("{}"); });
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
Object.assign(process.env, { NODE_ENV: "test", ONBOARDING_OUTPUT_ROOT: temp,
  ONBOARDING_PROTOCOL_SCRIPT: path.join(root, "test/mock-import-initialization-protocol.mjs"),
  IMPORT_INIT_TRACE: trace, IMPORT_INIT_RELEASE: release, LOCALAPPDATA: temp,
  TOSUB2_MAC_CREDENTIAL_ROOT: path.join(temp, "credentials"), TOSUB2_LINUX_CREDENTIAL_ROOT: path.join(temp, "credentials"),
  TOSUB2_CREDENTIAL_KEY: "ab".repeat(32), SUB2API_MONITOR_ENABLED: "0", TOSUB2_SESSION_NATIVE_HTTP: "1",
  CHATGPT_BASE: `http://127.0.0.1:${upstream.address().port}` });
const modulePath = process.env.IMPORT_INIT_APP || path.join(root, "src/console-app.mjs");
const { createConsoleApp } = await import(pathToFileURL(path.resolve(modulePath)));
const app = createConsoleApp({ production: true, port: 0, outputRoot: temp });
const originalMkdir = fs.mkdir;
let unblock, blocked, armed = false, creating;
const gate = new Promise(resolve => { unblock = resolve; });
const reached = new Promise(resolve => { blocked = resolve; });
const calls = async () => (await fs.readFile(trace, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(JSON.parse);
const wait = async predicate => {
  for (const end = Date.now() + 15000; Date.now() < end;) {
    const value = await predicate(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Error("initialization fixture timed out");
};
try {
  const { urls } = await app.start(), base = urls[0];
  const bootstrap = await (await fetch(base + "/api/bootstrap")).json();
  const headers = { "x-console-token": bootstrap.token, "content-type": "application/json" };
  const api = async (route, body) => {
    const response = await fetch(base + route, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const list = async () => (await api("/api/jobs")).data.jobs;
  const first = await api("/api/jobs", { email: "trigger@example.test", password: "Fixture-Password!" });
  assert.equal(first.status, 201);
  await wait(async () => (await calls()).some(call => call.email === "trigger@example.test"));
  fs.mkdir = async (directory, ...args) => {
    if (armed && path.basename(String(directory)) === "credential-history") {
      armed = false; blocked(); await gate;
    }
    return originalMkdir(directory, ...args);
  };
  armed = true;
  creating = api("/api/jobs", { email: "delayed@example.test", password: "Fixture-Password!" });
  await Promise.race([reached, new Promise((_, reject) => setTimeout(() => reject(Error("credential gate not reached")), 10000).unref())]);
  await fs.writeFile(release, "release trigger Web login\n");
  await wait(async () => (await list()).find(job => job.id === first.data.job.id)?.autoTaskStatus === "completed");
  // The first child's close handler has now drained the shared login queue.
  await new Promise(resolve => setTimeout(resolve, 200));
  const premature = (await calls()).filter(call => call.email === "delayed@example.test").map(call => call.mode);
  unblock();
  const second = await creating; assert.equal(second.status, 201);
  await wait(async () => (await list()).find(job => job.id === second.data.job.id)?.autoTaskStatus === "completed");
  const final = (await list()).find(job => job.id === second.data.job.id);
  const modes = (await calls()).filter(call => call.email === "delayed@example.test").map(call => call.mode);
  if (premature.length) {
    console.log(`IMPORT_INIT_RACE_FAIL premature_modes=${JSON.stringify(premature)} final_modes=${JSON.stringify(modes)}`);
    process.exitCode = 1;
  } else {
    assert.deepEqual(modes, ["web"]);
    assert.equal(final.webLoginPending, false); assert.equal(final.canLoginWeb, true); assert.equal(final.canForceRelogin, true);
    assert.equal(final.canDownload, false);
    console.log('IMPORT_INIT_RACE_PASS premature_modes=[] final_modes=["web"] webLoginPending=false canLoginWeb=true canForceRelogin=true canDownload=false');
  }
} finally {
  armed = false; unblock(); fs.mkdir = originalMkdir;
  await creating?.catch(() => {}); await app.stop();
  upstream.closeAllConnections?.(); await new Promise(resolve => upstream.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}

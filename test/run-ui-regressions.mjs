import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const evidenceDir = process.env.UI_TEST_EVIDENCE_DIR || await fs.mkdtemp(path.join(os.tmpdir(), "tosub2-ui-evidence-"));
await fs.mkdir(evidenceDir, { recursive: true });
const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const npxCli = path.join(path.dirname(npmCli), "npx-cli.js");
await fs.access(npxCli);
const listener = http.createServer();
let port;
do {
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
} while (port <= 10080);
const base = `http://127.0.0.1:${port}`;
const session = `ui-regression-${process.pid}`;
const productionDialogs = process.argv.includes("--deferred-dialogs");
const fixture = spawn(process.execPath, ["test/ui-fixture-server.mjs"], {
  cwd: root, windowsHide: true, env: { ...process.env, UI_TEST_PORT: String(port),
    ...(productionDialogs ? { UI_TEST_NODE_ENV: "production" } : {}) }, stdio: ["pipe", "pipe", "pipe"],
});
let logs = "";
fixture.stdout.on("data", chunk => { logs += chunk; });
fixture.stderr.on("data", chunk => { logs += chunk; });
const exited = new Promise(resolve => fixture.once("exit", resolve));
// Invoke the same documented CLI as the manual workflow, not @playwright/test.
const cli = args => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [npxCli, "--no-install", "--package", "@playwright/cli", "playwright-cli", `-s=${session}`, ...args], {
    cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.once("error", reject);
  child.once("exit", code => code === 0 ? resolve(output.trim()) : reject(new Error(output)));
});
try {
  let ready = false;
  for (const deadline = Date.now() + 60000; Date.now() < deadline;) {
    try { ready = (await fetch(base + "/api/bootstrap")).ok; if (ready) break; } catch {}
    if (fixture.exitCode !== null) throw new Error(logs);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error(`UI fixture did not start\n${logs}`);
  await cli(["open", base]);
  await cli(["snapshot"]);
  const scriptPath = process.env.UI_TEST_SCRIPT || (process.argv.includes("--credential-copy") ? "test/credential-copy.browser.js" : process.argv.includes("--subscriptions") ? "test/subscription-history.browser.js" : process.argv.includes("--popup-audit") ? "test/popup-audit.browser.js" : process.argv.includes("--task-settings-layout") ? "test/task-settings-layout.browser.js" : process.argv.includes("--task-settings-scroll") ? "test/task-settings-scroll.browser.js" : process.argv.includes("--frontend-components") ? "test/frontend-components.browser.js" : process.argv.includes("--frontend-performance") ? "test/frontend-performance.browser.js" : process.argv.includes("--antigravity-review") ? "test/antigravity-review.browser.js" : process.argv.includes("--codex-status") ? "test/codex-status.browser.js" : process.argv.includes("--account-usage") ? "test/account-usage-ui.browser.js" : process.argv.includes("--recent-operation") ? "test/recent-operation.browser.js" : "test/ui-regressions.browser.js");
  // The CLI sandbox has no Node globals; inject the path as a JavaScript literal.
  const requestedScript = process.env.UI_TEST_SCRIPT || new Map([
    ["--overload-strategies", "test/overload-strategies.browser.js"],
    ["--codex-runtime", "test/codex-runtime-settings.browser.js"],
    ["--bound-ip", "test/bound-ip.browser.js"],
    ["--proxy-diagnostics", "test/proxy-diagnostics.browser.js"],
    ["--account-tags", "test/account-tags.browser.js"],
    ["--subscription-notices", "test/subscription-changes.browser.js"],
    ["--task-settings-flow", "test/task-settings-flow.browser.js"],
    ["--settings-drafts", "test/console-settings-drafts.browser.js"],
    ["--deferred-dialogs", "test/deferred-dialogs.browser.js"],
    ["--job-list-selection", "test/job-list-selection.browser.js"],
  ]).get(process.argv[2]) || scriptPath;
  const script = await fs.readFile(path.resolve(root, process.argv.includes("--session-reset") ? "test/batch-session-reset.browser.js" : requestedScript), "utf8");
  const resolvedScript = path.join(evidenceDir, "browser-test.js");
  await fs.writeFile(resolvedScript, script.replaceAll('"__UI_TEST_EVIDENCE_DIR__"', () => JSON.stringify(evidenceDir)).replaceAll('"__UI_TEST_ROOT__"', () => JSON.stringify(root.replaceAll('\\', '/'))));
  const output = await cli(["run-code", "--filename", resolvedScript, "--raw"]);
  const line = output.split(/\r?\n/).find(line => line.startsWith('{"passed":'));
  if (!line) throw new Error(output);
  const result = JSON.parse(line);
  for (const item of result.results) console.log(`${item.passed ? "PASS" : "FAIL"}: ${item.name}${item.error ? ` — ${item.error}` : ""}`);
  if (result.metrics) console.log(`UI_METRICS ${JSON.stringify(result.metrics)}`);
  console.log(`UI_REGRESSIONS ${result.passed}/${result.total}`);
  process.exitCode = result.passed === result.total ? 0 : 1;
} finally {
  await cli(["close"]).catch(() => {});
  if (fixture.exitCode === null) {
    fixture.stdin.end("stop\n");
  }
  await exited;
}

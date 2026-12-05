import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createConsoleSettings } from "../src/console-settings.mjs";
import { normalizeFingerprintSettings } from "../src/model-fingerprint.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "console-settings-service-"));
const file = path.join(root, "task-settings.json");
const events = [];
let fingerprint = normalizeFingerprintSettings({});
let rejectFingerprint = false, rejectRename = false;
let testSettings;
function create(options = {}) {
  return createConsoleSettings({
    file,
    envLimit: 7,
    normalizePlanType: value => String(value).trim(),
    normalizeProxyUrl: value => value ? new URL(value).toString() : null,
    getFingerprint: () => fingerprint,
    saveFingerprint: async next => {
      events.push(["fingerprint", next.intervalMinutes]);
      if (rejectFingerprint) throw new Error("fixture fingerprint write failed");
      fingerprint = next;
    },
    hasSub2ApiConfig: () => false,
    prepareProxyChange: async mode => {
      events.push(["prepare", mode, testSettings.current.accountProxyMode]);
      return mode;
    },
    applyProxyChange: async mode => {
      if (mode !== null) events.push(["apply", mode, testSettings.current.accountProxyMode]);
    },
    *taskRuntimeSteps(previous, next, changes) {
      yield ["publish", current => {
        assert.equal(current, next);
        assert.equal(testSettings.current, next);
        events.push(["publish", previous.accountProxyMode, next.accountProxyMode, changes]);
      }];
    },
    files: { ...fs, async rename(source, target) {
      if (rejectRename) throw new Error("fixture task write failed");
      return fs.rename(source, target);
    } },
    ...options,
  });
}
try {
  testSettings = create();
  await testSettings.load();
  assert.equal(testSettings.current.maxActiveJobs, 7);
  assert.equal(testSettings.publicProxySettings().maxAccountsPerIp, 1);
  for (const maxAccountsPerIp of [0, -1, 1.5, '2', null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(testSettings.save({ maxAccountsPerIp }), { status: 400 });
  }
  assert.equal(Object.hasOwn(testSettings.publicSettings(false), "proxyUrl"), false);
  assert.equal(testSettings.publicSettings().proxyRotation.enabled, false);
  await assert.rejects(testSettings.save({ proxyRotation: { intervalMinutes: 0 } }), { status: 400 });
  await assert.rejects(testSettings.save({ codexAuthMode: "sub2api" }), { status: 409 });
  await assert.rejects(testSettings.save({ monitoring: { overloadConcurrency: 0 } }), { status: 400 });

  await Promise.all([
    testSettings.save({ maxActiveJobs: 8, monitoring: { overloadConcurrency: 12 }, accountProxyMode: "plan" }),
    testSettings.save({ proxyUrl: "http://127.0.0.1:18090", allowDirectFallback: true, monitoring: { usageTotalsConcurrency: 3 }, accountProxyMode: "global" }),
  ]);
  const committed = testSettings.current;
  assert.deepEqual(events.map(event => event.slice(0, 3)), [
    ["prepare", "plan", "global"], ["publish", "global", "plan"], ["apply", "plan", "plan"],
    ["prepare", "global", "plan"], ["publish", "plan", "global"], ["apply", "global", "global"],
  ]);
  assert.equal(committed.maxActiveJobs, 8);
  assert.equal(committed.monitoringSettings.overloadConcurrency, 12);
  assert.equal(committed.monitoringSettings.usageTotalsConcurrency, 3);
  assert.equal(testSettings.publicProxySettings().proxyUrl, "http://127.0.0.1:18090/");
  assert.equal(testSettings.publicProxySettings().allowDirectFallback, true);
  assert.equal(Object.hasOwn(testSettings.publicSettings(false), "proxyUrl"), false);

  const before = await fs.readFile(file);
  rejectRename = true;
  await assert.rejects(testSettings.save({ maxActiveJobs: 9 }), /fixture task write failed/);
  assert.equal(testSettings.current, committed);
  assert.deepEqual(await fs.readFile(file), before);
  rejectRename = false;
  rejectFingerprint = true;
  await assert.rejects(testSettings.save({ maxActiveJobs: 10, modelFingerprint: { intervalMinutes: 9 } }), /fixture fingerprint write failed/);
  assert.equal(testSettings.current, committed);
  assert.deepEqual(await fs.readFile(file), before, "linked save rollback must preserve exact bytes");
  const empty = path.join(root, "no-previous-file.json");
  const fresh = create({ file: empty });
  await assert.rejects(fresh.save({ maxActiveJobs: 10, modelFingerprint: { intervalMinutes: 9 } }), /fixture fingerprint write failed/);
  await assert.rejects(fs.access(empty), { code: "ENOENT" });
  rejectFingerprint = false;
  const pending = testSettings.save({ maxActiveJobs: 11, modelFingerprint: { intervalMinutes: 9 } });
  assert.equal(testSettings.close(), pending);
  await assert.rejects(testSettings.save({ maxActiveJobs: 12 }), { status: 503 });
  await pending;
  assert.equal(testSettings.publicSettings().modelFingerprint.intervalMinutes, 9);
  assert.deepEqual(await fs.readdir(root), ["task-settings.json"]);

  const legacy = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...legacy, version: 2, monitoring: { ...legacy.monitoring, overloadIntervalSeconds: 900 } }));
  const restarted = create();
  await restarted.load();
  assert.equal(restarted.current.maxActiveJobs, 11);
  assert.equal(restarted.current.monitoringSettings.overloadIntervalSeconds, 60);
  assert.equal(restarted.current.monitoringSettings.usageTotalsConcurrency, 3);
  assert.equal(restarted.publicProxySettings().allowDirectFallback, true);
  await restarted.save({ proxyRotation: { enabled: true, intervalMinutes: 45, relogin: false } });
  await restarted.save({ proxyRotation: { rotateMatched: false } });
  assert.deepEqual(restarted.publicSettings().proxyRotation, { enabled: true, intervalMinutes: 45, relogin: false, rotateMatched: false, rotateMismatched: true });
  const reloaded = create(); await reloaded.load();
  assert.deepEqual(reloaded.publicSettings().proxyRotation, restarted.publicSettings().proxyRotation);
  assert.deepEqual(reloaded.publicSettings().proxyReuseCooldown, {enabled:false,days:3,degradedExtraDays:3});
  await reloaded.save({proxyReuseCooldown:{enabled:true,days:7}});
  await reloaded.save({proxyReuseCooldown:{degradedExtraDays:5}});
  await assert.rejects(reloaded.save({proxyReuseCooldown:{days:-1}}), {status:400});
  const reuseReloaded=create(); await reuseReloaded.load();
  assert.deepEqual(reuseReloaded.publicSettings().proxyReuseCooldown,{enabled:true,days:7,degradedExtraDays:5});
  await reuseReloaded.save({ maxAccountsPerIp: 3 });
  const bindingReloaded = create(); await bindingReloaded.load();
  assert.equal(bindingReloaded.publicProxySettings().maxAccountsPerIp, 3);
  const caps = { mismatchedLongTerm: 1, matchedLongTerm: 6, mismatchedRotation: 2, matchedRotation: 8 };
  await bindingReloaded.save({ overloadAutoCooldown: { stateConcurrencies: caps, stateEnabled: { matchedLongTerm: false } } });
  await Promise.all([
    bindingReloaded.save({ overloadAutoCooldown: { stateEnabled: { mismatchedRotation: false } } }),
    bindingReloaded.save({ overloadAutoCooldown: { stateConcurrencies: { matchedLongTerm: 5 } } }),
  ]);
  const switched = create(); await switched.load();
  assert.equal(switched.publicSettings().overloadAutoCooldown.stateEnabled.matchedLongTerm, false);
  assert.equal(switched.publicSettings().overloadAutoCooldown.stateEnabled.mismatchedRotation, false);
  assert.equal(switched.publicSettings().overloadAutoCooldown.stateEnabled.mismatchedLongTerm, true);
  assert.deepEqual(switched.publicSettings().overloadAutoCooldown.stateConcurrencies, { ...caps, matchedLongTerm: 5 });
  await assert.rejects(switched.save({ overloadAutoCooldown: { stateEnabled: { matchedLongTerm: 'false' } } }), { status: 400 });
  console.log("CONSOLE_SETTINGS_SERVICE_PASS serialized patches; proxy ordering; private projection; write and linked-save rollback; retry; shutdown drain; legacy reload");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}

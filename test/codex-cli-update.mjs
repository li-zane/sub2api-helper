import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createCliRuntimeUpdates, validateCliRuntimeManifest } from '../src/codex-cli-update.mjs';
import { readCliImage } from '../src/codex-cli-image.mjs';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-update-'));
const version = '0.174.0', imageId = 'sha256:' + 'a'.repeat(64), archive = Buffer.from('fixture-verified-runtime-image');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = { schema: 1, version, platform: 'linux/amd64', image: `sub2api-helper/codex-cli:${version}`, imageId, size: archive.length, sha256: hash(archive) };
const bytes = Buffer.from(JSON.stringify(manifest)), prefix = `https://github.com/li-zane/sub2api-helper/releases/download/codex-cli-v${version}/`;
const release = { tag_name: `codex-cli-v${version}`, draft: false, prerelease: false, assets: [
  { name: 'codex-cli-runtime.json', browser_download_url: prefix + 'codex-cli-runtime.json', size: bytes.length, digest: 'sha256:' + hash(bytes) },
  { name: 'codex-cli-linux-x64.tar.gz', browser_download_url: prefix + 'codex-cli-linux-x64.tar.gz', size: archive.length, digest: 'sha256:' + hash(archive) },
] };
let badArchive = false, badProbe = false, changedLatest = false, updates = 0, probeGate, loads = 0;
let containerd = false, badConfig = false, configChecks = 0;
const manifestId = 'sha256:' + 'b'.repeat(64);
const fetchImpl = async url => {
  if (url.startsWith('https://api.github.com/')) return Response.json(changedLatest ? [] : [release]);
  if (url === prefix + 'codex-cli-runtime.json') return new Response(bytes);
  if (url === prefix + 'codex-cli-linux-x64.tar.gz') return new Response(badArchive ? Buffer.from('corrupt') : archive);
  throw Error('unexpected URL: ' + url);
};
const commands = [];
const runDocker = async args => {
  commands.push(args);
  if (args[0] === 'info') return 'linux/amd64';
  if (args[0] === 'load') { loads++; assert.deepEqual(await fs.readFile(args[2]), archive); return ''; }
  if (args[0] === 'image') {
    if (containerd && args[2] === imageId) throw Error('No such image');
    return JSON.stringify([{ Id: containerd ? manifestId : imageId, Os: 'linux', Architecture: 'amd64' }]);
  }
  throw Error('unexpected Docker command');
};
const create = root => createCliRuntimeUpdates({ root, fetchImpl, runDocker, verifyImageConfig: async (actual, expected) => {
  configChecks++; assert.equal(actual, manifestId); assert.equal(expected, imageId);
  if (badConfig) throw Error('config digest mismatch');
}, onUpdated: async () => { updates++; }, probe: async options => {
  assert.equal(options.image, containerd ? manifestId : imageId); if (probeGate) await probeGate;
  if (badProbe) throw Error('candidate probe failed'); return `codex_cli_rs/${version} fixture`;
} });
try {
  for (const bad of [{ ...manifest, imageId: 'latest' }, { ...manifest, platform: 'linux/arm64' }, { ...manifest, sha256: 'x' }, { ...manifest, size: 1e10 }, { ...manifest, image: 'other:latest' }]) assert.throws(() => validateCliRuntimeManifest(bad, version));
  const root = path.join(temporary, 'success'), updater = create(root);
  assert.equal((await updater.snapshot()).currentVersion, '0.165.0');
  await assert.rejects(updater.update({ version }), { status: 409 });
  assert.equal((await updater.check()).available, true);
  await assert.rejects(updater.update({ version: '1.2.3' }), { status: 409 });
  let releaseProbe; probeGate = new Promise(resolve => { releaseProbe = resolve; });
  await Promise.all([updater.update({ version }), updater.update({ version })]);
  assert.equal((await readCliImage(root)).version, '0.165.0', 'candidate must not activate before validation');
  releaseProbe(); await updater.stop(); probeGate = null;
  assert.equal((await updater.snapshot()).phase, 'succeeded'); assert.equal((await readCliImage(root)).image, imageId); assert.equal(updates, 1); assert.equal(loads, 1);
  assert.equal((await readCliImage(root)).previous.version, '0.165.0');
  assert.equal((await create(root).snapshot()).currentVersion, version, 'restart must retain immutable active image');
  assert.equal(configChecks, 0, 'classic image IDs need no compatibility export');
  await updater.update({ version }); assert.equal(loads, 1, 'same version cannot reload');
  assert(!(await fs.readdir(root)).some(name => name.startsWith('runtime-download-')));
  badArchive = true; const corruptRoot = path.join(temporary, 'corrupt'), corrupt = create(corruptRoot); await corrupt.check(); await corrupt.update({ version }); await corrupt.stop();
  assert.equal((await corrupt.snapshot()).phase, 'failed'); assert.equal((await readCliImage(corruptRoot)).version, '0.165.0'); assert.equal(loads, 1); badArchive = false;
  badProbe = true; const failedRoot = path.join(temporary, 'probe'), failed = create(failedRoot); await failed.check(); await failed.update({ version }); await failed.stop();
  assert.equal((await failed.snapshot()).phase, 'failed'); assert.equal((await readCliImage(failedRoot)).version, '0.165.0'); badProbe = false;
  const stale = create(path.join(temporary, 'stale')); await stale.check(); changedLatest = true; await stale.update({ version }); await stale.stop(); assert.equal((await stale.snapshot()).phase, 'failed');
  changedLatest = false; containerd = true;
  const containerdRoot = path.join(temporary, 'containerd'), modern = create(containerdRoot);
  await modern.check(); await modern.update({ version }); await modern.stop();
  assert.equal((await modern.snapshot()).phase, 'succeeded');
  assert.equal((await readCliImage(containerdRoot)).image, manifestId, 'persist the verified immutable ID understood by this daemon');
  assert.equal(configChecks, 1);
  badConfig = true; const mismatchRoot = path.join(temporary, 'mismatch'), mismatch = create(mismatchRoot);
  await mismatch.check(); await mismatch.update({ version }); await mismatch.stop();
  assert.equal((await mismatch.snapshot()).phase, 'failed');
  assert.equal((await readCliImage(mismatchRoot)).version, '0.165.0', 'a tag with the wrong config must never activate');
  assert.equal(configChecks, 2);
  assert(commands.every(args => !['rm', 'stop', 'kill', 'build'].includes(args[0])), 'updater never disrupts running sessions or builds on host');
  console.log('CLI_RUNTIME_UPDATE_PASS published asset/digest verification; classic/containerd immutable identity; config mismatch rejection; corrupt download rejection; candidate probe; immutable activation; retained previous image; single-flight/idempotence; restart; failed probe retains old; no build/stop/account mutations');
} finally { await fs.rm(temporary, { recursive: true, force: true }); }

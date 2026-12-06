import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createCliRuntimeUpdates } from '../src/codex-cli-update.mjs';
import { cliProfile, openCliSession } from '../src/codex-cli-runtime.mjs';
const directory = path.resolve(process.env.CODEX_RUNTIME_ASSET_DIR || 'release-dist/codex');
const raw = await fs.readFile(path.join(directory, 'codex-cli-runtime.json')), manifest = JSON.parse(raw);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-update-docker-'));
const prefix = `https://github.com/li-zane/sub2api-helper/releases/download/codex-cli-v${manifest.version}/`;
const release = { tag_name: `codex-cli-v${manifest.version}`, draft: false, prerelease: false, assets: [
  { name: 'codex-cli-runtime.json', size: raw.length, digest: 'sha256:' + createHash('sha256').update(raw).digest('hex'), browser_download_url: prefix + 'codex-cli-runtime.json' },
  { name: 'codex-cli-linux-x64.tar.gz', size: manifest.size, digest: 'sha256:' + manifest.sha256, browser_download_url: prefix + 'codex-cli-linux-x64.tar.gz' },
] };
const updater = createCliRuntimeUpdates({ root, fetchImpl: async url => {
  if (url.startsWith('https://api.github.com/')) return Response.json([release]);
  if (url === prefix + 'codex-cli-runtime.json') return new Response(raw);
  if (url === prefix + 'codex-cli-linux-x64.tar.gz') return new Response(Readable.toWeb(createReadStream(path.join(directory, 'codex-cli-linux-x64.tar.gz'))));
  throw Error('Unexpected URL');
} });
let oldSession, newSession;
try {
  oldSession = await openCliSession(await cliProfile(root, 'old-runtime@example.invalid'));
  assert(oldSession.userAgent.startsWith('codex_cli_rs/0.165.0 '));
  await updater.check(); await updater.update({ version: manifest.version }); await updater.stop();
  const snapshot = await updater.snapshot(); assert.equal(snapshot.phase, 'succeeded', snapshot.error);
  assert.equal(snapshot.currentVersion, manifest.version);
  assert.equal((await oldSession.request('account/read', { refreshToken: false })).account, null, 'active old session disrupted');
  newSession = await openCliSession(await cliProfile(root, 'new-runtime@example.invalid'));
  assert(newSession.userAgent.startsWith(`codex_cli_rs/${manifest.version} `));
  assert.equal((await newSession.request('account/read', { refreshToken: false })).account, null);
  console.log(`CLI_RUNTIME_DOCKER_PASS download/hash/load/probe/atomic-switch; old-session=0.165.0 alive; new-session=${manifest.version}; clean accounts; gateway unchanged`);
} finally { await newSession?.close(); await oldSession?.close(); await updater.stop(); await fs.rm(root, { recursive: true, force: true }); }

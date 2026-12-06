import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cliProfile, openCliSession } from '../../src/codex-cli-runtime.mjs';
import { CLI_VERSION_PATTERN } from '../../src/codex-cli-image.mjs';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmRun = args => process.platform === 'win32'
  ? run(process.execPath, [process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...args])
  : run(npm, args);
function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { windowsHide: true, shell: false, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...options });
  if (result.status !== 0) throw Error(`${cmd} failed: ${result.stderr || result.error || result.status}`);
  return result.stdout.trim();
}
const selected = process.argv[2] || npmRun(['view', '@openai/codex', 'version']);
if (!CLI_VERSION_PATTERN.test(selected)) throw Error('Pass a stable numeric Codex version');
const image = `sub2api-helper/codex-cli:${selected}`;
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-publish-'));
const output = path.resolve('release-dist/codex'); await fs.mkdir(output, { recursive: true });
try {
  await fs.copyFile(fileURLToPath(new URL('Dockerfile', import.meta.url)), path.join(temporary, 'Dockerfile'));
  await fs.writeFile(path.join(temporary, 'package.json'), JSON.stringify({ name: 'helper-official-codex-client', private: true, dependencies: { '@openai/codex': selected } }));
  const npmArguments = ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', temporary];
  npmRun(npmArguments);
  run('docker', ['build', '--platform=linux/amd64', '--tag', image, temporary]);
  const profile = await cliProfile(temporary, 'runtime-check@example.invalid');
  const session = await openCliSession(profile, { image, version: selected });
  try {
    if ((await session.request('account/read', { refreshToken: false })).account !== null) throw Error('Runtime probe requires an empty account');
    if (!session.userAgent.startsWith(`codex_cli_rs/${selected} `)) throw Error('Runtime UA/version mismatch');
    // Verify the login RPC contract without logging in or using an account.
    const login = await session.request('account/login/start', { type: 'chatgpt', codexStreamlinedLogin: true });
    if (!login.loginId || !login.authUrl) throw Error('Login link probe failed');
    await session.request('account/login/cancel', { loginId: login.loginId });
  } finally { await session.close(); }
  const imageId = run('docker', ['image', 'inspect', '--format={{.Id}}', image]);
  const tar = path.join(output, 'codex-cli-linux-x64.tar');
  run('docker', ['save', '--output', tar, image]);
  // gzip preserves the immutable Docker image ID; distribution uses one archive.
  const { createReadStream, createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises'); const { createGzip } = await import('node:zlib');
  const archive = tar + '.gz'; await pipeline(createReadStream(tar), createGzip({ level: 1 }), createWriteStream(archive)); await fs.unlink(tar);
  const hash = createHash('sha256'); for await (const chunk of createReadStream(archive)) hash.update(chunk);
  const manifest = { schema: 1, version: selected, platform: 'linux/amd64', image, imageId, size: (await fs.stat(archive)).size, sha256: hash.digest('hex') };
  await fs.writeFile(path.join(output, 'codex-cli-runtime.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`CODEX_RUNTIME_PACKAGE_PASS version=${selected} imageId=${imageId}`);
} finally { await fs.rm(temporary, { recursive: true, force: true }); }

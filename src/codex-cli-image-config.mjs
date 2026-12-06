import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { CLI_IMAGE_ID_PATTERN } from './codex-cli-image.mjs';

const invalid = () => Object.assign(new Error('导入后的 Codex 镜像配置摘要与发布清单不一致'), { status: 502 });

// Docker's classic store identifies images by config digest. Its containerd
// store uses a manifest digest instead. Verify the config in a save of the
// immutable imported image; a mutable tag or a matching UA alone is not proof.
export async function verifyCliImageConfigArchive(source, expectedConfig) {
  if (!CLI_IMAGE_ID_PATTERN.test(expectedConfig)) throw invalid();
  const digest = expectedConfig.slice(7);
  const configNames = new Set([`${digest}.json`, `blobs/sha256/${digest}`]);
  const iterator = source[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0), total = 0, configName = null, config = null, manifest = null;
  async function consume(size, collect = false) {
    const parts = [];
    while (size > 0) {
      if (!buffer.length) {
        const next = await iterator.next();
        if (next.done) throw invalid();
        buffer = Buffer.from(next.value);
        total += buffer.length;
        if (total > 4 * 1024 ** 3) throw invalid();
      }
      const count = Math.min(size, buffer.length);
      if (collect) parts.push(buffer.subarray(0, count));
      buffer = buffer.subarray(count); size -= count;
    }
    return collect ? Buffer.concat(parts) : null;
  }
  for (let entries = 0; ; entries++) {
    if (entries >= 10000) throw invalid();
    const header = await consume(512, true);
    if (header.every(byte => byte === 0)) break;
    const field = (start, end) => header.subarray(start, end).toString('utf8').replace(/\0.*$/s, '');
    const name = [field(345, 500), field(0, 100)].filter(Boolean).join('/');
    const rawSize = field(124, 136).trim();
    if (!/^[0-7]+$/.test(rawSize)) throw invalid();
    const size = parseInt(rawSize, 8);
    const wanted = name === 'manifest.json' || configNames.has(name);
    if (wanted && (size > 1024 ** 2 || ![0, 48].includes(header[156]))) throw invalid();
    const body = await consume(size, wanted);
    await consume((512 - size % 512) % 512);
    if (wanted) {
      if (name === 'manifest.json') {
        if (manifest !== null) throw invalid();
        manifest = JSON.parse(body.toString('utf8'));
      } else {
        if (config !== null || createHash('sha256').update(body).digest('hex') !== digest) throw invalid();
        configName = name; config = JSON.parse(body.toString('utf8'));
      }
    }
  }
  // Drain Docker's final tar padding so its exit status can also be checked.
  for (;;) {
    const next = await iterator.next();
    if (next.done) break;
    total += next.value.length;
    if (total > 4 * 1024 ** 3) throw invalid();
  }
  if (!Array.isArray(manifest) || manifest.length !== 1 || manifest[0].Config !== configName
    || config?.os !== 'linux' || config?.architecture !== 'amd64') throw invalid();
}

export async function verifyCliSavedImageConfig(image, expectedConfig, { timeout = 120_000 } = {}) {
  if (!CLI_IMAGE_ID_PATTERN.test(image)) throw invalid();
  const child = spawn('docker', ['image', 'save', image], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.resume();
  const exited = new Promise((resolve, reject) => {
    child.once('error', () => reject(invalid()));
    child.once('close', code => code === 0 ? resolve() : reject(invalid()));
  });
  // Install the rejection handler before consuming the stream.
  const parsed = verifyCliImageConfigArchive(child.stdout, expectedConfig);
  const timer = setTimeout(() => child.kill(), timeout);
  try { await Promise.all([parsed, exited]); }
  finally { clearTimeout(timer); if (child.exitCode === null) child.kill(); }
}

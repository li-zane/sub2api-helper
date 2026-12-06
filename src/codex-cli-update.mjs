import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readCliImage, CLI_VERSION_PATTERN, CLI_IMAGE_ID_PATTERN } from "./codex-cli-image.mjs";
import { probeCliUserAgent } from "./codex-cli-ua.mjs";
import { withCliLock } from "./codex-cli-runtime.mjs";
import { writePrivateJsonAtomic } from "./account-history.mjs";
import { verifyCliSavedImageConfig } from "./codex-cli-image-config.mjs";

const REPO = "li-zane/sub2api-helper";
const ASSET = "codex-cli-linux-x64.tar.gz", MANIFEST = "codex-cli-runtime.json";
const error = (message, status = 400) => Object.assign(new Error(message), { status });
const newer = (a, b) => a.split('.').map(Number).some((part, i, parts) => parts.slice(0, i).every((p, n) => p === Number(b.split('.')[n])) && part > Number(b.split('.')[i]));

export function runCliDocker(args, { timeout = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", settled = false;
    const finish = (failure, value) => { if (settled) return; settled = true; clearTimeout(timer); failure ? reject(failure) : resolve(value); };
    const timer = setTimeout(() => { child.kill(); finish(error("Codex 镜像操作超时", 502)); }, timeout);
    child.stdout.on("data", data => { output += data; if (output.length > 1_000_000) { child.kill(); finish(error("Codex 镜像响应过大", 502)); } });
    child.stderr.resume();
    child.on("error", () => finish(error("请检查 Codex 容器服务是否可用", 502)));
    child.on("close", code => finish(code === 0 ? null : error("Codex 镜像操作失败，请检查容器服务", 502), output));
  });
}

export function validateCliRuntimeManifest(value, version) {
  if (!value || value.schema !== 1 || value.version !== version || !CLI_VERSION_PATTERN.test(version)
    || value.platform !== "linux/amd64" || value.image !== `sub2api-helper/codex-cli:${version}`
    || !CLI_IMAGE_ID_PATTERN.test(value.imageId) || !/^[a-f0-9]{64}$/.test(value.sha256)
    || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > 800_000_000) throw error("Codex 镜像清单校验失败", 502);
  return value;
}

export function createCliRuntimeUpdates({ root, fetchImpl = fetch, runDocker = runCliDocker, verifyImageConfig = verifyCliSavedImageConfig, probe = probeCliUserAgent, onUpdated = async () => {}, now = Date.now }) {
  let phase = "idle", lastError = null, target = null, running = null, checkedAt = null;
  const request = async url => {
    const response = await fetchImpl(url, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw error(`读取 Codex 已发布镜像失败（HTTP ${response.status}）`, 502);
    return response;
  };
  const asset = (release, name) => {
    const found = release.assets?.find(a => a.name === name);
    const expected = `https://github.com/${REPO}/releases/download/${release.tag_name}/${name}`;
    if (!found || found.browser_download_url !== expected || !/^sha256:[a-f0-9]{64}$/.test(found.digest || "")) throw error("Codex 发布资产来源或摘要无效", 502);
    return found;
  };
  async function jsonAsset(release) {
    const info = asset(release, MANIFEST);
    if (!Number.isSafeInteger(info.size) || info.size < 1 || info.size > 16384) throw error("Codex 镜像清单大小无效", 502);
    const parts = []; let total = 0;
    for await (const part of (await request(info.browser_download_url)).body) {
      total += part.length; if (total > info.size) throw error("Codex 镜像清单大小不一致", 502); parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    if (bytes.length !== info.size || `sha256:${createHash('sha256').update(bytes).digest('hex')}` !== info.digest) throw error("Codex 镜像清单摘要不一致", 502);
    return validateCliRuntimeManifest(JSON.parse(bytes.toString('utf8')), release.tag_name.slice('codex-cli-v'.length));
  }
  async function latest() {
    let candidate = null;
    for (let page = 1; page <= 10; page++) {
      const releases = await (await request(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`)).json();
      if (!Array.isArray(releases)) throw error("Codex 发布列表无效", 502);
      for (const release of releases) {
        const version = release.tag_name?.startsWith('codex-cli-v') ? release.tag_name.slice(11) : '';
        if (!release.draft && !release.prerelease && CLI_VERSION_PATTERN.test(version) && (!candidate || newer(version, candidate.version))) candidate = { version, release };
      }
      if (releases.length < 100) break;
    }
    if (!candidate) throw error("暂无已发布的 Codex 容器更新包", 404);
    const manifest = await jsonAsset(candidate.release), archive = asset(candidate.release, ASSET);
    if (archive.size !== manifest.size || archive.digest !== `sha256:${manifest.sha256}`) throw error("Codex 镜像摘要与清单不一致", 502);
    return { version: candidate.version, manifest, archive };
  }
  async function snapshot() {
    const current = await readCliImage(root);
    return { currentVersion: current.version, currentImage: current.image, latestVersion: target?.version || null,
      available: Boolean(target && newer(target.version, current.version)), phase, error: lastError, checkedAt, updatedAt: current.updatedAt || null };
  }
  async function downloadArchive(info, destination) {
    const response = await request(info.browser_download_url), hash = createHash('sha256');
    const file = await fs.open(destination, 'wx', 0o600); let bytes = 0;
    try {
      for await (const chunk of response.body) { bytes += chunk.length; if (bytes > info.size) throw error("Codex 镜像下载大小不一致", 502); hash.update(chunk); await file.writeFile(chunk); }
      await file.sync();
    } finally { await file.close(); }
    if (bytes !== info.size || `sha256:${hash.digest('hex')}` !== info.digest) throw error("Codex 镜像下载摘要不一致", 502);
  }
  async function perform(version) {
    return withCliLock(root, 'codex-runtime-update', async () => {
      // Re-resolve the published candidate; never trust a browser URL/image ID.
      const candidate = await latest(), current = await readCliImage(root);
      if (candidate.version !== version) throw error("Codex 更新版本已变化，请重新检查", 409);
      if (!newer(version, current.version)) { phase = 'idle'; return; }
      target = candidate;
      const platform = (await runDocker(['info', '--format', '{{.OSType}}/{{.Architecture}}'])).trim();
      if (!['linux/amd64', 'linux/x86_64'].includes(platform)) throw error("此更新包需要 Linux x64 容器环境", 409);
      const temporary = await fs.mkdtemp(path.join(root, 'runtime-download-'));
      try {
        phase = 'downloading'; const archive = path.join(temporary, ASSET); await downloadArchive(candidate.archive, archive);
        phase = 'loading'; await runDocker(['load', '--input', archive], { timeout: 600_000 });
        const manifest = candidate.manifest;
        phase = 'verifying';
        let inspection;
        try { inspection = await runDocker(['image', 'inspect', manifest.imageId]); }
        catch { inspection = await runDocker(['image', 'inspect', manifest.image]); }
        const inspected = JSON.parse(inspection);
        const image = inspected?.[0];
        if (!CLI_IMAGE_ID_PATTERN.test(image?.Id || '') || image?.Os !== 'linux' || image?.Architecture !== 'amd64') throw error("导入后的 Codex 镜像身份不一致", 502);
        if (image.Id !== manifest.imageId) await verifyImageConfig(image.Id, manifest.imageId);
        const userAgent = await probe({ root, image: image.Id, version });
        if (!userAgent.startsWith(`codex_cli_rs/${version} `)) throw error("Codex 镜像运行版本与发布清单不一致", 502);
        await writePrivateJsonAtomic(path.join(root, 'cli-runtime.json'), { version, image: image.Id, userAgent, updatedAt: new Date(now()).toISOString(),
          previous: { version: current.version, image: current.image } });
        await onUpdated(); phase = 'succeeded'; lastError = null;
      } finally { await fs.rm(temporary, { recursive: true, force: true }); }
    });
  }
  return {
    snapshot,
    async check() {
      if (running) return snapshot();
      try { target = await latest(); checkedAt = new Date(now()).toISOString(); lastError = null; }
      catch (failure) { target = null; lastError = failure.message; }
      return snapshot();
    },
    async update(input = {}) {
      if (running) return snapshot();
      if (!target || input.version !== target.version) throw error("请先检查 Codex 镜像更新", 409);
      phase = 'downloading'; lastError = null;
      running = perform(target.version).catch(failure => { phase = 'failed'; lastError = failure.message; }).finally(() => { running = null; });
      return snapshot();
    },
    async stop() { await running; },
    get running() { return running; },
  };
}

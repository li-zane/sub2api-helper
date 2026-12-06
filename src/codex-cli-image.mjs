import fs from "node:fs/promises";
import path from "node:path";
export const CODEX_CLI_VERSION = "0.165.0";
export const CODEX_CLI_IMAGE = `sub2api-helper/codex-cli:${CODEX_CLI_VERSION}`;
export const CLI_VERSION_PATTERN = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
export const CLI_IMAGE_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;

export async function readCliImage(root) {
  if (!root) return { version: CODEX_CLI_VERSION, image: CODEX_CLI_IMAGE, updatedAt: null };
  try {
    const saved = JSON.parse(await fs.readFile(path.join(root, "cli-runtime.json"), "utf8"));
    if (!CLI_VERSION_PATTERN.test(saved.version) || !CLI_IMAGE_ID_PATTERN.test(saved.image)) throw Error("Codex 运行环境记录无效");
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { version: CODEX_CLI_VERSION, image: CODEX_CLI_IMAGE, updatedAt: null };
  }
}

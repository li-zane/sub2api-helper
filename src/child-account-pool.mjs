import fs from "node:fs/promises";
import crypto from "node:crypto";
import { writePrivateJsonAtomic } from "./account-history.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
const key = email => String(email).trim().toLowerCase();

// Every inventory mutation is serialized and committed to disk before it is visible.
export class ChildAccountPool {
  constructor(file) { this.file = file; this.entries = []; this.writes = Promise.resolve(); }

  async load(tasks = new Map()) {
    let data;
    try { data = JSON.parse(await fs.readFile(this.file, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (data.version !== 1 || !Array.isArray(data.entries)) throw Error("子号池记录格式错误");
    this.entries = data.entries;
    await this.change(entries => {
      for (const entry of entries.filter(e => e.status === "reserved")) {
        const task = tasks.get(entry.taskId);
        if (task && ["pending", "running"].includes(task.status)) continue;
        this.finishEntry(entry, task);
      }
    });
  }

  change(update) {
    const work = this.writes.catch(() => {}).then(async () => {
      const entries = structuredClone(this.entries);
      const result = update(entries);
      await writePrivateJsonAtomic(this.file, { version: 1, entries });
      this.entries = entries;
      return result;
    });
    this.writes = work;
    return work;
  }

  summary() {
    const counts = { available: 0, reserved: 0, used: 0, failed: 0 };
    const entries = this.entries.map(({ password, totpSecret, ...entry }) => {
      counts[entry.status]++;
      return entry;
    });
    return { counts, total: entries.length, entries };
  }

  async add(credentials, excluded = []) {
    if (!Array.isArray(credentials) || !credentials.length || credentials.length > 500) throw fail(400, "一次请预存 1 至 500 个子号");
    if (credentials.some(e => !e.password || !e.totpSecret || !e.email)) throw fail(400, "请按 账号----密码----2fa 填写完整子号凭据");
    return this.change(entries => {
      const existing = new Set([...entries.map(e => key(e.email)), ...excluded.map(key)]);
      let added = 0;
      for (const { email, password, totpSecret } of credentials) {
        if (existing.has(key(email))) continue;
        entries.push({ id: crypto.randomUUID(), email: key(email), password, totpSecret,
          status: "available", createdAt: new Date().toISOString() });
        existing.add(key(email)); added++;
      }
      return { added, skipped: credentials.length - added };
    });
  }

  async reserve(task, count, excluded = []) {
    if (!Number.isSafeInteger(count) || count <= 0) throw fail(409, "当前空间没有可用席位");
    return this.change(entries => {
      // Reuse the same durable reservation if the process stopped before task.save().
      let selected = entries.filter(e => e.status === "reserved" && e.taskId === task.id);
      if (!selected.length) {
        const blocked = new Set(excluded.map(key));
        selected = entries.filter(e => e.status === "available" && !blocked.has(key(e.email))).slice(0, count);
        if (!selected.length) throw fail(409, "子号池暂无可用子号，请先预存账号");
        for (const entry of selected) Object.assign(entry, { status: "reserved", taskId: task.id,
          parentJobId: task.jobId, workspaceId: task.workspaceId, ownerEmail: task.ownerEmail,
          reservedAt: new Date().toISOString() });
      }
      return selected.map(({ email, password, totpSecret }) => ({ email, password, totpSecret, loginMode: "password" }));
    });
  }

  finishEntry(entry, task) {
    const result = task?.results?.find(r => key(r.email) === key(entry.email));
    // An accepted invitation keeps its binding even if a subsequent import fails.
    entry.status = result?.invited ? "used" : task ? "failed" : "available";
    entry.jobId = result?.jobId || null;
    entry.error = result?.error || task?.error || (task ? "拉取未完成，请核对后重试" : null);
    if (result?.imported) { delete entry.password; delete entry.totpSecret; }
    entry.finishedAt = new Date().toISOString();
  }

  async settle(task) {
    if (!this.entries.some(e => e.taskId === task.id && e.status === "reserved")) return;
    await this.change(entries => {
      for (const entry of entries.filter(e => e.taskId === task.id && e.status === "reserved")) this.finishEntry(entry, task);
    });
  }

  async edit(id, action) {
    await this.change(entries => {
      const entry = entries.find(e => e.id === id);
      if (!entry) throw fail(404, "子号池记录不存在");
      if (!["available", "failed"].includes(entry.status)) throw fail(409, "正在拉取或已使用的子号不能修改");
      if (action === "delete") entries.splice(entries.indexOf(entry), 1);
      else if (action === "retry" && entry.status === "failed") {
        Object.assign(entry, { status: "available", error: null, taskId: null, parentJobId: null, workspaceId: null, ownerEmail: null });
      } else throw fail(400, "子号池操作无效");
    });
  }
}

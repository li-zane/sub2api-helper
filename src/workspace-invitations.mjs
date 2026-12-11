import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { writePrivateJsonAtomic } from "./account-history.mjs";

export class WorkspaceInvitations {
  constructor({ directory, execute, onChange }) {
    Object.assign(this, { directory, execute, onChange });
    this.tasks = new Map(); this.published = new Map(); this.running = new Map(); this.stopped = true;
  }
  summary(task) {
    if (!task) return null;
    const { id, jobId, workspaceId, workspaceName, ownerEmail, mode, total, requested, shortfall, status, error, createdAt, finishedAt, results = [] } = task;
    return { id, jobId, workspaceId, workspaceName, ownerEmail, mode, total, requested, shortfall, status, error, createdAt, finishedAt, results,
      invited: results.filter(r => r.invited).length, imported: results.filter(r => r.imported).length };
  }
  latest(jobId) {
    const task = [...this.tasks.values()].filter(t => t.jobId === jobId).at(-1);
    return task ? this.published.get(task.id) || null : null;
  }
  async load() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const name of (await fs.readdir(this.directory)).filter(n => /^[a-f0-9-]{36}\.json$/.test(n)).sort()) {
      const task = JSON.parse(await fs.readFile(path.join(this.directory, name), "utf8"));
      if (task.version !== 1 || task.id + ".json" !== name || !Array.isArray(task.entries)) throw Error("空间邀请任务记录格式错误");
      if (task.status === "running") task.status = "pending";
      this.tasks.set(task.id, task);
      this.published.set(task.id, this.summary(task));
    }
    this.tasks = new Map([...this.tasks].sort((a, b) => a[1].createdAt.localeCompare(b[1].createdAt)));
  }
  async save(task) {
    await writePrivateJsonAtomic(path.join(this.directory, task.id + ".json"), task);
    await this.onChange?.(this.summary(task));
    // Publish terminal state only after inventory settlement and metadata commit.
    this.published.set(task.id, structuredClone(this.summary(task)));
  }
  async submit({ jobId, workspaceId, mode, entries }) {
    if ([...this.tasks.values()].some(t => t.jobId === jobId && ["pending", "running"].includes(t.status))) {
      throw Object.assign(Error("当前母号已有后台邀请任务，请等待完成"), { status: 409 });
    }
    const task = { version: 1, id: crypto.randomUUID(), jobId, workspaceId, mode, entries,
      total: entries.length, results: [], status: "pending", createdAt: new Date().toISOString() };
    this.tasks.set(task.id, task);
    try { await this.save(task); } catch (error) { this.tasks.delete(task.id); throw error; }
    setImmediate(() => this.run(task));
    return this.summary(task);
  }
  run(task) {
    if (this.stopped || this.running.has(task.id) || task.status !== "pending") return;
    const work = (async () => {
      try {
        task.status = "running"; await this.save(task);
        await this.execute(task, async () => this.save(task));
        if (this.stopped) { task.status = "pending"; await this.save(task); return; }
        task.status = task.results.some(r => r.error) ? "partial" : "completed";
      } catch (error) { task.status = "failed"; task.error = String(error.message || error).slice(0, 500); }
      task.finishedAt = new Date().toISOString();
      task.entries = []; // Remove submitted passwords and TOTP after completion.
      await this.save(task);
    })().catch(() => {}).finally(() => this.running.delete(task.id));
    this.running.set(task.id, work);
  }
  start() { this.stopped = false; for (const task of this.tasks.values()) this.run(task); }
  async stop() { this.stopped = true; await Promise.allSettled(this.running.values()); }
}

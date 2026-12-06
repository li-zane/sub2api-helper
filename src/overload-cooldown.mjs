import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { DEFAULT_POOL_SYNC_CONCURRENCY, limitPoolRequests } from "./pool-network.mjs";
import { overloadGrid } from "../web/src/overload-grid.mjs";
import { normalizeOverloadStrategy, resolveOverloadStrategy } from "../shared/overload-strategy.mjs";

export const DEFAULT_OVERLOAD_COOLDOWN = Object.freeze({ windowMinutes: 15, threshold: 10, cooldownMinutes: 60 });

export function normalizeOverloadCooldown(value = DEFAULT_OVERLOAD_COOLDOWN) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("自动冷却规则格式无效");
  const limits = { windowMinutes: [1, 1440, "统计窗口"], threshold: [1, 100000, "过载次数阈值"], cooldownMinutes: [1, 43200, "自动冷却时长"] };
  const settings = Object.fromEntries(Object.entries(limits).map(([key, [min, max, label]]) => {
    const raw = value[key] ?? DEFAULT_OVERLOAD_COOLDOWN[key];
    const number = typeof raw === "boolean" || raw === "" ? NaN : Number(raw);
    if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label}必须是 ${min} 到 ${max} 的整数`);
    return [key, number];
  }));
  if (Object.hasOwn(value, "reauthorizeAfterCooldown") && typeof value.reauthorizeAfterCooldown !== "boolean") throw new Error("冷却后重建会话开关必须为布尔值");
  // Omit the optional default for backwards-compatible saved rule objects.
  if (Object.hasOwn(value, "reauthorizeAfterCooldown")) settings.reauthorizeAfterCooldown = value.reauthorizeAfterCooldown;
  for (const key of ["longTerm", "rotating"]) {
    if (!Object.hasOwn(value, key)) continue;
    if (typeof value[key] !== "boolean") throw new Error("账号类型冷却开关必须为布尔值");
    settings[key] = value[key];
  }
  const strategy = normalizeOverloadStrategy(value);
  for (const key of ["strategy", "concurrency", "fingerprintStrategies", "stateConcurrencies", "stateEnabled", "stateStrategies"]) if (Object.hasOwn(value, key) || key === "fingerprintStrategies" && value.strategy === "by-fingerprint") settings[key] = strategy[key];
  return settings;
}

export class OverloadCooldown {
  constructor({ dispatchPaused = () => false, retryBlocked = false, getValidity = () => null, onResume = async () => {}, filePath, getConfig, backendIdentity, getSettings, listAccounts, request, getMonitoringSettings = () => ({ intervalMs: 60_000, concurrency: DEFAULT_POOL_SYNC_CONCURRENCY }), isBlocked = () => false, isCountBlocked = () => false, onChange = () => {}, onNeedCounts = () => {}, afterPause = null, beforeResume = () => ({ status: "completed" }), now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.dispatchPaused = dispatchPaused;
    this.retryBlocked = retryBlocked;
    this.getValidity = getValidity;
    this.onResume = onResume;
    Object.assign(this, { filePath, getConfig, backendIdentity, getSettings, listAccounts, request, getMonitoringSettings, isBlocked, isCountBlocked, onChange, onNeedCounts, afterPause, beforeResume, now, setTimer, clearTimer });
    this.request = limitPoolRequests(request, () => this.getMonitoringSettings().concurrency);
    this.accounts = new Map();
    this.locks = new Map();
    this.writePromise = Promise.resolve();
    this.mutationPromise = Promise.resolve();
    this.running = null;
    this.timer = null;
    this.stopped = true;
    this.rerun = false;
  }

  async load() {
    try {
      const data = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      if (data.version !== 1 || !data.accounts || typeof data.accounts !== "object") throw new Error("自动冷却配置格式无效");
      let migrated = false;
      for (const [email, raw] of Object.entries(data.accounts)) {
        if (!raw || typeof raw.enabled !== "boolean") continue;
        const resumeAccountIds = Array.isArray(raw.resumeAccountIds) ? [...new Set(raw.resumeAccountIds.map(String).filter(id => /^\d+$/.test(id)))] : [];
        this.accounts.set(email.toLowerCase(), { ...raw, resumeAccountIds, revision: Number.isSafeInteger(raw.revision) ? raw.revision : 0 });
        // Recover an already-running cooldown from its recorded observation and
        // deadline. Do not invent a past completed operation or trigger threshold.
        if (!raw.operation && resumeAccountIds.length && Number.isFinite(Date.parse(raw.lastCheckedAt))
          && Date.parse(raw.coolingUntil) > Date.parse(raw.lastCheckedAt)) {
          this.accounts.get(email.toLowerCase()).operation = {
            id: crypto.randomUUID(), startedAt: raw.lastCheckedAt, until: raw.coolingUntil,
            cooldownMinutes: Math.round((Date.parse(raw.coolingUntil) - Date.parse(raw.lastCheckedAt)) / 60_000),
            windowMinutes: raw.windowCountMinutes, windowCount: raw.windowCount,
            historyCount: raw.historyCount, historyMinutes: overloadGrid(raw.windowCountMinutes).historyMinutes,
            threshold: null, historyThreshold: null, triggerReason: raw.triggerReason, finishedAt: null,
          };
          migrated = true;
        }
      }
      if (migrated) await this.persist();
    } catch (error) { if (error.code !== "ENOENT") throw new Error(`自动冷却状态读取失败：${error.message}`); }
  }

  snapshot(email) {
    const entry = this.accounts.get(email.toLowerCase());
    const config = this.getConfig();
    const settings = this.settingsFor(email);
    return {
      configured: Boolean(config?.baseUrl && config?.adminApiKey), enabled: entry?.enabled === true, revision: entry?.revision || 0,
      phase: entry?.phase || "idle", coolingUntil: entry?.coolingUntil || null,
      windowCount: entry?.windowCountMinutes === settings.windowMinutes ? entry?.windowCount ?? null : null,
      historyCount: entry?.historyCountMinutes === settings.windowMinutes ? entry?.historyCount ?? null : null,
      historyCountMinutes: entry?.historyCountMinutes ?? null,
      historyThreshold: settings.threshold * 3,
      triggerReason: entry?.triggerReason || null,
      windowCountMinutes: entry?.windowCountMinutes ?? null, lastCheckedAt: entry?.lastCheckedAt || null, lastError: entry?.lastError || null,
      windowStart: entry?.windowStart || null, windowEnd: entry?.windowEnd || null,
      settings: { ...settings },
      effectiveStrategy: this.responseFor(email),
      strategyOverride: settings.stateConcurrencies || settings.stateStrategies ? null : entry?.strategyOverride || null,
      concurrencyAdjustment: entry?.concurrencyAdjustment ? structuredClone(entry.concurrencyAdjustment) : null,
      concurrencyRestoration: entry?.concurrencyRestoration ? structuredClone(entry.concurrencyRestoration) : null,
      operation: entry?.operation ? { ...entry.operation,
        status: entry.operation.finishedAt ? entry.operation.status : entry.phase,
        error: entry.operation.finishedAt ? entry.operation.error || null : entry.lastError || null,
        resetRequestId: entry.resetRequestId || null } : null,
    };
  }

  settingsFor(email) {
    const base = this.getSettings(email), override = this.accounts.get(email.toLowerCase())?.strategyOverride;
    return base.stateConcurrencies || base.stateStrategies ? { ...base } : { ...base, ...override };
  }

  responseFor(email) {
    return resolveOverloadStrategy(this.settingsFor(email), this.getFingerprintStatus?.(email), this.getValidity(email));
  }

  isPaused(email) {
    const entry = this.accounts.get(String(email).toLowerCase());
    return Boolean(entry?.resumeAccountIds?.length && entry.backend === this.backendIdentity(this.getConfig()));
  }

  isManuallyDisabled(email, accountId, config = this.getConfig()) {
    return this.accounts.get(String(email).toLowerCase())?.manualScheduling?.[this.backendIdentity(config)]?.[String(accountId)] === false;
  }

  ownsPause(email, accountId) {
    const entry = this.accounts.get(String(email).toLowerCase());
    return Boolean(entry && ["pausing", "cooling"].includes(entry.phase)
      && entry.backend === this.backendIdentity(this.getConfig())
      && entry.resumeAccountIds?.includes(String(accountId))
      && !this.isManuallyDisabled(email, accountId));
  }

  persist() {
    const data = JSON.stringify({ version: 1, accounts: Object.fromEntries(this.accounts) }, null, 2);
    const operation = this.writePromise.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      await fs.writeFile(temporary, `${data}\n`, { mode: 0o600 });
      await fs.rename(temporary, this.filePath);
    });
    this.writePromise = operation;
    return operation;
  }

  update(email, changes) {
    const operation = this.mutationPromise.catch(() => {}).then(async () => {
      const previous = this.accounts.get(email);
      const next = changes === null ? null : { ...previous, ...changes, revision: (previous?.revision || 0) + 1 };
      if (next) this.accounts.set(email, next); else this.accounts.delete(email);
      try { await this.persist(); }
      catch (error) { if (previous) this.accounts.set(email, previous); else this.accounts.delete(email); throw error; }
      return next;
    });
    this.mutationPromise = operation;
    return operation;
  }

  lock(email, action) {
    const operation = (this.locks.get(email) || Promise.resolve()).catch(() => {}).then(action);
    this.locks.set(email, operation);
    return operation.finally(() => { if (this.locks.get(email) === operation) this.locks.delete(email); });
  }

  async setEnabled(email, enabled, strategyOverride = undefined) {
    email = email.toLowerCase();
    const override = strategyOverride === undefined ? undefined : strategyOverride === null ? null : normalizeOverloadStrategy(strategyOverride);
    await this.lock(email, async () => {
      const config = this.getConfig();
      if (enabled && (!config?.baseUrl || !config?.adminApiKey)) throw new Error("请先配置 Sub2API 后端地址和管理员 API Key");
      const entry = this.accounts.get(email);
      await this.update(email, { enabled, ...(override !== undefined ? { strategyOverride: override } : {}), restrictionPaused: false, ...(!enabled && entry?.resumeAccountIds?.length ? { phase: "resuming" } : {}), lastError: null });
    });
    this.trigger();
    if (enabled) this.onNeedCounts();
    return this.snapshot(email);
  }

  // A quota/rate restriction stops counting without turning an existing
  // cooldown into an early pool resume or losing its durable restore intent.
  async stopDetection(email) {
    email = email.toLowerCase();
    await this.lock(email, () => this.update(email, { enabled: false, restrictionPaused: true, lastError: null }));
    this.trigger();
  }

  // Unlike a normal disable, a permanent block must never resume the pool row.
  async blockAccount(email) {
    email = email.toLowerCase();
    await this.lock(email, () => this.update(email, { enabled: false, phase: "idle", resumeAccountIds: [], coolingUntil: null, lastError: null,
      operation: this.finishOperation(this.accounts.get(email)?.operation, "blocked", "banned") }));
  }

  // A manual pool switch takes ownership away from the automatic cooldown.
  async manualOverride(email, accountIds, action, { enabled } = {}) {
    email = email.toLowerCase();
    return this.lock(email, async () => {
      const entry = this.accounts.get(email);
      const isOverloadResume = enabled === true && entry?.backend === this.backendIdentity(this.getConfig())
        && Boolean(entry.resumeAccountIds?.length || entry.operation?.status === "manual_paused");
      if (isOverloadResume) await this.onResume(email, {
        id: entry.operation?.id || `${entry.backend}:${entry.coolingUntil}`, backend: entry.backend, manual: true,
      });
      if (typeof enabled === "boolean") {
        const backend = this.backendIdentity(this.getConfig());
        const manualScheduling = structuredClone(entry?.manualScheduling || {});
        manualScheduling[backend] = { ...manualScheduling[backend], ...Object.fromEntries(accountIds.map(id => [String(id), enabled])) };
        await this.update(email, { enabled: entry?.enabled === true, manualScheduling });
      }
      // Keep automatic recovery ownership until a manual enable succeeds.
      const result = enabled === true ? await action() : undefined;
      if (entry && (!entry.resumeAccountIds?.length || entry.backend === this.backendIdentity(this.getConfig()))) {
        const removed = new Set(accountIds.map(String));
        const remaining = (entry.resumeAccountIds || []).filter(id => !removed.has(id));
        await this.update(email, { resumeAccountIds: remaining, ...(remaining.length ? {} : { phase: "idle", coolingUntil: null }), lastResumedAt: new Date(this.now()).toISOString(), lastError: null,
          ...(isOverloadResume && !remaining.length ? { operation: null, windowCount: null, historyCount: null, windowCountMinutes: null,
            historyCountMinutes: null, windowStart: null, windowEnd: null, lastCheckedAt: null, triggerReason: null,
            resetRequestId: null, logoutBeforeCooldown: false, restrictionPaused: false } : {}) });
      }
      const otherResult = enabled === true ? undefined : await action();
      const current = this.accounts.get(email);
      if (current?.operation && current.operation.id === entry?.operation?.id && !current.resumeAccountIds?.length) {
        await this.update(email, { operation: this.finishOperation(current.operation, enabled === false ? "manual_paused" : "completed", "manual") });
      }
      return enabled === true ? result : otherResult;
    });
  }

  async remove(email) {
    await this.lock(email.toLowerCase(), async () => {
      await this.update(email.toLowerCase(), null);
    });
  }

  start() { this.stopped = false; this.trigger(); }
  trigger() {
    if (this.stopped) return;
    this.rerun = true;
    void this.refresh().catch(error => console.warn(`[warn] 自动冷却检查失败：${error.message}`));
  }
  refresh() {
    if (this.running) return this.running;
    this.clearTimer(this.timer);
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.stopped) return;
      if (this.rerun) { this.trigger(); return; }
      const pending = [...this.accounts].filter(([email, entry]) => (this.retryBlocked || !this.isBlocked(email)) && (entry.resumeAccountIds?.length || this.adjustmentPending(entry) || this.restorationPending(entry)));
      if (!pending.length) return;
      // Each account has a durable deadline; one timer wakes the nearest one.
      // Only unfinished/failed mutations retry at the shared statistics cadence.
      const due = pending.map(([email, entry]) => {
        if (this.isBlocked(email) || entry.lastError || this.adjustmentPending(entry)) return this.getMonitoringSettings().intervalMs;
        const deadlines = [];
        if (this.restorationPending(entry)) deadlines.push(...Object.values(entry.concurrencyRestoration.results).filter(r => r.status === 'pending').map(r => Date.parse(r.until)));
        if (entry.resumeAccountIds?.length) deadlines.push(entry.phase !== 'cooling' || !entry.enabled && !entry.restrictionPaused ? this.now() + this.getMonitoringSettings().intervalMs : Date.parse(entry.coolingUntil));
        return Math.max(100, Math.min(...deadlines) - this.now());
      });
      const delay = this.dispatchPaused() ? 5000 : Math.min(2_147_483_647, Math.max(100, Math.min(...due)));
      this.timer = this.setTimer(() => this.trigger(), delay);
      this.timer.unref?.();
    });
    return this.running;
  }

  async run() {
    this.rerun = false;
    if (this.dispatchPaused()) return;
    const config = this.getConfig();
    if (this.stopped || !config?.baseUrl || !config?.adminApiKey) return;
    const active = [...this.accounts].filter(([email, entry]) => !this.isBlocked(email) && (entry.resumeAccountIds?.length || this.adjustmentPending(entry) || this.restorationPending(entry)));
    if (!active.length) return;
    let mapping;
    try { mapping = await this.listAccounts(config); }
    catch (error) {
      for (const [email] of active) await this.lock(email, () => this.update(email, { lastError: String(error.message).slice(0, 300) }));
      return;
    }
    let cursor = 0;
    const worker = async () => {
      while (cursor < active.length && !this.stopped) {
        const [email] = active[cursor++];
        await this.lock(email, async () => {
          try { await this.checkAccount(email, config, mapping.get(email) || []); }
          catch (error) { await this.update(email, { lastError: String(error.message).slice(0, 300) }); }
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(active.length, this.getMonitoringSettings().concurrency) }, worker));
  }

  async checkAccount(email, config, records) {
    let entry = this.accounts.get(email);
    if (!entry || this.stopped || this.isBlocked(email)) return;
    const backend = this.backendIdentity(config);
    if (this.backendIdentity(this.getConfig()) !== backend) return;
    if (this.adjustmentPending(entry)) {
      await this.applyConcurrencyAdjustment(email, config, records);
      entry = this.accounts.get(email);
    }
    if (this.restorationPending(entry)) {
      await this.restoreConcurrencyAdjustment(email, config, records);
      entry = this.accounts.get(email);
    }
    if (entry.resumeAccountIds?.length) {
      if (entry.backend !== backend) throw new Error("Sub2API 后端已变化，原冷却记录待恢复原后端后处理");
      if (entry.logoutBeforeCooldown && !entry.coolingUntil && entry.enabled && !entry.restrictionPaused) {
        await this.pause(email, config, records);
      } else if (!entry.enabled && !entry.restrictionPaused || entry.phase === "resuming" || Date.parse(entry.coolingUntil) <= this.now()) {
        await this.resume(email, config, records);
      } else {
        // Reassert the pause if an unrelated credential repair enabled the pool row.
        await this.pause(email, config, records);
      }
      return;
    }
  }

  countTargets() {
    return [...this.accounts].filter(([email, entry]) => entry.enabled && !entry.resumeAccountIds?.length
      && !this.adjustmentPending(entry) && this.typeAllowed(email) && !this.isBlocked(email) && !this.isCountBlocked(email)).map(([email]) => email);
  }

  typeAllowed(email) {
    const type = this.getValidity(email), rule = this.settingsFor(email);
    if (rule.stateConcurrencies || rule.stateStrategies) return true;
    return type === "长效" ? rule.longTerm !== false : type === "轮转" ? rule.rotating !== false : true;
  }

  async observeCounts(email, { config, accountIds, point, points, sampledAt, windowMinutes }) {
    email = email.toLowerCase();
    try {
      await this.lock(email, async () => {
        const entry = this.accounts.get(email), settings = this.settingsFor(email), backend = this.backendIdentity(config);
        const { bucketMs } = overloadGrid(settings.windowMinutes), start = Date.parse(point?.start), end = Date.parse(point?.end);
        if (this.stopped || this.dispatchPaused() || !entry?.enabled || !this.typeAllowed(email) || entry.resumeAccountIds?.length || this.adjustmentPending(entry) || this.restorationPending(entry) || this.isBlocked(email) || this.isCountBlocked(email)
          || backend !== this.backendIdentity(this.getConfig()) || settings.windowMinutes !== windowMinutes
          || !Number.isFinite(sampledAt) || sampledAt > this.now() || start !== Math.floor(this.now() / bucketMs) * bucketMs
          || end - start !== bucketMs || sampledAt < start || sampledAt >= end
          || !Number.isSafeInteger(point?.count) || point.count < 0 || !accountIds.length
          || sampledAt <= (Date.parse(entry.lastCheckedAt) || 0)) return;
        // Do not cool again from the same pre-resume bucket's old errors.
        if ((Date.parse(entry.lastResumedAt) || 0) >= start) return;
        const grid = overloadGrid(windowMinutes);
        const historyTotal = Array.isArray(points) && points.length === grid.pointCount
          && points.every((candidate, index) => {
            const candidateStart = Date.parse(candidate?.start), candidateEnd = Date.parse(candidate?.end);
            return Number.isFinite(candidateStart) && Number.isFinite(candidateEnd)
              && candidateEnd - candidateStart === grid.bucketMs
              && candidateStart % grid.bucketMs === 0
              && (index === 0 || candidateStart === Date.parse(points[index - 1].end))
              && Number.isSafeInteger(candidate?.count) && candidate.count >= 0;
          })
          && Date.parse(points.at(-1)?.start) === start
          && Date.parse(points.at(-1)?.end) === end
          && points.at(-1)?.count === point.count
          ? points.reduce((sum, candidate) => sum + candidate.count, 0)
          : null;
        const history = Number.isSafeInteger(historyTotal) ? historyTotal : null;
        const currentTriggered = point.count >= settings.threshold;
        const historyTriggered = history !== null && history >= settings.threshold * 3;
        const triggerReason = currentTriggered && historyTriggered ? "both" : currentTriggered ? "current" : historyTriggered ? "history" : null;
        await this.update(email, { windowCount: point.count, windowCountMinutes: windowMinutes,
          historyCount: history, historyCountMinutes: history === null ? null : windowMinutes,
          windowStart: point.start, windowEnd: point.end, lastCheckedAt: new Date(sampledAt).toISOString(), lastError: null,
          triggerReason });
        if (!triggerReason) return;
        const targets = [...new Set(accountIds.map(String))].filter(id => /^\d+$/.test(id) && !this.isManuallyDisabled(email, id, config));
        if (!targets.length) return;
        const response = this.responseFor(email);
        if (response.strategy === "skip") return;
        if (response.strategy === "reduce-concurrency") {
          // A fixed bucket may be polled repeatedly; commit one action per bucket.
          const adjustment = entry.concurrencyAdjustment;
          if (adjustment?.status === "completed" && adjustment.backend === backend && adjustment.windowStart === point.start
            && (adjustment.fingerprintStatus ?? null) === response.fingerprintStatus && (adjustment.stateKey ?? null) === (response.stateKey ?? null)
            && adjustment.concurrency === response.concurrency) return;
          const mapping = await this.listAccounts(config);
          if (this.stopped || this.dispatchPaused() || !this.accounts.get(email)?.enabled || this.isBlocked(email) || this.isCountBlocked(email)
            || backend !== this.backendIdentity(this.getConfig()) || JSON.stringify(this.responseFor(email)) !== JSON.stringify(response)) return;
          await this.update(email, { concurrencyAdjustment: { id: crypto.randomUUID(), backend, windowStart: point.start,
            ...response, startedAt: new Date(this.now()).toISOString(),
            ...(response.reductionMinutes > 0 ? { restoreAt: new Date(this.now() + response.reductionMinutes * 60_000).toISOString() } : {}),
            finishedAt: null, status: "pending", accountIds: targets, results: {}, triggerReason } });
          await this.applyConcurrencyAdjustment(email, config, mapping.get(email) || []);
          return;
        }
        // Commit ownership before changing remote scheduling, as in restart recovery.
        const startedAt = new Date(this.now()).toISOString();
        const logoutBeforeCooldown = settings.reauthorizeAfterCooldown === true && typeof this.afterPause === "function";
        const cooldownMinutes = response.cooldownMinutes ?? settings.cooldownMinutes;
        const coolingUntil = logoutBeforeCooldown ? null : new Date(this.now() + cooldownMinutes * 60_000).toISOString();
        await this.update(email, { backend, phase: "pausing", resumeAccountIds: targets,
          logoutBeforeCooldown, cooldownMinutes,
          resetRequestId: logoutBeforeCooldown ? crypto.randomUUID() : null, coolingUntil,
          operation: { id: crypto.randomUUID(), startedAt, coolingStartedAt: logoutBeforeCooldown ? null : startedAt,
            until: coolingUntil, cooldownMinutes,
            windowMinutes, windowCount: point.count, threshold: settings.threshold,
            historyCount: history, historyMinutes: grid.historyMinutes, historyThreshold: settings.threshold * 3,
            windowStart: point.start, windowEnd: point.end, triggerReason, fingerprintStatus: response.fingerprintStatus, finishedAt: null } });
        await this.pause(email, config, targets.map(id => ({ id, enabled: true })));
      });
    } catch (error) {
      await this.lock(email, () => this.update(email, { lastError: String(error.message).slice(0, 300) }));
    } finally { this.trigger(); }
  }

  adjustmentPending(entry) { return entry?.concurrencyAdjustment?.status === "pending"; }
  restorationPending(entry) { return Object.values(entry?.concurrencyRestoration?.results || {}).some(r => r.status === 'pending'); }

  manualConcurrencyOverride(email, ids, action) {
    email = email.toLowerCase();
    return this.lock(email, async () => {
      const adjustment = this.accounts.get(email)?.concurrencyAdjustment;
      if (adjustment?.status === "pending" && adjustment.backend === this.backendIdentity(this.getConfig())) {
        await this.update(email, { concurrencyAdjustment: { ...adjustment,
          results: { ...adjustment.results, ...Object.fromEntries(ids.map(id => [String(id), { manual: true }])) } } });
      }
      const restoration = this.accounts.get(email)?.concurrencyRestoration;
      if (restoration?.backend === this.backendIdentity(this.getConfig()) && this.restorationPending(this.accounts.get(email))) {
        const results = { ...restoration.results };
        for (const id of ids.map(String)) if (results[id]?.status === 'pending') results[id] = { ...results[id], status: 'manual', finishedAt: new Date(this.now()).toISOString() };
        await this.update(email, { concurrencyRestoration: { ...restoration, results } });
      }
      return action();
    });
  }

  async applyConcurrencyAdjustment(email, config, records) {
    let entry = this.accounts.get(email), adjustment = entry?.concurrencyAdjustment;
    if (!this.adjustmentPending(entry)) return;
    if (adjustment.backend !== this.backendIdentity(config)) throw new Error("Sub2API 后端已变化，降并发操作等待原后端");
    const response = this.responseFor(email);
    if (!entry.enabled || response.strategy !== "reduce-concurrency" || (adjustment.fingerprintStatus ?? null) !== response.fingerprintStatus
      || (adjustment.stateKey ?? null) !== (response.stateKey ?? null)
      || adjustment.concurrency !== response.concurrency || (adjustment.reductionMinutes ?? 0) !== (response.reductionMinutes ?? 0)
      || adjustment.restoreAt && Date.parse(adjustment.restoreAt) <= this.now()) {
      await this.update(email, { concurrencyAdjustment: { ...adjustment, status: "canceled", finishedAt: new Date(this.now()).toISOString() }, lastError: null });
      if (entry.enabled) this.onNeedCounts();
      return;
    }
    if (this.isCountBlocked(email)) return;
    for (const id of adjustment.accountIds) {
      if (this.stopped || this.dispatchPaused() || this.isBlocked(email) || this.isCountBlocked(email)
        || this.backendIdentity(this.getConfig()) !== adjustment.backend) return;
      if (Object.hasOwn(adjustment.results, id)) continue;
      const record = records.find(record => String(record.id) === id);
      let result = { skipped: true };
      if (record?.enabled === true && record.canCount !== false && !this.isManuallyDisabled(email, id, config)) {
        // The integration serializes with manual edits and fingerprint policies.
        if (JSON.stringify(this.responseFor(email)) !== JSON.stringify(response)) return;
        const existing = this.accounts.get(email)?.concurrencyRestoration;
        // A committed write may have lost its response. Preserve the original
        // baseline instead of treating the reduced value as a new baseline.
        const prior = existing?.id === adjustment.id && existing.results[id]?.status === 'pending' ? existing.results[id] : null;
        result = await this.reduceConcurrency(email, config, id, adjustment.concurrency, response, async intent => {
          if (!adjustment.restoreAt || intent.value === intent.previous) return;
          const saved = this.accounts.get(email)?.concurrencyRestoration;
          const restoration = saved?.id === adjustment.id ? saved : { id: adjustment.id, backend: adjustment.backend, results: {} };
          await this.update(email, { concurrencyRestoration: { ...restoration,
            results: { ...restoration.results, [id]: { ...intent, previous: prior?.previous ?? intent.previous, until: adjustment.restoreAt, status: 'pending' } } } });
        }, prior);
      }
      adjustment = { ...adjustment, results: { ...adjustment.results, [id]: result } };
      await this.update(email, { concurrencyAdjustment: adjustment });
    }
    await this.update(email, { concurrencyAdjustment: { ...adjustment, status: "completed", finishedAt: new Date(this.now()).toISOString() }, lastError: null });
    this.onChange();
    this.onNeedCounts();
  }

  async reduceConcurrency(email, config, id, concurrency, expectedResponse, prepare = async () => {}, prior) {
    const response = await this.request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`);
    if (this.stopped || this.dispatchPaused() || this.isBlocked(email) || this.isCountBlocked(email)
      || this.backendIdentity(config) !== this.backendIdentity(this.getConfig())
      || expectedResponse && JSON.stringify(this.responseFor(email)) !== JSON.stringify(expectedResponse)) throw new Error("账号过载处理状态已变化，等待重试");
    const account = response?.data || response;
    const previous = account?.concurrency;
    if (!Number.isInteger(previous) || previous < 0 || previous > 10000) throw new Error("号池账号并发值不可用，等待重试");
    if (prior && previous !== prior.previous && previous !== prior.value) return { skipped: true };
    const value = Math.min(previous, concurrency);
    if (value !== previous) {
      await prepare({ previous, value });
      await this.request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ concurrency: value }) });
    }
    return { previous: prior?.previous ?? previous, value };
  }

  async restoreConcurrencyAdjustment(email, config, records) {
    let entry = this.accounts.get(email), restoration = entry?.concurrencyRestoration;
    let changed = false;
    if (!this.restorationPending(entry)) return;
    if (restoration.backend !== this.backendIdentity(config)) throw new Error('Sub2API 后端已变化，恢复并发等待原后端');
    for (const [id, intent] of Object.entries(restoration.results)) {
      if (intent.status !== 'pending' || Date.parse(intent.until) > this.now()) continue;
      if (this.stopped || this.dispatchPaused() || this.isBlocked(email)) return;
      if (this.isCountBlocked(email)) throw new Error('账号检查暂停，恢复并发等待重试');
      if (!records.some(r => String(r.id) === id && r.enabled && r.canCount !== false) || this.isManuallyDisabled(email, id, config)) {
        throw new Error('号池账号暂不可恢复并发，等待重试');
      }
      const result = await this.restoreConcurrency(email, config, id, intent, async patch => {
        restoration = { ...restoration, results: { ...restoration.results, [id]: { ...intent, ...patch } } };
        await this.update(email, { concurrencyRestoration: restoration });
      });
      restoration = { ...restoration, results: { ...restoration.results, [id]: { ...intent, ...result, finishedAt: new Date(this.now()).toISOString() } } };
      const finished = !Object.values(restoration.results).some(r => r.status === 'pending');
      await this.update(email, { concurrencyRestoration: restoration, lastError: null,
        ...(finished ? { lastResumedAt: new Date(this.now()).toISOString() } : {}) });
      changed = true;
    }
    if (changed) this.onChange();
  }

  async restoreConcurrency(email, config, id, intent) {
    const response = await this.request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`);
    if (this.stopped || this.dispatchPaused() || this.isBlocked(email) || this.isCountBlocked(email)
      || this.backendIdentity(config) !== this.backendIdentity(this.getConfig())) throw new Error('恢复并发状态已变化，等待重试');
    const current = (response?.data || response)?.concurrency;
    if (!Number.isInteger(current) || current < 0 || current > 10000) throw new Error('号池账号并发值不可用，等待重试');
    if (current === intent.previous) return { status: 'restored' };
    if (current !== intent.value) return { status: 'superseded' };
    await this.request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ concurrency: intent.previous }) });
    return { status: 'restored' };
  }

  async pause(email, config, records) {
    const entry = this.accounts.get(email);
    for (const id of entry.resumeAccountIds || []) {
      if (this.stopped || this.isBlocked(email) || this.backendIdentity(this.getConfig()) !== entry.backend) return;
      const record = records.find(record => String(record.id) === id);
      if (!record || record.enabled === false) continue;
      await this.setSchedulable(config, id, false);
    }
    if (this.stopped || this.isBlocked(email) || this.backendIdentity(this.getConfig()) !== entry.backend) return;
    if (entry.logoutBeforeCooldown && entry.enabled && !entry.restrictionPaused && typeof this.afterPause === "function") {
      if (this.getSettings(email).reauthorizeAfterCooldown !== true) {
        if (!entry.coolingUntil) {
          // No reset owns this pause yet. Invalidate its pending logout request
          // and give the ordinary cooldown a real, restart-safe deadline.
          const now = this.now(), coolingStartedAt = new Date(now).toISOString();
          const coolingUntil = new Date(now + entry.cooldownMinutes * 60_000).toISOString();
          await this.update(email, { phase: "cooling", lastError: null, logoutBeforeCooldown: false, resetRequestId: null, coolingUntil,
            ...(entry.operation ? { operation: { ...entry.operation, until: coolingUntil, coolingStartedAt } } : {}) });
        }
        return;
      }
      const result = this.afterPause(email, { id: entry.resetRequestId, backend: entry.backend,
        cooldownMinutes: entry.cooldownMinutes, logoutBeforeCooldown: true });
      await this.update(email, { phase: result.resumeAt ? "cooling" : "logging_out",
        ...(result.resumeAt ? { coolingUntil: result.resumeAt,
          ...(entry.operation ? { operation: { ...entry.operation, until: result.resumeAt,
            coolingStartedAt: result.logoutCompletedAt || entry.operation.coolingStartedAt || null } } : {}) } : {}), lastError: result.error || null });
    } else await this.update(email, { phase: "cooling", lastError: null });
  }

  async resume(email, config, records) {
    const previous = this.accounts.get(email);
    if (previous.enabled && !previous.restrictionPaused && this.getSettings(email).reauthorizeAfterCooldown === true
      && Date.parse(previous.coolingUntil) <= this.now()) {
      const id = previous.resetRequestId || `${previous.backend}:${previous.coolingUntil}`;
      if (!previous.resetRequestId) await this.update(email, { resetRequestId: id });
      // This callback must only inspect/schedule work, never await the account
      // lock: credential completion takes the locks in the opposite order.
      const result = this.beforeResume(email, { id, backend: previous.backend });
      if (result.status !== "completed") {
        await this.update(email, { phase: "refreshing", lastError: result.error || null });
        return;
      }
    }
    if (previous.resumeAccountIds.some(id => records.some(record => String(record.id) === id))) {
      await this.onResume(email, { id: previous.operation?.id || `${previous.backend}:${previous.coolingUntil}`, backend: previous.backend, manual: false });
    }
    let entry = await this.update(email, { phase: "resuming" });
    for (const id of [...entry.resumeAccountIds]) {
      if (this.stopped || this.isBlocked(email) || this.backendIdentity(this.getConfig()) !== entry.backend) return;
      const record = records.find(record => String(record.id) === id);
      if (record && record.enabled !== true) await this.setSchedulable(config, id, true);
      const remaining = entry.resumeAccountIds.filter(item => item !== id);
      entry = await this.update(email, { resumeAccountIds: remaining, ...(remaining.length ? {} : { phase: "idle", coolingUntil: null, lastResumedAt: new Date(this.now()).toISOString(), windowCount: 0, lastError: null,
        operation: this.finishOperation(entry.operation, "completed", previous.enabled ? "automatic" : "disabled") }) });
    }
    await this.update(email, { phase: "idle", coolingUntil: null, lastResumedAt: new Date(this.now()).toISOString(), windowCount: 0, lastError: null,
      operation: this.finishOperation(entry.operation, "completed", previous.enabled ? "automatic" : "disabled") });
    // The pause intent is cleared first, so shared statistics can fill the
    // missed fixed buckets without immediately re-cooling from old errors.
    this.onNeedCounts();
  }

  finishOperation(operation, status, completionReason) {
    if (!operation || operation.finishedAt) return operation || null;
    const at = new Date(this.now()).toISOString();
    return { ...operation, status, completionReason, finishedAt: at, resumedAt: status === "completed" ? at : null };
  }

  async setSchedulable(config, id, enabled) {
    await this.request(config, `/api/v1/admin/accounts/${encodeURIComponent(id)}/schedulable`, { method: "POST", body: JSON.stringify({ schedulable: enabled }) });
    this.onChange();
  }

  async stop() {
    this.stopped = true;
    this.clearTimer(this.timer);
    await this.running?.catch(() => {});
    await Promise.allSettled([...this.locks.values()]);
    await this.writePromise.catch(() => {});
  }
}

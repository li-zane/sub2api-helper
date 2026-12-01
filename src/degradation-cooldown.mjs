import { OverloadCooldown } from "./overload-cooldown.mjs";
import crypto from "node:crypto";
import { degradationCooldownApplies } from "../shared/degradation-cooldown-settings.mjs";

function cooldownCount(entry) {
  if (Number.isSafeInteger(entry?.cooldownCount) && entry.cooldownCount >= 0) return entry.cooldownCount;
  // Older state retains only the most recent accepted cooldown.
  return entry?.lastRoundId ? 1 : 0;
}

// Reuse durable pause ownership, partial-write recovery and deadline scheduling.
// Detection policy and captured re-login timing stay separate from overload.
export class DegradationCooldown extends OverloadCooldown {
  constructor({ getRule, getValidity, canStart = () => true, sharedLock, prepareRelogin = () => ({ status: "pending", error: "会话重建尚未就绪" }), ...options }) {
    super({ ...options, retryBlocked: true,
      isBlocked: email => { const config = options.getConfig(); return !config?.baseUrl || !config?.adminApiKey || options.isBlocked?.(email); },
      getSettings: () => ({ windowMinutes: 15, threshold: 1, cooldownMinutes: getRule().cooldownMinutes }) });
    Object.assign(this, { getRule, getValidity, canStart, prepareRelogin });
    if (sharedLock) this.lock = sharedLock;
  }

  async load() {
    await super.load();
    let migrated = false;
    for (const entry of this.accounts.values()) {
      const count = cooldownCount(entry);
      if (entry.cooldownCount !== count) { entry.cooldownCount = count; migrated = true; }
    }
    if (migrated) await this.persist();
  }

  snapshot(email) {
    const entry = this.accounts.get(String(email).toLowerCase());
    const count = cooldownCount(entry), maxCooldownCount = this.getRule().maxCooldownCount ?? 0;
    return { paused: this.isPaused(email), phase: entry?.phase || "idle", coolingUntil: entry?.coolingUntil || null,
      startedAt: entry?.operation?.startedAt || null, cooldownMinutes: entry?.cooldownMinutes || null,
      validity: entry?.validity || null, lastError: entry?.lastError || null, cooldownCount: count, maxCooldownCount,
      reloginEnabled: entry?.reloginEnabled === true, reloginTiming: entry?.reloginTiming || "end",
      reloginCompletedAt: entry?.reloginCompletedAt || null,
      limitReached: maxCooldownCount > 0 && count >= maxCooldownCount };
  }

  ownsPoolPause(id, config) {
    const backend = this.backendIdentity(config);
    return [...this.accounts.values()].some(entry => entry.backend === backend && entry.resumeAccountIds?.includes(String(id)));
  }

  async observeVerdict(email, round) {
    email = email.toLowerCase();
    if (round?.status !== "mismatch" || !round.id) return;
    try {
      await this.lock(email, async () => {
        const config = this.getConfig(), backend = this.backendIdentity(config);
        const previous = this.accounts.get(email);
        const eligible = () => !this.stopped && !this.dispatchPaused() && !this.isBlocked(email) && this.canStart(email)
          && degradationCooldownApplies(this.getRule(), this.getValidity(email))
          && !this.snapshot(email).limitReached
          && backend === this.backendIdentity(this.getConfig()) && round.backend === backend;
        if (!eligible() || previous?.resumeAccountIds?.length || previous?.lastRoundId === round.id) return;
        const mapping = await this.listAccounts(config);
        if (!eligible()) return;
        const rule = this.getRule(), validity = this.getValidity(email);
        const records = (mapping.get(email) || []).filter(record => record.enabled === true && record.canCount !== false);
        const targets = [...new Set(records.map(record => String(record.id)))].filter(id => /^\d+$/.test(id));
        if (!targets.length) return;
        const startedAt = new Date(this.now()).toISOString();
        const until = new Date(this.now() + rule.cooldownMinutes * 60_000).toISOString();
        await this.update(email, { enabled: true, backend, validity, lastRoundId: round.id, phase: "pausing",
          resumeAccountIds: targets, coolingUntil: until, cooldownMinutes: rule.cooldownMinutes, lastError: null,
          reloginEnabled: rule.reloginEnabled === true, reloginTiming: rule.reloginTiming || "end",
          resetRequestId: rule.reloginEnabled ? crypto.randomUUID() : null, reloginCompletedAt: null,
          cooldownCount: Math.min(Number.MAX_SAFE_INTEGER, cooldownCount(previous) + 1),
          operation: { id: round.id, startedAt, until, cooldownMinutes: rule.cooldownMinutes, finishedAt: null } });
        await this.pause(email, config, records);
      });
    } catch (error) {
      await this.lock(email, () => this.update(email, { lastError: String(error.message).slice(0, 300) }));
    } finally { this.trigger(); }
  }

  // The callback only inspects/schedules the durable session-reset workflow.
  // Never await the account lock while holding the shared scheduling lock.
  async ensureRelogin(email) {
    const entry = this.accounts.get(email);
    if (!entry?.reloginEnabled || entry.reloginCompletedAt) return true;
    const result = this.prepareRelogin(email, { id: entry.resetRequestId, backend: entry.backend });
    if (result.status === "completed") {
      await this.completeReloginLocked(email, entry.resetRequestId);
      return true;
    }
    await this.update(email, { phase: "refreshing", lastError: result.error || null });
    return false;
  }

  async completeReloginLocked(email, requestId) {
    const entry = this.accounts.get(email);
    if (!requestId || entry?.resetRequestId !== requestId || !entry.resumeAccountIds?.length) return;
    await this.update(email, { reloginCompletedAt: entry.reloginCompletedAt || new Date(this.now()).toISOString(), phase: "cooling", lastError: null });
  }

  async pause(email, config, records) {
    await super.pause(email, config, records);
    if (this.stopped || this.isBlocked(email) || this.dispatchPaused()) return;
    const entry = this.accounts.get(email);
    if (entry?.phase === "cooling" && entry.reloginTiming === "start") await this.ensureRelogin(email);
  }

  async resume(email, config, records) {
    if (!await this.ensureRelogin(email)) return;
    await super.resume(email, config, records);
  }

  // Called inside the shared scheduling lock, before a manual pool write.
  async manualOverrideLocked(email, ids) {
    email = email.toLowerCase();
    const entry = this.accounts.get(email);
    if (!entry || entry.backend !== this.backendIdentity(this.getConfig())) return;
    const removed = new Set(ids.map(String));
    const remaining = (entry.resumeAccountIds || []).filter(id => !removed.has(id));
    await this.update(email, { resumeAccountIds: remaining, ...(remaining.length ? {} : { phase: "idle", coolingUntil: null }), lastError: null });
    this.onChange();
  }
}

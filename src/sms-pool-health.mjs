import fs from "node:fs/promises";
import crypto from "node:crypto";
import { writePrivateJsonAtomic } from "./account-history.mjs";
import { smsPoolKey } from "./sms-pool-policy.mjs";

export const SMS_POOL_HEALTH_VERSION = 1;
export const DEFAULT_SMS_POOL_COOLDOWN_MS = 30 * 60_000;
export const DEFAULT_SMS_POOL_HEALTH_WINDOW_MS = 6 * 60 * 60_000;

function validScope(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validTime(value) {
  return Number.isFinite(value) && value >= 0;
}

function normalizeRecord(value, now) {
  const parts = String(value?.key || "").split("|");
  if (!value || typeof value !== "object" || !validScope(value.scope) || parts.length !== 3 || !smsPoolKey({
    service: parts[0], country: parts[1], providerId: parts[2],
  })) return null;
  const failures = Number.isSafeInteger(value.failures) && value.failures > 0 ? value.failures : 0;
  const lastFailureAt = validTime(value.lastFailureAt) ? value.lastFailureAt : 0;
  const blockedUntil = validTime(value.blockedUntil) ? value.blockedUntil : 0;
  const seenOrders = Array.isArray(value.seenOrders)
    ? [...new Set(value.seenOrders.filter(order => typeof order === "string" && order.length > 0 && order.length <= 128))].slice(-200)
    : [];
  const outcomes = Array.isArray(value.outcomes) ? value.outcomes.filter(item => item && /^[a-f0-9]{64}$/.test(item.id)
    && validTime(item.at) && ["rejected", "timeout", "received", "verified"].includes(item.result)).slice(-200) : [];
  if (!failures && blockedUntil <= now && !seenOrders.length && !outcomes.length) return null;
  return { scope: value.scope, key: value.key, failures, lastFailureAt, blockedUntil, seenOrders, outcomes };
}

function normalizeDocument(value, now) {
  if (!value || value.version !== SMS_POOL_HEALTH_VERSION || !Array.isArray(value.records) || value.records.length > 10_000) throw new Error("接码号池记录格式错误");
  const records = value.records.map(item => normalizeRecord(item, now));
  if (records.some(record => !record)) throw new Error("接码号池记录格式错误");
  return { version: SMS_POOL_HEALTH_VERSION, records };
}

export function smsPoolHealthScope(apiKey, service) {
  return crypto.createHash("sha256").update(`${apiKey || ""}\0${String(service || "dr").trim().toLowerCase()}`).digest("hex");
}

export class SmsPoolHealth {
  constructor(filePath, { now = Date.now, cooldownMs = DEFAULT_SMS_POOL_COOLDOWN_MS, windowMs = DEFAULT_SMS_POOL_HEALTH_WINDOW_MS } = {}) {
    this.filePath = filePath;
    this.now = now;
    this.cooldownMs = cooldownMs;
    this.windowMs = windowMs;
    this.records = new Map();
    this.write = Promise.resolve();
    this.loadError = null;
  }

  async load() {
    this.loadError = null;
    try {
      const value = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      const document = normalizeDocument(value, this.now());
      this.records = new Map(document.records.map(record => [record.scope + ":" + record.key, record]));
      this.prune();
    } catch (error) {
      if (error.code !== "ENOENT") this.loadError = "接码号池记录读取失败，已停止自动购买，请检查 sms-pool-health.json";
    }
  }

  prune() {
    const now = this.now();
    const cutoff = now - this.windowMs;
    for (const [id, record] of this.records) {
      record.outcomes = (record.outcomes || []).filter(outcome => outcome.at >= cutoff);
      if (record.blockedUntil <= now && record.lastFailureAt < cutoff && !record.outcomes.length) this.records.delete(id);
    }
  }

  excluded(scope) {
    if (this.loadError) throw new Error(this.loadError);
    if (!validScope(scope)) return [];
    const now = this.now();
    const cutoff = now - this.windowMs;
    const result = [];
    for (const record of this.records.values()) {
      if (record.scope !== scope) continue;
      if (record.lastFailureAt < cutoff && record.blockedUntil <= now) continue;
      if (record.blockedUntil > now) result.push(record.key);
    }
    return result;
  }

  record(scope, route, message, limit) {
    const key = smsPoolKey(route);
    const order = String(route?.requestId || "");
    if (this.loadError || !validScope(scope) || !key || !order || order.length > 128) return null;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error("单个号池失败排除阈值必须为 1 到 10 的整数");
    this.prune();
    const id = scope + ":" + key;
    const now = this.now();
    let record = this.records.get(id);
    if (!record || now - record.lastFailureAt > this.windowMs) {
      record = { scope, key, failures: 0, lastFailureAt: 0, blockedUntil: 0, seenOrders: [], outcomes: record?.outcomes || [] };
      this.records.set(id, record);
    }
    if (record.seenOrders.includes(order)) return null;
    record.seenOrders = [...record.seenOrders, order].slice(-200);
    record.failures += 1;
    record.lastFailureAt = now;
    const immediate = /voip_phone_disallowed/i.test(String(message || ""));
    if (immediate || record.failures >= limit) record.blockedUntil = now + this.cooldownMs;
    this.outcome(scope, route, "rejected", false);
    void this.persist().catch(() => {});
    return { key, count: record.failures, limit, immediate, excluded: immediate || record.failures >= limit, blockedUntil: record.blockedUntil };
  }

  outcome(scope, route, result, save = true) {
    const key = smsPoolKey(route), order = String(route?.requestId || "");
    if (this.loadError || !validScope(scope) || !key || !order || order.length > 128 || !["rejected", "timeout", "received", "verified"].includes(result)) return;
    const id = scope + ":" + key, at = this.now();
    const record = this.records.get(id) || { scope, key, failures: 0, lastFailureAt: at, blockedUntil: 0, seenOrders: [], outcomes: [] };
    this.records.set(id, record);
    const orderId = crypto.createHash("sha256").update(order).digest("hex");
    const previous = record.outcomes?.find(item => item.id === orderId);
    // A receipt can advance to verified or an explicit number rejection.
    // Late timeout callbacks must not downgrade a code that already arrived.
    if (previous && (previous.result === "verified" || previous.result === result
      || previous.result === "received" && result === "timeout")) return;
    record.outcomes = [...(record.outcomes || []).filter(item => item.id !== orderId), { id: orderId, at, result }].slice(-200);
    if (save) void this.persist().catch(() => {});
  }

  quality(scope) {
    if (this.loadError) throw new Error(this.loadError);
    this.prune();
    const result = {};
    for (const record of this.records.values()) {
      if (record.scope !== scope) continue;
      const verified = record.outcomes.filter(item => item.result === "verified").length;
      const failed = record.outcomes.filter(item => item.result === "rejected" || item.result === "timeout").length;
      // Keep the existing order for small samples. A Beta(1,1) prior stops a
      // single success/failure from dominating supplier rank and price.
      if (verified + failed >= 3) result[record.key] = { verified, failed };
    }
    return result;
  }

  persist() {
    const document = structuredClone({ version: SMS_POOL_HEALTH_VERSION, records: [...this.records.values()] });
    const work = this.write.catch(() => {}).then(() => writePrivateJsonAtomic(this.filePath, document));
    this.write = work;
    return work;
  }
}

export function rankSmsOffersByQuality(offers, service, quality = {}) {
  const score = offer => {
    const record = quality?.[smsPoolKey({ ...offer, service })];
    if (!record || !Number.isSafeInteger(record.verified) || record.verified < 0 || !Number.isSafeInteger(record.failed) || record.failed < 0
      || record.verified + record.failed < 3) return 0.5;
    return (record.verified + 1) / (record.verified + record.failed + 2);
  };
  // Stable sorting preserves rank, price, and stock as the tie-breakers.
  return [...offers].sort((a, b) => score(b) - score(a));
}

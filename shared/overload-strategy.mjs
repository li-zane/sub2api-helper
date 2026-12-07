export const DEFAULT_OVERLOAD_STRATEGY = Object.freeze({ strategy: "cooldown", concurrency: 1 });
export const FINGERPRINT_STRATEGY_LABELS = Object.freeze({ match: "未降智", mismatch: "已降智", unknown: "无有效检测结论" });
export const OVERLOAD_STATE_LABELS = Object.freeze({ mismatchedLongTerm: "降智长效", matchedLongTerm: "不降智长效", mismatchedRotation: "降智轮转", matchedRotation: "不降智轮转" });

export function defaultOverloadSettings(value = {}) {
  const { stateConcurrencies, stateEnabled, stateStrategies, ...settings } = value;
  // Retired global groups stay on disk for compatibility. Only saved PlanType
  // groups can override the default action shown in task settings.
  if (stateConcurrencies || stateStrategies) {
    // Group rules already superseded these older type switches.
    delete settings.longTerm;
    delete settings.rotating;
  }
  return settings;
}

export function stateStrategiesFor(settings = {}) {
  if (settings.stateStrategies) return structuredClone(settings.stateStrategies);
  const caps = stateConcurrenciesFor(settings);
  return Object.fromEntries(Object.keys(OVERLOAD_STATE_LABELS).map(key => {
    const legacy = settings.strategy === "by-fingerprint" ? (settings.fingerprintStrategies || defaultFingerprintStrategies())[key.startsWith("mismatched") ? "mismatch" : "match"] : settings;
    return [key, {
      enabled: settings.stateEnabled?.[key] !== false,
      strategy: settings.stateConcurrencies ? "reduce-concurrency" : legacy.strategy === "reduce-concurrency" ? "reduce-concurrency" : "cooldown",
      concurrency: settings.stateConcurrencies ? caps[key] : legacy.concurrency ?? 1,
      cooldownMinutes: settings.cooldownMinutes ?? 60,
      ...(Object.hasOwn(legacy, "reductionMinutes") ? { reductionMinutes: legacy.reductionMinutes } : {}),
    }];
  }));
}

export function normalizeStateStrategies(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("过载四组处理策略格式无效");
  return Object.fromEntries(Object.entries(OVERLOAD_STATE_LABELS).map(([key, label]) => {
    const rule = value[key];
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || typeof rule.enabled !== "boolean") throw new Error(`过载${label}开关必须是布尔值`);
    if (!["cooldown", "reduce-concurrency"].includes(rule.strategy)) throw new Error(`过载${label}处理方式必须为冷却或降低并发`);
    const normalized = normalizeOverloadStrategy({ strategy: rule.strategy, ...(Object.hasOwn(rule, "concurrency") ? { concurrency: rule.concurrency } : {}) });
    const raw = rule.cooldownMinutes ?? 60, cooldownMinutes = Number(raw);
    if (!["number", "string"].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(cooldownMinutes) || cooldownMinutes < 1 || cooldownMinutes > 43200) throw new Error(`过载${label}冷却时长必须是 1 到 43200 分钟的整数`);
    let duration = {};
    if (Object.hasOwn(rule, "reductionMinutes")) {
      const raw = rule.reductionMinutes, reductionMinutes = Number(raw);
      if (!["number", "string"].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(reductionMinutes) || reductionMinutes < 0 || reductionMinutes > 43200) throw new Error(`过载${label}降并发时长必须是 0 到 43200 分钟的整数`);
      duration = { reductionMinutes };
    }
    return [key, { enabled: rule.enabled, strategy: normalized.strategy, concurrency: normalized.concurrency, cooldownMinutes, ...duration }];
  }));
}

export function normalizeStateEnabled(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("过载四组启用开关格式无效");
  return Object.fromEntries(Object.entries(OVERLOAD_STATE_LABELS).map(([key, label]) => {
    const enabled = Object.hasOwn(value, key) ? value[key] : true;
    if (typeof enabled !== "boolean") throw new Error(`过载${label}开关必须是布尔值`);
    return [key, enabled];
  }));
}

export function normalizeStateConcurrencies(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("过载四组并发策略格式无效");
  return Object.fromEntries(Object.entries(OVERLOAD_STATE_LABELS).map(([key, label]) => {
    const raw = value[key], number = Number(raw);
    if (!["number", "string"].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(number) || number < 1 || number > 10000)
      throw new Error(`过载${label}并发必须是 1 到 10000 的整数`);
    return [key, number];
  }));
}

export function stateConcurrenciesFor(settings = {}) {
  if (settings.stateConcurrencies) return { ...settings.stateConcurrencies };
  const cap = status => settings.strategy === "reduce-concurrency" ? settings.concurrency ?? 1
    : settings.strategy === "by-fingerprint" && settings.fingerprintStrategies?.[status]?.strategy === "reduce-concurrency" ? settings.fingerprintStrategies[status].concurrency
    : status === "match" ? 4 : 1;
  return { mismatchedLongTerm: cap("mismatch"), matchedLongTerm: cap("match"), mismatchedRotation: cap("mismatch"), matchedRotation: cap("match") };
}

export function defaultFingerprintStrategies() {
  return { match: { strategy: "reduce-concurrency", concurrency: 4 }, mismatch: { strategy: "reduce-concurrency", concurrency: 1 }, unknown: { strategy: "cooldown", concurrency: 1 } };
}

export function normalizeOverloadStrategy(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("过载处理策略格式无效");
  const strategy = Object.hasOwn(value, "strategy") ? value.strategy : "cooldown";
  if (!["cooldown", "reduce-concurrency", "by-fingerprint"].includes(strategy)) throw new Error("过载处理策略必须为冷却、降低并发或按降智状态处理");
  const raw = Object.hasOwn(value, "concurrency") ? value.concurrency : 1;
  const concurrency = Number(raw);
  if (!["number", "string"].includes(typeof raw) || !String(raw).trim() || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10000)
    throw new Error("过载目标并发必须是 1 到 10000 的整数");
  const normalized = { strategy, concurrency };
  if (Object.hasOwn(value, "stateConcurrencies")) normalized.stateConcurrencies = normalizeStateConcurrencies(value.stateConcurrencies);
  if (Object.hasOwn(value, "stateEnabled")) normalized.stateEnabled = normalizeStateEnabled(value.stateEnabled);
  if (Object.hasOwn(value, "stateStrategies")) normalized.stateStrategies = normalizeStateStrategies(value.stateStrategies);
  if (strategy === "by-fingerprint" || Object.hasOwn(value, "fingerprintStrategies")) {
    const rules = Object.hasOwn(value, "fingerprintStrategies") ? value.fingerprintStrategies : defaultFingerprintStrategies();
    if (!rules || typeof rules !== "object" || Array.isArray(rules)) throw new Error("过载降智分支策略格式无效");
    normalized.fingerprintStrategies = Object.fromEntries(Object.keys(FINGERPRINT_STRATEGY_LABELS).map(key => {
      const rule = rules[key];
      if (!rule || !["cooldown", "reduce-concurrency"].includes(rule.strategy)) throw new Error(`过载${FINGERPRINT_STRATEGY_LABELS[key]}策略必须为冷却或降低并发`);
      return [key, normalizeOverloadStrategy({ strategy: rule.strategy, ...(Object.hasOwn(rule, "concurrency") ? { concurrency: rule.concurrency } : {}) })];
    }));
  }
  return normalized;
}

export function resolveOverloadStrategy(settings, status, validity) {
  if (settings.stateStrategies) {
    const prefix = status === "match" ? "matched" : status === "mismatch" ? "mismatched" : null;
    const suffix = validity === "长效" ? "LongTerm" : validity === "轮转" ? "Rotation" : null;
    const stateKey = prefix && suffix ? prefix + suffix : null;
    if (stateKey) {
      const rule = settings.stateStrategies[stateKey];
      if (rule) return { strategy: rule.enabled ? rule.strategy : "skip", concurrency: rule.concurrency, cooldownMinutes: rule.cooldownMinutes,
        ...(Object.hasOwn(rule, "reductionMinutes") ? { reductionMinutes: rule.reductionMinutes } : {}), fingerprintStatus: status, validity, stateKey };
    }
    return resolveOverloadStrategy(Object.fromEntries(Object.entries(settings).filter(([key]) => !["stateStrategies", "stateConcurrencies", "stateEnabled"].includes(key))), status, validity);
  }
  if (settings.stateConcurrencies) {
    const prefix = status === "match" ? "matched" : status === "mismatch" ? "mismatched" : null;
    const suffix = validity === "长效" ? "LongTerm" : validity === "轮转" ? "Rotation" : null;
    const stateKey = prefix && suffix ? prefix + suffix : null;
    return { strategy: stateKey && settings.stateEnabled?.[stateKey] !== false ? "reduce-concurrency" : "skip", concurrency: stateKey ? settings.stateConcurrencies[stateKey] : null,
      fingerprintStatus: prefix ? status : "unknown", validity: suffix ? validity : null, stateKey };
  }
  if (settings.strategy !== "by-fingerprint") return { strategy: settings.strategy || "cooldown", concurrency: settings.concurrency ?? 1, fingerprintStatus: null };
  const fingerprintStatus = ["match", "mismatch"].includes(status) ? status : "unknown";
  return { ...(settings.fingerprintStrategies || defaultFingerprintStrategies())[fingerprintStatus], fingerprintStatus };
}

export const DEFAULT_PROXY_REUSE_COOLDOWN = Object.freeze({ enabled: false, days: 3, degradedExtraDays: 3 });

export function normalizeProxyReuseCooldown(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('IP 使用冷却设置必须是对象');
  const next = { ...DEFAULT_PROXY_REUSE_COOLDOWN, ...value };
  if (typeof next.enabled !== 'boolean') throw Error('IP 使用冷却开关必须为布尔值');
  for (const key of ['days', 'degradedExtraDays']) {
    if (!Number.isSafeInteger(next[key]) || next[key] < 0 || next[key] > 3650) throw Error('IP 使用冷却天数必须是 0–3650 的整数');
  }
  return Object.fromEntries(Object.keys(DEFAULT_PROXY_REUSE_COOLDOWN).map(key => [key, next[key]]));
}

export function proxyReuseCooldown(settings, usage = {}, now = Date.now()) {
  const last = Date.parse(usage.lastUsedAt);
  const extraDays = usage.degraded === true ? settings.degradedExtraDays : 0;
  const until = Number.isFinite(last) ? last + (settings.days + extraDays) * 86400000 : null;
  return { enabled: settings.enabled, paused: settings.enabled && until !== null && until > now,
    lastUsedAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
    availableAt: settings.enabled && until !== null ? new Date(until).toISOString() : null,
    days: settings.days, extraDays, degraded: usage.degraded === true };
}

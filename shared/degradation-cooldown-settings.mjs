export const DEFAULT_DEGRADATION_COOLDOWN = Object.freeze({ enabled: false, longTerm: false, rotating: false, cooldownMinutes: 60, maxCooldownCount: 0, reloginEnabled: false, reloginTiming: "end" });

export function normalizeDegradationCooldown(value = {}) {
  const invalid = message => Object.assign(new Error(message), { status: 400 });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("降智冷却设置必须为对象");
  const settings = { ...DEFAULT_DEGRADATION_COOLDOWN, ...value };
  for (const field of ["enabled", "longTerm", "rotating", "reloginEnabled"]) {
    if (typeof settings[field] !== "boolean") throw invalid("降智冷却开关必须为布尔值");
  }
  const raw = settings.cooldownMinutes, minutes = Number(raw);
  if (typeof raw === "boolean" || raw === null || String(raw).trim() === "" || !Number.isInteger(minutes) || minutes < 1 || minutes > 43200) {
    throw invalid("降智冷却时长必须为 1–43200 分钟的整数");
  }
  const countRaw = settings.maxCooldownCount, maxCooldownCount = Number(countRaw);
  if (!["number", "string"].includes(typeof countRaw) || String(countRaw).trim() === "" || !Number.isSafeInteger(maxCooldownCount) || maxCooldownCount < 0) {
    throw invalid("最大降智冷却次数必须为非负安全整数（0 表示不限次数）");
  }
  if (!["start", "end"].includes(settings.reloginTiming)) throw invalid("降智冷却重登时机必须为开始时或结束后");
  return { enabled: settings.enabled, longTerm: settings.longTerm, rotating: settings.rotating, cooldownMinutes: minutes, maxCooldownCount,
    reloginEnabled: settings.reloginEnabled, reloginTiming: settings.reloginTiming };
}

export function degradationCooldownApplies(settings, validity) {
  return settings.enabled && (validity === "长效" && settings.longTerm || validity === "轮转" && settings.rotating);
}

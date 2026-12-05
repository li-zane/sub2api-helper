// Task settings are shared across browsers. Submit only edited values so an
// unchanged field cannot overwrite a newer server value from another editor.
function settingsPatch(next, previous, nested) {
  const patch = {};
  for (const [key, value] of Object.entries(next)) {
    if (nested.includes(key)) {
      const changed = Object.fromEntries(Object.entries(value).filter(([field, entry]) => JSON.stringify(entry) !== JSON.stringify(previous[key]?.[field])));
      if (Object.keys(changed).length) patch[key] = changed;
    } else if (JSON.stringify(value) !== JSON.stringify(previous[key])) patch[key] = value;
  }
  return patch;
}

export function taskSettingsPatch(next, previous) {
  const patch = settingsPatch(next, previous, ["monitoring", "webSessionMonitor", "overloadAutoCooldown", "proxyRotation", "proxyReuseCooldown"]);
  for (const field of ["stateConcurrencies", "stateEnabled"]) {
    if (patch.overloadAutoCooldown?.[field] && previous.overloadAutoCooldown?.[field]) {
      patch.overloadAutoCooldown[field] = Object.fromEntries(Object.entries(patch.overloadAutoCooldown[field]).filter(([key, value]) => value !== previous.overloadAutoCooldown[field][key]));
    }
  }
  return patch;
}

export function fingerprintSettingsPatch(next, previous) {
  return settingsPatch(next, previous, ["matchedConcurrency", "matchedPriority", "testSequence", "precheck", "degradationCooldown"]);
}

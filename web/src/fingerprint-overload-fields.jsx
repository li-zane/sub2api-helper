import React from "react";
import { OVERLOAD_STATE_LABELS } from "../../shared/overload-strategy.mjs";

export function FingerprintOverloadFields({ value, onChange, disabled = false, errors = {}, onInputRef = () => {}, planLabel = '' }) {
  const update = (key, field, next, badInput = false) => onChange({ ...value, [key]: { ...value[key], [field]: next } }, { [`overload.${key}.${field}`]: badInput });
  return <div className="fingerprint-overload-rules">
    {Object.entries(OVERLOAD_STATE_LABELS).map(([key, label]) => {
      const rule = value[key], reducing = rule.strategy === 'reduce-concurrency';
      const field = reducing ? 'concurrency' : 'cooldownMinutes';
      const inputKey = `overload.${key}.${field}`, error = errors[inputKey];
      return <fieldset key={key} className="settings-field overload-group-rule">
        <legend className="sr-only">{planLabel} {label}过载处理</legend>
        <label className="task-auto-action-option"><input type="checkbox" role="switch" aria-label={`启用${planLabel ? ` ${planLabel} ` : ''}${label}过载处理`} checked={rule.enabled} disabled={disabled}
          onChange={e => update(key, 'enabled', e.target.checked)} /><span>{label}</span></label>
        <label><span>处理方式</span><select aria-label={`过载${label}处理方式`} value={rule.strategy} disabled={disabled || !rule.enabled}
          onChange={e => update(key, 'strategy', e.target.value)}><option value="reduce-concurrency">降并发</option><option value="cooldown">冷却</option></select></label>
        <label><span>{reducing ? '目标并发' : '冷却时长（分钟）'}</span><input aria-label={`过载${label}${reducing ? '目标并发' : '冷却时长'}`} type="number" min="1" max={reducing ? 10000 : 43200} step="1" required={rule.enabled} disabled={disabled || !rule.enabled}
          ref={element => onInputRef(inputKey, element)} aria-invalid={error ? 'true' : undefined}
          value={rule[field]} onChange={e => update(key, field, e.target.value, e.target.validity.badInput)} /></label>
        {error && <div className="fpp-inline-error" role="alert">{error}</div>}
        {reducing && <label className="overload-reduction-duration"><span>降并发时长（分钟）</span><input aria-label={`过载${label}降并发时长`} type="number" min="0" max="43200" step="1" required={rule.enabled} disabled={disabled || !rule.enabled}
          ref={element => onInputRef(`overload.${key}.reductionMinutes`, element)}
          aria-invalid={errors[`overload.${key}.reductionMinutes`] ? 'true' : undefined}
          value={rule.reductionMinutes ?? 0} onChange={e => update(key, 'reductionMinutes', e.target.value, e.target.validity.badInput)} />
          <small>0 表示不自动恢复</small>
          {errors[`overload.${key}.reductionMinutes`] && <span className="fpp-inline-error" role="alert">{errors[`overload.${key}.reductionMinutes`]}</span>}
        </label>}
      </fieldset>;
    })}
    <p className="task-auto-empty">四组分别开启或关闭，每组可选择降并发或冷却。定时降并发到期后恢复调整前的值，期间手动或其他策略的修改优先。关闭某组会跳过新的处理；没有有效分类时使用任务设置中的默认规则。</p>
  </div>;
}

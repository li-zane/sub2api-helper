import React from "react";
import { OVERLOAD_STATE_LABELS } from "../../shared/overload-strategy.mjs";

export function FingerprintOverloadFields({ value, enabled, onChange, onEnabledChange, disabled = false }) {
  return <div className="fingerprint-overload-rules">
    {Object.entries(OVERLOAD_STATE_LABELS).map(([key, label]) => <div key={key} className="settings-field overload-group-rule">
      <label className="task-auto-action-option"><input type="checkbox" role="switch" aria-label={`启用${label}过载并发调整`} checked={enabled[key]} disabled={disabled}
        onChange={e => onEnabledChange({ ...enabled, [key]: e.target.checked })} /><span>{label}</span></label>
      <label><span className="muted">并发上限</span><input aria-label={`过载${label}目标并发`} type="number" min="1" max="10000" step="1" required disabled={disabled || !enabled[key]}
        value={value[key]} onChange={e => onChange({ ...value, [key]: e.target.value })} /></label>
    </div>)}
    <p className="task-auto-empty">四组分别开启或关闭。过载达到阈值后，仅调整已开启组的账号；关闭组保留当前并发。没有有效降智结论或长效／轮转标签时跳过。</p>
  </div>;
}

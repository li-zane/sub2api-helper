import { consoleFetch as fetch } from "./console-api.mjs";
import { FingerprintQualityTimeline } from "./fingerprint-quality-timeline.jsx";
import { AccountText } from "./copyable-account.jsx";
import { codexStatusEligible, codexStatusBlockReason, usageRestricted } from "./codex-eligibility.mjs";
import { CustomSelect } from "./custom-select.jsx";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Activity, Check, ChevronDown, RefreshCw, Settings2, X } from "lucide-react";
import { HelpTip } from "./help-tip.jsx";
import { trapModalTab } from "./accessible-dialog.jsx";
import { displayDateTime } from "./display-time.mjs";
import { useDisplayTimeZone } from "./use-display-time.jsx";
import { fingerprintSettingsPatch } from "./task-settings-form.mjs";
import { DEFAULT_REGEX_PRECHECK, normalizeRegexPrecheck } from "../../shared/regex-precheck.mjs";
import { DEFAULT_DEGRADATION_COOLDOWN, normalizeDegradationCooldown } from "../../shared/degradation-cooldown-settings.mjs";

export const ModelFingerprintPolicyContext = createContext(null);

const normalizePlanName = (plan) => String(plan || "").trim().toLowerCase();
const normalizePlanList = (plans) => [...new Set((Array.isArray(plans) ? plans : []).map(normalizePlanName).filter(Boolean))].sort();
export const readEnabledPlanTypes = (settings) => {
  if (Array.isArray(settings?.enabledPlanTypes)) return normalizePlanList(settings.enabledPlanTypes);
  return normalizePlanList(Object.entries(settings?.planDefaults || {}).filter(([, enabled]) => enabled === true).map(([plan]) => plan));
};
const formatPlanAlias = (plan, mapping) => {
  const key = normalizePlanName(plan);
  const label = mapping && typeof mapping === "object" ? String(mapping[key] || "").trim() : "";
  return label && label.toLowerCase() !== key ? label : "";
};

const TITLES = { match: "指纹一致", mismatch: "疑似不一致", unknown: "证据不足", error: "请求失败" };
const methodName = method => method === "regex" ? "前置正则" : method === "candy" ? "糖果" : "指纹";
const precheckTitle = status => ({ match: "前置通过", mismatch: "疑似降智", unknown: "证据不足", error: "检测异常" })[status] || "证据不足";
const toText = models => (models || []).map(m => m.expected === m.model ? m.model : `${m.model} => ${m.expected}`).join("\n");
const fromText = text => text.split(/\n/).map(line => line.trim()).filter(Boolean).map(line => { const [model, ...parts] = line.split("=>"); return { model: model.trim(), expected: parts.join("=>").trim() || model.trim() }; });

function formatReferenceTime(val) {
  if (!val) return "—";
  try {
    const d = new Date(val);
    if (isNaN(d.getTime())) return String(val).slice(0, 19).replace("T", " ");
    return displayDateTime(val, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return String(val);
  }
}

function formatTimelineTime(val) {
  if (!val) return { time: "—", date: "" };
  try {
    const d = new Date(val);
    if (isNaN(d.getTime())) return { time: String(val), date: "" };
    const str = displayDateTime(val);
    const parts = str.split(" ");
    return { date: parts[0] || "", time: parts[1] || str };
  } catch {
    return { time: String(val), date: "" };
  }
}

async function api(token, url, body, signal) {
  const response = await fetch(url, { signal, method: body === undefined ? "GET" : "POST", headers: { "x-console-token": token, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json(); if (!response.ok) throw new Error(data.error || "指纹检测请求失败"); return data;
}

function Dialog({ title, subtitle, onClose, closeDisabled = false, returnFocusRef, children, className = "" }) {
  const ref = useRef(null);
  useEffect(() => {
    const previous = returnFocusRef?.current || document.activeElement;
    const dialog = ref.current;
    const initialFocus = dialog.querySelector('[data-dialog-initial-focus]:not(:disabled), .dialog-header .icon-button:not(:disabled)');
    initialFocus?.setAttribute("autofocus", "");
    dialog.showModal();
    return () => { dialog.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  return <dialog
    ref={ref}
    className={`batch-dialog fingerprint-dialog ${className}`.trim()}
    aria-label={title}
    onKeyDown={trapModalTab}
    onCancel={event => { event.preventDefault(); if (!closeDisabled) onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget || closeDisabled) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
    }}
  >
    <div className="dialog-header">
      <div>
        <h2><AccountText text={title} /></h2>
        {subtitle && <HelpTip title={title} label={`${title}说明`}>{subtitle}</HelpTip>}
      </div>
      <button type="button" className="icon-button" data-dialog-initial-focus aria-label={`关闭${title}`} disabled={closeDisabled} onClick={onClose}><X size={18} /></button>
    </div>
    {children}
  </dialog>;
}

function RegexPrecheckFields({ value, onChange, disabled }) {
  const rule = { ...DEFAULT_REGEX_PRECHECK, ...value };
  const patch = fields => onChange({ ...rule, ...fields });
  const inactive = disabled || !rule.enabled;
  return <section className="fingerprint-section regex-precheck-settings" aria-label="前置正则检测">
    <div className="section-title-row"><h3>前置简单检测</h3><HelpTip label="前置正则检测说明">每个账号先使用指定模型和提示词发起独立请求，只含本轮提示词，不携带历史上下文。根据完整回答是否命中正则，决定通过或进入糖果／指纹兜底；最终结论以实际完成的最后阶段为准。</HelpTip></div>
    <label className="task-auto-action-option"><input type="checkbox" checked={rule.enabled} disabled={disabled} onChange={e => patch({ enabled: e.target.checked })} /><span>启用前置正则检测</span></label>
    <div className="fingerprint-three-fields">
      <label className="settings-field"><span>前置检测模型</span><input aria-label="前置检测模型" value={rule.model} maxLength={160} disabled={inactive} placeholder="模型 ID 或已配置的模型别名" onChange={e => patch({ model: e.target.value })} /></label>
      <label className="settings-field"><span>降智判断条件</span><CustomSelect aria-label="降智判断条件" value={rule.degradedWhen} disabled={inactive} onChange={e => patch({ degradedWhen: e.target.value })}>
        <option value="match">命中正则时疑似降智</option><option value="no_match">未命中正则时疑似降智</option>
      </CustomSelect></label>
    </div>
    <label className="settings-field"><span>前置提示词（独立新对话）</span><textarea aria-label="前置提示词" rows={4} maxLength={16000} value={rule.prompt} disabled={inactive} placeholder="填写要发送给模型的完整提示词" onChange={e => patch({ prompt: e.target.value })} /></label>
    <label className="settings-field"><span>检测回答的正则表达式</span><textarea aria-label="前置正则表达式" rows={2} maxLength={2000} value={rule.pattern} disabled={inactive} placeholder={"例如：最终答案[：:]\\s*21（不含两侧 /）"} onChange={e => patch({ pattern: e.target.value })} /></label>
    <label className="settings-field"><span>正则标志（可留空）</span><input aria-label="前置正则标志" maxLength={4} value={rule.flags} disabled={inactive} placeholder="i 忽略大小写；m 多行；s 跨行；u Unicode" onChange={e => patch({ flags: e.target.value })} /></label>
    <label className="task-auto-action-option"><input type="checkbox" checked={rule.skipFallbackOnPass} disabled={inactive} onChange={e => patch({ skipFallbackOnPass: e.target.checked })} /><span>前置未降智时跳过糖果／指纹兜底</span></label>
    <p className="empty-inline-note">前置未确认不降智时进入兜底；兜底失败或证据不足，本轮按降智处理，兜底通过则判为不降智。前置通过并跳过兜底也推进轮换进度。两阶段保留原始错误与回答；认证、额度或账号不可用时沿用停止规则。</p>
  </section>;
}

function FingerprintDefaultsFields({ value, onChange, disabled = false }) {
  const [text, setText] = useState(() => toText(value.models));
  const testSequence = value.testSequence || { first: "fingerprint", fingerprint: 1, candy: 0 };
  const cooling = { ...DEFAULT_DEGRADATION_COOLDOWN, ...value.degradationCooldown };
  const patchCooling = patch => onChange({ ...value, degradationCooldown: { ...cooling, ...patch } });
  return <section className="fingerprint-defaults" aria-label="默认降智检测规则">
    <RegexPrecheckFields value={value.precheck} onChange={precheck => onChange({ ...value, precheck })} disabled={disabled} />
    <section className="fingerprint-section" aria-label="降智冷却">
      <div className="section-title-row"><h3>降智冷却</h3><HelpTip label="降智冷却说明">最终检测结论为降智时，暂停账号接收号池请求，保持原 IP。可选择保留登录状态，或在冷却开始时／结束后退出所有设备并重新登录。到期且重登成功后，恢复本次暂停的账号；失败继续暂停，等待手动重试。检测异常、证据不足和未标记类型的账号不触发；手动停用优先。设置修改仅影响后续冷却，已开始的按原规则完成。</HelpTip></div>
      <label className="task-auto-action-option"><input type="checkbox" checked={cooling.enabled} disabled={disabled} onChange={e => patchCooling({ enabled: e.target.checked })} /><span>启用降智冷却</span></label>
      <div className="fingerprint-number-grid">
        <label className="task-auto-action-option"><input type="checkbox" checked={cooling.longTerm} disabled={disabled || !cooling.enabled} onChange={e => patchCooling({ longTerm: e.target.checked })} /><span>长效账号降智后冷却</span></label>
        <label className="task-auto-action-option"><input type="checkbox" checked={cooling.rotating} disabled={disabled || !cooling.enabled} onChange={e => patchCooling({ rotating: e.target.checked })} /><span>轮转账号降智后冷却</span></label>
      </div>
      <div className="task-two-fields">
        <label className="settings-field"><span>冷却时长（分钟）</span><input aria-label="降智冷却时长（分钟）" type="number" min="1" max="43200" step="1" disabled={disabled || !cooling.enabled} value={cooling.cooldownMinutes} onChange={e => patchCooling({ cooldownMinutes: e.target.value })} /></label>
        <label className="settings-field"><span>最大冷却次数（0 为不限）</span><input aria-label="最大降智冷却次数" type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" disabled={disabled || !cooling.enabled} value={cooling.maxCooldownCount} onChange={e => patchCooling({ maxCooldownCount: e.target.value })} /></label>
      </div>
      <label className="task-auto-action-option"><input type="checkbox" checked={cooling.reloginEnabled} disabled={disabled || !cooling.enabled} onChange={e => patchCooling({ reloginEnabled: e.target.checked })} /><span>退出所有设备并重新登录账号</span></label>
      <label className="settings-field"><span>降智冷却重登时机</span><CustomSelect aria-label="降智冷却重登时机" value={cooling.reloginTiming} disabled={disabled || !cooling.enabled || !cooling.reloginEnabled} onChange={e => patchCooling({ reloginTiming: e.target.value })}>
        <option value="start">冷却开始时重登</option><option value="end">冷却结束后重登</option>
      </CustomSelect></label>
      <p className="fingerprint-transcript-note">按账号的“时效”标签区分长效／轮转。冷却次数按账号累计，重启保留；达到上限后，即使降智也不再冷却。{cooling.reloginEnabled ? cooling.reloginTiming === "start" ? "开始时完成退出所有设备和重登，仍保持号池暂停至原定冷却结束。" : "冷却结束后退出所有设备并重登，成功后恢复号池。" : "保留登录状态，到期直接恢复。"}冷却期间暂停自动探测；重登过程中暂不接受手动检测。</p>
    </section>
    <div className="fingerprint-field-group">
      <label className="settings-field">
        <span className="field-label-row">
          <span>默认检测模型（每行一个，最多 8 个）</span>
          <HelpTip title="默认降智检测规则" label="查看默认降智检测规则说明">
            此处配置糖果／指纹使用的模型。指纹每模型发送 3 条提示词，糖果每模型发送 1 条。前置检测通过并跳过兜底时不请求这些模型。不同账号按并发上限执行，同一账号依次请求。名称可写为“请求模型 =&gt; 参考库指纹名称”。合并参考类的匹配不区分类内模型。
          </HelpTip>
        </span>
        <textarea aria-label="默认检测模型" rows={2} value={text} disabled={disabled} placeholder={"模型 ID\n模型别名 => 预期指纹名称"} onChange={event => { setText(event.target.value); onChange({ ...value, models: fromText(event.target.value) }); }} />
      </label>
    </div>
    <div className="fingerprint-field-group">
      <div className="fingerprint-three-fields">
        <label className="settings-field"><span>默认检测间隔（分钟）</span><input aria-label="默认检测间隔（分钟）" type="number" min="5" max="43200" value={value.intervalMinutes ?? 360} disabled={disabled} onChange={event => onChange({ ...value, intervalMinutes: event.target.value })} /></label>
        <label className="settings-field"><span>最低归因概率</span><input aria-label="最低归因概率" type="number" min="0.5" max="1" step="0.05" value={value.minProbability ?? 0.8} disabled={disabled} onChange={event => onChange({ ...value, minProbability: event.target.value })} /></label>
        <label className="settings-field">
          <span className="field-label-row">
            <span>同时检测账号数（1–16）</span>
            <HelpTip title="同时检测账号数" label="查看同时检测账号数说明">
              控制后台队列同时采样检测的账号数量（1–16），不同于下方单账号的“Sub2API 号池并发”。
            </HelpTip>
          </span>
          <input aria-label="同时检测账号数量" type="number" min="1" max="16" value={value.maxConcurrentAccounts ?? 3} disabled={disabled} onChange={event => onChange({ ...value, maxConcurrentAccounts: event.target.value })} />
        </label>
      </div>
    </div>
    <div className="fingerprint-field-group">
      <div className="section-title-row">
        <h3>检测轮换</h3>
        <HelpTip title="检测轮换" label="查看检测轮换说明">
          各账号独立保存糖果／指纹进度，按首项和次数循环。每轮完成检测后进入下一步，前置通过并跳过兜底也推进；需要兜底时使用本轮对应的方法。指纹每轮采样 3 次；糖果每模型只采集 1 份完整回答，可重试临时请求失败。完整糖果回答后进入下一步，答案未通过或证据不足不重测。次数不能同时为 0。
        </HelpTip>
      </div>
      <div className="fingerprint-three-fields">
        <label className="settings-field">
          <span>检测首项</span>
          <CustomSelect
            disabled={disabled}
            aria-label="检测首项"
            value={testSequence.first || "fingerprint"}
            onChange={event => onChange({ ...value, testSequence: { ...testSequence, first: event.target.value } })}
          >
            <option value="fingerprint">指纹检测</option>
            <option value="candy">糖果检测</option>
          </CustomSelect>
        </label>
        <label className="settings-field">
          <span>指纹检测次数</span>
          <input
            aria-label="指纹检测次数"
            type="number"
            min="0"
            max="100"
            value={testSequence.fingerprint ?? 1}
            disabled={disabled}
            onChange={event => onChange({ ...value, testSequence: { ...testSequence, fingerprint: event.target.value === "" ? "" : Number(event.target.value) } })}
          />
        </label>
        <label className="settings-field">
          <span>糖果检测次数</span>
          <input
            aria-label="糖果检测次数"
            type="number"
            min="0"
            max="100"
            value={testSequence.candy ?? 0}
            disabled={disabled}
            onChange={event => onChange({ ...value, testSequence: { ...testSequence, candy: event.target.value === "" ? "" : Number(event.target.value) } })}
          />
        </label>
      </div>
    </div>
    <div className="fingerprint-section">
      <div className="section-title-row"><h3>检测失败重试</h3><HelpTip label="检测失败重试说明">前置、指纹和糖果共用重试次数、间隔。过载、网络、超时等临时失败仅重试当前样本，指纹有效数字不足也按此规则补采，已成功的样本不重跑。重试次数不含首次请求，0 表示关闭。明确不通过、正则匹配异常、指纹归因证据不足、糖果完整回答但答案不明确、401/403、429、封禁或额度错误不重试。重试共用本轮账号并发，不增加一轮检测，全部尝试和用量保存在本轮详情。</HelpTip></div>
      <div className="fingerprint-three-fields">
        <label className="settings-field"><span>失败重试次数</span><input aria-label="检测失败重试次数" type="number" min="0" max="5" step="1" value={value.failureRetries ?? 1} disabled={disabled} onChange={event => onChange({ ...value, failureRetries: event.target.value === "" ? "" : Number(event.target.value) })} /></label>
        <label className="settings-field"><span>重试间隔（秒）</span><input aria-label="检测失败重试间隔（秒）" type="number" min="1" max="300" step="1" value={value.failureRetryDelaySeconds ?? 5} disabled={disabled} onChange={event => onChange({ ...value, failureRetryDelaySeconds: event.target.value === "" ? "" : Number(event.target.value) })} /></label>
      </div>
    </div>
  </section>;
}

export function FingerprintSettingsButton({ token, planTypes = [], planTypeMapping = {}, onSave }) {
  const returnFocusRef = useRef(null);
  const [data, setData] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [newPlan, setNewPlan] = useState(""), [reference, setReference] = useState(null);
  async function open(event) {
    returnFocusRef.current = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const next = await api(token, "/api/model-fingerprint/settings");
      const rawSettings = next?.settings || {};
      const initialSettings = {
        models: [], intervalMinutes: 360, maxConcurrentAccounts: 3, minProbability: 0.8,
        failureRetries: 1, failureRetryDelaySeconds: 5,
        testSequence: { first: "fingerprint", fingerprint: 1, candy: 0 },
        precheck: { ...DEFAULT_REGEX_PRECHECK },
        degradationCooldown: { ...DEFAULT_DEGRADATION_COOLDOWN },
        groupPolicies: {},
        ...rawSettings,
        enabledPlanTypes: readEnabledPlanTypes(rawSettings),
      };
      setData({ ...next, initialSettings, settings: initialSettings });
      setNewPlan("");
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const patch = changes => setData(current => ({ ...current, settings: { ...current.settings, ...changes } }));
  const enabledPlans = data ? readEnabledPlanTypes(data.settings) : [];
  const groupProfiles = (data?.profiles || []).filter(profile =>
    normalizePlanList(profile.planTypes).some(plan => enabledPlans.includes(plan)));
  const knownPlans = data
    ? normalizePlanList([...planTypes, ...(data.profiles || []).flatMap(p => p.planTypes || [])])
    : [];
  const selectablePlans = knownPlans.filter(plan => !enabledPlans.includes(plan));
  const planSelectOptions = selectablePlans.length
    ? selectablePlans.map(plan => {
      const alias = formatPlanAlias(plan, planTypeMapping);
      return { value: plan, label: plan, ...(alias ? { description: alias } : {}) };
    })
    : [{ value: "__empty__", label: "暂无未添加的已识别套餐（请直接输入）", disabled: true }];
  const candidatePlan = normalizePlanName(newPlan);

  function addEnabledPlan(raw) {
    const plan = String(raw || "").trim();
    if (!plan) return;
    if (plan.length > 160 || /[\r\n\x00]/.test(plan)) {
      setError("PlanType 名称无效：长度不能超过 160 个字符且不能包含换行");
      return;
    }
    setError("");
    patch({ enabledPlanTypes: normalizePlanList([...enabledPlans, plan]) });
    setNewPlan("");
  }

  function removeEnabledPlan(plan) {
    setError("");
    patch({ enabledPlanTypes: enabledPlans.filter(item => item !== plan) });
  }

  async function save(event) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const seq = data.settings.testSequence || { first: "fingerprint", fingerprint: 1, candy: 0 };
      const fp = Number(seq.fingerprint);
      const cd = Number(seq.candy);
      if (seq.fingerprint == null || seq.candy == null || !String(seq.fingerprint).trim() || !String(seq.candy).trim() || !["fingerprint", "candy"].includes(seq.first) || !Number.isInteger(fp) || fp < 0 || fp > 100 || !Number.isInteger(cd) || cd < 0 || cd > 100 || (fp === 0 && cd === 0)) {
        throw new Error("检测轮换须选择首项；指纹、糖果次数须为 0–100 的整数，且不能同时为 0");
      }
      const failureRetries = data.settings.failureRetries ?? 1, failureRetryDelaySeconds = data.settings.failureRetryDelaySeconds ?? 5;
      if (!Number.isInteger(failureRetries) || failureRetries < 0 || failureRetries > 5) throw new Error("检测失败重试次数必须为 0–5 的整数");
      if (!Number.isInteger(failureRetryDelaySeconds) || failureRetryDelaySeconds < 1 || failureRetryDelaySeconds > 300) throw new Error("检测失败重试间隔必须为 1–300 秒的整数");
      const payload = {
        models: data.settings.models ?? [],
        intervalMinutes: data.settings.intervalMinutes ?? 360,
        maxConcurrentAccounts: data.settings.maxConcurrentAccounts ?? 3,
        minProbability: data.settings.minProbability ?? 0.8,
        failureRetries,
        failureRetryDelaySeconds,
        precheck: normalizeRegexPrecheck(data.settings.precheck),
        degradationCooldown: normalizeDegradationCooldown(data.settings.degradationCooldown),
        testSequence: { first: seq.first, fingerprint: fp, candy: cd },
        enabledPlanTypes: enabledPlans,
        groupPolicies: data.settings.groupPolicies || {},
      };
      await onSave(fingerprintSettingsPatch(payload, data.initialSettings));
      setData(null);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <><button type="button" className="secondary-button topbar-action-button" disabled={!token || busy} onClick={open}><Activity size={14} />降智检测设置</button>
    {!data && error && <span role="alert" className="proxy-quality-error">{error}</span>}
    {data && <Dialog className="fingerprint-settings-dialog" title="降智检测设置" subtitle="通过数字指纹提示词评估模型响应分布是否与参考库一致" closeDisabled={busy} returnFocusRef={returnFocusRef} onClose={() => setData(null)}><form onSubmit={save} className="fingerprint-form">
      <FingerprintDefaultsFields value={data.settings} onChange={settings => setData(current => ({ ...current, settings }))} disabled={busy} />
      <div className="fingerprint-toolbar-row">
        {data.runtime && (
          <span className="runtime-status-pill">
            正在检测 <strong>{data.runtime.activeAccounts}</strong> · 等待 <strong>{data.runtime.queuedAccounts}</strong>
            <HelpTip label="并发调整说明">仅调整并发上限不会中断当前正在执行的账号检测任务。</HelpTip>
          </span>
        )}
        <button type="button" className="secondary-button compact-btn" disabled={busy} onClick={async () => { setBusy(true); try { setReference(await api(token, "/api/model-fingerprint/reference")); } catch (e) { setError(e.message); } finally { setBusy(false); } }}>读取指纹参考库模型</button>
        {reference && (
          <span className="runtime-status-pill">
            已读取 {reference.models.length} 个参考模型
            <HelpTip title={`参考库 (${reference.builtAt})`} label="查看参考库模型列表">
              {reference.models.map(m => m.name || m.id).join("、")}
            </HelpTip>
          </span>
        )}
      </div>
      <section className="fingerprint-section" aria-label="启用自动检测的 PlanType">
        <div className="section-title-row">
          <h3>启用自动检测的 PlanType</h3>
          <HelpTip title="自动检测 PlanType" label="查看自动检测 PlanType 说明">
            仅添加到列表中的 PlanType 会自动启用降智检测；未添加的类型不自动启用，移除即关闭，列表为空时全部关闭。账号列表中的手动立即检测仍可使用。
          </HelpTip>
          <span className="fingerprint-plan-count">
            {enabledPlans.length ? `${enabledPlans.length} 项已启用` : "已全部关闭"}
          </span>
        </div>
        {enabledPlans.length === 0 ? (
          <p className="empty-inline-note">暂无启用类型（全部 PlanType 自动检测已关闭）</p>
        ) : (
          <div className="fingerprint-plan-list" role="list" aria-label="已启用自动降智检测的 PlanType">
            {enabledPlans.map(plan => {
              const alias = formatPlanAlias(plan, planTypeMapping);
              return (
                <span key={plan} className="plan-tag-pill" role="listitem">
                  <span className="plan-tag-name">
                    {plan}
                    {alias ? <small className="plan-tag-alias">（{alias}）</small> : null}
                  </span>
                  <button
                    type="button"
                    className="plan-tag-remove"
                    disabled={busy}
                    aria-label={`移除 ${plan}`}
                    title={`移除 ${plan}（关闭该类型自动检测）`}
                    onClick={() => removeEnabledPlan(plan)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <div className="fingerprint-add-plan">
          <CustomSelect
            editable
            id="fingerprint-add-plan-input"
            aria-label="添加检测 PlanType"
            disabled={busy}
            value={newPlan}
            placeholder="选择已识别套餐或输入自定义原始 PlanType"
            options={planSelectOptions}
            onChange={e => setNewPlan(e.target.value)}
          />
          <button
            type="button"
            className="secondary-button"
            disabled={busy || !candidatePlan}
            onClick={() => addEnabledPlan(newPlan)}
          >
            添加类型
          </button>
        </div>
      </section>
      <section className="fingerprint-section" aria-label="号池分组加入规则">
        <div className="section-title-row">
          <h3>号池分组加入规则</h3>
          <HelpTip title="号池分组加入规则" label="查看号池分组加入规则说明">
            默认加入按方案保留；不降智加入依据本轮最终结论：前置通过并跳过兜底，或糖果／指纹全部指定模型通过。前置疑似降智时等待兜底，最终明确未通过才移出条件组；证据不足或请求失败保留已有分组，新账号通过后才加入。不改其它分组，独立并发设置仍单独生效。
          </HelpTip>
        </div>
        {data.groupsError && <p role="status" className="proxy-quality-error">{data.groupsError}，已配置的规则会保留。</p>}
        {!groupProfiles.length && <p className="empty-inline-note">暂无已启用自动检测的 PlanType 分组，请先启用对应类型并在 Sub2API 方案中选择分组。</p>}
        {groupProfiles.map(profile => <div key={profile.id} className="fingerprint-group-profile">
          <div className="section-title-row"><strong>{profile.name}</strong><small>{normalizePlanList(profile.planTypes).filter(plan => enabledPlans.includes(plan)).join(" / ")}</small></div>
          {!(profile.groupIds || []).length ? <p className="empty-inline-note">此方案未指定分组</p> : profile.groupIds.map(id => <div className="settings-field fingerprint-group-rule" key={id}>
            <span>{(data.groups || []).find(group => String(group.id) === String(id))?.name || `分组 ${id}`}</span>
            <button type="button" className="fingerprint-group-policy-button" disabled={busy}
              aria-label={`${profile.name} 分组 ${id} 加入规则`}
              aria-pressed={data.settings.groupPolicies?.[profile.id]?.[id] === "verified"}
              title="点击切换默认加入 / 不降智加入"
              onClick={() => patch({ groupPolicies: { ...data.settings.groupPolicies, [profile.id]: { ...data.settings.groupPolicies?.[profile.id], [id]: data.settings.groupPolicies?.[profile.id]?.[id] === "verified" ? "default" : "verified" } } })}>
              {data.settings.groupPolicies?.[profile.id]?.[id] === "verified" ? "不降智加入" : "默认加入"}
            </button>
          </div>)}
        </div>)}
      </section>
      {error && <p role="alert" className="proxy-quality-error">{error}</p>}<div className="dialog-actions"><span className="dialog-actions-spacer" /><button type="button" className="cancel-button" disabled={busy} onClick={() => setData(null)}>取消</button><button className="primary-button" disabled={busy}>{busy ? "保存中…" : "保存降智检测设置"}</button></div>
    </form></Dialog>}
  </>;
}

function AttributionModels({ models, parentStatus, method = "fingerprint" }) {
  const isCandyRound = method === "candy";
  return <div className="fingerprint-timeline-models">{models.map((r, index) => {
    const isCandy = isCandyRound || r.method === "candy";
    const modelStatus = r.status || "unknown";
    const isMatch = modelStatus === "match";
    const isMismatch = modelStatus === "mismatch";
    const isError = modelStatus === "error";

    if (r.method === "regex" || method === "regex") return <div key={index} className={`fingerprint-timeline-model status-${modelStatus}`}>
      <div className="fingerprint-model-stream"><strong className="model-name-text">{r.model}</strong><span className={`model-status-tag ${modelStatus}`}>{precheckTitle(modelStatus)}</span></div>
      <p className="fingerprint-transcript-note">{r.reason || r.error || "前置检测未完成"}</p>
      {r.pattern && <p className="fingerprint-transcript-note regex-rule-text">正则：<code>{r.pattern}</code> · 标志：{r.flags || "无"} · {r.degradedWhen === "no_match" ? "未命中" : "命中"}时疑似降智</p>}
      {r.failure && <p className="proxy-quality-error">{r.failure.code}：{r.failure.message}</p>}
      <div className="fingerprint-timeline-meta">远端账号 ID：{r.accountId || "—"} · 独立单条提示词</div>
    </div>;

    if (isCandy) {
      const extracted = r.extractedFinalAnswer != null ? r.extractedFinalAnswer : (isError ? (r.failure?.code || "检测失败") : "未提取");
      const statusLabel = modelStatus === "match" ? "通过" : modelStatus === "mismatch" ? "未通过" : modelStatus === "unknown" ? "证据不足" : "检测失败";
      return <div key={index} className={`fingerprint-timeline-model status-${modelStatus} is-candy`}>
        <div className="fingerprint-model-stream">
          <div className="model-stream-left">
            <strong className="model-name-text">{r.model}</strong>
            {r.reason && (
              <HelpTip title={`${r.model} 评分详情`} label={`查看 ${r.model} 评分说明`}>
                <div>{r.reason}</div>
              </HelpTip>
            )}
            <span className="expected-pill">期望答案：21</span>
          </div>

          <span className="stream-arrow" aria-hidden="true">→</span>

          <div className="model-stream-right">
            <span className={`pred-name-text status-${modelStatus}`}>最终答案：{extracted}</span>
            <span className={`model-status-tag ${modelStatus}`}>{statusLabel}</span>
          </div>
        </div>

        {modelStatus === "unknown" && r.reason && <p className="fingerprint-transcript-note">未评分说明：{r.reason}</p>}
        {r.failure && (
          <div className="fingerprint-error-note">
            <span>错误分类：{r.failure.code}</span>
            {r.failure.httpStatus ? <span> · HTTP {r.failure.httpStatus}</span> : null}
            {r.failure.upstreamCode ? <span> · {r.failure.upstreamCode}</span> : null}
          </div>
        )}

        <div className="fingerprint-timeline-meta">
          <span>远端账号 ID：{r.accountId || "—"}</span>
          <span className="meta-sep">·</span>
          <span>单题检测</span>
          {r.websiteRulePassed != null && (
            <>
              <span className="meta-sep">·</span>
              <span>包含数字21：{r.websiteRulePassed ? "是" : "否"}</span>
            </>
          )}
        </div>
      </div>;
    }

    const predName = r.predictionName || r.prediction || (isError ? (r.failure?.code || "检测失败") : "未知");
    const probPercent = r.probability != null ? `${(r.probability * 100).toFixed(2)}%` : null;

    return <div key={index} className={`fingerprint-timeline-model status-${modelStatus}`}>
      <div className="fingerprint-model-stream">
        <div className="model-stream-left">
          <strong className="model-name-text">{r.model}</strong>
          {(r.reason || r.error || r.expectedReference?.combined || r.samples?.length > 0) && (
            <HelpTip title={`${r.model} 采样详情`} label={`查看 ${r.model} 采样说明`}>
              {r.reason || r.error ? <div>{r.reason || r.error}</div> : null}
              {r.expectedReference?.combined ? <div>合并参考类：{r.expectedReference.name}（该库不区分类内单个模型）</div> : null}
              {r.samples?.length > 0 ? <div>样本数字数（实际 / 期望）：{r.samples.map(s => `${s.count} / ${s.expected}`).join("；")}</div> : null}
            </HelpTip>
          )}
          {r.expected && r.expected !== r.model && (
            <span className="expected-pill">期望：{r.expected}</span>
          )}
        </div>

        <span className="stream-arrow" aria-hidden="true">→</span>

        <div className="model-stream-right">
          <span className={`pred-name-text status-${modelStatus}`}>{predName}</span>
          {probPercent && <span className={`prob-pill status-${modelStatus}`}>{probPercent}</span>}
          {(models.length > 1 || r.status !== parentStatus) && (
            <span className={`model-status-tag ${r.status}`}>{TITLES[r.status] || "证据不足"}</span>
          )}
        </div>
      </div>

      {modelStatus === "unknown" && r.reason && <p className="fingerprint-transcript-note">未评分说明：{r.reason}</p>}
      {r.failure && (
        <div className="fingerprint-error-note">
          <span>错误分类：{r.failure.code}</span>
          {r.failure.httpStatus ? <span> · HTTP {r.failure.httpStatus}</span> : null}
          {r.failure.upstreamCode ? <span> · {r.failure.upstreamCode}</span> : null}
        </div>
      )}

      {r.sampleFailures?.length > 0 && (
        <details className="fingerprint-timeline-details sample-failures-details">
          <summary className="timeline-details-summary">
            <ChevronDown size={13} className="details-chevron" />
            <span>采样请求记录（{r.sampleFailures.length} 次异常）</span>
          </summary>
          <ul className="timeline-details-list">
            {r.sampleFailures.map((f, i) => (
              <li key={i}>
                第 {f.sample} 份样本 · 第 {f.attempt} 次请求：{f.message}
                {f.httpStatus ? `（HTTP ${f.httpStatus}）` : ""}
                {f.upstreamCode ? ` · ${f.upstreamCode}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="fingerprint-timeline-meta">
        <span>远端账号 ID：{r.accountId || "—"}</span>
        <span className="meta-sep">·</span>
        <span>{r.status === "error" ? `采样完成：${r.completedSamples ?? 0}/3` : `有效样本：${r.usedOutputs ?? 0}/3`}</span>
        <span className="meta-sep">·</span>
        <span>参考库：{formatReferenceTime(r.referenceBuiltAt)}</span>
      </div>

      {r.candidates?.length > 0 && (
        <details className="fingerprint-timeline-details candidates-details">
          <summary className="timeline-details-summary">
            <ChevronDown size={13} className="details-chevron" />
            <span>候选归因分布 (Top {r.candidates.length})</span>
          </summary>
          <div className={`timeline-details-branch candidates-branch ${isMismatch ? "is-mismatch" : isMatch ? "is-match" : ""}`}>
            {r.candidates.map((c, cIdx) => {
              const name = c.name || c.model;
              const probNum = c.probability != null ? c.probability * 100 : 0;
              const probText = c.probability != null ? `${probNum.toFixed(2)}%` : "—";
              const isFirst = cIdx === 0;
              return (
                <div key={c.model || cIdx} className={`branch-candidate-item ${isFirst ? "is-top-candidate" : ""}`}>
                  <div className="candidate-name-col">
                    <span className="candidate-rank">{cIdx + 1}.</span>
                    <span className={`candidate-name ${isFirst ? (isMismatch ? "text-rose" : "text-emerald") : ""}`}>
                      {name}
                    </span>
                  </div>
                  <div className="candidate-prob-col">
                    <div className="candidate-bar-track">
                      <div
                        className={`candidate-bar-fill ${isFirst ? (isMismatch ? "bar-rose" : "bar-emerald") : "bar-slate"}`}
                        style={{ width: `${Math.max(0, Math.min(100, probNum))}%` }}
                      />
                    </div>
                    <span className={`candidate-prob-text ${isFirst ? (isMismatch ? "text-rose" : "text-emerald") : ""}`}>
                      {probText}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </details>
      )}
    </div>;
  })}</div>;
}

function RoundRequests({ jobId, token, record }) {
  const [open, setOpen] = useState(false), [data, setData] = useState(null), [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const roundId = record.id || record.checkedAt;
  useEffect(() => {
    if (!open || data) return;
    const controller = new AbortController();
    setError("");
    api(token, `/api/jobs/${jobId}/model-fingerprint/history?round=${encodeURIComponent(roundId)}`, undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result.record); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [open, jobId, token, roundId, retry, data]);
  if (!record.transcriptVersion) return <p className="fingerprint-transcript-note">旧记录未保存原文；新检测后可查看 prompt 与回答。</p>;
  if (!record.requestCount) return <p className="fingerprint-transcript-note">本轮在采样前结束，未发出模型请求。</p>;
  return <details className="fingerprint-timeline-details fingerprint-transcripts" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="timeline-details-summary"><ChevronDown size={13} className="details-chevron" /><span>Prompt 与回答（{record.requestCount} 次请求）</span></summary>
    {open && <div className="fingerprint-transcript-content">
      {!data && !error && <p role="status">正在读取采样原文…</p>}
      {error && <div role="alert" className="proxy-quality-error">{error} <button type="button" className="secondary-button compact-btn" onClick={() => setRetry(n => n + 1)}>重试读取</button></div>}
      {[...(data?.precheck?.models || []), ...(data?.models || [])].map((model, i) => {
        const isRegexModel = model.method === "regex";
        const isCandyModel = !isRegexModel && (record.method === "candy" || model.method === "candy");
        return <section className="fingerprint-request-model" key={i}>
          <h4>{model.model}<small>号池账号 {model.accountId || "—"}</small></h4>
          {model.requests?.map((request, j) => {
            const isCandyReq = isCandyModel || request.method === "candy";
            return <details className="fingerprint-sample" key={j}>
              <summary>
                {isRegexModel ? `前置正则 · 请求 ${request.attempt} · ${request.status === "error" ? "检测异常" : precheckTitle(request.assessmentStatus)}` : isCandyReq
                  ? `糖果题 · 请求 ${request.attempt} · ${request.status === "error" ? "请求失败" : request.accepted ? `有效 (答案 ${request.extractedFinalAnswer ?? "—"})` : "未提取有效答案"}`
                  : `样本 ${request.sample} · 请求 ${request.attempt} · ${request.status === "error" ? "请求失败" : request.accepted ? "有效" : "数字不足"}`}
                <span>
                  {isRegexModel ? (request.regexMatched === undefined ? "未评分" : request.regexMatched ? "命中正则" : "未命中正则") : isCandyReq
                    ? (request.extractedFinalAnswer != null ? `最终答案: ${request.extractedFinalAnswer}` : "期望: 21")
                    : `${request.count ?? 0} / ${request.expectedCount ?? "—"} 个数字`}
                </span>
              </summary>
              <p className="fingerprint-transcript-note">
                {displayDateTime(request.startedAt)} · {((request.durationMs || 0) / 1000).toFixed(1)}s
                {!isCandyReq && !isRegexModel && ` · 最低有效数字数 ${request.minimumCount ?? "—"}`}
                {isCandyReq && ` · 题型: 单题问答`}
                {isRegexModel && " · 独立新对话，无历史上下文"}
              </p>
              {request.failure && <p className="proxy-quality-error">{request.failure.code}{request.failure.httpStatus ? ` · HTTP ${request.failure.httpStatus}` : ""}：{request.failure.message}</p>}
              <strong>Prompt</strong><pre className="fingerprint-request-prompt" tabIndex={0}>{request.prompt}</pre>
              <strong>{request.status === "error" && request.response ? "回答（检测异常，未参与评分）" : "回答"}</strong>
              {request.response === null ? <p className="fingerprint-transcript-note">本次请求未收到回答正文。</p> : <pre className="fingerprint-request-response" tabIndex={0}>{request.response || "（空回答）"}</pre>}
            </details>;
          })}
        </section>;
      })}
    </div>}
  </details>;
}

function FingerprintHistoryDialog({ job, token, onClose }) {
  useDisplayTimeZone();
  const [data, setData] = useState(null), [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const refreshTimerRef = useRef(null);
  const requestSequence = useRef(0);
  const mounted = useRef(false);
  const manualPending = useRef(false);

  useEffect(() => {
    let stopped = false;
    mounted.current = true;
    const load = async () => {
      if (manualPending.current) return;
      const request = ++requestSequence.current;
      try {
        const next = await api(token, `/api/jobs/${job.id}/model-fingerprint/history`);
        if (!stopped && request === requestSequence.current) { setData(next); setError(""); }
      } catch (e) {
        if (!stopped && request === requestSequence.current) setError(e.message);
      }
    };
    void load();
    const timer = setInterval(load, 5000);
    return () => {
      stopped = true;
      mounted.current = false;
      requestSequence.current++;
      clearInterval(timer);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [job.id, token]);

  const handleRefresh = async () => {
    if (manualPending.current) return;
    manualPending.current = true;
    const request = ++requestSequence.current;
    const current = () => mounted.current && request === requestSequence.current;
    setRefreshing(true);
    setRefreshed(false);
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    const start = Date.now();
    try {
      const next = await api(token, `/api/jobs/${job.id}/model-fingerprint/history`);
      if (!current()) return;
      setData(next);
      setError("");
      const elapsed = Date.now() - start;
      if (elapsed < 500) {
        await new Promise(r => setTimeout(r, 500 - elapsed));
      }
      if (!current()) return;
      setRefreshed(true);
      refreshTimerRef.current = setTimeout(() => setRefreshed(false), 1200);
    } catch (e) {
      if (current()) setError(e.message);
    } finally {
      manualPending.current = false;
      if (current()) setRefreshing(false);
    }
  };

  const isInitialLoading = !data && !error;

  return <Dialog title={`${job.email} 降智检测历史`} onClose={onClose}><div className="fingerprint-history-panel">
    {data && <FingerprintQualityTimeline quality={data.quality} joinedAt={data.joinedAt || job.createdAt} />}
    <h3>最近 6 次检测记录</h3>
    <div className="fingerprint-history-toolbar">
      <div className="fingerprint-history-meta">
        <span className="history-meta-sub">按时间倒序排列</span>
        {data?.sequence && (
          <span className="history-meta-sequence">
            · 轮换：{data.sequence.method === "candy" ? "糖果" : "指纹"} (#{data.sequence.position}/{data.sequence.total})
          </span>
        )}
        {(data?.phase === "running" || data?.phase === "queued") && (
          <span className="history-phase-pill">
            · {data.phase === "running" ? `正在检测 (${methodName(data.runningMethod)})` : `排队中 (#${data.queuePosition ?? 1})`}
          </span>
        )}
      </div>
      <button
        className={`secondary-button compact-btn fingerprint-refresh-btn ${refreshing ? "is-refreshing" : refreshed ? "is-refreshed" : ""}`}
        type="button"
        onClick={handleRefresh}
        disabled={refreshing}
        aria-label="刷新记录"
      >
        {refreshed ? (
          <Check size={12} className="refresh-check-icon" />
        ) : (
          <RefreshCw size={12} className={refreshing || isInitialLoading ? "spin" : ""} />
        )}
        <span>{refreshing ? "刷新中…" : refreshed ? "已刷新" : "刷新记录"}</span>
      </button>
    </div>
    {data && <>
      {!data.models.length && <p className="proxy-quality-error">尚未配置检测模型，请先在“降智检测设置”或账号独立设置中添加。</p>}
      {data.groupSyncError && <p role="alert" className="proxy-quality-error">分组同步：{data.groupSyncError}</p>}
      {!data.groupSyncError && data.groupSyncPending && <p role="status" className="fingerprint-transcript-note">分组同步待完成，系统将在号池可用时自动重试。</p>}
      {data.concurrencySyncError && <p role="alert" className="proxy-quality-error">并发同步：{data.concurrencySyncError}</p>}
      {!data.concurrencySyncError && data.concurrencySyncPending && <p className="fingerprint-transcript-note" role="status">并发同步待完成，系统将在号池可用时自动重试。</p>}
      {data.prioritySyncError && <p role="alert" className="proxy-quality-error">优先级同步：{data.prioritySyncError}</p>}
      {!data.prioritySyncError && data.prioritySyncPending && <p className="fingerprint-transcript-note" role="status">优先级同步待完成，系统将在号池可用时自动重试。</p>}
      {data.lastError && <p role="alert" className="proxy-quality-error">{data.lastError}</p>}
      {!data.records.length ? <p className="fingerprint-history-empty">暂无检测记录。</p> : <div className="fingerprint-timeline" role="list">
        {data.records.map((record, index) => {
          const { time, date } = formatTimelineTime(record.checkedAt);
          const isCandy = record.method === "candy";
          const statusKey = record.status || "unknown";
          const statusText = record.precheck?.degradedByFallback ? "按规则判为降智" : record.method === "regex" ? precheckTitle(record.status) : isCandy
            ? (record.status === "match" ? "通过" : record.status === "mismatch" ? "未通过" : record.status === "unknown" ? "证据不足" : "检测失败")
            : (TITLES[record.status] || "证据不足");

          return <div key={record.id || `${record.checkedAt}-${index}`} className={`fingerprint-timeline-node status-${statusKey}`} role="listitem">
            <div className="timeline-node-marker" aria-hidden="true">
              <span className={`marker-dot status-${statusKey}`} />
            </div>
            <div className="timeline-node-content">
              <div className="timeline-node-header">
                <div className="node-time-wrap">
                  <span className="node-time">{time}</span>
                  <span className="node-date">{date}</span>
                  <span className="node-meta-sep">·</span>
                  <span className={`node-method-badge ${isCandy ? "method-candy" : "method-fingerprint"}`}>
                    {methodName(record.method)}
                  </span>
                  {record.sequencePosition != null && (
                    <span className="node-sequence-pos">#{record.sequencePosition}</span>
                  )}
                  <span className="node-meta-sep">·</span>
                  <span className="node-source-tag">
                    {record.source === "overload_resume" ? "过载手动恢复后检测" : record.source === "import" ? "导入后检测" : record.source === "manual" ? "手动检测" : record.source === "scheduled" ? "自动检测" : "历史结果"}
                  </span>
                  {record.durationMs != null && <>
                    <span className="node-meta-sep">·</span>
                    <span className="node-duration">{(record.durationMs / 1000).toFixed(1)}s</span>
                  </>}
                  {record.usage && (record.usage.totalTokens != null || record.usage.inputTokens != null) && <>
                    <span className="node-meta-sep">·</span>
                    <span className="node-usage-pill" title={`输入: ${record.usage.inputTokens ?? "未知"} · 输出: ${record.usage.outputTokens ?? "未知"} · 用量覆盖: ${record.usage.reportedRequests ?? "未知"}/${record.usage.totalRequests ?? "未知"}`}>
                      {record.usage.complete ? "" : "已报告小计 "}{record.usage.totalTokens ?? "未知"} tok
                    </span>
                  </>}
                  {record.legacy && (
                    <HelpTip title="旧版记录说明" label="查看旧版记录说明">
                      旧版记录按当时结论保留，不回填或修改并发；新检测将使用修正后的参考类匹配。
                    </HelpTip>
                  )}
                </div>
                <span className={`fingerprint-status ${record.status}`}>{statusText}</span>
              </div>
              {record.precheck && <div className="fingerprint-precheck-summary">
                <p className="fingerprint-transcript-note">{precheckTitle(record.precheck.status)} · {record.precheck.degradedByFallback
                  ? `前置未确认不降智，${methodName(record.precheck.fallbackMethod)}兜底${record.precheck.fallbackStatus === "error" ? "失败" : "证据不足"}，本轮按降智处理`
                  : record.precheck.fallbackExecuted ? `已进入${methodName(record.precheck.fallbackMethod)}兜底，以下方兜底结论为准` : record.precheck.status === "match" ? record.precheck.sequenceAdvanced ? "已跳过兜底，轮换进度已推进" : "已跳过兜底，轮换进度保留" : "本轮前置异常，未执行兜底"}</p>
                {record.precheck.fallbackFailure && <p className="proxy-quality-error">兜底：{record.precheck.fallbackFailure.message}</p>}
                {record.precheck.models && <AttributionModels models={record.precheck.models} parentStatus={record.precheck.status} method="regex" />}
              </div>}
              <AttributionModels models={record.models || []} parentStatus={record.status} method={record.method || "fingerprint"} />
              <RoundRequests jobId={job.id} token={token} record={record} />
              {record.error && <p className="proxy-quality-error timeline-record-error">{record.error}</p>}
            </div>
          </div>;
        })}
      </div>}
    </>}
    {!data && !error && <p className="fingerprint-history-loading">正在读取归因记录…</p>}
    {error && <p role="alert" className="proxy-quality-error">{error}</p>}
  </div></Dialog>;
}

export function ModelFingerprintCell({ job, token, onError, enabledPlanTypes }) {
  useDisplayTimeZone();
  const contextEnabledPlanTypes = useContext(ModelFingerprintPolicyContext);
  const effectivePlanList = enabledPlanTypes !== undefined ? enabledPlanTypes : contextEnabledPlanTypes;
  const [state, setState] = useState(job.modelFingerprint), [editing, setEditing] = useState(false), [showHistory, setShowHistory] = useState(false), [draft, setDraft] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [checkPending, setCheckPending] = useState(false);
  const requestPending = useRef(false);
  useEffect(() => setState(job.modelFingerprint), [job.modelFingerprint]);
  const eligible = codexStatusEligible(job);
  const manualEligible = eligible || job.canCheckModelFingerprint === true;
  const normalizedPlanType = normalizePlanName(job.planType || "unknown") || "unknown";
  const hasPlanList = Array.isArray(effectivePlanList);
  const planInEnabledList = !hasPlanList || effectivePlanList.some(plan => normalizePlanName(plan) === normalizedPlanType);
  const planBlocked = eligible && hasPlanList && !planInEnabledList;
  const effectiveEnabled = eligible && planInEnabledList && state?.enabled === true;
  const cooling = ["pausing", "cooling"].includes(job.overloadAutoCooldown?.phase) || job.degradationCooldown?.paused;
  const retainedHistory = !eligible && (cooling || job.sub2apiRateLimited === true || job.sub2apiQuotaRestricted === true || usageRestricted(job.sub2apiUsage));
  if (!state) return <span className="muted">—</span>;
  async function update(body, check = false) {
    if (!(check ? manualEligible : eligible) || requestPending.current || check && ["running", "queued"].includes(state.phase)) return;
    requestPending.current = true;
    setBusy(true); setCheckPending(check); setError(""); try { const result = await api(token, `/api/jobs/${job.id}/model-fingerprint${check ? "/check" : ""}`, body); setState(result.job.modelFingerprint); if (!check) setEditing(false); } catch (e) { setError(e.message); onError?.(e.message); } finally { requestPending.current = false; setBusy(false); setCheckPending(false); }
  }
  function open() {
    const overrideSeq = state.override?.testSequence;
    const effectiveSeq = state.testSequence || { first: "fingerprint", fingerprint: 1, candy: 0 };
    const seqDraft = overrideSeq || effectiveSeq;
    setDraft({
      ...state.override,
      enabled: !planInEnabledList && state.override?.enabled === true ? null : state.override?.enabled,
      text: toText(state.override?.models ?? state.models),
      customModels: state.override?.models !== null && state.override?.models !== undefined,
      customInterval: state.override?.intervalMinutes !== null && state.override?.intervalMinutes !== undefined,
      interval: state.override?.intervalMinutes ?? state.intervalMinutes,
      customSequence: overrideSeq !== null && overrideSeq !== undefined,
      sequenceFirst: seqDraft?.first || "fingerprint",
      sequenceFingerprint: String(seqDraft?.fingerprint ?? 1),
      sequenceCandy: String(seqDraft?.candy ?? 0),
    });
    setError("");
    setEditing(true);
  }
  const result = state.result;
  const recent = (state.recentResults || (result || state.previousResult ? [result || state.previousResult] : [])).slice(0, 6).reverse();
  const rounds = [...Array(6 - recent.length).fill(null), ...recent];
  const checking = state.phase === "running" || state.phase === "queued";
  const toggleTitle = !eligible
    ? codexStatusBlockReason(job)
    : !planInEnabledList
      ? `PlanType（${job.planType || "unknown"}）未加入“降智检测设置”，无法启用自动检测；仍可使用右侧按钮手动立即检测`
      : effectiveEnabled
        ? "关闭自动降智检测"
        : "开启自动降智检测";
  const syncError = state.concurrencySyncError || state.prioritySyncError;
  const syncPending = state.concurrencySyncPending || state.prioritySyncPending;
  const syncSuffix = [["并发", state.concurrencySyncError, state.concurrencySyncPending], ["优先级", state.prioritySyncError, state.prioritySyncPending]]
    .map(([name, error, pending]) => error ? ` · ${name}同步失败：${error}` : pending ? ` · ${name}同步待完成` : "").join("");

  const checkTitle = () => {
    if (state.phase === "queued") {
      return state.sequence?.method === "candy" ? "排队中（糖果）" : "排队中";
    }
    if (checking || checkPending) {
      if (state.runningMethod === "regex") return "正在检测（前置正则）";
      if (state.runningMethod === "candy") return "正在检测（糖果）";
      if (state.runningMethod === "fingerprint") return "正在检测（指纹）";
      return "正在检测";
    }
    if (!state.models?.length) return "请先在“降智检测设置”或独立设置中添加检测模型";
    return !manualEligible ? codexStatusBlockReason(job) : cooling ? "冷却中，可手动检测；不解除冷却" : "立即检测";
  };

  return <div className={`fingerprint-cell-body${effectiveEnabled ? "" : " is-disabled"}${retainedHistory ? " has-retained-history" : ""}${syncError ? " has-sync-error" : ""}`}>
    <div className="fingerprint-cell-actions">
      <div className="overload-control fingerprint-toggle-control" title={toggleTitle}><span>降智</span>
      <button type="button" role="switch" aria-checked={effectiveEnabled} aria-label={`${job.email} 降智检测`} title={toggleTitle} className={`status-toggle ${effectiveEnabled ? "on" : ""}`} disabled={!eligible || !token || busy || !planInEnabledList} onClick={() => update({ ...state.override, enabled: !effectiveEnabled })}><span className="status-toggle-track"><span className="status-toggle-thumb" /></span></button>
      </div>
      <div className="fingerprint-action-pair">
      <button type="button" className="fingerprint-check-button" aria-label={`${job.email} 立即检测降智`} title={checkTitle()} aria-busy={checking || checkPending} disabled={!token || busy || checking || !state.models?.length || !manualEligible} onClick={() => update({}, true)}><RefreshCw size={13} className={checking || checkPending ? "spin" : ""} aria-hidden="true" /></button>
      <button type="button" className="icon-button compact-icon-btn" aria-label={`${job.email} 独立降智检测设置`} title={eligible ? `独立降智检测设置${syncSuffix}` : codexStatusBlockReason(job)} disabled={!eligible || !token} onClick={open}><Settings2 size={14} /></button>
      </div>
    </div>
    <div className={`fingerprint-rounds${syncError ? " is-sync-error" : syncPending ? " is-sync-pending" : ""}`} role="group" aria-label={`${job.email} 最近 6 轮检测结果${syncSuffix}`}>
      {rounds.map((round, index) => {
        const status = !round ? "empty" : round.status === "match" ? "match" : round.status === "mismatch" ? "mismatch" : "error";
        const isCandy = round?.method === "candy";
        let statusText = "暂无检测记录";
        if (round) {
          if (round.method === "regex") statusText = precheckTitle(round.status);
          else if (isCandy) {
            statusText = round.status === "match" ? "糖果通过" : round.status === "mismatch" ? "糖果未通过" : round.status === "unknown" ? "证据不足" : "检测失败";
          } else {
            statusText = round.status === "match" ? "指纹匹配 (通过)" : round.status === "mismatch" ? "指纹不匹配 (不一致)" : round.status === "unknown" ? "证据不足" : "检测失败";
          }
        }
        const statePrefix = retainedHistory ? "检测已暂停 · " : effectiveEnabled ? "" : planBlocked ? "PlanType 未启用 · " : "检测已关闭 · ";
        const label = `${statePrefix}${!round ? "暂无检测记录" : `${retainedHistory ? "历史结果 · " : ""}${statusText} · ${displayDateTime(round.checkedAt)}`}${syncSuffix}`;
        return <button key={round ? `${round.checkedAt}-${index}` : `empty-${index}`} type="button" className={`fingerprint-round ${status}`} aria-label={label} title={label} onClick={() => setShowHistory(true)} />;
      })}
    </div>
    {state.assumedDegraded && <span className="fingerprint-cooldown-note" role="status" title="过载恢复后暂按降智规则分配，原检测记录保留；新的有效检测结果会更新该状态">
      按降智处理 · {state.assumedDegraded.recheckPending ? "等待重新检测" : "等待有效检测结果"}
    </span>}
    {job.degradationCooldown?.paused && <span className="fingerprint-cooldown-note" role="status"
      title={job.degradationCooldown.lastError || (job.degradationCooldown.reloginEnabled && !job.degradationCooldown.reloginCompletedAt && job.sessionReset?.status === "failed" ? job.sessionReset.error : null) || (job.degradationCooldown.reloginEnabled ? `保持原 IP，${job.degradationCooldown.reloginTiming === "start" ? "冷却开始时" : "冷却结束后"}退出所有设备并重新登录；到期且重登成功后恢复` : "保持 IP 和登录状态，到期直接恢复本次暂停的账号")}>
      {job.degradationCooldown.lastError || job.degradationCooldown.reloginEnabled && !job.degradationCooldown.reloginCompletedAt && job.sessionReset?.status === "failed" ? "降智冷却 · 等待重试" : job.degradationCooldown.phase === "refreshing" ? "降智冷却 · 等待重登完成" : job.degradationCooldown.phase === "resuming" ? "降智冷却 · 正在恢复" : `降智冷却至 ${displayDateTime(job.degradationCooldown.coolingUntil)}`}
    </span>}
    {job.degradationCooldown?.lastError && !job.degradationCooldown.paused && <span className="fingerprint-cooldown-note" role="status">降智冷却未启动：{job.degradationCooldown.lastError}</span>}
    {job.degradationCooldown?.limitReached && !job.degradationCooldown.paused && <span className="fingerprint-cooldown-note" role="status">
      降智冷却已达上限（{job.degradationCooldown.cooldownCount}/{job.degradationCooldown.maxCooldownCount}）
    </span>}
    {showHistory && <FingerprintHistoryDialog job={job} token={token} onClose={() => setShowHistory(false)} />}
    {editing && <Dialog title={`${job.email} 降智检测`} closeDisabled={busy} onClose={() => setEditing(false)}><form className="fingerprint-form" onSubmit={e => {
      e.preventDefault();
      let testSequence = null;
      if (draft.customSequence) {
        const fp = Number(draft.sequenceFingerprint);
        const cd = Number(draft.sequenceCandy);
        if (!String(draft.sequenceFingerprint).trim() || !String(draft.sequenceCandy).trim() || !["fingerprint", "candy"].includes(draft.sequenceFirst) || !Number.isInteger(fp) || fp < 0 || fp > 100 || !Number.isInteger(cd) || cd < 0 || cd > 100 || (fp === 0 && cd === 0)) {
          setError("检测轮换须选择首项；指纹、糖果次数须为 0–100 的整数，且不能同时为 0");
          return;
        }
        testSequence = {
          first: draft.sequenceFirst,
          fingerprint: fp,
          candy: cd,
        };
      }
      update({
        enabled: !planInEnabledList && draft.enabled === true ? null : draft.enabled,
        models: draft.customModels ? fromText(draft.text) : null,
        intervalMinutes: draft.customInterval ? (draft.interval === "" ? null : Number(draft.interval)) : null,
        testSequence,
      });
    }}>
      <label className="settings-field">
        <span>账号检测开关</span>
        <CustomSelect disabled={busy} aria-label="账号检测开关" value={draft.enabled == null ? "inherit" : String(draft.enabled)} onChange={e => setDraft({ ...draft, enabled: e.target.value === "inherit" ? null : e.target.value === "true" })}>
          <option value="inherit">继承 PlanType{planBlocked ? "（当前未启用）" : ""}</option>
          <option value="true" disabled={!planInEnabledList}>独立开启{!planInEnabledList ? "（需先在全局设置添加该 PlanType）" : ""}</option>
          <option value="false">独立关闭</option>
        </CustomSelect>
        {planBlocked && (
          <small className="fingerprint-plan-hint">
            当前 PlanType（{job.planType || "unknown"}）尚未加入“降智检测设置”，无法启用自动检测；可先保存模型等独立参数并使用手动立即检测。
          </small>
        )}
      </label>
      <label className="fingerprint-checkbox"><input type="checkbox" checked={draft.customModels} onChange={e => setDraft({ ...draft, customModels: e.target.checked })} />使用独立检测模型</label>
      <label className="settings-field"><span>账号检测模型</span><textarea aria-label="账号检测模型" rows={4} value={draft.text} disabled={!draft.customModels} onChange={e => setDraft({ ...draft, text: e.target.value })} /></label>
      <label className="fingerprint-checkbox"><input type="checkbox" checked={draft.customInterval} onChange={e => setDraft({ ...draft, customInterval: e.target.checked })} />使用独立检测间隔</label>
      <label className="settings-field"><span>账号检测间隔（分钟）</span><input aria-label="账号检测间隔（分钟）" type="number" min="5" max="43200" disabled={!draft.customInterval} value={draft.interval} onChange={e => setDraft({ ...draft, interval: e.target.value })} /></label>
      <label className="fingerprint-checkbox"><input type="checkbox" aria-label="使用独立检测轮换" checked={draft.customSequence} onChange={e => setDraft({ ...draft, customSequence: e.target.checked })} />使用独立检测轮换</label>
      <div className="fingerprint-three-fields">
        <label className="settings-field">
          <span>检测首项</span>
          <CustomSelect
            disabled={!draft.customSequence || busy}
            aria-label="账号检测首项"
            value={draft.sequenceFirst}
            onChange={e => setDraft({ ...draft, sequenceFirst: e.target.value })}
          >
            <option value="fingerprint">指纹检测</option>
            <option value="candy">糖果检测</option>
          </CustomSelect>
        </label>
        <label className="settings-field">
          <span>指纹检测次数</span>
          <input
            aria-label="账号指纹检测次数"
            type="number"
            min="0"
            max="100"
            disabled={!draft.customSequence || busy}
            value={draft.sequenceFingerprint}
            onChange={e => setDraft({ ...draft, sequenceFingerprint: e.target.value })}
          />
        </label>
        <label className="settings-field">
          <span>糖果检测次数</span>
          <input
            aria-label="账号糖果检测次数"
            type="number"
            min="0"
            max="100"
            disabled={!draft.customSequence || busy}
            value={draft.sequenceCandy}
            onChange={e => setDraft({ ...draft, sequenceCandy: e.target.value })}
          />
        </label>
      </div>
      {result && <section className="fingerprint-section">
        <h3>最近模型归因</h3>
        {result.models?.map((r, i) => {
          if (r.method === "regex") return <p key={i}>{r.model} → {precheckTitle(r.status)}<small className="fingerprint-reference">{r.reason || r.error}</small></p>;
          const isCandy = result.method === "candy" || r.method === "candy";
          return <p key={i}>
            {r.model} → {isCandy ? (r.extractedFinalAnswer != null ? `答案 ${r.extractedFinalAnswer}` : r.error || "未提取") : (r.predictionName || r.prediction || r.error || "未知")} · {isCandy ? (r.status === "match" ? "通过" : r.status === "mismatch" ? "未通过" : r.status === "unknown" ? "证据不足" : "检测失败") : (TITLES[r.status] || "证据不足")} {r.probability != null ? `(${(r.probability * 100).toFixed(1)}%)` : ""}
            <small className="fingerprint-reference">
              {isCandy ? `期望答案：21；单题模式` : `期望：${r.expected}；参考库：${r.referenceBuiltAt || "—"}`}
            </small>
          </p>;
        })}
      </section>}
      {!error && state.groupSyncError && <p role="alert" className="proxy-quality-error">分组同步：{state.groupSyncError}</p>}
      {!error && !state.groupSyncError && state.groupSyncPending && <p role="status" className="fingerprint-transcript-note">号池分组同步待完成，号池可用时将自动重试。</p>}
      {!error && state.concurrencySyncError && <p role="alert" className="proxy-quality-error">并发同步：{state.concurrencySyncError}</p>}
      {!error && !state.concurrencySyncError && state.concurrencySyncPending && <p className="fingerprint-transcript-note" role="status">号池并发同步待完成，号池可用时将自动重试。</p>}
      {!error && state.prioritySyncError && <p role="alert" className="proxy-quality-error">优先级同步：{state.prioritySyncError}</p>}
      {!error && !state.prioritySyncError && state.prioritySyncPending && <p className="fingerprint-transcript-note" role="status">号池优先级同步待完成，号池可用时将自动重试。</p>}
      {error && <p role="alert" className="proxy-quality-error">{error}</p>}<div className="dialog-actions"><span className="dialog-actions-spacer" /><button type="button" className="cancel-button" disabled={busy} onClick={() => setEditing(false)}>取消</button><button className="primary-button" disabled={busy}>保存账号检测设置</button></div>
    </form></Dialog>}
  </div>;
}

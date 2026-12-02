import React, { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Link2, LoaderCircle, RefreshCw, X } from "lucide-react";
import { AccessibleDialog } from "./accessible-dialog.jsx";
import { displayDateTime } from "./display-time.mjs";
import { useDisplayTimeZone } from "./use-display-time.jsx";
import { proxyMatches } from './proxy-search.mjs';
import { PROXY_ALLOCATION_FILTERS, proxyAllocatable, proxyManuallyBindable, proxyMatchesAllocationFilter } from './proxy-availability.mjs';
import { deferredDialog } from './deferred-dialog.jsx';
import "./bound-ip-dialog.css";

const ProxyHistoryDialog = deferredDialog('IP 详情', () => import('./proxy-history-dialog.jsx').then(m => m.ProxyHistoryDialog));

function BoundIpSummary({ node, catalogState = 'loaded' }) {
  const states = [];
  if (catalogState !== 'loaded') {
    states.push([catalogState === 'missing' ? '已不在代理列表' : '状态待确认', 'muted']);
  } else {
    if (proxyAllocatable(node)) states.push(['可分配', 'available']);
    if (proxyMatchesAllocationFilter(node, 'exhausted')) states.push(['用量耗尽', 'warning']);
    if (proxyMatchesAllocationFilter(node, 'expired')) states.push(['已过期', 'danger']);
    if (proxyMatchesAllocationFilter(node, 'cooldown')) states.push(['分配冷却中', 'warning']);
    if (node.allocationPaused) states.push(['手动暂停分配', 'muted']);
    if (node.bindingLimitReached) states.push(['已达绑定上限', 'warning']);
    if (['inactive', 'disabled'].includes(node.status)) states.push(['已停用', 'muted']);
    if (!states.length) states.push([node.status === 'active' ? '暂不可分配' : '状态待确认', 'muted']);
  }
  const balance = node.iproyal?.status === 'matched' ? node.iproyal.gb_balance : null;
  const expiry = [node.expiresAt, node.iproyal?.expiresAt].map(Date.parse).filter(Number.isFinite);
  const date = value => Number.isFinite(Date.parse(value)) ? displayDateTime(value) : '未记录';
  return <span className="bound-ip-summary">
    <span className="bound-ip-statuses" aria-label="IP 分配状态">
      {states.map(([label, tone]) => <span key={label} className={`bound-ip-state is-${tone}`}>{label}</span>)}
    </span>
    <span className="bound-ip-facts">
      <span><span>添加时间</span><strong>{date(node.ipAddedAt)}</strong></span>
      <span title="同一 IPRoyal 订单的 IP 共用剩余流量额度；这里显示最近一次巡检结果">
        <span>剩余流量</span><strong>{Number.isFinite(balance) ? `${balance.toFixed(2)} GB（订单共享）` : '未获取'}{Number.isFinite(balance) && node.iproyal?.stale ? ' · 待刷新' : ''}</strong>
      </span>
      <span title="该 IP 已记录的去重绑定账号总数，包含当前绑定">
        <span>历史绑定账号</span><strong>{Number.isFinite(node.historicalAccountCount) ? `${node.historicalAccountCount} 个` : '未记录'}</strong>
      </span>
      <span><span>到期时间</span><strong>{expiry.length ? displayDateTime(new Date(Math.min(...expiry)).toISOString()) : '未记录'}</strong></span>
    </span>
  </span>;
}

export function BoundIpDialog({ job, loadOptions, request, blockedReason, onClose, onStarted }) {
  useDisplayTimeZone();
  const titleId = useId();
  const formId = useId();
  const [options, setOptions] = useState(null);
  const [readError, setReadError] = useState("");
  const [writeError, setWriteError] = useState("");
  const [reload, setReload] = useState(0);
  const [target, setTarget] = useState(null);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(null);
  const [query, setQuery] = useState('');
  const [allocationFilter, setAllocationFilter] = useState('all');
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setOptions(null);
    setReadError("");
    setTarget(null);
    void loadOptions(controller.signal).then(data => {
      if (!controller.signal.aborted) setOptions(data);
    }).catch(error => {
      if (!controller.signal.aborted) setReadError(error.message || "读取 IP 失败");
    });
    return () => controller.abort();
  }, [loadOptions, reload]);

  const currentIds = new Set((job.boundProxies || []).map(proxy => Number(proxy.id)).filter(id => id > 0));
  if (job.assignedProxyId && !currentIds.size) currentIds.add(Number(job.assignedProxyId));
  const isBound = currentIds.size > 0 || job.boundProxyStatus === "bound";
  const unavailable = blockedReason || (job.sub2apiRateLimited || job.sub2apiQuotaRestricted
    ? "账号当前受限，请在状态恢复后再更换绑定"
    : job.canForceRelogin !== true
      ? "请先完成当前账号任务，再更换绑定"
      : "");
  const reloginUnavailable = unavailable || (job.canLogoutAllSessions !== true ? "重新登录需要可用的登录会话；仍可仅切换绑定 IP" : "");
  const isCurrent = id => id === 0 ? !isBound : currentIds.size === 1 && currentIds.has(id);
  const close = () => { if (!pending.current) onClose(); };
  const visibleGroups = (options?.groups || []).map(group => ({ ...group,
    nodes: group.nodes.filter(node => proxyMatchesAllocationFilter(node, allocationFilter)
      && proxyMatches({ ...group, nodes: [node], names: [node.name] }, query)),
  })).filter(group => group.nodes.length);

  async function submit(event, relogin = false) {
    event.preventDefault();
    if (pending.current || !options || unavailable || (relogin && reloginUnavailable) || target === null || isCurrent(target)) return;
    pending.current = true;
    setBusy(relogin ? 'relogin' : 'binding');
    setWriteError("");
    try {
      const result = await request(`/api/jobs/${encodeURIComponent(job.id)}/proxy-binding`, {
        method: "POST", body: JSON.stringify({ proxyId: target, relogin, force }),
      });
      onStarted(result.job, { relogin });
    } catch (error) {
      setWriteError(error.message || "切换绑定失败");
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  return <AccessibleDialog className="bound-ip-dialog" labelledBy={titleId} closeDisabled={busy} onClose={close}>
    <div className="dialog-header">
      <h2 id={titleId}>切换绑定 IP</h2>
      <button type="button" className="icon-button" onClick={close} disabled={busy} aria-label="关闭切换绑定 IP"><X size={17} /></button>
    </div>
    <div className="bound-ip-dialog-body">
      <p className="bound-ip-account">{job.email}</p>
      <BoundIpHistory key={job.id} job={job} request={request} options={options} disabled={Boolean(busy)} />
      {unavailable && <p className="bound-ip-notice" role="status">{unavailable}</p>}
      {readError ? <div role="alert" className="bound-ip-notice">
        <span>{readError}</span>
        <button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重新读取</button>
      </div> : !options && <p className="bound-ip-notice" role="status">正在读取 IP 和绑定数量…</p>}
      {options && <form id={formId} onSubmit={submit}>
        <label className="bound-ip-notice">
          <input type="checkbox" checked={force} disabled={Boolean(busy)}
            onChange={event => { setForce(event.target.checked); setTarget(null); }} />强制指定 IP（忽略绑定上限和 IP 冷却）
        </label>
        <p className="bound-ip-notice">已到期、用量耗尽或暂停分配的 IP 仍不可选。</p>
        <label className="bound-ip-search">查找代理
          <input type="search" aria-label="搜索可绑定代理" placeholder="IP、名称或城市" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="proxy-inventory-filters" role="group" aria-label="可绑定代理状态筛选">
          {PROXY_ALLOCATION_FILTERS.map(([value, label]) => <button key={value} type="button"
            aria-pressed={allocationFilter === value} disabled={Boolean(busy)}
            onClick={() => { setAllocationFilter(value); setTarget(null); }}>{label}</button>)}
        </div>
        {!visibleGroups.length && <p className="bound-ip-notice" role="status">没有匹配的代理</p>}
        <fieldset className="bound-ip-options" disabled={busy || Boolean(unavailable)}>
          <legend className="sr-only">目标绑定</legend>
          {visibleGroups.map(group => <div className="bound-ip-option-group" key={group.ipAddress}>
            <div className="bound-ip-option-heading">
              <strong>{group.ipAddress}</strong><span>已绑定 {group.accountCount} 个账号{group.nodes[0]?.maxAccountsPerIp ? ` / 上限 ${group.nodes[0].maxAccountsPerIp}` : ''}</span>
            </div>
            <span className="bound-ip-location">{[...new Set(group.nodes.map(node => node.city).filter(Boolean))].join(' / ') || '城市待检测'}</span>
            {group.nodes.map(node => <div className="bound-ip-node" key={node.id}>
            <label className="bound-ip-option">
              <input type="radio" name={formId} value={node.id} disabled={isCurrent(Number(node.id)) || !proxyManuallyBindable(node, force)}
                checked={target === Number(node.id)} onChange={() => setTarget(Number(node.id))} />
              <span>{node.name} · {String(node.protocol).toUpperCase()}</span>
              {currentIds.has(Number(node.id)) && <small>当前绑定</small>}
            </label>
            <BoundIpSummary node={node} />
            </div>)}
          </div>)}
          <div className="bound-ip-option-group">
            <div className="bound-ip-option-heading">
              <strong>直连</strong><span>{Number.isFinite(options.directCount) ? `${options.directCount} 个账号` : "账号数待获取"}</span>
            </div>
            <label className="bound-ip-option">
              <input type="radio" name={formId} value="0" disabled={isCurrent(0)} checked={target === 0} onChange={() => setTarget(0)} />
              <span>解除 IP 绑定并改为直连</span>
            </label>
          </div>
        </fieldset>
      </form>}
      {writeError && <p className="bound-ip-notice" role="alert">{writeError}</p>}
      {options && !unavailable && <div className="bound-ip-action-note">
        <p className="bound-ip-notice">仅切换绑定 IP：同步 Sub2API 出口与该账号后续操作所用代理，保留现有登录和授权。</p>
        <p className="bound-ip-notice">切换并重新登录：登出会话后，使用所选 IP 重新登录、授权。</p>
        {reloginUnavailable && <p className="bound-ip-notice" role="status">{reloginUnavailable}</p>}
      </div>}
    </div>
    <div className="dialog-footer bound-ip-actions">
      <button type="button" className="cancel-button" onClick={close} disabled={busy}>取消</button>
      <button type="button" className="secondary-button" title={reloginUnavailable || undefined}
        onClick={event => submit(event, true)} disabled={!options || Boolean(reloginUnavailable) || Boolean(busy) || target === null || isCurrent(target)}>
        {busy === 'relogin' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}
        {busy === 'relogin' ? "正在提交…" : target === 0 ? "解除绑定并重新登录" : "切换并重新登录"}
      </button>
      <button type="submit" form={formId} className="primary-button" disabled={!options || Boolean(unavailable) || Boolean(busy) || target === null || isCurrent(target)}>
        {busy === 'binding' ? <LoaderCircle className="spin" size={15} /> : <Link2 size={15} />}
        {busy === 'binding' ? "正在同步绑定…" : "仅切换绑定 IP"}
      </button>
    </div>
  </AccessibleDialog>;
}

function BoundIpHistory({ job, request, options, disabled }) {
  useDisplayTimeZone();
  const titleId = useId();
  const [history, setHistory] = useState(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const optionsLoaded = Boolean(options);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    // Read saved history immediately, then refresh when the options request
    // finishes recording the latest pool bindings. History still works offline.
    void request(`/api/jobs/${encodeURIComponent(job.id)}/proxy-history`, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setHistory(data.history);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message || "读取历史 IP 失败");
    });
    return () => controller.abort();
  }, [job.id, request, optionsLoaded, reload]);
  const currentIps = new Set((job.boundProxies || []).map(proxy => proxy.ipAddress).filter(Boolean));
  const visible = history?.filter(item => proxyMatches(item, query));
  // Match the recorded IP, never a historical node ID that may have been reused.
  const currentByIp = new Map();
  for (const group of options?.groups || []) for (const node of group.nodes) {
    for (const ip of [node.ipAddress, node.detectedIpAddress].filter(Boolean)) {
      if (!currentByIp.has(ip)) currentByIp.set(ip, node);
    }
  }
  return <section className="bound-ip-history" aria-labelledby={titleId}>
    <div className="bound-ip-history-heading">
      <h3 id={titleId}>历史使用的 IP</h3>
      {history && <span>共 {history.length} 个</span>}
    </div>
    <p className="bound-ip-notice">按出口 IP 去重，保留已记录的绑定。</p>
    {history?.length > 0 && <label className="bound-ip-search">查找历史记录
      <input type="search" aria-label="搜索账号代理记录" placeholder="IP、代理名称、城市" value={query} onChange={event => setQuery(event.target.value)} />
    </label>}
    {error && <div role="alert" className="bound-ip-history-error">
      <span>{error}</span>
      <button type="button" className="secondary-button" onClick={() => setReload(value => value + 1)}>重试历史记录</button>
    </div>}
    {!history && !error && <p className="bound-ip-notice" role="status">正在读取历史 IP…</p>}
    {history?.length === 0 && <p className="bound-ip-notice">暂无历史 IP 记录</p>}
    {history?.length > 0 && <ul className="bound-ip-history-list" aria-label="历史 IP 列表">
      {visible.map(item => <li key={item.ipAddress} className={currentIps.has(item.ipAddress) ? 'is-current' : undefined}>
        <button type="button" className="bound-ip-history-card" aria-label={`查看历史 IP ${item.ipAddress} 的详情`} aria-haspopup="dialog"
          disabled={disabled} onClick={() => setSelected(item)}>
        <span className="bound-ip-history-heading">
          <strong>{item.ipAddress}</strong>
          {currentIps.has(item.ipAddress) && <small>当前绑定</small>}
        </span>
        <span className="bound-ip-history-names">{item.nodes?.map(node => `${node.name} · #${node.id}`).join(' / ')}</span>
        <span className="bound-ip-location">{[...new Set([item.quality?.exits?.[0]?.country, item.quality?.exits?.[0]?.region, item.quality?.exits?.[0]?.city].filter(Boolean))].join(' · ') || '暂无城市记录'}</span>
        <BoundIpSummary node={{ ...item, ...currentByIp.get(item.ipAddress) }}
          catalogState={currentByIp.has(item.ipAddress) ? 'loaded' : optionsLoaded ? 'missing' : 'unknown'} />
        {item.quality && <span>风险分 {item.quality.exits?.[0]?.riskScore ?? '未知'} · 检测 {displayDateTime(item.quality.checkedAt)}</span>}
        <span>{item.lastRequestAt ? `上次使用：${displayDateTime(item.lastRequestAt)}` : "暂无请求时间记录"}</span>
        <span className="bound-ip-history-detail-link">查看详情<ChevronRight size={13} aria-hidden="true" /></span>
        </button>
      </li>)}
    </ul>}
    {history?.length > 0 && !visible.length && <p className="bound-ip-notice">没有匹配的历史记录</p>}
    {selected && <ProxyHistoryDialog node={{ ...selected.nodes?.at(-1), ...selected }} request={request} showDetails
      historyUrl={`/api/jobs/${encodeURIComponent(job.id)}/proxy-history?ip=${encodeURIComponent(selected.ipAddress)}`}
      onClose={() => setSelected(null)} />}
  </section>;
}

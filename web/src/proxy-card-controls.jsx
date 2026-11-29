import React, { useRef, useState } from 'react';

function usePolicySave(node, request, onSaved) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  async function save(patch) {
    if (busy.current) return false;
    busy.current = true; setPending(true); setError('');
    try {
      const policy = await request(`/api/sub2api/proxies/${node.id}/allocation`, { method: 'PUT', body: JSON.stringify(patch) });
      onSaved(node, policy);
      return true;
    } catch (e) { setError(e.message); return false; }
    finally { busy.current = false; setPending(false); }
  }
  return { save, pending, error };
}

export function ProxyAllocationControl({ node, request, onSaved, disabled }) {
  const { save, pending, error } = usePolicySave(node, request, onSaved);
  const reuse = Boolean(node.reuseCooldown?.paused);
  const auto = reuse || Boolean(node.iproyal?.autoAllocationPaused);
  return <div className="proxy-allocation-control">
    <button type="button" role="switch" className="proxy-management-switch"
      aria-label={`参与分配 · ${node.name} · #${node.id}`} aria-checked={!node.allocationPaused && !auto}
      aria-busy={pending} disabled={disabled || pending || auto}
      title={reuse ? '距最后请求尚未满足使用冷却间隔，到期后自动恢复候选资格' : auto ? node.iproyal?.usageCooldownPaused ? '单 IP 新增用量超限，冷却期间暂停新分配和轮转选入' : '订单剩余用量达到停分配阈值，巡检自动暂停新分配' : '仅影响新分配，已有绑定继续使用'}
      onClick={() => save({ allocationPaused: !node.allocationPaused })}>
      <span className="proxy-management-switch-text">{pending ? '保存中' : reuse ? '使用冷却' : node.iproyal?.usageCooldownPaused ? '用量冷却' : auto ? '用量耗尽' : node.allocationPaused ? '暂停分配' : '允许分配'}</span>
      <span className="proxy-management-switch-track" aria-hidden="true"><span className="proxy-management-switch-thumb" /></span>
    </button>
    {node.allocationPaused && auto && <small>手动暂停已保留</small>}
    {error && <small role="alert" className="proxy-management-node-error">{error}</small>}
  </div>;
}

export function ProxyCostControl({ node, request, onSaved, disabled }) {
  const [draft, setDraft] = useState(null);
  const { save, pending, error } = usePolicySave(node, request, onSaved);
  const synced = node.iproyal?.costSyncEnabled;
  const value = (synced ? null : draft) ?? String(node.ipCostCny ?? 0);
  return <form className="proxy-cost-control" onSubmit={async e => {
    e.preventDefault();
    if (!synced && await save({ ipCostCny: value })) setDraft(null);
  }}>
    <label>IP 成本（元）<input aria-label={`IP 成本（元）· ${node.ipAddress || node.host}`} type="number"
      min="0" max="1000000000" step="0.01" required value={value} disabled={disabled || pending || synced}
      onChange={e => setDraft(e.target.value)} /></label>
    {!synced && <button type="submit" className="secondary-button compact-btn" disabled={disabled || pending || draft === null}>
      {pending ? '保存中…' : '保存成本'}</button>}
    <small>{synced ? '随 IPRoyal 巡检同步' : '当前购买周期的 IP 成本'}</small>
    {error && <small role="alert" className="proxy-management-node-error">{error}</small>}
  </form>;
}

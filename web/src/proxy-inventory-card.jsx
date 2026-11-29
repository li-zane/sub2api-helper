import React, { useState } from 'react';
import { Pencil, History, LoaderCircle, ChevronRight, Trash2 } from 'lucide-react';
import { ProxyQualityCheck } from './proxy-quality.jsx';
import { ProxyAllocationControl, ProxyCostControl } from './proxy-card-controls.jsx';
import { IproyalBalance } from './iproyal-patrol.jsx';
import { deferredDialog } from './deferred-dialog.jsx';
import { displayDateTime } from './display-time.mjs';
import { useDisplayTimeZone } from './use-display-time.jsx';

const ProxyHistoryDialog = deferredDialog('IP 使用记录', () => import('./proxy-history-dialog.jsx').then(m => m.ProxyHistoryDialog));

export function ProxyInventoryCard({ node, now, changes, editDisabled, onEdit, onDelete, onToggle, request, onPolicySaved, onChecked }) {
  useDisplayTimeZone();
  const [history, setHistory] = useState(false);
  const ip = node.ipAddress || node.host;
  const enabled = node.status === 'active';
  const expired = node.status === 'expired';
  const known = enabled || expired || ['inactive', 'disabled'].includes(node.status);
  const expiry = Date.parse(node.expiresAt);
  const canReactivate = !expired || (Number.isFinite(expiry) && expiry > now);
  const statusHint = expired ? canReactivate
    ? `号池仍标记为已过期，有效期至 ${displayDateTime(node.expiresAt)}；点击恢复启用`
    : '代理已过期，请续期并同步有效期后再启用'
    : !known ? `号池返回状态：${node.status || '未提供'}，请重新读取` : undefined;
  const { pending, error } = changes[node.id] || {};
  const protocol = String(node.protocol || '').toUpperCase();
  const description = [node.name, protocol, `${node.host}:${node.port}`, `#${node.id}`].join(' · ');
  const cooldown = Boolean(node.iproyal?.usageCooldownPaused || node.reuseCooldown?.paused);
  const autoPaused = Boolean(node.iproyal?.autoAllocationPaused);
  const manuallyPaused = Boolean(node.allocationPaused);
  const cardStateClass = [
    'proxy-management-card',
    'proxy-single-ip-card',
    known && !enabled ? 'is-disabled' : '',
    cooldown ? 'is-cooldown' : (autoPaused || manuallyPaused) ? 'is-paused' : '',
  ].filter(Boolean).join(' ');

  return (
    <article className={cardStateClass} aria-label={`代理 IP ${ip}`}>
      <div className="proxy-management-card-header">
        <button
          type="button"
          className="segment-ip-code proxy-edit-trigger"
          disabled={editDisabled || pending}
          title="编辑代理配置"
          aria-label={`编辑代理 ${ip}`}
          onClick={() => onEdit([node])}
        >
          <span>{ip}</span>
          <Pencil size={12} aria-hidden="true" />
        </button>
        <span className="proxy-management-protocol">{protocol}</span>
        <button type="button" className="proxy-card-delete" disabled={editDisabled || pending}
          aria-label={`删除代理 ${ip}`} title="删除代理" onClick={() => onDelete(node)}>
          <Trash2 size={13} aria-hidden="true" /><span>删除</span>
        </button>
      </div>

      <div className="proxy-card-summary">
        <div className="proxy-card-identity">
          <strong title={description}>{node.name}</strong>
          <span className={`proxy-account-pill${(node.accountCount || 0) > 0 ? ' has-accounts' : ''}`}>
            #{node.id} · {node.accountCount || 0} 个账号
          </span>
        </div>

        <div className="proxy-card-meta-list">
          <div className="proxy-card-added">
            <span>添加于</span>
            {node.ipAddedAt ? (
              <time dateTime={node.ipAddedAt}>{displayDateTime(node.ipAddedAt)}</time>
            ) : (
              <span className="is-empty">原始日期未记录</span>
            )}
          </div>
          <div className="proxy-card-last-used">
            <span>最近使用</span>
            {node.lastRequestAt ? (
              <time dateTime={node.lastRequestAt}>{displayDateTime(node.lastRequestAt)}</time>
            ) : (
              <span className="is-empty">暂无请求记录</span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="proxy-history-trigger"
          onClick={() => setHistory(true)}
          aria-label={`查看 ${ip} 的使用记录`}
        >
          <span className="proxy-history-trigger-main">
            <History size={13} aria-hidden="true" />
            <span>使用记录</span>
          </span>
          <span className="proxy-history-trigger-meta">
            <span>历史绑定 {node.historicalAccountCount ?? '—'} 个账号</span>
            <ChevronRight size={13} aria-hidden="true" />
          </span>
        </button>
      </div>

      <div className="proxy-card-content">
        {node.reuseCooldown?.paused && <div className="proxy-reuse-cooldown" role="status">
          <strong>使用冷却</strong>
          <span>{node.reuseCooldown.availableAt ? `恢复分配时间：${displayDateTime(node.reuseCooldown.availableAt)}` : '等待读取 IP 使用记录'}</span>
          <small>距最后请求 {node.reuseCooldown.days} 天{node.reuseCooldown.extraDays > 0 ? ` + 最近使用曾降智，追加 ${node.reuseCooldown.extraDays} 天` : ''}；已有绑定继续使用</small>
        </div>}
        <ProxyQualityCheck
          key={`${node.id}:${node.host}:${node.port}`}
          compact
          request={request}
          name={`${ip} · ${node.name}`}
          target={{ target: 'sub2api', proxyId: node.id }}
          disabled={editDisabled}
          pending={node.qualityPending}
          savedResult={node.quality}
          onChecked={onChecked}
        />
        {node.iproyal && (
          <div
            className={`proxy-iproyal-panel${
              cooldown ? ' is-cooldown' : autoPaused ? ' is-paused' : node.iproyal.status !== 'matched' ? ' is-unmatched' : ''
            }`}
          >
            <IproyalBalance record={node.iproyal} now={now} />
          </div>
        )}
      </div>

      <div className="proxy-card-footer">
        <div className="proxy-management-node-controls">
          <ProxyAllocationControl node={node} request={request} onSaved={onPolicySaved} disabled={editDisabled} />
          <button
            type="button"
            role="switch"
            className="proxy-management-switch"
            aria-label={`代理启用状态 · ${description} · ${ip}`}
            aria-checked={enabled}
            aria-busy={Boolean(pending)}
            disabled={editDisabled || Boolean(pending) || !known || !canReactivate}
            title={statusHint}
            onClick={() => onToggle(node, enabled ? 'inactive' : 'active')}
          >
            <span className="proxy-management-switch-text">
              {pending ? '保存中' : expired ? '已过期' : !known ? '状态未知' : enabled ? '已启用' : '已停用'}
            </span>
            <span className="proxy-management-switch-track" aria-hidden="true">
              <span className="proxy-management-switch-thumb">{pending && <LoaderCircle size={10} className="spin" />}</span>
            </span>
          </button>
        </div>
        {error && (
          <p role="alert" className="proxy-management-node-error">
            {error}
          </p>
        )}
        <ProxyCostControl node={node} request={request} onSaved={onPolicySaved} disabled={editDisabled} />
      </div>

      {history && <ProxyHistoryDialog node={node} request={request} onClose={() => setHistory(false)} />}
    </article>
  );
}

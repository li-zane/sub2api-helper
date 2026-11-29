import React, { useState } from 'react';
import { Pencil, History, LoaderCircle, ChevronRight } from 'lucide-react';
import { ProxyQualityCheck } from './proxy-quality.jsx';
import { ProxyAllocationControl, ProxyCostControl } from './proxy-card-controls.jsx';
import { IproyalBalance } from './iproyal-patrol.jsx';
import { deferredDialog } from './deferred-dialog.jsx';
import { displayDateTime } from './display-time.mjs';
import { useDisplayTimeZone } from './use-display-time.jsx';

const ProxyHistoryDialog = deferredDialog('IP 使用记录', () => import('./proxy-history-dialog.jsx').then(m => m.ProxyHistoryDialog));

export function ProxyInventoryCard({ node, now, changes, editDisabled, onEdit, onToggle, request, onPolicySaved, onChecked }) {
  useDisplayTimeZone();
  const [history, setHistory] = useState(false);
  const ip = node.ipAddress || node.host;
  const enabled = node.status === 'active';
  const known = enabled || ['inactive', 'disabled'].includes(node.status);
  const { pending, error } = changes[node.id] || {};
  const protocol = String(node.protocol || '').toUpperCase();
  const description = [node.name, protocol, `${node.host}:${node.port}`, `#${node.id}`].join(' · ');
  const cooldown = Boolean(node.iproyal?.usageCooldownPaused);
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
            disabled={editDisabled || Boolean(pending) || !known}
            onClick={() => onToggle(node, enabled ? 'inactive' : 'active')}
          >
            <span className="proxy-management-switch-text">
              {pending ? '保存中' : !known ? '状态未知' : enabled ? '已启用' : '已停用'}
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

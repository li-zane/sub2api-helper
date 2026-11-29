import React, { useEffect, useId, useMemo, useState } from 'react';
import { X, RefreshCw, History, LoaderCircle } from 'lucide-react';
import { AccessibleDialog } from './accessible-dialog.jsx';
import { displayDateTime } from './display-time.mjs';
import { useDisplayTimeZone } from './use-display-time.jsx';
import './proxy-history-dialog.css';

const labels = {
  match: '不降智',
  mismatch: '降智',
  pending: '待检测',
  unknown: '结果不确定',
  error: '检测失败',
  unused: '未使用',
};

const stateOrder = ['mismatch', 'match', 'pending', 'unknown', 'error', 'unused'];

const time = value => (value ? displayDateTime(value) : '暂无记录');

function formatDuration(from, to) {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return '';
  const minutes = Math.floor((end - start) / 60000);
  if (minutes < 1) return '不足 1 分钟';
  const hours = Math.floor(minutes / 60);
  if (hours < 1) return `${minutes} 分钟`;
  const days = Math.floor(hours / 24);
  if (days < 1) return `${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分钟` : ''}`;
  return `${days} 天${hours % 24 ? ` ${hours % 24} 小时` : ''}`;
}

export function ProxyHistoryDialog({ node, request, onClose, historyUrl, showDetails = false }) {
  useDisplayTimeZone();
  const titleId = useId();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('periods');
  const [days, setDays] = useState('30');
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    const to = new Date();
    const from = new Date(to.getTime() - Number(days) * 86400000);
    const search = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), offset: String(offset) });
    const endpoint = historyUrl || `/api/sub2api/proxies/${node.id}/history`;
    request(`${endpoint}${endpoint.includes('?') ? '&' : '?'}${search}`, { signal: controller.signal })
      .then(value => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [node.id, historyUrl, request, days, offset, refresh]);

  const rawPeriods = data?.periods || [];
  const stateCounts = useMemo(() => {
    const counts = new Map();
    for (const row of rawPeriods) {
      const key = labels[row.status] ? row.status : 'pending';
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return stateOrder.filter(key => counts.has(key)).map(key => [key, counts.get(key)]);
  }, [rawPeriods]);

  const needle = query.trim().toLowerCase();
  const periods = rawPeriods.filter(row => {
    const key = labels[row.status] ? row.status : 'pending';
    if (statusFilter !== 'all' && key !== statusFilter) return false;
    if (!needle) return true;
    const accountText = (row.email || '未绑定账号 未使用').toLowerCase();
    const stateText = (labels[key] || '').toLowerCase();
    return accountText.includes(needle) || stateText.includes(needle);
  });

  const record = data?.proxy || node;
  const ip = record.ipAddress || record.host;
  const protocol = record.protocol ? String(record.protocol).toUpperCase() : '';
  const title = showDetails ? 'IP 详情' : 'IP 使用记录';

  return (
    <AccessibleDialog className="proxy-history-dialog" labelledBy={titleId} onClose={onClose}>
      <div className="dialog-header proxy-history-header">
        <div className="proxy-history-heading">
          <div className="proxy-history-title-row">
            <History size={17} aria-hidden="true" className="proxy-history-title-icon" />
            <h2 id={titleId}>{title}</h2>
          </div>
          <div className="proxy-history-subtitle">
            <code>{ip}</code>
            {protocol && <span className="proxy-history-protocol">{protocol}</span>}
            <span className="proxy-history-node-name">{record.name}</span>
          </div>
        </div>
        <button className="icon-button" type="button" aria-label={`关闭 ${title}`} onClick={onClose}>
          <X size={18} />
        </button>
      </div>

      <div className="proxy-history-top">
        <div className="proxy-history-meta-grid">
          <div className="proxy-history-meta-cell">
            <span>添加日期</span>
            <strong>{record.ipAddedAt ? time(record.ipAddedAt) : '原始日期未记录'}</strong>
          </div>
          <div className="proxy-history-meta-cell">
            <span>记录起点</span>
            <strong>{data ? time(data.recordedSince) : '读取中…'}</strong>
          </div>
          <div className="proxy-history-meta-cell">
            <span>最近观察</span>
            <strong>{data ? time(data.observedThrough) : '读取中…'}</strong>
          </div>
        </div>

        <div className="proxy-history-tab-row">
          <div className="proxy-history-tabs" role="tablist" aria-label="IP 记录类型">
            <button type="button" role="tab" aria-selected={tab === 'periods'} onClick={() => setTab('periods')}>
              智商检测时间段
            </button>
            <button type="button" role="tab" aria-selected={tab === 'accounts'} onClick={() => setTab('accounts')}>
              绑定过的账号{data ? ` · ${data.totalAccounts}` : ''}
            </button>
          </div>
          <button
            className="secondary-button compact-btn proxy-history-refresh"
            type="button"
            aria-label="刷新 IP 记录"
            disabled={!data && !error}
            onClick={() => setRefresh(x => x + 1)}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>刷新</span>
          </button>
        </div>
      </div>

      <div className="proxy-history-body">
        {showDetails && <section className="proxy-history-details" aria-label="代理详情">
          <dl>
            <div><dt>代理地址</dt><dd>{record.host ? `${record.host}${record.port ? `:${record.port}` : ''}` : '原始地址未记录'}</dd></div>
            <div><dt>最近使用</dt><dd>{time(record.lastRequestAt)}</dd></div>
            <div><dt>城市 / 地区</dt><dd>{[...new Set([record.quality?.exits?.[0]?.country, record.quality?.exits?.[0]?.region, record.quality?.exits?.[0]?.city].filter(Boolean))].join(' · ') || '暂无城市记录'}</dd></div>
            <div><dt>出口检测</dt><dd>{record.quality ? `${record.quality.status === 'ok' ? record.quality.stable === true ? '出口稳定' : '出口稳定性待确认' : record.quality.status === 'partial' ? '部分成功' : '检测失败'} · ${time(record.quality.checkedAt)}` : '暂无检测记录'}</dd></div>
            <div><dt>风险分</dt><dd>{record.quality?.exits?.[0]?.riskScore == null ? '未知' : `${record.quality.exits[0].riskScore} / 100`}</dd></div>
            <div><dt>ChatGPT 延迟</dt><dd>{record.quality?.chatgpt?.latencyMs == null ? '暂无记录' : `${record.quality.chatgpt.latencyMs} ms`}</dd></div>
          </dl>
          <p className="proxy-history-note">显示该出口已保存的详情与使用记录；代理被删除后，历史记录仍会保留。</p>
        </section>}
        {error && (
          <div role="alert" className="dialog-error proxy-history-error">
            <span>{error}</span>
            <button type="button" className="secondary-button compact-btn" onClick={() => setRefresh(x => x + 1)}>
              重试
            </button>
          </div>
        )}

        {!data && !error && (
          <p role="status" className="proxy-history-loading">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span>正在读取记录…</span>
          </p>
        )}

        {data && tab === 'periods' && (
          <div role="tabpanel" aria-label="智商检测时间段" className="proxy-history-panel">
            <div className="proxy-history-filters">
              <label className="proxy-history-range">
                <span>时间范围</span>
                <select
                  value={days}
                  onChange={e => {
                    setDays(e.target.value);
                    setStatusFilter('all');
                  }}
                >
                  <option value="7">最近 7 天</option>
                  <option value="30">最近 30 天</option>
                  <option value="90">最近 90 天</option>
                </select>
              </label>
              <div className="proxy-history-search">
                <input
                  type="search"
                  aria-label="筛选时间段账号"
                  placeholder="输入账号邮箱筛选"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
                {query && (
                  <button
                    type="button"
                    className="proxy-history-clear"
                    aria-label="清除账号筛选"
                    onClick={() => setQuery('')}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {!data.truncated && rawPeriods.length > 0 && (
              <div className="proxy-history-summary" aria-label="按检测状态筛选">
                <button
                  type="button"
                  className={`proxy-history-chip${statusFilter === 'all' ? ' is-active' : ''}`}
                  aria-pressed={statusFilter === 'all'}
                  onClick={() => setStatusFilter('all')}
                >
                  {`全部 ${rawPeriods.length}`}
                </button>
                {stateCounts.map(([key, count]) => (
                  <button
                    key={key}
                    type="button"
                    className={`proxy-history-chip state-${key}${statusFilter === key ? ' is-active' : ''}`}
                    aria-pressed={statusFilter === key}
                    onClick={() => setStatusFilter(current => (current === key ? 'all' : key))}
                  >
                    {`${labels[key]} ${count}`}
                  </button>
                ))}
              </div>
            )}

            <p className="proxy-history-note">
              相同账号的连续同状态合并显示。时间段以绑定观察和检测结果为准；历史数据缺失时不推算。“待检测”表示已绑定但尚无检测结果。
            </p>

            {data.truncated ? (
              <p role="status" className="proxy-history-notice">
                记录较多，请缩小时间范围后查看。
              </p>
            ) : periods.length ? (
              <ol className="proxy-history-periods">
                {periods.map((row, i) => {
                  const status = labels[row.status] ? row.status : 'pending';
                  const duration = formatDuration(row.from, row.to);
                  return (
                    <li key={`${row.email}:${row.from}:${i}`} className={`state-${status}`}>
                      <div className="proxy-history-period-head">
                        <div className="proxy-history-period-identity">
                          <span className="proxy-history-state">{labels[status]}</span>
                          <strong className={!row.email ? 'is-unused' : undefined}>{row.email || '未绑定账号'}</strong>
                        </div>
                        {duration && <span className="proxy-history-duration">{duration}</span>}
                      </div>
                      <time>
                        {time(row.from)} — {time(row.to)}
                      </time>
                    </li>
                  );
                })}
              </ol>
            ) : rawPeriods.length > 0 ? (
              <div className="proxy-history-empty">
                <p>没有匹配当前筛选条件的记录</p>
                <button
                  type="button"
                  className="secondary-button compact-btn"
                  onClick={() => {
                    setQuery('');
                    setStatusFilter('all');
                  }}
                >
                  显示全部时间段
                </button>
              </div>
            ) : (
              <p className="empty-inline-note">这段时间暂无可展示的记录</p>
            )}
          </div>
        )}

        {data && tab === 'accounts' && (
          <div role="tabpanel" aria-label="绑定过的账号" className="proxy-history-panel">
            {data.accounts.length ? (
              <ul className="proxy-history-accounts">
                {data.accounts.map(row => (
                  <li key={row.key} className={row.current ? 'is-current' : undefined}>
                    <div className="proxy-history-account-head">
                      <strong>{row.email || '历史账号（名称未记录）'}</strong>
                      <span className={`proxy-history-bind-badge${row.current ? ' is-current' : ''}`}>
                        {row.current ? '最近观察时绑定' : '历史绑定'}
                      </span>
                    </div>
                    <small>最近使用：{time(row.lastRequestAt)}</small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-inline-note">暂无绑定记录</p>
            )}
            <div className="proxy-history-pages">
              <button
                type="button"
                className="secondary-button compact-btn"
                disabled={!offset}
                onClick={() => setOffset(Math.max(0, offset - 50))}
              >
                上一页
              </button>
              <span>第 {Math.floor(offset / 50) + 1} 页</span>
              <button
                type="button"
                className="secondary-button compact-btn"
                disabled={data.nextOffset === null}
                onClick={() => setOffset(data.nextOffset)}
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </div>
    </AccessibleDialog>
  );
}

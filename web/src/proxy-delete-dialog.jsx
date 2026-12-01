import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import { AccessibleDialog } from './accessible-dialog.jsx';
import { notify } from './toast-events.mjs';
import './proxy-create-dialog.css';
import './proxy-edit-dialog.css';

export function ProxyDeleteDialog({ proxy, request, onClose, onDeleted }) {
  const titleId = useId();
  const [loaded, setLoaded] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [accountAction, setAccountAction] = useState('binding');
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoaded(null); setError('');
    request(`/api/sub2api/proxies/${proxy.id}?deletion=1`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setLoaded(value);
    }).catch(e => {
      if (!controller.signal.aborted) setError(e.message || '读取代理配置失败');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [proxy.id, request, reload]);
  const deletion = loaded?.deletion;
  const ready = !loading && loaded?.proxy.id === proxy.id && Boolean(loaded.revision && deletion?.revision);
  const canRelogin = deletion?.accounts.every(account => account.canRelogin);
  const current = loaded?.proxy || proxy;
  const close = () => { if (!busy.current) onClose(); };
  async function remove() {
    if (busy.current || !ready) return;
    busy.current = true; setPending(true); setError('');
    try {
      const result = await request(`/api/sub2api/proxies/${proxy.id}`, { method: 'DELETE', body: JSON.stringify({
        revision: loaded.revision, accountsRevision: deletion.revision, accountAction,
      }) });
      if (!alive.current) return;
      if (result.accounts?.length) notify(`代理已删除：${result.accounts.filter(account => !account.paused).length} 个账号已切换 IP，${result.accounts.filter(account => account.paused).length} 个账号已暂停巡检并停用号池`);
      onDeleted(proxy.id); onClose();
    } catch (e) {
      if (alive.current) setError(e.message || '删除代理失败');
    } finally { busy.current = false; if (alive.current) setPending(false); }
  }
  return <AccessibleDialog className="proxy-create-dialog proxy-delete-dialog" labelledBy={titleId} closeDisabled={pending} onClose={close}>
    <div className="dialog-header"><h2 id={titleId}>删除代理</h2></div>
    <div className="proxy-create-body">
      <p>从号池删除 <strong>{current.name}</strong>（{String(current.protocol || '').toUpperCase()} · {current.host}:{current.port}）？</p>
      <p>删除后需要重新添加才能使用，已保存的使用历史会保留。</p>
      {deletion?.accounts.length > 0 && <section className="proxy-delete-accounts" aria-label="绑定账号处理">
        <h3>该 IP 仍绑定 {deletion.accounts.length} 个账号</h3>
        <ul>{deletion.accounts.map(account => <li key={account.key || account.email}>{account.email}</li>)}</ul>
        <fieldset disabled={pending}>
          <legend>是否为绑定账号切换 IP？</legend>
          <label><input type="radio" name={titleId} checked={accountAction !== 'pause'} onChange={() => setAccountAction('binding')} />切换到其他可分配 IP（按绑定数量均衡分配）</label>
          <label><input type="radio" name={titleId} checked={accountAction === 'pause'} onChange={() => setAccountAction('pause')} />不切换，暂停巡检并停用号池账号</label>
          {accountAction !== 'pause' && <label className="proxy-delete-method">切换方式
            <select aria-label="删除代理后的 IP 切换方式" value={accountAction} onChange={event => setAccountAction(event.target.value)}>
              <option value="binding">仅切换绑定 IP</option>
              <option value="relogin" disabled={!canRelogin}>切换并重新登录{!canRelogin ? '（部分账号缺少登录会话）' : ''}</option>
            </select>
          </label>}
        </fieldset>
        <p role="status">{deletion.availableIpCount ? `当前有 ${deletion.availableIpCount} 个其他可分配 IP。` : '当前没有其他可分配 IP。'}
          没有可分配 IP 的账号会暂停巡检、停用号池并解除原绑定，等待手动分配新 IP。</p>
      </section>}
      {deletion && !deletion.accounts.length && <p>该 IP 当前没有绑定账号。</p>}
      {loading && <p className="proxy-edit-loading" role="status"><LoaderCircle size={15} className="spin" />正在核对代理配置…</p>}
      {error && <div className="proxy-error-banner" role="alert"><AlertCircle size={15} /><span>{error}</span></div>}
      {error && <button type="button" className="secondary-button" disabled={pending} onClick={() => setReload(value => value + 1)}><RefreshCw size={14} />重新读取</button>}
    </div>
    <div className="dialog-footer proxy-dialog-footer">
      <button type="button" className="cancel-button" data-dialog-initial-focus disabled={pending} onClick={close}>取消</button>
      <button type="button" className="danger-button" disabled={!ready || pending} onClick={remove}>
        {pending ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}{pending ? '删除中…' : '确认删除'}
      </button>
    </div>
  </AccessibleDialog>;
}

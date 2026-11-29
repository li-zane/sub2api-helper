import React, { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import { AccessibleDialog } from './accessible-dialog.jsx';
import './proxy-create-dialog.css';
import './proxy-edit-dialog.css';

export function ProxyDeleteDialog({ proxy, request, onClose, onDeleted }) {
  const titleId = useId();
  const [loaded, setLoaded] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoaded(null); setError('');
    request(`/api/sub2api/proxies/${proxy.id}`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setLoaded(value);
    }).catch(e => {
      if (!controller.signal.aborted) setError(e.message || '读取代理配置失败');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [proxy.id, request, reload]);
  const ready = !loading && loaded?.proxy.id === proxy.id && Boolean(loaded.revision);
  const current = loaded?.proxy || proxy;
  const close = () => { if (!busy.current) onClose(); };
  async function remove() {
    if (busy.current || !ready) return;
    busy.current = true; setPending(true); setError('');
    try {
      await request(`/api/sub2api/proxies/${proxy.id}`, { method: 'DELETE', body: JSON.stringify({ revision: loaded.revision }) });
      if (!alive.current) return;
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
      <p>如果该代理仍有绑定账号，请先在账号的「绑定 IP」中更换或解除绑定，完成同步后再删除。</p>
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

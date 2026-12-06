import React, { useEffect, useRef, useState } from "react";
import { Download, RefreshCw } from "lucide-react";

const phases = { downloading: "下载更新中…", loading: "安装环境中…", verifying: "验证环境中…", succeeded: "环境已更新", failed: "更新失败，继续使用原环境" };
const pending = status => ['downloading', 'loading', 'verifying'].includes(status?.phase);
export function CodexRuntimeSettings({ request, disabled, onUpdated }) {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const live = useRef(false), requestBusy = useRef(false), callback = useRef(onUpdated), lastPhase = useRef(null);
  callback.current = onUpdated;
  useEffect(() => {
    live.current = true; let timer;
    const poll = async () => {
      try {
        const value = await request('/api/codex-cli/runtime');
        if (!live.current) return;
        setData(value);
        if (value.phase === 'succeeded' && lastPhase.current && lastPhase.current !== 'succeeded') callback.current?.();
        lastPhase.current = value.phase;
        if (pending(value)) timer = setTimeout(poll, 1500);
      } catch (e) { if (live.current) setError(e.message); }
    };
    poll();
    return () => { live.current = false; clearTimeout(timer); };
  }, [request, pending(data)]);
  async function act(action) {
    if (requestBusy.current || disabled || pending(data)) return;
    requestBusy.current = true; setBusy(true); setError('');
    try {
      const result = await request(`/api/codex-cli/runtime/${action}`, { method: 'POST', body: JSON.stringify(action === 'update' ? { version: data.latestVersion } : {}) });
      if (live.current) { setData(result); lastPhase.current = result.phase; }
    } catch (e) { if (live.current) setError(e.message); }
    finally { requestBusy.current = false; if (live.current) setBusy(false); }
  }
  return <section className="cli-runtime-settings" aria-label="Codex 登录环境">
    <h4>Codex 登录环境</h4>
    <p className="cli-auth-note">当前版本 {data?.currentVersion || '—'}{data?.latestVersion ? ` · 可用版本 ${data.latestVersion}` : ''}</p>
    {phases[data?.phase] && <p role="status" className="cli-auth-note">{phases[data.phase]}</p>}
    {(error || data?.error) && <p role="alert" className="cli-ua-error">{error || data.error}</p>}
    <p className="cli-auth-note">更新经验证的 Codex 容器环境，成功后供新的授权任务使用；正在进行的授权继续使用原环境。</p>
    <div className="cli-ua-actions">
      <button type="button" className="cancel-button" disabled={disabled || busy || pending(data)} onClick={() => act('check')}><RefreshCw size={14} aria-hidden="true" />检查 Codex 更新</button>
      <button type="button" className="cancel-button" disabled={disabled || busy || pending(data) || !data?.available} onClick={() => act('update')}><Download size={14} aria-hidden="true" />更新 Codex 环境</button>
    </div>
  </section>;
}

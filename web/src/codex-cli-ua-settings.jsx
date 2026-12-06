import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, RefreshCw } from "lucide-react";
import { displayDateTime } from "./display-time.mjs";
import { useDisplayTimeZone } from "./use-display-time.jsx";
import { CodexRuntimeSettings } from "./codex-runtime-settings.jsx";

export function CodexCliUaSettings({ request, disabled, onSyncBusy, authMode = "cli" }) {
  useDisplayTimeZone();
  const [data, setData] = useState(null), [busy, setBusy] = useState("read");
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [gatewayDraft, setGatewayDraft] = useState('');
  const independent = authMode === 'sub2api';
  const live = useRef(false), inFlight = useRef(false), generation = useRef(0);
  useEffect(() => {
    live.current = true;
    const current = ++generation.current;
    inFlight.current = true;
    setBusy("read"); setError(""); setData(null);
    request("/api/codex-cli/ua/read", { method: "POST", body: JSON.stringify({ includeCli: authMode === 'cli' }) }).then(result => {
      if (live.current && current === generation.current) { setData(result); setGatewayDraft(result.gateway?.userAgent || ''); }
    }, e => { if (live.current && current === generation.current) setError(e.message); }).finally(() => {
      if (live.current && current === generation.current) { inFlight.current = false; setBusy(""); }
    });
    return () => { live.current = false; };
  }, [request, authMode]);

  async function act(action) {
    if (inFlight.current || disabled) return;
    inFlight.current = true; setBusy(action); setError(""); setNotice("");
    if (action === "sync" || action === 'gateway') onSyncBusy(true);
    try {
      const body = action === "sync" ? { contextId: data.contextId, cliUserAgent: data.cli.userAgent, gatewayUserAgent: data.gateway.userAgent }
        : action === 'gateway' ? { contextId: data.contextId, gatewayUserAgent: data.gateway.userAgent, userAgent: gatewayDraft }
          : { refreshCli: true, includeCli: true };
      const result = await request(`/api/codex-cli/ua/${action}`, { method: "POST", body: JSON.stringify(body) });
      if (live.current) {
        setData(result);
        setGatewayDraft(result.gateway?.userAgent || '');
        if (action === "sync") setNotice(result.changed ? "号池 UA 已同步，并已读回核验。" : "两端 UA 已一致，无需更新。");
        if (action === 'gateway') setNotice('号池 UA 已保存并读回核验。');
      }
    } catch (e) {
      if (live.current) { setError(e.message); setData(null); }
    } finally {
      inFlight.current = false;
      if (live.current) { setBusy(""); if (action === "sync" || action === 'gateway') onSyncBusy(false); }
    }
  }
  const ready = data?.cli?.userAgent && typeof data?.gateway?.userAgent === "string" && !data.cli.error && !data.gateway.error;
  const errors = [error, data?.cli?.error, data?.gateway?.configured ? data.gateway.error : null].filter(Boolean);
  return <><section className="cli-ua-settings" aria-labelledby="cli-ua-title" aria-busy={Boolean(busy)}>
    <div className="cli-ua-heading"><h4 id="cli-ua-title">Codex User-Agent</h4>
      <span className="cli-ua-state" role="status">{busy === "read" ? "正在读取…" : busy ? "正在保存…" : independent ? "号池独立设置" : ready ? data.matches ? "已一致" : "未同步" : "待读取"}</span>
    </div>
    <dl className="cli-ua-values">
      <div><dt>当前 CLI UA</dt><dd><code>{data?.cli?.userAgent || (data?.cli?.error ? "暂未读取成功" : "—")}</code></dd></div>
      <div><dt>号池 UA</dt><dd><code>{data?.gateway?.userAgent === "" ? "未设置（空值）" : data?.gateway?.userAgent || (data?.gateway?.error ? "暂未读取成功" : "—")}</code></dd></div>
    </dl>
    <p className="cli-auth-note">{independent ? 'Sub2API 负责授权时，号池 UA 可独立设置，无需与本机 Codex 登录环境一致。先保存授权方式，再保存下方 UA。' : 'CLI UA 读取自当前登录环境；授权时不自动同步。同步按钮立即更新号池的全局 OpenAI Codex UA。'}</p>
    {independent && <label className="settings-field cli-ua-editor"><span>号池 Codex UA</span><input aria-label="独立号池 Codex UA" type="text" maxLength={512} value={gatewayDraft} disabled={Boolean(busy) || disabled || !data?.gateway?.configured}
      onChange={e => setGatewayDraft(e.target.value)} /></label>}
    {data?.cli?.checkedAt && <p className="cli-auth-note">CLI {data.cli.version} · 读取时间：<time dateTime={data.cli.checkedAt}>{displayDateTime(data.cli.checkedAt)}</time></p>}
    {data?.gateway?.configured === false && <p className="cli-auth-note">{data.gateway.error}</p>}
    {errors.length > 0 && <p className="cli-ua-error" role="alert">{errors.join("；")}</p>}
    {notice && <p className="cli-auth-note" role="status">{notice}</p>}
    <div className="cli-ua-actions">
      <button type="button" className="cancel-button" disabled={Boolean(busy) || disabled} onClick={() => act("read")}><RefreshCw size={14} aria-hidden="true" />重新读取</button>
      {independent ? <button type="button" className="cancel-button" disabled={Boolean(busy) || disabled || typeof data?.gateway?.userAgent !== 'string' || gatewayDraft === data.gateway.userAgent} onClick={() => act('gateway')}>保存号池 UA</button>
        : <button type="button" className="cancel-button" disabled={Boolean(busy) || disabled || !ready || data.matches} onClick={() => act("sync")}><ArrowRight size={14} aria-hidden="true" />同步 CLI UA 到号池</button>}
    </div>
  </section><CodexRuntimeSettings request={request} disabled={disabled || Boolean(busy)} onUpdated={() => act('read')} /></>;
}

import React, { useEffect, useId, useRef, useState } from "react";
import { Database, LoaderCircle, RefreshCw, Trash2, X } from "lucide-react";
import { AccessibleDialog } from "./accessible-dialog.jsx";
import { apiFetch } from "./console-request.mjs";
import "./workspace-members.css";

const labels = { available: "可用", reserved: "拉取中", used: "已使用", failed: "拉取失败" };

export function ChildAccountPoolDialog({ token, onClose }) {
  const titleId = useId();
  const [snapshot, setSnapshot] = useState(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("available");
  const [removing, setRemoving] = useState(null);
  const generation = useRef(0);
  const operation = useRef(false);

  async function load() {
    const sequence = ++generation.current;
    try {
      const data = await apiFetch(token, "/api/child-account-pool");
      if (sequence === generation.current) { setSnapshot(data); setError(""); }
    } catch (e) { if (sequence === generation.current) setError(e.message); }
  }
  useEffect(() => { void load(); return () => { generation.current++; }; }, [token]);

  async function mutate(action, id) {
    if (operation.current) return;
    operation.current = true; generation.current++;
    setBusy(true); setError(""); setNotice("");
    try {
      const data = await apiFetch(token, action === "add" ? "/api/child-account-pool" : "/api/child-account-pool/edit", {
        method: "POST", body: JSON.stringify(action === "add" ? { text } : { id, action }),
      });
      setSnapshot(data); setRemoving(null);
      if (action === "add") { setText(""); setNotice(`已预存 ${data.added} 个子号，跳过重复或已在账号列表中的 ${data.skipped} 个`); }
    } catch (e) { setError(e.message); }
    finally { operation.current = false; setBusy(false); }
  }

  const entries = snapshot?.entries.filter(e => e.status === filter) || [];
  return <AccessibleDialog className="child-pool-dialog" labelledBy={titleId} onClose={onClose} closeDisabled={busy}>
    <div className="dialog-header"><h2 id={titleId}><Database size={18} /> 子号池</h2>
      <button type="button" className="icon-button" aria-label="关闭子号池" disabled={busy} onClick={onClose}><X size={18} /></button></div>
    <div className="dialog-body child-pool-body">
      <p>预存子号后，在母号的「工作空间 → 席位与成员」选择「子号池拉取」，一键补满可用席位，并自动授权、同步号池。</p>
      <form className="team-invite-form" onSubmit={e => { e.preventDefault(); void mutate("add"); }}>
        <label htmlFor={`${titleId}-input`}>预存子号（每行一个）</label>
        <textarea id={`${titleId}-input`} rows={4} value={text} disabled={busy} onChange={e => setText(e.target.value)} autoComplete="off" spellCheck={false} placeholder="账号----密码----2fa" />
        <button type="submit" className="primary-button compact-btn" disabled={busy || !text.trim()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Database size={14} />}预存到子号池</button>
      </form>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="team-members-error" role="alert">{error}</p>}
      <div className="child-pool-toolbar">
        <label>库存状态 <select aria-label="子号库存状态" value={filter} onChange={e => { setFilter(e.target.value); setRemoving(null); }}>
          {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label} · {snapshot?.counts[value] ?? "…"}</option>)}
        </select></label>
        <button type="button" className="secondary-button compact-btn" disabled={busy} onClick={load} aria-label="刷新子号库存"><RefreshCw size={14} />刷新</button>
      </div>
      <div className="team-member-scroll"><table className="team-member-table"><thead><tr><th>账号</th><th>状态 / 归属母号</th><th>操作</th></tr></thead>
        <tbody>{entries.slice(0, 200).map(entry => <tr key={entry.id}><td>{entry.email}</td>
          <td>{labels[entry.status]}{entry.ownerEmail && <div>{entry.ownerEmail}</div>}{entry.error && <div className="team-members-error">{entry.error}</div>}</td>
          <td>{entry.status === "failed" && <button type="button" className="selection-text-button" disabled={busy} onClick={() => mutate("retry", entry.id)}>重试入库</button>}
            {["available", "failed"].includes(entry.status) ? <button type="button" className="selection-text-button danger" aria-label={`删除子号 ${entry.email}`} disabled={busy} onClick={() => setRemoving(entry)}><Trash2 size={13} />删除</button> : "—"}</td></tr>)}
          {!entries.length && <tr><td colSpan={3}>{snapshot ? "暂无此状态的子号" : "正在读取子号库存…"}</td></tr>}</tbody></table></div>
      {entries.length > 200 && <p>共 {entries.length} 个，当前显示前 200 个。</p>}
      {removing && <div className="team-remove-confirm" role="alert">确认删除 {removing.email}？<button type="button" className="secondary-button compact-btn" disabled={busy} onClick={() => mutate("delete", removing.id)}>确认删除</button><button type="button" className="selection-text-button" disabled={busy} onClick={() => setRemoving(null)}>取消</button></div>}
    </div>
    <div className="dialog-footer"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>关闭</button></div>
  </AccessibleDialog>;
}

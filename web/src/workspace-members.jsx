import React, { useEffect, useRef, useState } from "react";
import { Database, LoaderCircle, RefreshCw, Trash2, Users } from "lucide-react";
import { ChildAccountPoolDialog } from "./child-account-pool.jsx";
import { apiFetch } from "./console-request.mjs";
import { canManageWorkspace, isWorkspaceOwner } from "../../shared/workspace-role.mjs";
import "./workspace-members.css";

const roleLabel = role => ({ "account-owner": "所有者", "account-admin": "管理员", "standard-user": "成员" })[role] || role;

export function WorkspaceMembers({ token, job, workspaces, readOnlyReason, onBusyChange, onImported }) {
  const manageable = workspaces.filter(canManageWorkspace);
  const [selected, setSelected] = useState("");
  const workspace = manageable.find(w => w.id === selected) || manageable.find(w => w.current) || manageable[0];
  const workspaceId = workspace?.id;
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState(() => isWorkspaceOwner(workspace) ? "pool" : "emails");
  const [pool, setPool] = useState(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [text, setText] = useState("");
  const [results, setResults] = useState(null);
  const [task, setTask] = useState(job.workspaceInvitation || null);
  const [removing, setRemoving] = useState(null);
  const generation = useRef(0);

  async function load() {
    const sequence = ++generation.current;
    if (!workspaceId) return;
    setLoading(true); setError("");
    try {
      const [data, inventory] = await Promise.all([
        apiFetch(token, `/api/jobs/${job.id}/workspaces/members?workspaceId=${encodeURIComponent(workspaceId)}`),
        apiFetch(token, "/api/child-account-pool"),
      ]);
      if (sequence === generation.current) { setSnapshot(data); setPool(inventory); }
    } catch (e) { if (sequence === generation.current) { setError(e.message); setSnapshot(null); } }
    finally { if (sequence === generation.current) setLoading(false); }
  }
  useEffect(() => {
    setSnapshot(null); setRemoving(null); setResults(null); setText("");
    setMode(isWorkspaceOwner(workspace) ? "pool" : "emails");
    void load();
    return () => { generation.current++; };
  }, [workspaceId, job.id, token]);

  useEffect(() => {
    if (job.workspaceInvitation) setTask(job.workspaceInvitation);
  }, [job.workspaceInvitation]);
  useEffect(() => {
    let alive = true, timer;
    async function poll() {
      try {
        const data = await apiFetch(token, `/api/jobs/${job.id}/workspaces/invite`);
        if (!alive) return;
        setTask(data.task);
        if (data.task && !["pending", "running"].includes(data.task.status)) { setResults(data.task); onImported?.(); void load(); return; }
      } catch (e) { if (alive) setError(e.message); }
      if (alive) timer = setTimeout(poll, 1200);
    }
    if (task && ["pending", "running"].includes(task.status)) void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [task?.id, task?.status, job.id, token]);

  async function mutate(action, payload) {
    if (busy || readOnlyReason) return;
    setBusy(true); onBusyChange(true); setError(""); setResults(null);
    try {
      const data = await apiFetch(token, `/api/jobs/${job.id}/workspaces/${action}`, {
        method: "POST", body: JSON.stringify({ workspaceId, ...payload }),
      });
      if (action === "invite") {
        setTask(data.task); setText("");
        setRemoving(null);
        return;
      }
      setRemoving(null);
      await load();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); onBusyChange(false); }
  }

  if (!workspaceId) return null;
  const inviting = task && ["pending", "running"].includes(task.status);
  const completedResults = results || (task && !["pending", "running"].includes(task.status) ? task : null);
  const disabled = busy || Boolean(readOnlyReason);
  return <section className="team-members" aria-label="空间席位与成员">
    <div className="team-members-heading">
      <h3><Users size={16} />席位与成员</h3>
      <button type="button" className="icon-button" aria-label="刷新席位与成员" onClick={load} disabled={loading || busy}><RefreshCw size={15} className={loading ? "spin" : ""} /></button>
    </div>
    <label className="team-workspace-picker">管理空间
      <select aria-label="管理空间" value={workspaceId} disabled={disabled} onChange={e => setSelected(e.target.value)}>
        {manageable.map(w => <option value={w.id} key={w.id}>{w.name}{isWorkspaceOwner(w) ? " · 母号" : " · 管理员"}</option>)}
      </select>
    </label>
    {loading && <p role="status"><LoaderCircle size={14} className="spin" /> 正在读取席位与成员…</p>}
    {snapshot && <>
      <div className="team-seat-grid">
        {[["总席位", snapshot.seats.total], ["已用席位", snapshot.seats.used], ["可用席位", snapshot.seats.available], ["待加入", snapshot.invites.length]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value ?? "待核对"}</strong></div>)}
      </div>
      {snapshot.seatsError && <p role="status">{snapshot.seatsError}</p>}
      <div className="team-member-scroll">
        <table className="team-member-table"><thead><tr><th>成员邮箱</th><th>角色 / 状态</th><th>操作</th></tr></thead>
          <tbody>{[...snapshot.members, ...snapshot.invites].map(m => <tr key={`${m.pending ? "invite" : "member"}-${m.id || m.email}`}>
            <td>{m.email || m.name || m.id}</td><td>{m.pending ? "待加入" : roleLabel(m.role)}</td>
            <td>{!m.pending && !isWorkspaceOwner({ ...m, structure: "workspace" }) && m.email.toLowerCase() !== job.email.toLowerCase()
              ? <button type="button" className="selection-text-button danger" disabled={disabled || !m.id} onClick={() => setRemoving(m)} aria-label={`踢出 ${m.email}`}><Trash2 size={13} />踢出</button> : "—"}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {removing && <div className="team-remove-confirm" role="alert">
        <span>确认将 {removing.email || removing.id} 移出此空间？</span>
        <button type="button" className="secondary-button compact-btn" disabled={disabled} onClick={() => mutate("remove-member", { memberId: removing.id })}>确认踢出</button>
        <button type="button" className="selection-text-button" disabled={busy} onClick={() => setRemoving(null)}>取消</button>
      </div>}
    </>}
    <form onSubmit={e => { e.preventDefault(); void mutate("invite", { mode, text }); }} className="team-invite-form">
      <h4>拉取成员</h4>
      <div className="team-import-modes" role="group" aria-label="拉取成员方式">
        {[...(isWorkspaceOwner(workspace) ? [["pool", "子号池拉取"]] : []), ["emails", "仅填邮箱"], ["quick", "快捷导入"]].map(([value, label]) => <label key={value}><input type="radio" name={`team-mode-${job.id}`} value={value} checked={mode === value} disabled={disabled} onChange={() => { setMode(value); setText(""); setResults(null); }} />{label}</label>)}
      </div>
      {mode === "pool" ? <>
        <div className="child-pool-inline"><span>可用子号 <strong>{pool?.counts.available ?? "…"}</strong> · 本次空位 <strong>{snapshot?.seats.available ?? "待核对"}</strong></span>
          <button type="button" className="selection-text-button" disabled={disabled} onClick={() => setPoolOpen(true)}><Database size={14} />管理子号池</button></div>
        <p>自动按空位取号并发送邀请，成功后加入账号列表，继续授权并同步号池。库存不足时先拉取可用子号，并显示缺口。</p>
      </> : <>
      <label htmlFor={`team-input-${job.id}`}>{mode === "quick" ? "账号凭据（每行一个）" : "成员邮箱（每行一个）"}</label>
      <textarea id={`team-input-${job.id}`} value={text} disabled={disabled} onChange={e => setText(e.target.value)} rows={3} autoComplete="off" spellCheck={false} placeholder={mode === "quick" ? "邮箱----密码----2FA 密钥" : "member@example.com"} />
      <p>{mode === "quick" ? "邀请成功后自动加入账号池，并按任务设置继续登录；成员需接受邀请后加入空间。" : "发送空间邀请，成员接受后加入；此方式只使用邮箱。"}</p></>}
      <button type="submit" className="secondary-button compact-btn" disabled={disabled || inviting || loading || !snapshot || (mode === "pool" ? !pool?.counts.available || !snapshot.seats.available : !text.trim())} title={readOnlyReason || undefined}>{busy ? <LoaderCircle size={14} className="spin" /> : <Users size={14} />}{mode === "pool" ? "拉取并补满" : mode === "quick" ? "邀请并入池" : "发送邀请"}</button>
    </form>
      {completedResults && <div className="team-invite-results" role="status"><strong>邀请成功 {completedResults.invited}/{completedResults.total ?? completedResults.results.length}{["quick", "pool"].includes(completedResults.mode || mode) ? ` · 已安排自动入池 ${completedResults.imported}` : ""}</strong>
      {completedResults.shortfall > 0 && <div>子号库存不足，本次少取 {completedResults.shortfall} 个；补充库存后可再次拉取。</div>}
      {completedResults.results.map(r => <div key={r.email}>{r.email} · {r.error || (r.imported ? "已添加子号；按 team 预设继续授权、同步号池" : r.status === "already_member" ? "已是成员" : r.status === "already_invited" ? "已邀请" : "邀请已发送")}</div>)}
    </div>}
    {inviting && <p role="status"><LoaderCircle size={14} className="spin" />{task.mode === "pool" && !task.total ? "正在核对席位并分配子号…" : `后台邀请中：已处理 ${task.results.length}/${task.total}，可关闭窗口继续处理。`}</p>}
    {task?.error && <p className="team-members-error" role="alert">{task.error}</p>}
    {error && <p className="team-members-error" role="alert">{error}</p>}
    {poolOpen && <ChildAccountPoolDialog token={token} onClose={() => { setPoolOpen(false); void load(); }} />}
  </section>;
}

import { listAccountWorkspaces, requestWithWebSession } from "./account-sessions.mjs";
import { canManageWorkspace, isWorkspaceOwner } from "../shared/workspace-role.mjs";

const fail = (status, message) => Object.assign(new Error(message), { status });
const identifier = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value) ? value : "";
const count = value => value !== null && value !== undefined && value !== "" && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;

export async function managedWorkspace(job, workspaceId) {
  if (!identifier(workspaceId)) throw fail(400, "工作空间 ID 无效");
  const listing = await listAccountWorkspaces(job);
  const workspace = listing.workspaces.find(w => w.id === workspaceId);
  if (!canManageWorkspace(workspace)) throw fail(403, "当前账号没有该组织空间的成员管理权限");
  return workspace;
}

async function listAll(job, workspaceId, resource) {
  const items = [], seen = new Set();
  for (let offset = 0; offset < 10_000; offset += 100) {
    const { data } = await requestWithWebSession(job, "GET", `/accounts/${encodeURIComponent(workspaceId)}/${resource}?offset=${offset}&limit=100`, undefined, { workspaceId });
    const page = Array.isArray(data?.items) ? data.items : null;
    if (!page) throw fail(502, "上游未返回完整成员列表，请刷新重试");
    for (const item of page) {
      const id = String(item.id || item.user_id || item.email || item.email_address || "");
      if (!id || seen.has(id)) throw fail(502, "上游成员分页重复，请刷新重试");
      seen.add(id); items.push(item);
    }
    const total = count(data.total);
    if (total !== null && items.length >= total || total === null && page.length < 100) return items;
    if (!page.length) throw fail(502, "上游成员分页不完整，请刷新重试");
  }
  throw fail(502, "空间成员数量超过本次读取上限");
}

function publicMember(item, pending = false) {
  return {
    id: String(item.id || item.user_id || ""),
    email: String(item.email || item.email_address || item.user?.email || "").slice(0, 320),
    name: String(item.name || item.user?.name || "").slice(0, 256),
    role: String(item.role || item.account_user_role || "member").slice(0, 128),
    seatType: String(item.seat_type || "default").slice(0, 128),
    pending,
  };
}

export function normalizeWorkspaceSeats(data = {}, memberCount = 0, pendingCount = 0) {
  const capacities = Array.isArray(data.seat_capacity) ? data.seat_capacity : [];
  const standard = capacities.find(c => c.type === "default");
  const total = count(data.seats_entitled ?? data.total_seats ?? data.seat_count);
  const used = count(data.seats_in_use ?? data.used_seats) ?? memberCount;
  const available = count(standard?.available ?? data.available_seats)
    ?? (total === null ? null : Math.max(0, total - used - pendingCount));
  return { total, used, available, pending: pendingCount, capacity: capacities.map(c => ({
    type: String(c.type || "default"), paid: count(c.paid), available: count(c.available), held: count(c.held),
  })) };
}

export function workspaceMemberAutoActions(teamChild = false, configured = []) {
  return teamChild ? [...new Set(["authorize-codex", "upload", ...configured])] : [];
}

export async function readWorkspaceMembers(job, workspaceId) {
  const workspace = await managedWorkspace(job, workspaceId);
  // Requests use one saved session lock and an explicit workspace header. They
  // never select a different Web workspace or relabel the existing OAuth file.
  const members = (await listAll(job, workspaceId, "users")).map(i => publicMember(i));
  const invites = (await listAll(job, workspaceId, "invites")).map(i => publicMember(i, true));
  let subscription = {}, seatsError = null;
  try {
    subscription = (await requestWithWebSession(job, "GET", `/subscriptions?account_id=${encodeURIComponent(workspaceId)}`, undefined, { workspaceId })).data;
  } catch { seatsError = "席位读取失败，成员列表已保留；请刷新重试"; }
  return { workspace, members, invites, seats: normalizeWorkspaceSeats(subscription, members.length, invites.length), seatsError, fetchedAt: new Date().toISOString() };
}

export async function inviteWorkspaceMember(job, workspaceId, email) {
  await managedWorkspace(job, workspaceId);
  const { data } = await requestWithWebSession(job, "POST", `/accounts/${encodeURIComponent(workspaceId)}/invites`, {
    email_addresses: [email], role: "standard-user", resend_emails: true,
  }, { workspaceId });
  // A 2xx can still carry per-address errors. Never import those credentials.
  const failures = data?.errored_emails || data?.failed_emails || data?.errors;
  if (data?.success === false || data?.error || (Array.isArray(failures) ? failures.length : failures && Object.keys(failures).length)) {
    throw fail(502, "上游未成功发送该成员邀请，请检查空间席位或邮箱后重试");
  }
  return { email, invited: true };
}

export async function removeWorkspaceMember(job, workspaceId, memberId) {
  if (!identifier(memberId)) throw fail(400, "成员 ID 无效");
  await managedWorkspace(job, workspaceId);
  const members = await listAll(job, workspaceId, "users");
  const target = members.find(m => String(m.id || m.user_id) === memberId);
  if (!target) throw fail(404, "该成员已不在空间中，请刷新列表");
  if (isWorkspaceOwner({ ...target, structure: "workspace" }) || String(target.email || "").toLowerCase() === String(job.email).toLowerCase()) {
    throw fail(409, "请保留空间所有者及当前账号");
  }
  const { data } = await requestWithWebSession(job, "DELETE", `/accounts/${encodeURIComponent(workspaceId)}/users/${encodeURIComponent(memberId)}`, undefined, { workspaceId });
  if (data?.success === false || data?.error) throw fail(502, "上游未确认移除成员，请刷新列表核对");
  return { removed: true, memberId };
}

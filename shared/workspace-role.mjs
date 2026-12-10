export function isWorkspaceOwner(workspace) {
  if (!workspace || String(workspace.structure || workspace.kind || "").toLowerCase() === "personal") return false;
  const role = String(workspace.role || workspace.account_user_role || "").trim().toLowerCase().replace(/[_\s]/g, "-");
  return ["account-owner", "owner", "teamowner", "team-owner"].includes(role);
}

export function canManageWorkspace(workspace) {
  return Boolean(workspace && workspace.canAccess !== false && !workspace.deactivated
    && (!workspace.availabilityReason || workspace.availabilityReason === "available")
    && (isWorkspaceOwner(workspace) || ["account-admin", "admin"].includes(workspace.role))
    && workspace.structure !== "personal");
}

export function workspaceOwnerFields(workspaces = []) {
  return { teamOwnerWorkspaceIds: workspaces.filter(w => canManageWorkspace(w) && isWorkspaceOwner(w)).map(w => w.id) };
}

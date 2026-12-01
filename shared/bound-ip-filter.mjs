export const BOUND_IP_STATUS_LABELS = Object.freeze({ normal: "正常", expired: "已过期", exhausted: "用量耗尽" });

// Allocation pauses/cooldowns prevent NEW bindings; they do not make an
// existing binding expired or exhausted. Missing metadata is never normal.
export function boundIpStatus(proxy, now = Date.now()) {
  if (!proxy) return "unknown";
  if (proxy.status === "expired" || [proxy.expiresAt, proxy.iproyal?.expiresAt].some(value => {
    const at = Date.parse(value);
    return Number.isFinite(at) && at <= now;
  })) return "expired";
  if (proxy.iproyal?.balanceAllocationPaused
    ?? (proxy.iproyal?.autoAllocationPaused && !proxy.iproyal?.usageCooldownPaused)) return "exhausted";
  return proxy.status === "active" ? "normal" : "unknown";
}

export function matchesBoundIp(proxies = [], { boundIp, boundIpStatus: status }) {
  // Both predicates must match the SAME binding on a multi-IP account.
  return !boundIp && !status || proxies.some(proxy => (!boundIp || proxy.ipAddress === boundIp)
    && (!status || proxy.status === status));
}

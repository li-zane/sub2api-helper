export const DEFAULT_MAX_ACCOUNTS_PER_IP = 1;

export function normalizeMaxAccountsPerIp(value = DEFAULT_MAX_ACCOUNTS_PER_IP) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('单个 IP 绑定账号上限必须是大于等于 1 的整数');
  return value;
}

export function proxyUsageExhausted(proxy) {
  const usage = proxy.iproyal;
  return Boolean(usage?.balanceAllocationPaused
    ?? (usage?.autoAllocationPaused && !usage?.usageCooldownPaused))
    || (Number.isFinite(usage?.gb_balance) && usage.gb_balance <= 0);
}

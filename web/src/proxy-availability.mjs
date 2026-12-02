// The API applies connection, expiry and allocation gates. Count distinct exit
// IPs, while also honoring local switch updates before the next server refresh.
import { proxyUsageExhausted } from '../../shared/proxy-binding-settings.mjs';
export const PROXY_ALLOCATION_FILTERS = [['all', '全部'], ['available', '可分配'], ['exhausted', '用量耗尽'], ['expired', '已过期'], ['cooldown', '分配冷却中']];

export function proxyExpired(proxy, now = Date.now()) {
  return proxy.status === 'expired' || [proxy.expiresAt, proxy.iproyal?.expiresAt].some(value => {
    const at = Date.parse(value);
    return Number.isFinite(at) && at <= now;
  });
}

export function proxyAllocatable(proxy, now = Date.now()) {
  return proxy.availableForBinding === true && proxy.status === 'active' && !proxy.allocationPaused
    && !proxy.iproyal?.autoAllocationPaused && !proxy.iproyal?.usageCooldownPaused && !proxy.reuseCooldown?.paused
    && !proxyUsageExhausted(proxy) && !proxyExpired(proxy, now);
}

export function proxyManuallyBindable(proxy, force = false, now = Date.now()) {
  if (!force) return proxyAllocatable(proxy, now);
  return proxy.availableForForcedBinding === true && proxy.status === 'active' && !proxy.allocationPaused
    && !proxyUsageExhausted(proxy) && !proxyExpired(proxy, now);
}

export function proxyMatchesAllocationFilter(proxy, filter, now = Date.now()) {
  if (filter === 'available') return proxyAllocatable(proxy, now);
  if (filter === 'exhausted') return proxyUsageExhausted(proxy);
  if (filter === 'expired') return proxyExpired(proxy, now);
  if (filter === 'cooldown') return Boolean(proxy.reuseCooldown?.paused || proxy.iproyal?.usageCooldownPaused);
  return true;
}

export function allocatableIpCount(proxies, now = Date.now()) {
  const ips = new Set();
  for (const proxy of proxies) {
    if (!proxyAllocatable(proxy, now)) continue;
    const ip = String(proxy.ipAddress || '').trim().toLowerCase();
    if (ip) ips.add(ip);
  }
  return ips.size;
}

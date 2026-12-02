// Count accounts per exit IP, deduplicating protocol aliases, local tasks,
// pool rows and in-flight reservations for the same account.
export function proxyBindingCounts({ proxies, rows, jobs, reservations, backend, emailOf, ipOf,
  exclude = new Set(), blocked = () => false, now = Date.now() }) {
  const byId = new Map(proxies.map(proxy => [Number(proxy.id), proxy])), owners = new Map();
  const add = (id, owner) => {
    if (exclude.has(owner) || blocked(owner)) return;
    const proxy = byId.get(Number(id));
    if (!proxy) return;
    const ip = ipOf(proxy);
    if (!owners.has(ip)) owners.set(ip, new Set());
    owners.get(ip).add(owner);
  };
  for (const row of rows) if (row.platform === 'openai' && row.type === 'oauth') {
    add(row.proxy_id, emailOf(row) || `pool:${row.id}`);
  }
  for (const job of jobs) if (!job.deleted) add(job.assignedProxyId, job.email.toLowerCase());
  for (const [email, reservation] of reservations) {
    if (reservation.backend === backend && reservation.expiresAt > now) add(reservation.proxyId, email);
  }
  return new Map([...owners].map(([ip, accounts]) => [ip, accounts.size]));
}

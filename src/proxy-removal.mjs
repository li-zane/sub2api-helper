import { createHash } from 'node:crypto';
import { rebindPoolProxies } from './proxy-rotation.mjs';

// Include local and remote references, including disabled and pool-only accounts.
export function proxyRemovalAccounts(proxyId, rows, jobs, emailOf, keyOf = email => email.toLowerCase()) {
  const groups = new Map();
  const add = (key, email) => {
    if (!groups.has(key)) groups.set(key, { key, email, managed: !key.startsWith('pool:'), rows: [], jobs: [] });
    return groups.get(key);
  };
  for (const row of rows) {
    if (Number(row.proxy_id) !== proxyId) continue;
    const email = emailOf(row);
    const managed = email && row.platform === 'openai' && row.type === 'oauth';
    add(managed ? email : `pool:${row.id}`, email).rows.push(row);
  }
  for (const job of jobs) {
    if (!job.deleted && Number(job.assignedProxyId) === proxyId) add(keyOf(job.email), keyOf(job.email)).jobs.push(job);
  }
  for (const group of groups.values()) {
    if (!group.managed) continue;
    group.rows = rows.filter(row => row.platform === 'openai' && row.type === 'oauth' && emailOf(row) === group.email);
    group.jobs = jobs.filter(job => !job.deleted && keyOf(job.email) === group.email);
  }
  return [...groups.values()];
}

export function proxyRemovalRevision(accounts) {
  return createHash('sha256').update(JSON.stringify(accounts.map(group => [
    group.key, group.rows.map(row => [row.id, row.proxy_id, row.platform, row.type]).sort(),
    group.jobs.map(job => [job.id, job.assignedProxyId]).sort(),
  ]).sort())).digest('hex');
}

export async function moveProxyRemovalAccount({ account, proxy, pause, read, write, saveLocal, restoreLocal, identityOf }) {
  // Persist the pause and confirm the pool is disabled BEFORE removing its IP.
  if (!proxy) await pause(account);
  await rebindPoolProxies({ rows: account.rows, proxyId: proxy?.id || 0, read, write, saveLocal, restoreLocal, identityOf });
  return { account: account.email || account.key, proxyId: proxy?.id || null, paused: !proxy };
}

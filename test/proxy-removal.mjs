import assert from 'node:assert/strict';
import { proxyRemovalAccounts, proxyRemovalRevision, moveProxyRemovalAccount } from '../src/proxy-removal.mjs';
const emailOf = row => row.email || '';
const rows = [
  { id: 1, email: 'one@example.test', platform: 'openai', type: 'oauth', proxy_id: 7, schedulable: true },
  { id: 2, email: 'one@example.test', platform: 'openai', type: 'oauth', proxy_id: 8, schedulable: true },
  { id: 3, email: 'one@example.test', platform: 'anthropic', type: 'apikey', proxy_id: 9, schedulable: true },
  { id: 4, email: '', platform: 'openai', type: 'apikey', proxy_id: 7, schedulable: true },
];
const jobs = [{ id: 'a', email: 'one@example.test', assignedProxyId: 7 }];
const groups = proxyRemovalAccounts(7, rows, jobs, emailOf);
assert.equal(groups.length, 2);
assert.deepEqual(groups[0].rows.map(row => row.id), [1, 2]);
assert.equal(groups[1].managed, false);
assert.equal(groups[1].jobs.length, 0);
const revision = proxyRemovalRevision(groups);
assert.equal(revision, proxyRemovalRevision(proxyRemovalAccounts(7, [...rows].reverse(), jobs, emailOf)));
assert.notEqual(revision, proxyRemovalRevision(proxyRemovalAccounts(7, [...rows, { ...rows[0], id: 5 }], jobs, emailOf)));

const account = groups[0], events = [];
let stored = new Map(account.rows.map(row => [row.id, structuredClone(row)]));
const options = {
  account, proxy: null, identityOf: emailOf,
  read: async id => structuredClone(stored.get(id)),
  write: async (id, proxy_id) => { events.push('bind:' + id); Object.assign(stored.get(id), { proxy_id }); },
  pause: async () => { for (const row of stored.values()) row.schedulable = false; events.push('pause'); },
  saveLocal: async () => { events.push('local'); }, restoreLocal: async () => {},
};
assert.equal((await moveProxyRemovalAccount(options)).paused, true);
assert.equal(events[0], 'pause');
assert([...stored.values()].every(row => row.proxy_id === 0 && !row.schedulable));
stored = new Map(account.rows.map(row => [row.id, structuredClone(row)]));
events.length = 0;
await assert.rejects(moveProxyRemovalAccount({ ...options, pause: async () => { throw Error('pause rejected'); } }), /pause rejected/);
assert.equal(events.length, 0);
assert.equal(stored.get(1).proxy_id, 7);
await assert.rejects(moveProxyRemovalAccount({ ...options, proxy: { id: 10 },
  write: async (id, target) => { if (id === 2) throw Error('second write rejected'); stored.get(id).proxy_id = target; },
}), /second write rejected/);
assert.equal(stored.get(1).proxy_id, 7);
assert.equal(stored.get(2).proxy_id, 8);
console.log('PROXY_REMOVAL_PASS exact references; provider isolation; revision; pause-before-unbind; failed pause; compensating rollback');

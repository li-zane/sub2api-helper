import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ProxyActivity } from '../src/proxy-activity.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'proxy-timeline-'));
let db = new DatabaseSync(path.join(root,'history.sqlite'));
try {
let activity = new ProxyActivity(db);
const pool = 'pool', ip = '192.0.2.1', other = '192.0.2.2';
const t = Date.parse('2026-11-01T00:00:00Z');
const row = (id, ip, email = 'a@example.test') => ({ id, ip, email });
const observe = (seq, rows, hour = seq) => activity.observe(pool, seq, rows, t + hour * 3600000, [], [ip, other]);
const quality = (id, hour, status, address = ip) => activity.timeline.recordQuality('a@example.test', {
  id, backend: pool, checkedAt: new Date(t + hour * 3600000).toISOString(), method: 'candy',
  proxyResults: [{ accountId:'1', ipAddress:address, status }],
});
observe(1, []);
observe(2, [row(1, ip)]);
quality('match1', 3, 'match'); quality('match2', 4, 'match');
quality('bad', 5, 'mismatch');
observe(6, [row(1, other)]);
observe(7, []);
observe(8, [row(1, ip)]);
quality('unclear', 9, 'unknown'); quality('err', 10, 'error');
observe(11, [row(1, ip), row(2, ip)]);
observe(12, [row(2, ip)]);
observe(13, []);
observe(14, []);
const read = () => activity.timeline.history(pool, ip, { from:t, to:t+20*3600000 });
const periods = read().periods.slice().reverse();
assert.deepEqual(periods.map(p => p.status), ['unused','pending','match','mismatch','unused','pending','unknown','error','unused']);
assert.equal(periods[2].from, new Date(t+3*3600000).toISOString());
assert.equal(periods[2].to, new Date(t+5*3600000).toISOString());
assert.equal(read().totalAccounts, 1);
assert.equal(read().accounts[0].email, 'a@example.test');
assert.equal(read().accounts[0].current, false);
assert.equal(activity.timeline.history('other-pool', ip).totalAccounts, 0);
const before = JSON.stringify(read());
observe(5, [row(1, ip)]); // stale response cannot rewrite history
assert.equal(JSON.stringify(read()), before);
observe(15, [{...row(1, null), bindingUnknown:true}]);
assert.equal(JSON.stringify(read()), before, 'missing proxy catalog is not an unused observation');
db.close(); db = new DatabaseSync(path.join(root,'history.sqlite'));
activity = new ProxyActivity(db);
assert.equal(JSON.stringify(read()), before);
quality('err', 10, 'error');
assert.equal(JSON.stringify(read()), before, 'replayed quality does not duplicate');
activity.noteBinding(pool, ip, 'legacy@example.test');
assert.equal(read().accounts.length, 2, 'pair-only history remains discoverable');
assert(!read().periods.some(p=>p.email==='legacy@example.test'), 'no fabricated legacy interval');
activity.observe('dense',1,[row(1,ip)],t,[],[ip]);
db.exec('BEGIN');
for(let n=1;n<=6000;n++)activity.timeline.recordQuality('a@example.test',{
  id:`dense-${n}`,backend:'dense',checkedAt:new Date(t+n*1000).toISOString(),
  proxyResults:[{accountId:'1',ipAddress:ip,status:'match'}],
});
db.exec('COMMIT');
activity.observe('dense',2,[row(1,ip)],t+7000000,[],[ip]);
const dense=activity.timeline.history('dense',ip,{from:t,to:t+7000000});
assert.equal(dense.truncated,false,'repeated healthy samples do not exhaust the transition budget');
assert.deepEqual(dense.periods.map(p=>p.status),['match','pending']);
const clipped=activity.timeline.history('dense',ip,{from:t+5000000,to:t+7000000});
assert.deepEqual(clipped.periods.map(p=>p.status),['match'],'range starts with prior observed state');
console.log('PROXY_TIMELINE_PASS binding moves; unused gaps; repeated status compression; duplicate refs; stale/missing catalog; replay; namespace; legacy history');
} finally { db.close(); fs.rmSync(root,{recursive:true,force:true}); }

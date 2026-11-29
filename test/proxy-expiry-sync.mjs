import assert from 'node:assert/strict';
import { createProxyEditor } from '../src/sub2api-proxy-edit.mjs';
import { addressOf } from '../src/iproyal-patrol.mjs';
import { createIproyalPatrol } from '../src/iproyal-patrol.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const config = {baseUrl:'https://fixture.test',adminApiKey:'fixture'};
let node = {id:1,name:'proxy',host:'192.0.2.1',port:8000,protocol:'http',status:'inactive',expires_at:null};
const writes = [];
let uncertain = false;
const editor = createProxyEditor({request:async (_config,_route,options={})=>{
  if (options.method === 'PUT') {
    const patch = JSON.parse(options.body); writes.push(patch); Object.assign(node,patch);
    if (uncertain) throw Error('fixture timeout after commit');
  }
  return {data:{...node}};
}});
const original = {...node};
await editor.syncExpiryForInventory(config, original, '2027-01-01T00:00:00Z', addressOf);
assert.deepEqual(writes,[{expires_at:1798761600}]);
assert.equal(node.status,'inactive'); assert.equal(node.host,original.host);
await editor.syncExpiryForInventory(config, original, '2027-01-01T00:00:00Z', addressOf);
assert.equal(writes.length,1);
uncertain = true;
await editor.syncExpiryForInventory(config, original, '2027-02-01T00:00:00Z', addressOf);
assert.equal(writes.length,2, 'uncertain PUT verified without replay');
await assert.rejects(editor.syncExpiryForInventory(config, original, null, addressOf));
node.host='192.0.2.2';
await assert.rejects(editor.syncExpiryForInventory(config, original, '2027-03-01T00:00:00Z', addressOf),/已变化/);
assert.equal(writes.length,2);
console.log('PROXY_EXPIRY_SYNC_PASS initial expiry; renewal; idempotency; readback after timeout; preserve status/connection; invalid date and moved IP');

const root = await fs.mkdtemp(path.join(os.tmpdir(),'proxy-expiry-patrol-'));
let patrol, release, entered;
const ready = new Promise(resolve=>{entered=resolve;});
const barrier = new Promise(resolve=>{release=resolve;});
const inventoryNodes = [{id:1,host:'192.0.2.1',name:'9-1'}], synced=[];
let hold = true, badExpiry = false, lists = 0;
try {
  await fs.writeFile(path.join(root,'iproyal-settings.json'),JSON.stringify({enabled:true}));
  patrol = createIproyalPatrol({root, canRun:()=>true,target:()=>({key:'pool'}),
    source:async()=>({identity:'fixture', inventory:async()=>[1,2].map(n=>({ip:`192.0.2.${n}`,order:'9'})),
      bandwidth:async()=>{if(hold){hold=false;entered();await barrier;}return {gb_limit:100,gb_used:0,gb_balance:100};},
      orderDetails:async()=>{if(badExpiry)throw Error('fixture');return {cost:null,expiresAt:'2027-02-01T00:00:00Z'};}}),
    list:async()=>{lists++;return structuredClone(inventoryNodes);},rename:async()=>{},
    syncExpiry:async(_context,n,date)=>synced.push([n.id,date]),
  });
  await patrol.load();
  const first = patrol.run(); await ready;
  inventoryNodes.push({id:2,host:'192.0.2.2',name:'9-2'},{id:3,host:'192.0.2.3',name:'other'});
  const imported = patrol.run({afterCurrent:true}); release(); await Promise.all([first,imported]);
  assert.equal(lists,2,'import during patrol queues a second complete scan');
  assert(synced.some(([id])=>id===2),'new imported IP received expiry');
  assert(!synced.some(([id])=>id===3),'unmatched IP unchanged');
  const count=synced.length; badExpiry=true; await patrol.run();
  assert.equal(synced.length,count,'retained stale expiry is not synchronized');
  console.log('PROXY_IMPORT_EXPIRY_PASS import-during-patrol rerun; matched new IP synced; unmatched IP and stale expiry unchanged');
} finally { release(); await patrol?.stop(); await fs.rm(root,{recursive:true,force:true}); }

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ProxyActivity } from '../src/proxy-activity.mjs';
import { normalizeProxyReuseCooldown, proxyReuseCooldown } from '../shared/proxy-reuse-settings.mjs';
import { rankRotationExits } from '../src/proxy-rotation.mjs';
import { onProxyRequestUsed, proxyRouteKey, reportProxyRequest } from '../src/proxy-request-usage.mjs';
import { TlsFingerprintTransport } from '../src/tls-transport.mjs';
import { allocatableIpCount } from '../web/src/proxy-availability.mjs';

const day = 86400000, t = Date.parse('2026-11-01T00:00:00Z'), iso = at => new Date(at).toISOString();
const settings = normalizeProxyReuseCooldown({ enabled: true, days: 3, degradedExtraDays: 2 });
for (const value of [null, [], { enabled: 'true' }, { days: -1 }, { days: 0.1 }, { days: 3651 }, { degradedExtraDays: NaN }]) assert.throws(() => normalizeProxyReuseCooldown(value));
assert.equal(normalizeProxyReuseCooldown().enabled, false);
assert.equal(proxyReuseCooldown(settings, {}, t).paused, false, 'never-used exits available');
assert.equal(proxyReuseCooldown(settings, { lastUsedAt: iso(t) }, t+3*day-1).paused, true);
assert.equal(proxyReuseCooldown(settings, { lastUsedAt: iso(t) }, t+3*day).paused, false, 'exact boundary');
assert.equal(proxyReuseCooldown(settings, { lastUsedAt: iso(t), degraded:true }, t+4*day).paused, true);
assert.equal(proxyReuseCooldown(settings, { lastUsedAt: iso(t), degraded:true }, t+5*day).paused, false);
assert.equal(proxyReuseCooldown({...settings,enabled:false}, { lastUsedAt:iso(t),degraded:true }, t).paused, false);
assert.equal(proxyReuseCooldown({...settings,days:0,degradedExtraDays:0}, { lastUsedAt:iso(t),degraded:true }, t).paused, false);

const db = new DatabaseSync(':memory:');
try {
 let activity = new ProxyActivity(db), seq = 0;
 const pool='pool', ip='198.51.100.1', other='198.51.100.2', email='a@example.test';
 const observe=(at,rows)=>activity.observe(pool,++seq,rows,at,[],[ip,other]);
 const row=(ip,at)=>({id:1,email,ip,lastUsedAt:iso(at),accountUpdatedAt:iso(t),proxyUpdatedAt:iso(t)});
 const quality=(id,at,status)=>activity.timeline.recordQuality(email,{id,backend:pool,checkedAt:iso(at),proxyResults:[{accountId:1,ipAddress:ip,status}]});
 observe(t,[row(ip,t)]);
 quality('bad',t+day,'mismatch'); quality('recovered',t+2*day,'match');
 observe(t+3*day,[row(ip,t+2*day)]);
 let usage=activity.reuse.read(pool,ip);
 assert.equal(usage.degraded,true,'any degradation in latest episode remains relevant');
 assert.equal(usage.lastUsedAt,iso(t+2*day),'observation alone does not count as use');
 observe(t+4*day,[]);
 assert.deepEqual(activity.reuse.read(pool,ip),usage,'unbind does not move the cooldown origin');
 observe(t+10*day,[row(ip,t+9*day)]);
 // A backdated last request predating the new binding must not be attributed.
 assert.equal(activity.reuse.read(pool,ip).lastUsedAt,usage.lastUsedAt);
 activity.noteUse(pool,ip,email,t+11*day);
 usage=activity.reuse.read(pool,ip);
 assert.equal(usage.degraded,false,'ancient degradation excluded after an unused gap');
 assert.equal(usage.lastUsedAt,iso(t+11*day));
 quality('latest-bad',t+12*day,'mismatch');
 activity.noteUse(pool,ip,email,t+13*day);
 assert.equal(activity.reuse.read(pool,ip).degraded,true);
 activity = new ProxyActivity(db);
 assert.equal(activity.reuse.read(pool,ip).lastUsedAt,iso(t+13*day),'persistent request metadata survives instance recreation');
 assert.equal(activity.reuse.read('other-pool',ip).lastUsedAt,null);
 activity.noteBinding(pool,other,email);
 assert.equal(activity.reuse.read(pool,other).lastUsedAt,null,'new binding alone is not a request');
 activity.timeline.recordQuality(email,{id:'unattributed',backend:pool,checkedAt:iso(t+15*day),status:'mismatch'});
 assert.equal(activity.reuse.read(pool,ip).lastUsedAt,iso(t+13*day),'no retroactive guessed route');
 const proxies=[{id:1,ip},{id:2,ip:other}], cooling=proxyReuseCooldown(settings,activity.reuse.read(pool,ip),t+14*day);
 assert.deepEqual(rankRotationExits({proxies,currentIps:new Set([other]),occupiedIps:new Set(),activity:new Map(),ipOf:p=>p.ip,
   available:p=>!proxyReuseCooldown(settings,activity.reuse.read(pool,p.ip),t+14*day).paused}),[],'all eligible-city exits cooling means no fallback');
 assert.equal(allocatableIpCount([{id:1,ipAddress:ip,status:'active',availableForBinding:true,reuseCooldown:cooling},
   {id:2,ipAddress:other,status:'active',availableForBinding:true}]),1);
 const messages=[]; reportProxyRequest('http://user:secret@proxy.test:8080',{connected:true,send:(m,done)=>{messages.push(m);done();}});
 assert.deepEqual(messages,[{type:'proxy-request-used',route:proxyRouteKey('http://user:secret@proxy.test:8080/')}]);
 assert(!JSON.stringify(messages).includes('secret'));
 const requests=[],stop=onProxyRequestUsed(m=>requests.push(m));
 const transport=new TlsFingerprintTransport({sameProxyRiskRetries:0,cloudflareSolver:false});
 transport.configuredProxy='http://proxy.test:8080/';transport.configuredProfile=transport.profile;
 transport.send=async()=>({status:403,headers:[],body:Buffer.from('invalid_code').toString('base64')});
 await transport.request('POST','https://fixture.test/mfa/verify');
 assert.deepEqual(requests,[{route:proxyRouteKey(transport.configuredProxy)}],'actual HTTP response, even rejection, counts as use');
 transport.send=async()=>{throw Error('network failed before response');};
 await assert.rejects(transport.request('GET','https://fixture.test/'));
 assert.equal(requests.length,1);
 stop();reportProxyRequest(transport.configuredProxy,{});assert.equal(requests.length,1,'unsubscribed on shutdown');
 console.log('PROXY_REUSE_COOLDOWN_PASS exact boundary; extra days; disabled; zero; last request not unbind; latest episode; persistence; namespace; proven routes; no fallback; count; credential-free IPC');
} finally { db.close(); }

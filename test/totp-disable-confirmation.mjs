import assert from "node:assert/strict";
import { confirmTotpDisable, confirmedTotpState } from "../src/totp-disable-confirmation.mjs";
import { totpRotationView } from "../web/src/totp-rotation-state.mjs";
const enabled={mfa_enabled:true,mfa_enabled_v2:true,factors:{totp:[{id:"old-factor"}]}};
const disabled={mfa_enabled:false,mfa_enabled_v2:false,factors:{totp:[]},native_default_factor_id:null};
assert.equal(confirmedTotpState(enabled),true);assert.equal(confirmedTotpState(disabled),false);
for(const info of [{},null,{mfa_enabled_v2:true},{mfa_enabled:true,mfa_enabled_v2:false},{...disabled,native_default_factor_id:"still-present"}])assert.equal(confirmedTotpState(info),null);
for(const acknowledged of [true,false]){
  const events=[];await confirmTotpDisable({disable:async()=>{events.push('POST');return{acknowledged}},readInfo:async()=>{events.push('GET');return disabled},persist:async p=>events.push(p)});
  assert.deepEqual(events.slice(0,2),['POST','GET']);assert.equal(events[2].remote_disabled,true);
}
for(const [reply,info,code]of[[{rejected:true},enabled,'REJECTED'],[{acknowledged:true},enabled,'UNCONFIRMED'],[{acknowledged:false},enabled,'UNCONFIRMED'],[{acknowledged:false},{},'UNCONFIRMED']]){
  let last,reads=0;const waits=[];await assert.rejects(confirmTotpDisable({disable:async()=>reply,readInfo:async()=>{reads++;return info},persist:async p=>{last=p},wait:async ms=>waits.push(ms)}),new RegExp(code));assert.equal(last.remote_disabled,false);
  assert.equal(reads,5);assert.deepEqual(waits,[500,1000,2000,3000]);
}
for(const phase of['disable','readInfo']){
  let last;await assert.rejects(confirmTotpDisable({disable:async()=>{if(phase==='disable')throw Error('network');return{acknowledged:true}},readInfo:async()=>{throw Error('503')},persist:async p=>{last=p},wait:async()=>{}}));assert.equal(last.stage,'disable_unconfirmed');assert.equal(last.remote_disabled,false);
}
for(const response of [{acknowledged:false},{acknowledged:true},{rejected:true},null]){
  let writes=0,reads=0,last;const retries=[];
  await confirmTotpDisable({disable:async()=>{writes++;if(response===null)throw Error('lost disable response');return response},readInfo:async()=>{reads++;if(reads===2)throw Error('transient status error');return reads<4?enabled:disabled},persist:async p=>{last=p},wait:async()=>{},onRetry:r=>retries.push(r)});
  assert.equal(writes,1);assert.equal(reads,4);assert.equal(last.stage,'disabled');assert.equal(last.remote_disabled,true);assert.equal(retries.length,3);
}
let writes=0,reads=0;const controller=new AbortController();
await assert.rejects(confirmTotpDisable({signal:controller.signal,disable:async()=>{writes++;return{}},readInfo:async()=>{reads++;return enabled},persist:async()=>{},wait:async()=>controller.abort()}),{name:'AbortError'});
assert.equal(writes,1);assert.equal(reads,1);
for (const status of [400,401,403,429,500]) {
  let reads=0;
  const failure=Object.assign(new Error('explicit HTTP failure'),{status});
  await assert.rejects(confirmTotpDisable({disable:async()=>{throw failure},readInfo:async()=>{reads++;return disabled},persist:async()=>{},wait:async()=>{}}),error=>error===failure);
  assert.equal(reads,0,'explicit HTTP failures retain authentication/error recovery');
}
await assert.rejects(confirmTotpDisable({disable:async()=>({}),readInfo:async()=>enabled,persist:async()=>{throw Error('disk failure')},wait:async()=>{throw Error('must not wait before persistence')}}),/disk failure/);
for(const status of['queued','working','mfa_otp','totp_setup_otp','finalizing'])assert.equal(totpRotationView({status,lastOperationType:'replace_2fa',totpRotationIncomplete:true}).state,'running');
assert.equal(totpRotationView({status:'completed',totpRotationIncomplete:true}).state,'incomplete');
assert.equal(totpRotationView({status:'completed',totpRotationIncomplete:true},true).state,'running');
console.log('TOTP_DISABLE_CONFIRMATION_PASS five bounded state reads; single disable; delayed success; transient/lost response recovery; explicit rejection versus uncertainty; durable marker; abort/write failure; never enroll while enabled/unknown; pending UI');

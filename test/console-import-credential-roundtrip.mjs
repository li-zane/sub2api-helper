import './legacy-import-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createCredentialStore} from '../src/credential-store.mjs';
const root=path.resolve(process.env.CREDENTIAL_TEST_ROOT || path.join(import.meta.dirname,'..'));
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'helper-credential-roundtrip-'));
const key='cb'.repeat(32),secret='JBSWY3DPEHPK3PXPNB2W45DFOIZAQWER';
const wrapper=path.join(temp,'protocol.mjs'),trace=path.join(temp,'trace.jsonl');
const listener=http.createServer();await new Promise(r=>listener.listen(0,'127.0.0.1',r));
const port=listener.address().port;await new Promise(r=>listener.close(r));const base=`http://127.0.0.1:${port}`;
let child,headers,logs='';
const wait=async fn=>{for(let end=Date.now()+30000;Date.now()<end;){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,50));}throw Error('fixture timed out\n'+logs);};
const api=async(url,body,method='POST')=>{const r=await fetch(base+url,{headers,...(body===undefined?{}:{method,body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};};
const job=async id=>(await api('/api/jobs')).body.jobs.find(j=>j.id===id);
const completed=id=>wait(async()=>{const j=await job(id);return j?.status==='completed'&&j;});
const start=async()=>{
 child=spawn(process.execPath,['src/console-server.mjs','--host','127.0.0.1','--port',String(port)],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,
  NODE_ENV:'test',ONBOARDING_OUTPUT_ROOT:temp,ONBOARDING_PROTOCOL_SCRIPT:wrapper,LOCALAPPDATA:path.join(temp,'localappdata'),
  TOSUB2_MAC_CREDENTIAL_ROOT:path.join(temp,'credentials'),TOSUB2_LINUX_CREDENTIAL_ROOT:path.join(temp,'credentials'),TOSUB2_CREDENTIAL_KEY:key}});
 child.stdout.on('data',d=>logs+=d);child.stderr.on('data',d=>logs+=d);
 const b=await wait(async()=>{try{const r=await fetch(base+'/api/bootstrap');return r.ok&&await r.json();}catch{return null;}});
 headers={'x-console-token':b.token,'content-type':'application/json'};
};
const stop=async()=>{if(child?.exitCode===null){const done=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await done;}};
try {
 await fs.writeFile(wrapper,`import fs from 'node:fs/promises';
const args=process.argv.slice(2);const email=args[args.indexOf('--email')+1];
await fs.appendFile(${JSON.stringify(trace)},JSON.stringify({email,password:process.env.CHATGPT_LOGIN_PASSWORD,totp:process.env.CHATGPT_TOTP_SECRET})+'\\n');
await import(${JSON.stringify(new URL('./mock-protocol-login.mjs',import.meta.url).href)});
`);
 await start();
 const cases=[['one@example.test','fixture-pass-','----'],['two@example.test','fixture-pass--','----'],['three@example.test','fixture-pass---','----'],
  ['pipe@example.test','fixture-pass-','|'],['internal@example.test','fixture--middle-','----'],['base32@example.test','ABCDEFGHIJKLMNOP-','----']];
 if(process.env.CREDENTIAL_TEST_ROOT)cases.splice(1);
 const imported=await api('/api/jobs/batch',{text:cases.map(([email,password,sep])=>[email,password,secret].join(sep)).join('\n')});
 assert.equal(imported.status,201,JSON.stringify(imported.body));
 for(const [email,password] of cases){
  const target=imported.body.jobs.find(j=>j.email===email);await completed(target.id);
  const c=(await api(`/api/jobs/${target.id}/credentials`)).body.credentials;
  assert.equal(c.password,password);assert.equal(c.totpSecret,secret);
 }
 const target=imported.body.jobs[0],route=`/api/jobs/${target.id}/credentials`,newPassword='corrected-pass-',newTotp='MZXW6YTBON2GK3TB';
 const edited=await api(route,{password:newPassword,totpSecret:newTotp},'PUT');
 assert.equal(edited.status,200,JSON.stringify(edited.body));assert.equal(edited.body.credentials.persisted,true);
 assert.equal(edited.body.job.lastOperationType,'credential_update');
 const store=createCredentialStore({windowsRoot:path.join(temp,'localappdata','toSub2','credentials'),macRoot:path.join(temp,'credentials'),linuxRoot:path.join(temp,'credentials'),linuxKey:key});
 const disk=await store.load(target.email);assert.equal(disk.password,newPassword);assert.equal(disk.totpSecret,newTotp);
 // Copy/export must carry the trailing character and separate key exactly.
 const copied=await api('/api/jobs/copy-credentials',{ids:[target.id]});assert.equal(copied.body.text,[target.email,newPassword,newTotp].join('----'));
 await stop();await start();
 const restored=(await api(route)).body.credentials;assert.equal(restored.password,newPassword);assert.equal(restored.totpSecret,newTotp);
 const retry=await api(`/api/jobs/${target.id}/relogin`,{});assert.equal(retry.status,200,JSON.stringify(retry.body));await completed(target.id);
 const calls=(await fs.readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
 const last=calls.filter(c=>c.email===target.email).at(-1);assert.equal(last.password,newPassword);assert.equal(last.totp,newTotp);
 assert(!logs.includes(newPassword)&&!logs.includes(newTotp),'service log exposed credentials');
 console.log('IMPORT_CREDENTIAL_ROUNDTRIP_PASS trailing 1/2/3 hyphens; internal hyphens; Base32 password; explicit pipe; exact save/readback; encrypted store; copy; restart; actual child login credentials');
} finally {await stop();await fs.rm(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100});}

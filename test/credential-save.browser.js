async page => {
 const evidence="__UI_TEST_EVIDENCE_DIR__",results=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const check=(v,m)=>{if(!v)throw Error(m);};
 const test=async(name,fn)=>{try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,error:e.message});}};
 const id='11111111-1111-4111-8111-000000000001';
 const original=await page.evaluate(async id=>{const b=await fetch('/api/bootstrap').then(r=>r.json());return(await fetch('/api/jobs',{headers:{'x-console-token':b.token}}).then(r=>r.json())).jobs.find(j=>j.id===id);},id);
 let saved={email:original.email,password:'initial-pass',totpSecret:'',persisted:true,passwordAvailable:true,hasPassword:true,hasTotpKey:false,totpSecretAvailable:false},fail=false,puts=[];
 // Freeze poll snapshots so only applying the credential PUT result can update
 // the row/dialog's action flags during this test.
 await page.route(/\/api\/jobs(?:\?|$)/,async route=>{const response=await route.fetch();const data=await response.json();data.jobs=data.jobs.map(j=>j.id===id?original:j);await route.fulfill({response,json:data});});
 await page.route(`**/api/jobs/${id}/credentials`,async route=>{
  if(route.request().method()==='PUT'){
   const patch=route.request().postDataJSON();puts.push(patch);
   if(fail)return route.fulfill({status:500,json:{error:'凭据保存后读取校验失败，请重新读取并核对后重试'}});
   saved={...saved,...patch};saved.hasTotpKey=Boolean(saved.totpSecret);saved.totpSecretAvailable=saved.hasTotpKey;
   return route.fulfill({json:{credentials:saved,job:{...original,hasTotpKey:saved.hasTotpKey,canReplaceTotp:saved.hasTotpKey,lastOperationType:'credential_update'}}});
  }
  return route.fulfill({json:{credentials:saved}});
 });
 const row=page.locator('tr.job-row').filter({has:page.getByRole('checkbox',{name:'选择 review-1@example.test',exact:true})});
 const open=async()=>{await row.getByRole('button',{name:'查看或修改账号凭据',exact:true}).click();const d=page.getByRole('dialog',{name:'账号凭据',exact:true});await d.getByLabel('密码',{exact:true}).waitFor();return d;};
 await page.setViewportSize({width:1440,height:1000});let d=await open();
 await test('save-preserves-trailing-hyphen-and-refreshes-account-actions',async()=>{
  check(await d.getByRole('button',{name:'轮换 2FA',exact:true}).count()===0,'initial fixture should have no key');
  await d.getByLabel('密码',{exact:true}).fill('fixture-pass-');await d.getByLabel('2FA 密钥',{exact:true}).fill('JBSWY3DPEHPK3PXP');
  await d.getByText('密码共 13 个字符，末尾的 - 会原样保存',{exact:true}).waitFor();
  await d.getByRole('button',{name:'保存凭据',exact:true}).click();await d.getByText('凭据已更新并保存',{exact:true}).waitFor();
  check(puts.at(-1).password==='fixture-pass-'&&puts.at(-1).totpSecret==='JBSWY3DPEHPK3PXP','payload changed credentials');
  await d.getByRole('button',{name:'轮换 2FA',exact:true}).waitFor();
  check(await d.getByRole('button',{name:'保存凭据',exact:true}).isDisabled(),'saved edit still dirty');
  await page.screenshot({path:evidence+'/saved-desktop.png'});
 });
 await test('reopen-reads-saved-fields-and-failed-save-retains-draft',async()=>{
  await d.getByRole('button',{name:'关闭',exact:true}).last().click();d=await open();
  check(await d.getByLabel('密码',{exact:true}).inputValue()==='fixture-pass-','reopen lost saved trailing hyphen');
  fail=true;await d.getByLabel('密码',{exact:true}).fill('new-draft-');await d.getByRole('button',{name:'保存凭据',exact:true}).click();
  await d.getByRole('alert').waitFor();check(await d.getByLabel('密码',{exact:true}).inputValue()==='new-draft-','failure erased draft');
  check(!await d.getByRole('button',{name:'保存凭据',exact:true}).isDisabled(),'failure disabled retry');
  fail=false;const response=page.waitForResponse(r=>r.url().endsWith(`/api/jobs/${id}/credentials`)&&r.request().method()==='PUT');
  await d.getByRole('button',{name:'保存凭据',exact:true}).click();check((await response).ok(),'retry failed');
  await d.getByText('凭据已更新并保存',{exact:true}).last().waitFor();
 });
 await test('mobile-shape-hint-and-runtime-health',async()=>{
  await page.setViewportSize({width:375,height:812});await d.locator('.credential-value-shape').scrollIntoViewIfNeeded();
  check(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'horizontal overflow');
  check(page.url().startsWith('http://127.0.0.1:')&&(await page.title()).includes('Helper'),'page identity');
  check(await page.locator('vite-error-overlay').count()===0&&errors.length===0,errors.join(';'));
  await page.screenshot({path:evidence+'/saved-mobile.png'});
 });
 return {passed:results.filter(r=>r.passed).length,total:results.length,results};
}

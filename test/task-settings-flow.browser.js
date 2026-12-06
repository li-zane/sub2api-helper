async page => {
  const evidence="__UI_TEST_EVIDENCE_DIR__",results=[],errors=[];
  page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  // Chromium can omit postData for cloned Request bodies. Observe the actual
  // payload before sending it, without consuming the original request.
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window);
    window.fixtureTaskSettingWrites = [];
    window.fetch = async (request, ...args) => {
      if (request instanceof Request && request.method === "POST" && new URL(request.url).pathname === "/api/task-settings") {
        window.fixtureTaskSettingWrites.push(await request.clone().json());
      }
      return fetch(request, ...args);
    };
  });
  const check=(value,message)=>{if(!value)throw Error(message);};
  const test=async(name,run)=>{try{await run();results.push({name,passed:true});}catch(error){results.push({name,passed:false,error:error.message});await page.screenshot({path:evidence+'/failure-'+results.length+'.png'}).catch(()=>{});}};
  const api=body=>page.evaluate(async patch=>{const b=await fetch('/api/bootstrap').then(r=>r.json());const r=await fetch('/api/task-settings',{headers:{'x-console-token':b.token,'content-type':'application/json'},...(patch?{method:'POST',body:JSON.stringify(patch)}:{})});if(!r.ok)throw Error(await r.text());return(await r.json()).settings;},body);
  const open=async()=>{await page.getByRole('button',{name:'任务设置',exact:true}).click();const d=page.getByRole('dialog',{name:'任务设置',exact:true});await d.waitFor();return d;};
  const save=async d=>{const result=page.waitForResponse(r=>r.url().endsWith('/api/task-settings')&&r.request().method()==='POST');await d.getByRole('button',{name:'保存设置',exact:true}).click();const r=await result;check(r.ok(),await r.text());await d.waitFor({state:'hidden'});return page.evaluate(()=>window.fixtureTaskSettingWrites.at(-1));};
  await api({smsTimeoutMinutes:25,poolPriceMultiplier:7,webSessionMonitor:{enabled:false,intervalMinutes:37,retryMinutes:73,autoRelogin:false},overloadAutoCooldown:{windowMinutes:21,threshold:17,cooldownMinutes:42,stateConcurrencies:{mismatchedLongTerm:1,matchedLongTerm:4,mismatchedRotation:1,matchedRotation:4},stateEnabled:{mismatchedLongTerm:true,matchedLongTerm:true,mismatchedRotation:true,matchedRotation:true}},autoActions:{free:['enable-overload-detection']}});
  await page.setViewportSize({width:1440,height:1000});let d=await open();
  await test('count-sync-under-pool-settings-and-independent-cooldown',async()=>{
    const section=d.locator('.task-overload-settings');check(await section.count()===1,'overload section duplicated');
    check(await section.getByRole('heading',{name:'统计展示',exact:true}).count()===0,'duplicate statistics section');
    const pool=d.locator('section').filter({has:page.getByRole('heading',{name:'号池与用量同步',exact:true})});
    check(await pool.locator('#monitor-overloadIntervalSeconds').inputValue()==='60','count sync default or grouping incorrect');
    check(await pool.locator('#monitor-overloadConcurrency').inputValue()==='100','count concurrency not under pool sync');
    check(await section.getByRole('heading',{name:'默认过载处理',exact:true}).count()===1,'default overload heading missing');
    check(await section.locator('input').count()===4,'default inputs missing or group controls remain');
    check(await section.getByRole('switch').count()===0,'four group controls must be in Sub2API settings');
    check(await d.getByRole('heading',{name:'过载监控',exact:true}).count()===0,'old overload section remains');
    check(await d.getByRole('checkbox',{name:'自动开启过载统计',exact:true}).isChecked(),'preset switch renamed incorrectly');
    check(!await section.locator('#monitor-overloadCooldownConcurrency').isVisible(),'advanced options not collapsed');
    await section.scrollIntoViewIfNeeded();await page.screenshot({path:evidence+'/task-settings-overload-desktop.png'});
  });
  await test('unchanged-form-submits-no-monitor-or-credential-settings',async()=>{
    const payload=await save(d);check(Object.keys(payload).length===0,'unchanged fields resent: '+JSON.stringify(payload));d=await open();
  });
  await test('saving-one-field-preserves-newer-server-values',async()=>{
    await api({monitoring:{overloadConcurrency:77},webSessionMonitor:{retryMinutes:120}});
    await page.waitForResponse(async response=>{
      const url=new URL(response.url());if(url.pathname!=='/api/jobs'||response.request().method()!=='GET')return false;
      const data=await response.json();return data.taskSettings?.monitoring?.overloadConcurrency===77&&data.taskSettings?.webSessionMonitor?.retryMinutes===120;
    });
    await d.locator('#monitor-overloadIntervalSeconds').fill('600');const payload=await save(d);
    check(JSON.stringify(payload)===JSON.stringify({monitoring:{overloadIntervalSeconds:600}}),'not a sparse patch: '+JSON.stringify(payload));
    const current=await api();check(current.monitoring.overloadConcurrency===77&&current.webSessionMonitor.retryMinutes===120,'concurrent values overwritten');d=await open();
  });
  await test('proxy-rotation-persists-independent-controls-and-sparse-patches', async () => {
    const section = d.locator('section[aria-labelledby="proxy-rotation-title"]');
    check(!await section.getByRole('checkbox', {name:'启用账号 IP 定时轮换',exact:true}).isChecked(), 'rotation must default off');
    await section.getByRole('checkbox', {name:'启用账号 IP 定时轮换',exact:true}).check();
    await section.locator('#proxy-rotation-interval').fill('45');
    await section.getByRole('checkbox', {name:'轮换未降智账号',exact:true}).uncheck();
    await section.getByRole('checkbox', {name:'换绑后重新登录并授权',exact:true}).check();
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({path:evidence+'/proxy-rotation-desktop.png'});
    const payload = await save(d);
    check(JSON.stringify(payload)===JSON.stringify({proxyRotation:{enabled:true,intervalMinutes:45,relogin:true,rotateMatched:false}}), 'rotation patch: '+JSON.stringify(payload));
    d = await open();
    check(await d.locator('#proxy-rotation-interval').inputValue()==='45', 'interval lost');
    check(await d.getByRole('checkbox',{name:'轮换降智账号',exact:true}).isChecked(), 'degraded switch lost');
    await api({proxyRotation:{intervalMinutes:75}});
    await d.getByRole('checkbox',{name:'换绑后重新登录并授权',exact:true}).uncheck();
    const patch = await save(d);
    check(JSON.stringify(patch)===JSON.stringify({proxyRotation:{relogin:false}}), 'independent edit overwrote interval');
    check((await api()).proxyRotation.intervalMinutes===75, 'newer interval overwritten');
    d = await open();
  });
  await test('IP-reuse-cooldown-persists-and-keeps-concurrent-days',async()=>{
    const section=d.locator('section[aria-labelledby="proxy-reuse-title"]');
    check(!await section.getByRole('checkbox',{name:'启用 IP 使用冷却',exact:true}).isChecked(),'default must be off');
    check(await section.locator('#proxy-reuse-days').isDisabled(),'off state should disable days');
    await section.getByRole('checkbox',{name:'启用 IP 使用冷却',exact:true}).check();
    await section.locator('#proxy-reuse-days').fill('7');
    await section.locator('#proxy-reuse-extra-days').fill('5');
    await section.scrollIntoViewIfNeeded();await page.screenshot({path:evidence+'/proxy-reuse-settings-desktop.png'});
    const payload=await save(d);
    check(JSON.stringify(payload)===JSON.stringify({proxyReuseCooldown:{enabled:true,days:7,degradedExtraDays:5}}),'incorrect cooldown patch');
    d=await open();check(await d.locator('#proxy-reuse-days').inputValue()==='7','days lost');
    await api({proxyReuseCooldown:{days:9}});
    await d.locator('#proxy-reuse-extra-days').fill('2');
    const patch=await save(d);check(JSON.stringify(patch)===JSON.stringify({proxyReuseCooldown:{degradedExtraDays:2}}),'concurrent overwrite');
    check((await api()).proxyReuseCooldown.days===9,'newer server days lost');
    d=await open();await page.setViewportSize({width:375,height:812});
    await d.locator('#proxy-reuse-title').scrollIntoViewIfNeeded();
    check(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'mobile horizontal overflow');
    await page.screenshot({path:evidence+'/proxy-reuse-settings-mobile.png'});
    await page.setViewportSize({width:1440,height:1000});
  });
  await test('folded-concurrency-keeps-edits-and-validates-before-request',async()=>{
    const details=d.locator('.task-overload-advanced'),summary=details.locator('summary');await summary.focus();await page.keyboard.press('Enter');
    await details.locator('#monitor-overloadCooldownConcurrency').fill('0');const before=await page.evaluate(()=>window.fixtureTaskSettingWrites.length);await d.getByRole('button',{name:'保存设置',exact:true}).click();check(await page.evaluate(()=>window.fixtureTaskSettingWrites.length)===before,'invalid value sent');
    check(await d.getByRole('alert').isVisible(),'validation feedback missing');await details.locator('#monitor-overloadCooldownConcurrency').fill('12');await summary.click();
    const payload=await save(d);check(payload.monitoring?.overloadCooldownConcurrency===12,'collapsed field edit lost');d=await open();
  });
  await test('restore-defaults-includes-sms-and-price-preserves-plan-and-fingerprint',async()=>{
    await d.getByRole('button',{name:'恢复默认',exact:true}).click();
    check(await d.locator('#task-sms-timeout').inputValue()==='10','SMS default omitted');check(await d.locator('#task-pool-price-multiplier').inputValue()==='1','price default omitted');
    check(await d.getByRole('checkbox',{name:'自动开启过载统计',exact:true}).isChecked(),'reset removed plan rule');
    const before=await api();check(before.smsTimeoutMinutes===25&&before.poolPriceMultiplier===7,'reset saved without submit');const payload=await save(d),after=await api();
    check(payload.smsTimeoutMinutes===10&&payload.poolPriceMultiplier===1,'reset fields missing from patch');check(!Object.hasOwn(payload,'modelFingerprint')&&!Object.hasOwn(payload.monitoring||{},'fingerprintScanIntervalSeconds'),'hidden degradation settings overwritten');
    check(JSON.stringify(after.modelFingerprint)===JSON.stringify(before.modelFingerprint),'degradation settings changed');
  });
  await test('mobile-containment-and-keyboard-return',async()=>{
    await page.setViewportSize({width:375,height:812});d=await open();await d.locator('.task-overload-settings').scrollIntoViewIfNeeded();await d.locator('.task-overload-advanced > summary').click();
    check(await d.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'dialog horizontal overflow');
    check(await d.locator('.task-overload-settings input').evaluateAll(nodes=>nodes.every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1;})),'overload inputs overflow');
    await page.screenshot({path:evidence+'/task-settings-overload-mobile.png'});
    await d.locator('section[aria-labelledby="proxy-rotation-title"]').scrollIntoViewIfNeeded();
    await page.screenshot({path:evidence+'/proxy-rotation-mobile.png'});
    await page.keyboard.press('Escape');await d.waitFor({state:'hidden'});
    check(await page.getByRole('button',{name:'任务设置',exact:true}).evaluate(el=>el===document.activeElement),'focus not restored');check(!errors.length,errors.join('; '));
  });
  await test("saves the one-time import check for the selected PlanType", async () => {
    d = await open();
    const option = d.getByRole("checkbox", { name: "导入后检测一次降智", exact: true });
    check(!await option.isChecked(), "the import check must default to off");
    await option.check();
    const payload = await save(d);
    check(payload.autoActions?.free?.includes("check-model-fingerprint"), "one-time action was not saved");
    d = await open();
    check(await d.getByRole("checkbox", { name: "导入后检测一次降智", exact: true }).isChecked(), "saved option was not restored");
    await page.screenshot({ path: evidence + "/task-settings-import-fingerprint.png" });
  });
  return{passed:results.filter(r=>r.passed).length,total:results.length,results};
}

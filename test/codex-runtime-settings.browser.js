async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [];
  const check = (v,m) => { if (!v) throw Error(m); };
  const test = async (name, fn) => { try { await fn(); results.push({name,passed:true}); } catch(error) {results.push({name,passed:false,error:error.message}); await page.screenshot({path:evidence+'/failure-'+results.length+'.png'});} };
  page.setDefaultTimeout(8000); page.on('pageerror', e => errors.push(e.message));
  let gateway = 'sub2api-independent/1', cli = 'codex_cli_rs/0.165.0 fixture', phase = 'idle', checked = false, polls = 0, runtimeVersion = '0.165.0', saves = 0;
  const snapshot = includeCli => ({ contextId:'fixture-context', authMode:'sub2api', cli: includeCli ? { userAgent:cli,version:runtimeVersion,error:null } : {userAgent:null,skipped:true,error:null}, gateway:{configured:true,userAgent:gateway,error:null}, matches:null });
  await page.route('**/api/codex-cli/ua/read', async r => { const b=r.request().postDataJSON(); await r.fulfill({json:snapshot(b?.includeCli)}); });
  await page.route('**/api/codex-cli/ua/gateway', async r => { saves++; const b=r.request().postDataJSON(); gateway=b.userAgent; await r.fulfill({json:{...snapshot(false),changed:true}}); });
  await page.route('**/api/codex-cli/runtime', async r => {
    if(phase==='loading' && ++polls>=2){phase='succeeded';runtimeVersion='0.174.0';cli='codex_cli_rs/0.174.0 fixture';}
    await r.fulfill({json:{currentVersion:runtimeVersion,latestVersion:checked?'0.174.0':null,available:checked&&runtimeVersion!=='0.174.0',phase,error:null}});
  });
  await page.route('**/api/codex-cli/runtime/check', async r => {checked=true;await r.fulfill({json:{currentVersion:runtimeVersion,latestVersion:'0.174.0',available:true,phase:'idle',error:null}});});
  await page.route('**/api/codex-cli/runtime/update', async r => {phase='loading';await r.fulfill({status:202,json:{currentVersion:runtimeVersion,latestVersion:'0.174.0',available:true,phase,error:null}});});
  await page.setViewportSize({width:1440,height:1000});await page.reload();
  await page.getByRole('button',{name:'任务设置',exact:true}).click();
  const d=page.getByRole('dialog',{name:'任务设置',exact:true});await d.waitFor();
  await d.getByRole('combobox',{name:'Codex 授权方式',exact:true}).click();
  await page.getByRole('option',{name:'Sub2API 授权（号池生成链接和凭据）',exact:true}).click();
  const ua=d.locator('.cli-ua-settings'),runtime=d.getByRole('region',{name:'Codex 登录环境'});
  await test('sub2api-independent-UA-no-local-match-requirement', async()=>{
    await ua.getByText('号池独立设置',{exact:true}).waitFor();
    check(await ua.getByRole('button',{name:'同步 CLI UA 到号池',exact:true}).count()===0,'CLI synchronization still required');
    const input=ua.getByRole('textbox',{name:'独立号池 Codex UA',exact:true});await input.fill('gateway-custom/9');
    await ua.getByRole('button',{name:'保存号池 UA',exact:true}).click();
    await ua.getByText('号池 UA 已保存并读回核验。',{exact:true}).waitFor();
    check(saves===1&&gateway==='gateway-custom/9','independent UA did not save');
    check(!(await ua.innerText()).includes('未同步'),'Sub2API shows a mismatch warning');
    await ua.scrollIntoViewIfNeeded();await page.screenshot({path:evidence+'/independent-UA-desktop.png'});
  });
  await test('check-update-poll-complete-and-refresh-CLI-UA',async()=>{
    await runtime.getByRole('button',{name:'检查 Codex 更新',exact:true}).click();
    await runtime.getByRole('button',{name:'更新 Codex 环境',exact:true}).click();
    check(await runtime.getByRole('button',{name:'更新 Codex 环境',exact:true}).isDisabled(),'duplicate install allowed');
    await runtime.getByText('环境已更新',{exact:true}).waitFor();
    await ua.getByText('codex_cli_rs/0.174.0 fixture',{exact:true}).waitFor();
    check(gateway==='gateway-custom/9'&&saves===1,'updating local runtime changed pool UA');
    check((await runtime.innerText()).includes('当前版本 0.174.0'),'version did not refresh');
    await runtime.scrollIntoViewIfNeeded();await page.screenshot({path:evidence+'/codex-update-desktop.png'});
  });
  await test('mobile-layout-and-page-health',async()=>{
    await page.setViewportSize({width:375,height:812});await ua.scrollIntoViewIfNeeded();
    check(await ua.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&el.scrollWidth<=el.clientWidth+1;}),'UA controls overflow mobile');
    await page.screenshot({path:evidence+'/codex-UA-mobile.png'});
    await runtime.scrollIntoViewIfNeeded();check(await runtime.evaluate(el=>el.getBoundingClientRect().right<=innerWidth),'runtime controls overflow');
    await page.screenshot({path:evidence+'/codex-update-mobile.png'});
    check(Boolean(await page.title())&&new URL(page.url()).hostname==='127.0.0.1','page identity');
    check(await page.locator('vite-error-overlay').count()===0&&errors.length===0,errors.join(';'));
  });
  await page.unrouteAll({behavior:'wait'});return {passed:results.filter(r=>r.passed).length,total:results.length,results};
}

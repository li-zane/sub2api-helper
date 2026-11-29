async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [], checks = [];
  const check = (value, message) => { if (!value) throw Error(message); };
  const test = async (name, run) => { try { await run(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); } };
  page.setDefaultTimeout(8000); page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (['error','warning'].includes(m.type()) && !/status of 502/.test(m.text())) errors.push(m.text()); });
  const report = (city, ip) => ({ checkedAt: '2026-11-28T01:00:00Z', status: 'ok', stable: true, sessionRotation: 'fixed', successCount: 2, sampleCount: 2,
    latencyMs: 23, chatgpt: { status: 'ok', latencyMs: 51, httpStatus: 200 }, exits: [{ ip, city, region: 'Washington', country: 'United States', countryCode: 'US', riskScore: 7, riskLevel: 'low' }] });
  const nodes = [
    { id: 7, name: 'Seattle HTTP', protocol: 'http', host: 'one.test', port: 8080, ipAddress: '203.0.113.7', city: 'Seattle', quality: report('Seattle','203.0.113.7') },
    { id: 8, name: 'Seattle SOCKS', protocol: 'socks5', host: 'two.test', port: 1080, ipAddress: '203.0.113.8' },
    { id: 9, name: 'Tokyo node', protocol: 'https', host: 'three.test', port: 8443, ipAddress: '203.0.113.9', city: 'Tokyo', quality: report('Tokyo','203.0.113.9') },
  ].map(node => ({ ...node, status: 'active', availableForBinding: true, accountCount: 1, historicalAccountCount: 4, lastRequestAt: '2026-11-28T00:30:00Z', ipCostCny: 3.5, ipAddedAt: '2026-01-02T03:04:05Z' }));
  await page.route(/\/api\/sub2api\/(?:settings|monitor)$/, route => route.fulfill({ json: { configured: true, enabled: false, hasAdminApiKey: true,
    config: { baseUrl: 'https://pool.example.test' }, profiles: [{ id: 'default', name: 'Default' }], activeProfileId: 'default' } }));
  await page.route('**/api/account-proxy-settings', route => route.fulfill({ json: { settings: { mode: 'sub2api', proxyUrl: '', allowDirectFallback: false } } }));
  await page.route('**/api/sub2api/options', route => route.fulfill({ json: { proxies: nodes, groups: [], directAccountCount: 1 } }));
  await page.route('**/api/direct-ip', route => route.fulfill({ json: { ip: '192.0.2.1' } }));
  await page.route('**/api/iproyal/patrol', route => route.fulfill({ json: { enabled: false, intervalMinutes: 5, running: false } }));
  let fail = false;
  await page.route('**/api/proxy-quality/check', async route => {
    check(Boolean(route.request().headers()['x-console-token']), 'missing authentication');
    const target = route.request().postDataJSON(); checks.push(target);
    await new Promise(resolve => setTimeout(resolve, 150));
    if (fail) return route.fulfill({ status: 502, json: { error: '检测服务暂时不可用' } });
    const node = nodes.find(node => node.id === target.proxyId);
    node.quality = report('Seattle', node.ipAddress); node.city = 'Seattle';
    return route.fulfill({ json: { result: node.quality } });
  });
  await page.route(/\/api\/sub2api\/proxies\/\d+\/history(?:\?|$)/, route => route.fulfill({json:{
    ipAddress:'203.0.113.7', recordedSince:'2026-11-01T00:00:00Z', observedThrough:'2026-11-29T00:00:00Z', totalAccounts:2,nextOffset:null,truncated:false,
    accounts:[{key:'a',email:'alice@example.test',current:true,lastRequestAt:'2026-11-28T00:00:00Z'},{key:'b',email:'bob@example.test',current:false,lastRequestAt:null}],
    periods:[{email:'alice@example.test',status:'mismatch',from:'2026-11-20T00:00:00Z',to:'2026-11-29T00:00:00Z'},
      {email:'alice@example.test',status:'match',from:'2026-11-10T00:00:00Z',to:'2026-11-20T00:00:00Z'},
      {email:'bob@example.test',status:'pending',from:'2026-11-06T00:00:00Z',to:'2026-11-07T00:00:00Z'},
      {email:'bob@example.test',status:'unknown',from:'2026-11-07T00:00:00Z',to:'2026-11-08T00:00:00Z'},
      {email:'bob@example.test',status:'error',from:'2026-11-08T00:00:00Z',to:'2026-11-09T00:00:00Z'},
      {email:null,status:'unused',from:'2026-11-01T00:00:00Z',to:'2026-11-10T00:00:00Z'}]
  }}));
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
  const open = async () => { await page.getByRole('region', { name: '代理 IP 配置', exact: true }).getByRole('button', { name: '配置', exact: true }).click(); };
  const dialog = page.getByRole('dialog', { name: '代理 IP 配置与检测', exact: true });
  const card = dialog.locator('.proxy-management-card').filter({ has: page.getByRole('button', { name: '编辑代理 203.0.113.7', exact: true }) });
  await open();
  await test('allocation-filters-share-availability-and-distinguish-exhaustion-expiry-cooldown',async()=>{
    const saved=nodes.map(node=>structuredClone(node));
    const filters=dialog.getByRole('group',{name:'代理分配状态筛选',exact:true});
    const refresh=()=>dialog.getByRole('button',{name:'读取代理',exact:true}).click();
    const clone=(id,patch)=>({...structuredClone(saved[0]),id,name:'Filter '+id,ipAddress:`203.0.113.${id}`,...patch});
    const expectIds=async ids=>{
      await page.waitForFunction(ids=>{
        const cards=[...document.querySelectorAll('.proxy-management-card')];
        return cards.length===ids.length&&ids.every(id=>cards.some(el=>el.getAttribute('aria-label')===`代理 IP 203.0.113.${id}`));
      },ids);
    };
    try {
      nodes.splice(0,nodes.length,
        clone(7,{}),clone(8,{availableForBinding:false,iproyal:{balanceAllocationPaused:true,autoAllocationPaused:true}}),
        clone(9,{availableForBinding:false,reuseCooldown:{paused:true,days:3,extraDays:2,availableAt:'2030-01-01T00:00:00Z'}}),
        clone(10,{availableForBinding:false,iproyal:{usageCooldownPaused:true,balanceAllocationPaused:false,autoAllocationPaused:true}}),
        clone(11,{availableForBinding:false,status:'expired'}),clone(12,{expiresAt:'2020-01-01T00:00:00Z'}),
        clone(13,{allocationPaused:true}),clone(14,{status:'inactive'}),
        clone(15,{availableForBinding:false,iproyal:{balanceAllocationPaused:true,usageCooldownPaused:true,autoAllocationPaused:true}}),
        clone(16,{iproyal:{expiresAt:'2020-01-01T00:00:00Z'}}));
      await refresh();await expectIds([7,8,9,10,11,12,13,14,15,16]);
      check((await filters.getByRole('button',{name:'可分配',exact:true}).innerText()).includes('1'),'available count differs');
      await filters.getByRole('button',{name:'可分配',exact:true}).click();await expectIds([7]);
      await filters.getByRole('button',{name:'用量耗尽',exact:true}).click();await expectIds([8,15]);
      const exhausted=dialog.getByRole('article',{name:'代理 IP 203.0.113.8',exact:true});
      check((await exhausted.getByRole('switch',{name:/参与分配/}).innerText()).includes('用量耗尽'),'old balance label remains');
      check(!(await dialog.innerText()).includes('余额不足'),'old label remains in proxy dialog');
      await filters.getByRole('button',{name:'已过期',exact:true}).click();await expectIds([11,12,16]);
      await filters.getByRole('button',{name:'分配冷却中',exact:true}).click();await expectIds([9,10,15]);
      check(await filters.getByRole('button',{name:'分配冷却中',exact:true}).getAttribute('aria-pressed')==='true','selected state missing');
      await dialog.getByRole('searchbox',{name:'搜索代理列表'}).fill('Filter 10');await expectIds([10]);
      await page.screenshot({path:evidence+'/proxy-filter-desktop.png'});
      await dialog.getByRole('searchbox',{name:'搜索代理列表'}).fill('no-such-IP');await expectIds([]);
      await dialog.getByRole('button',{name:'清除筛选',exact:true}).click();await expectIds([7,8,9,10,11,12,13,14,15,16]);
      await page.setViewportSize({width:375,height:812});await filters.scrollIntoViewIfNeeded();
      check(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'mobile filter overflow');
      const heights=await filters.getByRole('button').evaluateAll(buttons=>buttons.map(b=>b.getBoundingClientRect().height));
      check(heights.every(h=>h>=44),'small mobile filter hit area');
      await filters.getByRole('button',{name:'分配冷却中',exact:true}).click();await expectIds([9,10,15]);
      await page.screenshot({path:evidence+'/proxy-filter-mobile.png'});
      nodes[2].reuseCooldown.paused=false;nodes[2].availableForBinding=true;
      await refresh();await expectIds([10,15]);
      check((await filters.getByRole('button',{name:'可分配',exact:true}).innerText()).includes('2'),'counts did not update on refresh');
    } finally {
      nodes.splice(0,nodes.length,...saved);await refresh();
      await dialog.getByRole('searchbox',{name:'搜索代理列表'}).fill('');
      await filters.getByRole('button',{name:'全部',exact:true}).click();await page.setViewportSize({width:1440,height:1000});
    }
  });
  await test('available-IP-count-deduplicates-and-excludes-cooldown-or-paused-nodes', async () => {
    const summary = page.getByRole('region', { name: '代理 IP 配置', exact: true }).getByLabel('可分配代理 IP 数量', { exact: true });
    const count = dialog.getByLabel('可分配代理 IP 数量', { exact: true });
    const refresh = () => dialog.getByRole('button', { name: '读取代理', exact: true }).click();
    const expectCount = async value => { await page.waitForFunction(value => [...document.querySelectorAll('[aria-label="可分配代理 IP 数量"]')].every(el => el.textContent === `可分配 ${value} 个 IP`), value); };
    await expectCount(3); check(await summary.innerText() === '可分配 3 个 IP', 'summary missing or aliases counted twice');
    await dialog.getByRole('searchbox', { name: '搜索代理列表' }).fill('Tokyo');
    check(await count.innerText() === '可分配 3 个 IP', 'search changed overall count');
    await dialog.getByRole('searchbox', { name: '搜索代理列表' }).fill('');
    const saved = nodes.map(node => structuredClone(node));
    try {
      nodes[0].allocationPaused = true; nodes[0].availableForBinding = false;
      await refresh(); await expectCount(2); // Only the manually paused IP is excluded.
      nodes[1].iproyal = { usageCooldownPaused: true, autoAllocationPaused: true }; nodes[1].availableForBinding = false;
      await refresh(); await expectCount(1);
      await count.scrollIntoViewIfNeeded(); await page.screenshot({ path: evidence + '/available-ip-desktop.png' });
      await page.setViewportSize({ width: 375, height: 812 }); await count.scrollIntoViewIfNeeded();
      check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'count overflow on mobile');
      await page.screenshot({ path: evidence + '/available-ip-mobile.png' });
      await page.setViewportSize({ width: 1440, height: 1000 });
      nodes[2].status = 'inactive'; await refresh(); await expectCount(0);
      nodes[2].status = 'active'; nodes[2].iproyal = { expiresAt: '2020-01-01T00:00:00Z' };
      await refresh(); await expectCount(0);
      nodes[2].iproyal = { autoAllocationPaused: true }; await refresh(); await expectCount(0);
      nodes.splice(0); await refresh(); await expectCount(0);
      nodes.push(...saved.map(node => structuredClone(node))); await refresh(); await expectCount(3);
    } finally { nodes.splice(0, nodes.length, ...saved); await refresh(); }
    await dialog.getByRole('button', { name: '关闭代理 IP 配置', exact: true }).click();
    await summary.scrollIntoViewIfNeeded(); await page.screenshot({ path: evidence + '/available-ip-summary-desktop.png' });
    await page.setViewportSize({ width: 375, height: 812 }); await summary.scrollIntoViewIfNeeded();
    check(await page.getByRole('region', { name: '代理 IP 配置', exact: true }).evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'summary count overflows on mobile');
    await page.screenshot({ path: evidence + '/available-ip-summary-mobile.png' });
    await page.setViewportSize({ width: 1440, height: 1000 }); await open();
  });
  await test('saved-city-and-exit-details-live-inside-the-IP', async () => {
    await card.getByRole('button', { name: '查看 203.0.113.7 · Seattle HTTP 的代理出口', exact: true }).click();
    await card.getByText('United States · Washington · Seattle', { exact: true }).waitFor();
    check(checks.length === 0, 'viewing saved exit unexpectedly triggered a test');
    check(await dialog.locator('.proxy-quality-panel').count() === 0, 'duplicated node diagnostics panel');
    await card.scrollIntoViewIfNeeded(); await page.screenshot({ path: evidence + '/proxy-diagnostics-desktop.png' });
  });
  await test('searches-IP-name-city-and-node-id', async () => {
    const search = dialog.getByRole('searchbox', { name: '搜索代理列表' });
    await search.fill('Tokyo'); check(await dialog.locator('.proxy-management-card').count() === 1, 'city filter');
    await search.fill('Seattle #8'); check(await dialog.locator('.proxy-management-card').count() === 1, 'name/id filter');
    await search.fill('not-found'); await dialog.getByText('没有匹配的代理').waitFor();
    await search.fill('203.0.113.7'); check(await dialog.locator('.proxy-management-card').count() === 1, 'IP filter'); await search.fill('');
  });
  const second = dialog.locator('.proxy-management-card').filter({ has: page.getByRole('button', { name: '编辑代理 203.0.113.8', exact: true }) });
  await test('one-protocol-per-card-tests-exact-IP-and-restores-saved-result', async () => {
    check(await dialog.getByRole('combobox', { name: /检测节点/ }).count() === 0, 'unnecessary node selector');
    await second.getByRole('button', { name: '检测 203.0.113.8 · Seattle SOCKS 的代理质量', exact: true }).click();
    await second.getByText('United States · Washington · Seattle', { exact: true }).waitFor();
    check(checks.length === 1 && checks[0].proxyId === 8, 'wrong diagnostic target');
    await dialog.getByRole('button', { name: '关闭代理 IP 配置', exact: true }).click(); await open();
    await second.getByRole('button', { name: '查看 203.0.113.8 · Seattle SOCKS 的代理出口', exact: true }).click();
    await second.getByText('United States · Washington · Seattle', { exact: true }).waitFor();
    check(checks.length === 1, 'reopening triggers another check');
  });
  await test('failure-keeps-last-saved-result-visible', async () => {
    fail = true;
    await second.getByRole('button', { name: '检测 203.0.113.8 · Seattle SOCKS 的代理质量', exact: true }).click();
    await second.getByRole('alert').getByText('检测服务暂时不可用').waitFor();
    await second.getByText('United States · Washington · Seattle', { exact: true }).waitFor();
    fail = false;
  });
  await test('added-date-equal-cards-and-history-dialog', async () => {
    const heights=await dialog.locator('.proxy-management-card').evaluateAll(cards=>cards.map(el=>el.getBoundingClientRect().height));
    check(heights.length===3 && Math.max(...heights)-Math.min(...heights)<1, 'cards have different heights');
    check(await card.locator('.proxy-card-added time').getAttribute('datetime')==='2026-01-02T03:04:05Z','added date missing');
    check(!/全部启用|[0-9]+\/[0-9]+ 启用|已停分配/.test(await dialog.innerText()),'multi-protocol summary remains');
    const trigger=card.getByRole('button',{name:'查看 203.0.113.7 的使用记录',exact:true});
    await trigger.click();
    const history=page.getByRole('dialog',{name:'IP 使用记录',exact:true});
    await history.getByText('不降智',{exact:true}).waitFor();
    await history.getByText('降智',{exact:true}).waitFor();
    await history.getByText('未使用',{exact:true}).waitFor();
    await page.screenshot({path:evidence+'/proxy-history-desktop.png'});
    await history.getByRole('tab',{name:/绑定过的账号/}).click();
    await history.getByText('bob@example.test',{exact:true}).waitFor();
    await page.setViewportSize({width:375,height:812});
    check(await history.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'history overflows mobile');
    await page.screenshot({path:evidence+'/proxy-history-mobile.png'});
    await page.keyboard.press('Escape'); await history.waitFor({state:'hidden'});
    check(await trigger.evaluate(el=>el===document.activeElement),'history did not restore focus');
  });
  await test('six-state-filter-search-reset-and-duration', async () => {
    await card.getByRole('button',{name:'查看 203.0.113.7 的使用记录',exact:true}).click();
    const history=page.getByRole('dialog',{name:'IP 使用记录',exact:true});
    await history.getByRole('button',{name:'全部 6',exact:true}).waitFor();
    const list=history.locator('.proxy-history-periods');
    for(const [label,state] of [['不降智','match'],['降智','mismatch'],['待检测','pending'],['结果不确定','unknown'],['检测失败','error'],['未使用','unused']]){
      const chip=history.getByRole('button',{name:label+' 1',exact:true});
      await chip.click();
      check(await chip.getAttribute('aria-pressed')==='true','selected state is not exposed');
      check(await list.locator('li').count()===1 && await list.locator('.state-'+state).count()===1,'wrong state result');
      await chip.click(); check(await list.locator('li').count()===6,'second click did not restore all states');
    }
    await history.getByRole('searchbox',{name:'筛选时间段账号'}).fill('bob@example.test');
    check(await list.locator('li').count()===3,'account filter mismatch');
    await history.getByRole('button',{name:'不降智 1',exact:true}).click();
    await history.getByText('没有匹配当前筛选条件的记录',{exact:true}).waitFor();
    await history.getByRole('button',{name:'显示全部时间段',exact:true}).click();
    check(await list.locator('li').count()===6,'empty-result reset failed');
    await list.locator('.state-match').getByText('10 天',{exact:true}).waitFor();
    await history.getByRole('button',{name:'检测失败 1',exact:true}).click();
    await history.getByRole('combobox',{name:'时间范围',exact:true}).selectOption('7');
    await history.getByRole('button',{name:'全部 6',exact:true}).waitFor();
    check(await list.locator('li').count()===6,'date range retained stale status filter');
    await page.screenshot({path:evidence+'/proxy-history-six-states-mobile.png'});
    await page.keyboard.press('Escape'); await history.waitFor({state:'hidden'});
  });
  await test('fixed-history-and-footer-survive-card-content-scroll', async () => {
    await card.scrollIntoViewIfNeeded();
    const inspect=()=>card.evaluate(el=>{
      const rect=el.getBoundingClientRect(),history=el.querySelector('.proxy-history-trigger').getBoundingClientRect(),footer=el.querySelector('.proxy-card-footer').getBoundingClientRect();
      return {height:rect.height,historyTop:history.top-rect.top,footerTop:footer.top-rect.top,footerBottom:footer.bottom-rect.top};
    });
    const before=await inspect();
    await card.locator('.proxy-card-content').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    const after=await inspect();
    check(before.height===after.height && Math.abs(before.historyTop-after.historyTop)<1 && Math.abs(before.footerTop-after.footerTop)<1,'scroll moved fixed controls');
    check(after.footerBottom<=after.height+1,'footer clipped outside card');
    const heights=await dialog.locator('.proxy-management-card').evaluateAll(cards=>cards.map(el=>el.getBoundingClientRect().height));
    check(Math.max(...heights)-Math.min(...heights)<1,'mobile cards differ in height');
    await page.screenshot({path:evidence+'/proxy-card-fixed-controls-mobile.png'});
  });
  await test('reuse-cooldown-card-explains-deadline-and-keeps-equal-heights',async()=>{
    nodes[0].reuseCooldown={enabled:true,paused:true,days:3,extraDays:2,availableAt:'2026-12-04T00:30:00Z'};
    nodes[0].availableForBinding=false;
    await dialog.getByRole('button',{name:'读取代理',exact:true}).click();
    await card.locator('.proxy-reuse-cooldown').waitFor();
    check(await card.getByRole('switch',{name:/参与分配/}).isDisabled(),'automatic gate must disable manual enable');
    check((await card.locator('.proxy-reuse-cooldown').innerText()).includes('追加 2 天'),'extra days not explained');
    const heights=await dialog.locator('.proxy-management-card').evaluateAll(cards=>cards.map(el=>el.getBoundingClientRect().height));
    check(Math.max(...heights)-Math.min(...heights)<1,'cooling card changes height');
    await card.locator('.proxy-card-content').evaluate(el=>{el.scrollTop=0;});
    await page.screenshot({path:evidence+'/proxy-reuse-card-mobile.png'});
    nodes[0].reuseCooldown.paused=false;nodes[0].availableForBinding=true;
    await dialog.getByRole('button',{name:'读取代理',exact:true}).click();
    await card.locator('.proxy-reuse-cooldown').waitFor({state:'hidden'});
    check(!await card.getByRole('switch',{name:/参与分配/}).isDisabled(),'expired cooldown did not restore control');
  });
  await test('mobile-layout-controls-and-runtime-health', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await card.scrollIntoViewIfNeeded();
    check(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'card horizontal overflow');
    check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'dialog horizontal overflow');
    await page.screenshot({ path: evidence + '/proxy-diagnostics-mobile.png' });
    check((await page.title()).includes('Helper') && page.url().startsWith('http://127.0.0.1:'), 'page identity');
    check(await page.locator('vite-error-overlay').count() === 0 && errors.length === 0, errors.join('; ') || 'framework overlay');
  });
  return { passed: results.filter(r => r.passed).length, total: results.length, results };
}

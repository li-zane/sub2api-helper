async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [], saves = [];
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const test = async (name, run) => { try { await run(); results.push({ name, passed: true }); } catch (error) { results.push({ name, passed: false, error: error.message }); await page.screenshot({ path: evidence + '/failure-' + results.length + '.png' }); await page.keyboard.press('Escape'); } };
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
  const api = body => page.evaluate(async patch => {
    const b = await fetch('/api/bootstrap').then(r => r.json());
    const r = await fetch('/api/task-settings', { headers: { 'x-console-token': b.token, 'content-type': 'application/json' }, ...(patch ? { method: 'POST', body: JSON.stringify(patch) } : {}) });
    if (!r.ok) throw Error(await r.text()); return (await r.json()).settings;
  }, body);
  await api({ overloadAutoCooldown: { strategy: 'cooldown', concurrency: 1, cooldownMinutes: 30,
    rotating: false, stateConcurrencies: { matchedLongTerm: 4, mismatchedLongTerm: 1, matchedRotation: 4, mismatchedRotation: 1 }, stateEnabled: { matchedRotation: false } } });
  let failSave = false;
  let pool = { baseUrl: 'https://fixture.test', profiles: [{ id: 'default', name: '默认方案', fingerprintPoolPolicies: { free: { concurrency: { enabled: true, matchedLongTerm: 6, mismatchedLongTerm: 1, matchedRotation: 8, mismatchedRotation: 2 }, priority: { enabled: false } } } }], activeProfileId: 'default', planTypeBindings: { free: 'default', team: 'default' } };
  for (const route of ['**/api/sub2api/settings', '**/api/sub2api/monitor']) await page.route(route, async r => {
    if (r.request().method() === 'POST') {
      if (failSave) return r.fulfill({ status: 503, json: { error: 'fixture-overload-save-failed' } });
      pool = r.request().postDataJSON().config; saves.push(pool);
    }
    await r.fulfill({ json: { hasAdminApiKey: true, config: pool, profiles: pool.profiles, activeProfileId: pool.activeProfileId, planTypeBindings: pool.planTypeBindings } });
  });
  await page.route('**/api/sub2api/account-status*', r => r.fulfill({ json: { configured: false, accounts: {} } }));
  await page.route('**/api/sub2api/groups*', r => r.fulfill({ json: { groups: [] } }));
  await page.route('**/api/sub2api/proxies*', r => r.fulfill({ json: { proxies: [] } }));
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
  const openTask = async () => { await page.getByRole('button', { name: '任务设置', exact: true }).click(); const d = page.getByRole('dialog', { name: '任务设置', exact: true }); await d.waitFor(); return d; };
  const openPool = async () => { await page.getByRole('region', { name: 'Sub2API 配置与号池监控' }).getByRole('button', { name: '配置', exact: true }).click(); const d = page.getByRole('dialog', { name: 'Sub2API 配置', exact: true }); await d.waitFor(); return d; };
  const selectFree = async d => { const t = d.getByRole('tab', { name: /^free|^Free/ }).first(); await t.click(); };
  const savePool = async d => { const response = page.waitForResponse(r => r.url().endsWith('/api/sub2api/settings') && r.request().method() === 'POST'); await d.getByRole('button', { name: '保存配置', exact: true }).click(); check((await response).ok(), 'pool save failed'); await d.waitFor({ state: 'hidden' }); };

  await test('unconfigured-plan-editor-follows-default-cooldown-despite-legacy-caps', async () => {
    const d = await openPool(); await selectFree(d);
    const pane = d.locator('.fpp-overload-pane');
    check((await pane.getByRole('combobox').allTextContents()).length === 4, 'missing overload groups');
    check(await pane.getByRole('combobox').evaluateAll(nodes => nodes.every(node => node.value === 'cooldown')), 'unsaved PlanType inherited old reduce-concurrency rules');
    check(await pane.getByRole('spinbutton').evaluateAll(nodes => nodes.every(node => node.value === '30')), 'unsaved PlanType did not inherit default cooldown duration');
    check(await pane.getByRole('switch').evaluateAll(nodes => nodes.every(node => node.checked)), 'old global switches leaked into an unsaved PlanType');
    await pane.scrollIntoViewIfNeeded(); await pane.screenshot({ path: evidence + '/overload-inherited-default-cooldown.png' });
    await page.keyboard.press('Escape'); await d.waitFor({ state: 'hidden' });
    check(saves.length === 0, 'viewing default rules saved an independent policy');
  });
  await test('task-settings-has-default-action-and-no-four-group-controls', async () => {
    const d = await openTask(), section = d.locator('.task-overload-settings');
    check(await section.getByRole('heading', { name: '默认过载处理', exact: true }).count() === 1, 'default heading missing');
    check(await section.getByRole('switch').count() === 0, 'group controls still in task settings');
    await section.getByRole('combobox', { name: '默认过载处理方式' }).selectOption('reduce-concurrency');
    await section.getByRole('spinbutton', { name: '默认过载目标并发' }).fill('3');
    await section.scrollIntoViewIfNeeded(); await section.screenshot({ path: evidence + '/overload-default-desktop.png' });
    const response = page.waitForResponse(r => r.url().endsWith('/api/task-settings') && r.request().method() === 'POST');
    await d.getByRole('button', { name: '保存设置', exact: true }).click(); check((await response).ok(), 'default save failed'); await d.waitFor({ state: 'hidden' });
    const saved = (await api()).overloadAutoCooldown; check(saved.strategy === 'reduce-concurrency' && saved.concurrency === 3, 'default not persisted');
  });
  await test('sub2api-plan-tab-has-four-independent-actions-with-tier-settings', async () => {
    const d = await openPool(); await selectFree(d);
    const pane = d.locator('.fpp-overload-pane');
    check(await d.locator('.fpp-pane-title').filter({ hasText: '分级并发' }).count() === 1, 'tier concurrency not alongside overload');
    check(await pane.getByRole('switch').count() === 4, 'four independent switches missing');
    await pane.getByRole('combobox', { name: '过载降智长效处理方式', exact: true }).selectOption('cooldown');
    await pane.getByRole('spinbutton', { name: '过载降智长效冷却时长', exact: true }).fill('7');
    await pane.getByRole('combobox', { name: '过载不降智长效处理方式', exact: true }).selectOption('reduce-concurrency');
    await pane.getByRole('spinbutton', { name: '过载不降智长效目标并发', exact: true }).fill('4');
    const duration = pane.getByRole('spinbutton', { name: '过载不降智长效降并发时长', exact: true });
    check(await duration.inputValue() === '0', 'legacy duration must default to no automatic restore');
    await duration.fill('30');
    await pane.getByRole('spinbutton', { name: '过载降智轮转降并发时长', exact: true }).fill('45');
    await pane.getByRole('switch', { name: /不降智轮转过载处理$/ }).uncheck();
    check(!await pane.getByRole('combobox', { name: '过载不降智轮转处理方式', exact: true }).isEnabled(), 'off group controls remain enabled');
    await pane.scrollIntoViewIfNeeded(); await pane.screenshot({ path: evidence + '/overload-groups-desktop.png' });
    await savePool(d);
    const p = saves.at(-1).profiles[0].fingerprintPoolPolicies.free;
    check(p.overload.mismatchedLongTerm.cooldownMinutes === 7 && p.overload.matchedLongTerm.concurrency === 4 && !p.overload.matchedRotation.enabled, 'group payload lost values');
    check(p.concurrency.matchedLongTerm === 6, 'overload save changed regular tier cap');
    check(p.overload.matchedLongTerm.reductionMinutes === 30 && p.overload.mismatchedRotation.reductionMinutes === 45, 'independent durations lost');
  });
  await test('plan-tabs-preserve-drafts-and-save-failure-keeps-edits', async () => {
    const d = await openPool(); await selectFree(d);
    const value = d.getByRole('spinbutton', { name: '过载不降智长效目标并发', exact: true }); await value.fill('5');
    check(await d.getByRole('spinbutton', { name: '过载不降智长效降并发时长', exact: true }).inputValue() === '30', 'duration readback lost');
    await d.getByRole('tab', { name: /^team|^Team/ }).first().click(); await selectFree(d); check(await value.inputValue() === '5', 'tab switch discarded draft');
    failSave = true; await d.getByRole('button', { name: '保存配置', exact: true }).click(); await d.getByRole('alert').filter({ hasText: 'fixture-overload-save-failed' }).waitFor();
    check(await value.inputValue() === '5', 'failed save discarded draft'); failSave = false; await savePool(d);
    check(saves.at(-1).profiles[0].fingerprintPoolPolicies.free.overload.matchedLongTerm.concurrency === 5, 'retry lost value');
  });
  await test('mobile-validation-reopen-and-page-health', async () => {
    await page.setViewportSize({ width: 375, height: 812 }); const d = await openPool(); await selectFree(d);
    const pane = d.locator('.fpp-overload-pane'), input = pane.getByRole('spinbutton', { name: '过载降智长效冷却时长', exact: true });
    const duration = pane.getByRole('spinbutton', { name: '过载不降智长效降并发时长', exact: true });
    check(await duration.inputValue() === '30', 'duration not persisted on mobile');
    const count = saves.length; await duration.fill('-1'); await d.getByRole('button', { name: '保存配置', exact: true }).click();
    check(saves.length === count && await duration.getAttribute('aria-invalid') === 'true', 'invalid duration submitted or not marked');
    await duration.fill('30');
    check(await input.inputValue() === '7', 'cooldown did not persist');
    await input.fill('0'); const before = saves.length; await d.getByRole('button', { name: '保存配置', exact: true }).click();
    check(saves.length === before, 'invalid cooldown submitted'); check(await input.getAttribute('aria-invalid') === 'true', 'field error not attached');
    await input.fill('7'); await pane.scrollIntoViewIfNeeded();
    const geometry = await d.evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, overflow: [...el.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).slice(0, 6).map(e => ({ tag: e.tagName, className: String(e.className), width: e.getBoundingClientRect().width, right: e.getBoundingClientRect().right })) }));
    check(geometry.scroll <= geometry.width + 1, 'mobile dialog overflow ' + JSON.stringify(geometry));
    check(await pane.locator('input,select').evaluateAll(nodes => nodes.every(el => el.getBoundingClientRect().right <= innerWidth + 1)), 'mobile inputs overflow');
    await duration.locator('xpath=ancestor::fieldset[1]').screenshot({ path: evidence + '/overload-groups-mobile.png' }); await savePool(d);
    check(Boolean(await page.title()) && Boolean(await page.locator('tr.job-row').first().innerText()), 'page identity/content missing');
    check(await page.locator('vite-error-overlay').count() === 0 && errors.length === 0, errors.join(';'));
  });
  await page.unrouteAll({ behavior: 'wait' });
  return { passed: results.filter(r => r.passed).length, total: results.length, results };
}

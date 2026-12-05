async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [], writes = [];
  const labels = ['降智长效', '不降智长效', '降智轮转', '不降智轮转'];
  const keys = ['mismatchedLongTerm', 'matchedLongTerm', 'mismatchedRotation', 'matchedRotation'];
  const caps = { mismatchedLongTerm: 1, matchedLongTerm: 4, mismatchedRotation: 1, matchedRotation: 4 };
  const allOn = Object.fromEntries(keys.map(key => [key, true]));
  let fail = false;
  const check = (value, message) => { if (!value) throw Error(message); };
  const test = async (name, run) => { try { await run(); results.push({ name, passed: true }); } catch (error) { results.push({ name, passed: false, error: error.message }); await page.screenshot({ path: evidence + '/failure-' + results.length + '.png' }); } };
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
  const api = body => page.evaluate(async patch => {
    const b = await fetch('/api/bootstrap').then(r => r.json());
    const r = await fetch('/api/task-settings', { headers: { 'x-console-token': b.token, 'content-type': 'application/json' }, ...(patch ? { method: 'POST', body: JSON.stringify(patch) } : {}) });
    if (!r.ok) throw Error(await r.text()); return (await r.json()).settings;
  }, body);
  await api({ overloadAutoCooldown: { stateConcurrencies: caps, stateEnabled: allOn } });
  await page.route('**/api/task-settings', async route => {
    if (route.request().method() === 'POST') {
      writes.push(1);
      if (fail) return route.fulfill({ status: 503, json: { error: 'fixture-group-save-failed' } });
    }
    await route.continue();
  });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
  const open = async () => { await page.getByRole('button', { name: '任务设置', exact: true }).click(); const d = page.getByRole('dialog', { name: '任务设置', exact: true }); await d.waitFor(); return d; };
  const save = async dialog => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/task-settings') && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: '保存设置', exact: true }).click(); check((await response).ok(), 'settings save failed'); await dialog.waitFor({ state: 'hidden' });
  };
  await test('exactly-four-group-switches-no-account-inheritance-or-override', async () => {
    check(await page.getByRole('button', { name: /过载处理策略/ }).count() === 0, 'account override popup remains');
    const dialog = await open(), section = dialog.locator('.task-overload-settings');
    check(await section.getByRole('switch').count() === 4, 'four independent switches missing');
    check(await section.getByRole('combobox').count() === 0, 'handling selector remains');
    check(await dialog.getByText(/跟随全局四组/).count() === 0, 'inheritance option remains');
    for (const [i, value] of [1, 6, 2, 8].entries()) await section.getByRole('spinbutton', { name: `过载${labels[i]}目标并发`, exact: true }).fill(String(value));
    await section.getByRole('switch', { name: '启用降智长效过载并发调整', exact: true }).uncheck();
    await section.getByRole('switch', { name: '启用不降智轮转过载并发调整', exact: true }).uncheck();
    check(await section.getByRole('spinbutton', { name: '过载降智长效目标并发', exact: true }).isDisabled(), 'disabled group cap is editable');
    check(await section.getByRole('spinbutton', { name: '过载不降智长效目标并发', exact: true }).isEnabled(), 'switch affected another group');
    await section.screenshot({ path: evidence + '/group-switches-desktop.png' }); await save(dialog);
    const state = (await api()).overloadAutoCooldown;
    check(keys.map(k => state.stateConcurrencies[k]).join() === '1,6,2,8', 'independent caps lost');
    check(keys.map(k => state.stateEnabled[k]).join() === 'false,true,true,false', 'independent switch values lost');
  });
  await test('reopen-and-concurrent-group-edits-preserve-other-values', async () => {
    const dialog = await open(), section = dialog.locator('.task-overload-settings');
    check(!await section.getByRole('switch', { name: '启用降智长效过载并发调整', exact: true }).isChecked(), 'reopen lost off state');
    await api({ overloadAutoCooldown: { stateEnabled: { mismatchedRotation: false } } });
    await section.getByRole('spinbutton', { name: '过载不降智长效目标并发', exact: true }).fill('7');
    await save(dialog); const state = (await api()).overloadAutoCooldown;
    check(state.stateEnabled.mismatchedRotation === false && state.stateEnabled.mismatchedLongTerm === false, 'concurrent off states overwritten');
    check(state.stateConcurrencies.matchedLongTerm === 7 && state.stateConcurrencies.matchedRotation === 8, 'other caps overwritten');
  });
  await test('failed-save-retains-switch-and-retry', async () => {
    const dialog = await open(), section = dialog.locator('.task-overload-settings');
    const toggle = section.getByRole('switch', { name: '启用不降智长效过载并发调整', exact: true }); await toggle.uncheck();
    fail = true; await dialog.getByRole('button', { name: '保存设置', exact: true }).click(); await dialog.getByText('fixture-group-save-failed', { exact: true }).waitFor();
    check(!await toggle.isChecked(), 'failed save reset switch'); fail = false; await save(dialog);
    check((await api()).overloadAutoCooldown.stateEnabled.matchedLongTerm === false, 'retry lost off state');
  });
  await test('mobile-containment-reenable-validation-and-page-health', async () => {
    await page.setViewportSize({ width: 375, height: 812 }); const dialog = await open(), section = dialog.locator('.task-overload-settings');
    const toggle = section.getByRole('switch', { name: '启用降智长效过载并发调整', exact: true }); await toggle.check();
    const input = section.getByRole('spinbutton', { name: '过载降智长效目标并发', exact: true }); check(await input.isEnabled(), 'reenable did not unlock cap');
    await section.scrollIntoViewIfNeeded(); check(await section.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth), 'mobile group controls overflow');
    await section.screenshot({ path: evidence + '/group-switches-mobile.png' });
    const count = writes.length; await input.fill('0'); await dialog.getByRole('button', { name: '保存设置', exact: true }).click(); check(writes.length === count, 'invalid enabled cap was submitted');
    await input.fill('1'); await save(dialog); check((await api()).overloadAutoCooldown.stateEnabled.mismatchedLongTerm, 'reenable not saved');
    check(new URL(page.url()).hostname === '127.0.0.1' && Boolean(await page.title()) && Boolean(await page.locator('tr.job-row').first().innerText()), 'page identity/content');
    check(await page.locator('vite-error-overlay').count() === 0 && errors.length === 0, errors.join(';'));
  });
  await page.unrouteAll({ behavior: 'wait' }); return { passed: results.filter(r => r.passed).length, total: results.length, results };
}

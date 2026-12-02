async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [], requests = [];
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const test = async (name, run) => { try { await run(); results.push({ name, passed: true }); } catch (error) { results.push({ name, passed: false, error: error.message }); } };
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/\/(relogin|session-reset|authorize|web-login)(?:\?|$)/.test(r.url())) requests.push(r.url()); });
  const joinedAt = '2026-11-01T00:00:00Z';
  const timeline = [
    { at: '2026-11-01T01:00:00Z', status: 'match', previousStatus: null },
    { at: '2026-11-01T07:00:00Z', status: 'mismatch', previousStatus: 'match' },
    { at: '2026-11-01T09:30:00Z', status: 'match', previousStatus: 'mismatch' },
  ];
  const records = Array.from({ length: 6 }, (_, i) => ({ id: `recent-${i}`, checkedAt: new Date(Date.parse('2026-11-01T10:00:00Z') - i * 60000).toISOString(),
    status: 'match', method: 'candy', models: [], source: 'scheduled' }));
  let quality = { timeline, joinedAt, currentStatus: 'match', lastCheckedAt: records[0].checkedAt, kind: 'recovered' };
  await page.route(/\/api\/jobs(?:\?|$)/, async route => {
    const response = await route.fetch(), data = await response.json();
    data.jobs = data.jobs.map(j => ({ ...j, createdAt: joinedAt, modelFingerprint: { ...j.modelFingerprint, models: [{ model: 'fixture' }], recentResults: records } }));
    await route.fulfill({ json: data });
  });
  await page.route(/\/model-fingerprint\/history(?:\?|$)/, route => route.fulfill({ json: { models: [{ model: 'fixture' }], records, phase: 'idle', quality, joinedAt } }));
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
  await page.locator('tr.job-row').first().locator('.fingerprint-round').first().click();
  const dialog = page.getByRole('dialog'), periods = dialog.getByRole('list', { name: '完整降智状态时段' });
  await test('account-history-transition-time-duration-and-six-details', async () => {
    await periods.waitFor();
    check(await periods.locator('.quality-period').count() === 4, 'periods incomplete');
    await periods.getByText('不降智 6 小时', { exact: true }).waitFor();
    await periods.getByText('降智 2 小时 30 分钟', { exact: true }).waitFor();
    check((await periods.innerText()).includes('2026/11/01 15:00:00 后发生降智'), 'degradation boundary has no timestamp');
    check((await periods.innerText()).includes('2026/11/01 17:30:00 后恢复不降智'), 'recovery boundary has no timestamp');
    check((await periods.innerText()).includes('不降智 6 小时 后发生降智') && (await periods.innerText()).includes('降智 2 小时 30 分钟 后恢复'), 'elapsed transition labels missing');
    check(await dialog.locator('.fingerprint-timeline-node').count() === 6, 'recent six detailed records changed');
    await page.screenshot({ path: evidence + '/account-quality-desktop.png' });
  });
  await test('mobile-card-layout-and-current-duration', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await periods.locator('.quality-period').last().scrollIntoViewIfNeeded();
    check(await periods.getByText('持续中', { exact: true }).count() === 1, 'current interval not labelled');
    check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'dialog horizontal overflow');
    check(await periods.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'timeline horizontal overflow');
    await page.screenshot({ path: evidence + '/account-quality-mobile.png' });
  });
  await test('refresh-new-state-updates-completed-duration', async () => {
    quality = { ...quality, timeline: [...timeline, { at: '2026-11-01T12:00:00Z', status: 'mismatch', previousStatus: 'match' }] };
    await dialog.getByRole('button', { name: '刷新记录', exact: true }).click();
    await periods.locator('.quality-period').nth(4).waitFor();
    await periods.getByText('不降智 2 小时 30 分钟', { exact: true }).waitFor();
    check((await periods.innerText()).includes('2026/11/01 20:00:00 后发生降智'), 'refresh retained old transition');
    check(await dialog.locator('.fingerprint-timeline-node').count() === 6, 'refresh changed recent six records');
  });
  await test('empty-state-and-page-health', async () => {
    quality = { timeline: [], joinedAt };
    await dialog.getByRole('button', { name: '刷新记录', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.quality-period-list > li').length === 1);
    check((await periods.innerText()).includes('尚未确认'), 'no history invented healthy status');
    check(page.url().startsWith('http://127.0.0.1:') && (await page.title()).includes('Helper'), 'wrong page');
    check(await page.locator('vite-error-overlay').count() === 0 && errors.length === 0, errors.join('; '));
    check(requests.length === 0, 'reading history triggered account actions');
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
  });
  return { passed: results.filter(r => r.passed).length, total: results.length, results };
}

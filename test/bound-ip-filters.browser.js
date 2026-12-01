async page => {
  const evidence = "__UI_TEST_EVIDENCE_DIR__", results = [], errors = [], seen = [];
  page.setDefaultTimeout(7000);
  page.on('pageerror', e => errors.push(e.message));
  const check = (value, message) => { if (!value) throw Error(message); };
  const test = async (name, run) => { try { await run(); results.push({ name, passed: true }); } catch (e) { results.push({ name, passed: false, error: e.message }); } };
  const snapshot = await page.evaluate(async () => {
    const { token } = await fetch('/api/bootstrap').then(r => r.json());
    return fetch('/api/jobs', { headers: { 'x-console-token': token } }).then(r => r.json());
  });
  const template = snapshot.jobs.find(j => j.email === 'review-1@example.test');
  const all = Array.from({ length: 45 }, (_, i) => ({ ...template, id: `bound-${i}`, email: `bound-${i}@example.test`,
    ip: i < 30 ? '198.51.100.1' : '198.51.100.2', ipStatus: i < 15 ? 'normal' : i < 30 ? 'expired' : 'exhausted' }));
  let empty = false;
  await page.route(/\/api\/jobs(?:\?|$|\/query$)/, async route => {
    const req = route.request(), params = req.method() === 'POST' ? req.postDataJSON() : Object.fromEntries(new URL(req.url()).searchParams);
    seen.push(params);
    const matches = empty ? [] : all.filter(j => (!params.boundIp || j.ip === params.boundIp) && (!params.boundIpStatus || j.ipStatus === params.boundIpStatus)
      && (!params.search || j.email.includes(params.search)));
    const totalPages = Math.max(1, Math.ceil(matches.length / 20)), page = Math.min(Number(params.page) || 1, totalPages);
    await route.fulfill({ json: { ...snapshot, jobs: matches.slice((page - 1) * 20, page * 20).map(j => ({ ...j, boundIps: [j.ip], boundProxies: [{ id: 1, ipAddress: j.ip, name: j.ip }] })),
      selection: matches, pagination: { page, pageSize: 20, total: matches.length, totalPages, totalAll: all.length },
      filterOptions: { ...snapshot.filterOptions, boundIps: empty ? [] : ['198.51.100.1', '198.51.100.2'] } } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
  const ipButton = () => page.getByRole('button', { name: /^筛选绑定 IP，/ });
  const statusButton = () => page.getByRole('button', { name: /^筛选IP 状态，/ });
  const count = page.locator('.selection-count strong');
  await test('search-specific-IP-and-cross-page-selection', async () => {
    await ipButton().click(); const menu = page.getByRole('menu', { name: '筛选绑定 IP', exact: true });
    await menu.getByRole('searchbox', { name: '查找绑定 IP', exact: true }).fill('100.1');
    check(await menu.getByRole('menuitemradio', { name: '198.51.100.2', exact: true }).count() === 0, 'IP menu search ignored');
    await menu.getByRole('menuitemradio', { name: '198.51.100.1', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.pagination')?.textContent.includes('/ 2'));
    await page.getByRole('button', { name: '全选', exact: true }).click();
    check(await count.textContent() === '20', 'current-page selection count incorrect');
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('tr.job-row').length === 10);
    check(seen.some(p => p.boundIp === '198.51.100.1' && String(p.page) === '2'), 'IP not carried to next page');
    check(await count.textContent() === '20', 'page change lost selection');
    await page.getByRole('button', { name: '全选', exact: true }).click();
    check(await count.textContent() === '30', 'selection did not accumulate across filtered pages');
  });
  await test('status-composes-with-IP-and-clears-old-selection', async () => {
    await statusButton().click(); await page.getByRole('menuitemradio', { name: '已过期', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('tr.job-row').length === 15);
    check(await count.textContent() === '0', 'selection survived filter change');
    check(seen.some(p => p.boundIp === '198.51.100.1' && p.boundIpStatus === 'expired' && String(p.page) === '1'), 'status failed to compose/reset page');
    await page.getByRole('button', { name: '全选', exact: true }).click(); check(await count.textContent() === '15', 'status selection count incorrect');
    await statusButton().click(); await page.getByRole('menuitemradio', { name: '用量耗尽', exact: true }).click();
    await page.getByRole('heading', { name: '没有匹配账号', exact: true }).waitFor();
    await ipButton().click(); await page.getByRole('menu', { name: '筛选绑定 IP', exact: true }).getByRole('menuitemradio', { name: '全部', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('tr.job-row').length === 15);
    await page.screenshot({ path: evidence + '/bound-ip-exhausted.png' });
  });
  await test('normal-filter-popup-is-visible-for-single-account', async () => {
    await statusButton().click(); await page.getByRole('menuitemradio', { name: '正常', exact: true }).click();
    await page.getByRole('textbox', { name: '搜索账号', exact: true }).fill('bound-0@');
    await page.waitForFunction(() => document.querySelectorAll('tr.job-row').length === 1);
    await statusButton().click(); const menu = page.getByRole('menu', { name: '筛选IP 状态', exact: true });
    check(await menu.isVisible(), 'single-account filter clipped');
    const box = await menu.boundingBox(); check(box && box.y >= 0 && box.y + box.height <= 1000, 'popup outside viewport');
    await page.screenshot({ path: evidence + '/bound-ip-single-account.png' }); await page.keyboard.press('Escape');
    check(!await menu.isVisible(), 'Escape failed');
  });
  await test('mobile-IP-search-and-disappearing-binding-retain-filter', async () => {
    await page.getByRole('textbox', { name: '搜索账号', exact: true }).fill('');
    await page.setViewportSize({ width: 375, height: 812 });
    await ipButton().scrollIntoViewIfNeeded(); await ipButton().click();
    const menu = page.getByRole('menu', { name: '筛选绑定 IP', exact: true });
    await menu.getByRole('menuitemradio', { name: '198.51.100.1', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('tr.job-row').length === 15);
    empty = true;
    await page.getByRole('heading', { name: '没有匹配账号', exact: true }).waitFor();
    check((await ipButton().getAttribute('aria-label')).includes('198.51.100.1'), 'missing option silently broadened filter');
    await ipButton().click(); const box = await menu.boundingBox();
    check(box && box.x >= 0 && box.x + box.width <= 375 && box.y >= 0 && box.y + box.height <= 812, 'mobile popup overflow');
    await page.screenshot({ path: evidence + '/bound-ip-mobile.png' });
    check(errors.length === 0, errors.join('; '));
  });
  return { passed: results.filter(r => r.passed).length, total: results.length, results };
}

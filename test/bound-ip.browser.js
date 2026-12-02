async page => {
  const results = [], errors = [], submissions = [], modes = [], forces = [];
  const evidence = "__UI_TEST_EVIDENCE_DIR__";
  const check = (value, message) => { if (!value) throw new Error(message); };
  const test = async (name, run) => {
    try { await run(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.message }); }
  };
  const email = "review-1@example.test";
  const nodes = [
    { id: 1, name: "Current node", protocol: "http", ipAddress: "203.0.113.7", accountCount: 3 },
    { id: 2, name: "Sibling node", protocol: "socks5", ipAddress: "203.0.113.7", accountCount: 3 },
    { id: 3, name: "Target node", protocol: "https", ipAddress: "203.0.113.8", accountCount: 1 },
  ].map(node => ({ ...node, status: 'active', availableForBinding: true,
    ipAddedAt: '2026-01-02T03:04:05Z', historicalAccountCount: node.id === 3 ? 0 : 6,
    expiresAt: '2030-01-02T03:04:05Z',
    iproyal: { status: 'matched', gb_balance: 125.5, stale: false } }));
  let bound = 1, rejected = false, failList = false, failHistory = false, emptyHistory = false;
  let hasSession = true, restricted = false, failDetails = false, releaseBinding = null, holdBinding = false;
  const history = [
    { ipAddress: "203.0.113.7", lastRequestAt: "2026-11-26T08:00:00.000Z", nodes: [{ id: 1, name: 'Seattle old node', protocol: 'http', host: 'old.example.test', port: 8080 }],
      quality: { status: 'ok', stable: true, checkedAt: '2026-11-26T07:00:00Z', exits: [{ city: 'Seattle', country: 'United States', riskScore: 5 }] } },
    { ipAddress: "203.0.113.4", lastRequestAt: "2026-11-25T08:00:00.000Z",
      historicalAccountCount: 2, ipAddedAt: '2025-12-01T00:00:00Z' },
    { ipAddress: "2001:db8:1234:5678:abcd:ef01:2345:6789", lastRequestAt: null },
  ];
  const decorate = job => ({
    ...job, assignedProxyId: bound || null, canLogoutAllSessions: hasSession, canForceRelogin: true, sub2apiRateLimited: restricted,
    boundProxyStatus: bound ? "bound" : "direct", boundProxies: nodes.filter(node => node.id === bound),
  });
  let activeJob;
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && !/^Failed to load resource: the server responded with a status of (409|502)\b/.test(message.text())) errors.push(message.text());
  });
  page.setDefaultTimeout(7000);
  await page.route(/\/api\/sub2api\/(?:settings|monitor)$/, route => route.fulfill({ json: {
    configured: true, enabled: false, hasAdminApiKey: true, config: { baseUrl: "https://pool.example.test" },
    profiles: [{ id: "default", name: "Default" }], activeProfileId: "default",
  } }));
  await page.route("**/api/account-proxy-settings", route => route.fulfill({ json: { settings: { mode: "sub2api", proxyUrl: "" } } }));
  await page.route("**/api/sub2api/options", route => failList
    ? route.fulfill({ status: 502, json: { error: "代理列表暂时不可用" } })
    : route.fulfill({ json: { proxies: nodes.filter(node => route.request().postDataJSON().includeInactiveProxies || node.status === 'active'), groups: [], directAccountCount: 2 } }));
  await page.route(/\/api\/jobs\/[^/]+\/proxy-history(?:\?|$)/, route => {
    check(Boolean(route.request().headers()["x-console-token"]), "history missing authentication");
    check(route.request().url().includes(activeJob.id), "history requested the wrong account");
    const ip = new URL(route.request().url()).searchParams.get('ip');
    if (ip) {
      if (failDetails) return route.fulfill({ status: 502, json: { error: 'IP 详情暂时不可用' } });
      const item = history.find(item => item.ipAddress === ip);
      check(item, 'wrong historical IP selected');
      return route.fulfill({ json: {
        ipAddress: ip, proxy: { ...item.nodes?.at(-1), ...item },
        recordedSince: '2026-11-01T00:00:00Z', observedThrough: '2026-11-29T00:00:00Z',
        totalAccounts: 1, nextOffset: null, accounts: [{ key: 'fixture', email, current: false, lastRequestAt: item.lastRequestAt }],
        periods: [{ email, status: 'match', from: '2026-11-26T00:00:00Z', to: '2026-11-27T00:00:00Z' }],
      } });
    }
    return failHistory ? route.fulfill({ status: 502, json: { error: "历史记录暂时不可用" } })
      : route.fulfill({ json: { history: emptyHistory ? [] : history } });
  });
  await page.route(/\/api\/jobs(?:\?.*)?$/, async route => {
    const response = await route.fetch();
    const data = await response.json();
    if (data.jobs) data.jobs = data.jobs.map(job => {
      if (job.email !== email) return job;
      activeJob = decorate(job);
      return activeJob;
    });
    await route.fulfill({ response, json: data });
  });
  await page.route("**/api/jobs/*/proxy-binding", async route => {
    const request = route.request();
    check(Boolean(request.headers()["x-console-token"]), "missing authentication");
    check(request.url().includes(activeJob.id), "wrong account");
    const { proxyId, relogin, force } = request.postDataJSON();
    submissions.push(proxyId);
    modes.push(relogin);
    forces.push(force);
    if (holdBinding) await new Promise(resolve => { releaseBinding = resolve; });
    if (rejected) return route.fulfill({ status: 409, json: { error: "所选代理已不可用，请重新选择" } });
    bound = proxyId;
    const ip = nodes.find(node => node.id === bound)?.ipAddress;
    if (ip && !history.some(item => item.ipAddress === ip)) history.push({ ipAddress: ip, lastRequestAt: null });
    return route.fulfill({ status: 202, json: { job: decorate(activeJob) } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  const entry = page.getByRole("button", { name: `切换 ${email} 的绑定 IP`, exact: true });
  const dialog = page.getByRole("dialog", { name: "切换绑定 IP", exact: true });
  const historySection = dialog.getByRole("region", { name: "历史使用的 IP" });
  await test('history-and-options-show-metadata-and-all-allocation-states', async () => {
    const originals = structuredClone(nodes);
    const extra = [
      { id: 10, name: 'Exhausted', iproyal: { status: 'matched', gb_balance: 0, balanceAllocationPaused: true, autoAllocationPaused: true, stale: true } },
      { id: 11, name: 'Expired', status: 'expired' },
      { id: 12, name: 'Reuse cooldown', reuseCooldown: { paused: true } },
      { id: 13, name: 'Usage cooldown', iproyal: { usageCooldownPaused: true, autoAllocationPaused: true } },
      { id: 14, name: 'Manual pause', allocationPaused: true },
      { id: 15, name: 'Disabled', status: 'inactive' },
      { id: 16, name: 'Unknown metadata', status: 'unknown', ipAddedAt: null, historicalAccountCount: null, iproyal: null },
      { id: 17, name: 'Supplier expired', iproyal: { status: 'matched', expiresAt: '2020-01-01T00:00:00Z' } },
    ];
    try {
      nodes.push(...extra.map(patch => ({ ...originals[0], ipAddress: `192.0.2.${patch.id}`, availableForBinding: false, ...patch })));
      await entry.click();
      const current = historySection.getByRole('button', { name: '查看历史 IP 203.0.113.7 的详情', exact: true });
      const fact = (card, label) => card.locator('.bound-ip-facts > span').filter({ has: page.getByText(label, { exact: true }) }).locator('strong');
      await current.getByText('可分配', { exact: true }).waitFor();
      check(await fact(current, '添加时间').innerText() === '2026/01/02 11:04:05', 'history addition time');
      check(await fact(current, '剩余流量').innerText() === '125.50 GB（订单共享）', 'shared order balance missing');
      check(await fact(current, '历史绑定账号').innerText() === '6 个', 'global history count missing');
      const options = dialog.locator('.bound-ip-options');
      const targetCard = options.locator('.bound-ip-node').filter({ has: page.getByRole('radio', { name: /Target node/ }) });
      check(await fact(targetCard, '历史绑定账号').innerText() === '0 个', 'known zero count hidden');
      check(await fact(targetCard, '剩余流量').innerText() === '125.50 GB（订单共享）', 'option balance missing');
      for (const [name, state] of [['Exhausted','用量耗尽'],['Expired','已过期'],['Reuse cooldown','分配冷却中'],['Usage cooldown','分配冷却中'],['Manual pause','手动暂停分配'],['Disabled','已停用'],['Unknown metadata','状态待确认'],['Supplier expired','已过期']]) {
        const card = options.locator('.bound-ip-node').filter({ has: page.getByRole('radio', { name: new RegExp(name) }) });
        check(await card.getByText(state, { exact: true }).count() === 1, 'missing state: ' + name);
        check(await card.getByRole('radio').isDisabled(), 'blocked proxy selectable: ' + name);
      }
      const exhausted = options.locator('.bound-ip-node').filter({ hasText: 'Exhausted' });
      check(await fact(exhausted, '剩余流量').innerText() === '0.00 GB（订单共享） · 待刷新', 'zero/stale balance');
      const deleted = historySection.getByRole('button', { name: '查看历史 IP 203.0.113.4 的详情', exact: true });
      check(await deleted.getByText('已不在代理列表', { exact: true }).count() === 1, 'deleted state');
      check(await fact(deleted, '添加时间').innerText() === '2025/12/01 08:00:00', 'saved date lost');
      check(await fact(deleted, '历史绑定账号').innerText() === '2 个', 'saved count lost');
      const search = dialog.getByRole('searchbox', { name: '搜索可绑定代理' });
      const filters = dialog.getByRole('group', { name: '可绑定代理状态筛选', exact: true });
      for (const [label, count] of [['可分配', 3], ['用量耗尽', 1], ['已过期', 2], ['分配冷却中', 2]]) {
        await filters.getByRole('button', { name: label, exact: true }).click();
        check(await options.locator('.bound-ip-node').count() === count, 'incorrect filter: ' + label);
      }
      await search.fill('Usage');
      check(await options.locator('.bound-ip-node').count() === 1, 'search did not combine with allocation filter');
      await filters.getByRole('button', { name: '可分配', exact: true }).click();
      await dialog.getByText('没有匹配的代理', { exact: true }).waitFor();
      check(await options.locator('.bound-ip-node').count() === 0, 'empty result leaked nodes');
      await filters.getByRole('button', { name: '全部', exact: true }).click();
      await search.fill('Exhausted');
      check(await options.locator('.bound-ip-node').count() === 1, 'option search broken');
      await current.scrollIntoViewIfNeeded();
      await page.screenshot({ path: evidence + '/metadata-desktop.png' });
      await page.setViewportSize({ width: 375, height: 812 });
      await exhausted.scrollIntoViewIfNeeded();
      check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'metadata horizontal overflow');
      check(await exhausted.locator('.bound-ip-facts strong').evaluateAll(els => els.every(el => el.scrollWidth <= el.clientWidth + 1)), 'metadata value clipped');
      await page.screenshot({ path: evidence + '/metadata-mobile.png' });
      check(submissions.length === 0, 'metadata sent binding request');
    } finally {
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: '取消', exact: true }).click();
      nodes.splice(0, nodes.length, ...originals);
      await page.setViewportSize({ width: 1440, height: 1000 });
    }
  });
  await test("shows-aggregated-counts-and-cancels-without-changing-binding", async () => {
    await entry.click();
    await dialog.getByText("已绑定 3 个账号").waitFor();
    await historySection.getByText("共 3 个").waitFor();
    check(await historySection.getByText("203.0.113.4", { exact: true }).isVisible(), "deleted exit missing from history");
    check(await historySection.getByRole("listitem").filter({ hasText: "203.0.113.7" }).getByText("当前绑定").isVisible(), "current exit marker missing");
    check(await historySection.getByText("上次使用：2026/11/26 16:00:00", { exact: true }).isVisible(), "request time did not follow display timezone");
    check(await historySection.getByText("暂无请求时间记录", { exact: true }).count() === 1, "unknown timestamp invented a request");
    check(await dialog.getByText("已绑定 3 个账号").count() === 1, "shared IP count was duplicated");
    check(await dialog.getByText("已绑定 1 个账号").isVisible(), "second IP count missing");
    check(await dialog.getByRole("radio", { name: /Current node/ }).isDisabled(), "current node should be unavailable");
    await page.screenshot({ path: evidence + "/bound-ip-desktop.png" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    check(await entry.evaluate(el => document.activeElement === el), "focus not restored");
    check(submissions.length === 0, "cancel sent a write");
  });
  await test("switches-exact-node-and-keeps-selection-after-failure", async () => {
    await entry.click();
    const radio = dialog.getByRole("radio", { name: /Target node/ });
    await radio.check();
    rejected = true;
    await dialog.getByRole("button", { name: "切换并重新登录", exact: true }).click();
    await dialog.getByRole("alert").getByText("所选代理已不可用，请重新选择").waitFor();
    check(await radio.isChecked(), "failed write erased selection");
    rejected = false;
    await dialog.getByRole("button", { name: "切换并重新登录", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await entry.getByText("203.0.113.8").waitFor();
    check(submissions.length === 2 && submissions.every(id => id === 3), "wrong node submitted");
    check(modes.every(mode => mode === true), 'relogin control did not request relogin explicitly');
  });
  await test("unbinds-and-starts-relogin-from-mobile-dialog", async () => {
    const toast = page.getByRole("button", { name: "关闭操作通知", exact: true });
    if (await toast.count()) { await toast.click(); await toast.waitFor({ state: "hidden" }); }
    await entry.click();
    await dialog.getByText("直连", { exact: true }).waitFor();
    await page.setViewportSize({ width: 375, height: 812 });
    const box = await dialog.boundingBox();
    check(box && box.x >= 0 && box.x + box.width <= 375, "dialog exceeds viewport");
    await historySection.getByText("共 4 个").waitFor();
    check(await historySection.getByRole("listitem").filter({ hasText: "203.0.113.8" }).getByText("当前绑定").count() === 1, "history current binding did not update");
    check(await historySection.getByRole("listitem").filter({ hasText: "203.0.113.7" }).getByText("当前绑定").count() === 0, "old exit still marked current");
    check(await historySection.evaluate(el => el.scrollWidth <= el.clientWidth), "IPv6 overflows history on mobile");
    await dialog.getByRole("radio", { name: "解除 IP 绑定并改为直连" }).check();
    await page.screenshot({ path: evidence + "/bound-ip-mobile.png" });
    await dialog.getByRole("button", { name: "解除绑定并重新登录", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await entry.getByText("直连", { exact: true }).waitFor();
    check(submissions.at(-1) === 0, "unbind did not request direct mode");
    check(errors.length === 0 && (await page.title()).includes("Helper") && page.url().startsWith("http://127.0.0.1:"), errors.join("; ") || "page identity failed");
    check(await page.locator("vite-error-overlay").count() === 0, "framework overlay visible");
  });
  await test('binding-only-works-without-session-and-locks-duplicate-submissions', async () => {
    hasSession = false;
    await page.reload();
    await entry.click();
    await dialog.getByRole('radio', { name: /Target node/ }).check();
    check(await dialog.getByRole('button', { name: '切换并重新登录', exact: true }).isDisabled(), 'relogin should still require session');
    const before = submissions.length;
    holdBinding = true;
    try {
      await dialog.getByRole('button', { name: '仅切换绑定 IP', exact: true }).click();
      await dialog.getByRole('button', { name: '正在同步绑定…', exact: true }).waitFor();
      check(await dialog.getByRole('button', { name: '正在同步绑定…', exact: true }).isDisabled(), 'duplicate submit enabled');
      check(await dialog.getByRole('button', { name: '取消', exact: true }).isDisabled(), 'pending write can dismiss');
      await page.keyboard.press('Escape');
      check(await dialog.isVisible(), 'Escape dismissed a pending binding');
      check(submissions.length === before + 1, 'multiple binding requests');
      check(modes.at(-1) === false, 'binding-only requested relogin');
    } finally { holdBinding = false; releaseBinding?.(); }
    await dialog.waitFor({ state: 'hidden' });
    await entry.getByText('203.0.113.8').waitFor();
    await page.getByText('绑定 IP 已同步，现有登录和授权保持不变', { exact: true }).waitFor();
    await entry.click();
    await dialog.getByRole('radio', { name: '解除 IP 绑定并改为直连' }).check();
    await dialog.getByRole('button', { name: '仅切换绑定 IP', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    check(submissions.at(-1) === 0 && modes.at(-1) === false, 'direct change must preserve session too');
    hasSession = true;
  });
  await test('binding-only-retains-selection-on-failure-and-respects-restrictions', async () => {
    await entry.click();
    const radio = dialog.getByRole('radio', { name: /Target node/ });
    await radio.check();
    rejected = true;
    await dialog.getByRole('button', { name: '仅切换绑定 IP', exact: true }).click();
    await dialog.getByRole('alert').getByText('所选代理已不可用，请重新选择').waitFor();
    check(await radio.isChecked(), 'binding failure cleared target');
    rejected = false;
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    restricted = true;
    await page.reload();
    await entry.click();
    await dialog.getByRole('radio', { name: /Target node/ }).waitFor();
    check(await dialog.getByRole('button', { name: '仅切换绑定 IP', exact: true }).isDisabled(), 'restricted account can mutate binding');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    restricted = false;
    await page.reload();
  });
  await test('historical-card-opens-details-and-restores-selection-and-focus', async () => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await entry.click();
    const radio = dialog.getByRole('radio', { name: /Target node/ });
    await radio.check();
    const card = historySection.getByRole('button', { name: '查看历史 IP 203.0.113.7 的详情', exact: true });
    const before = submissions.length;
    await card.focus();
    await page.keyboard.press('Enter');
    const details = page.getByRole('dialog', { name: 'IP 详情', exact: true });
    await details.getByText('old.example.test:8080', { exact: true }).waitFor();
    await details.getByText('不降智', { exact: true }).waitFor();
    check(await details.getByText('United States · Seattle', { exact: true }).isVisible(), 'saved city missing');
    await page.screenshot({ path: evidence + '/historical-details-desktop.png' });
    await details.getByRole('tab', { name: /绑定过的账号/ }).click();
    await details.getByRole('tabpanel').getByText(email, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await details.waitFor({ state: 'hidden' });
    check(await dialog.isVisible() && await radio.isChecked(), 'detail close reset parent selection');
    check(await card.evaluate(el => document.activeElement === el), 'focus did not return to history card');
    check(submissions.length === before, 'detail click submitted a proxy change');
    await page.setViewportSize({ width: 375, height: 812 });
    for (const button of await dialog.locator('.bound-ip-actions button').all()) {
      const rect = await button.boundingBox();
      check(rect && rect.y >= 0 && rect.y + rect.height <= 812 && rect.height >= 44, 'mobile action is clipped or too small');
    }
    await page.screenshot({ path: evidence + '/binding-only-mobile.png' });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
  });
  await test('deleted-historical-IP-details-retry-offline-and-mobile', async () => {
    failList = true; failDetails = true;
    await entry.click();
    await historySection.getByRole('button', { name: '查看历史 IP 203.0.113.4 的详情', exact: true }).click();
    const details = page.getByRole('dialog', { name: 'IP 详情', exact: true });
    await details.getByRole('alert').getByText('IP 详情暂时不可用').waitFor();
    failDetails = false;
    await details.getByRole('button', { name: '重试', exact: true }).click();
    await details.getByText('不降智', { exact: true }).waitFor();
    check(await details.getByText('原始地址未记录', { exact: true }).isVisible(), 'missing metadata invented connection');
    check(await details.evaluate(el => el.scrollWidth <= el.clientWidth), 'details horizontally overflow');
    await page.screenshot({ path: evidence + '/historical-details-mobile.png' });
    await details.getByRole('button', { name: '关闭 IP 详情', exact: true }).click();
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    failList = false;
  });
  await test('history-search-finds-saved-name-city-and-IP', async () => {
    await entry.click();
    const search = historySection.getByRole('searchbox', { name: '搜索账号代理记录' });
    await search.fill('Seattle');
    check(await historySection.getByRole('listitem').count() === 1, 'city history filter');
    await historySection.getByText('Seattle old node · #1').waitFor();
    await search.fill('203.0.113.4'); check(await historySection.getByRole('listitem').count() === 1, 'IP history filter');
    await search.fill('nonexistent'); await historySection.getByText('没有匹配的历史记录').waitFor();
    await dialog.getByRole('button', { name: '取消', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
  });
  await test("history-stays-readable-when-proxy-catalog-is-offline", async () => {
    failList = true;
    await entry.click();
    await dialog.getByRole("alert").getByText("代理列表暂时不可用").waitFor();
    await historySection.getByText("203.0.113.4", { exact: true }).waitFor();
    const saved = historySection.getByRole('button', { name: '查看历史 IP 203.0.113.4 的详情', exact: true });
    check(await saved.getByText('状态待确认', { exact: true }).count() === 1, 'offline catalog incorrectly marked proxy deleted');
    check(await saved.getByText('2025/12/01 08:00:00', { exact: true }).count() === 1, 'offline history lost saved addition date');
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    failList = false;
  });
  await test("history-retry-preserves-selected-target-and-sends-no-write", async () => {
    failHistory = true;
    await entry.click();
    await historySection.getByRole("alert").getByText("历史记录暂时不可用").waitFor();
    const radio = dialog.getByRole("radio", { name: /Target node/ });
    await radio.check();
    const before = submissions.length;
    failHistory = false;
    await historySection.getByRole("button", { name: "重试历史记录", exact: true }).click();
    await historySection.getByText("共 4 个").waitFor();
    check(await radio.isChecked(), "history retry reset target selection");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    check(submissions.length === before, "history loading or retry changed the binding");
  });
  await test("empty-history-is-explicit", async () => {
    emptyHistory = true;
    await entry.click();
    await historySection.getByText("暂无历史 IP 记录", { exact: true }).waitFor();
    check(await historySection.getByRole("listitem").count() === 0, "empty history retained another snapshot");
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    check(errors.length === 0, errors.join("; "));
  });
  await test("long-history-scrolls-without-hiding-mobile-actions", async () => {
    emptyHistory = false;
    history.push(...Array.from({ length: 25 }, (_, index) => ({ ipAddress: `192.0.2.${index + 1}`, lastRequestAt: null })));
    await page.setViewportSize({ width: 375, height: 667 });
    await entry.click();
    await historySection.getByText("共 29 个").waitFor();
    const list = historySection.getByRole("list");
    check(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.clientHeight <= 260), "long history did not get its own scroll area");
    await historySection.getByText("192.0.2.25", { exact: true }).scrollIntoViewIfNeeded();
    check(await historySection.getByText("192.0.2.25", { exact: true }).isVisible(), "oldest entry inaccessible");
    for (const button of await dialog.locator('.bound-ip-actions button').all()) {
      const rect = await button.boundingBox();
      check(rect && rect.y >= 0 && rect.y + rect.height <= 667, 'long history pushes actions off screen');
    }
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    check(errors.length === 0, errors.join("; "));
  });
  await test('force-bypasses-cap-and-both-cooldowns-but-retains-hard-gates', async () => {
    const originals = structuredClone(nodes), previousBound = bound;
    try {
      await page.setViewportSize({ width: 1440, height: 1000 });
      nodes.push(...[
        { id: 90, name: 'Full cooling', bindingLimitReached: true, reuseCooldown: { paused: true } },
        { id: 91, name: 'Usage cooling', iproyal: { gb_balance: 5, usageCooldownPaused: true, autoAllocationPaused: true, balanceAllocationPaused: false } },
        { id: 92, name: 'Force expired', expiresAt: '2020-01-01T00:00:00Z' },
        { id: 93, name: 'Force empty', iproyal: { gb_balance: 0 } },
        { id: 94, name: 'Force disabled', status: 'inactive' },
        { id: 95, name: 'Force paused', allocationPaused: true },
      ].map(patch => ({ ...originals[0], ipAddress: `192.0.2.${patch.id}`, maxAccountsPerIp: 1,
        accountCount: 2, availableForBinding: false, availableForForcedBinding: true, ...patch })));
      await entry.click();
      const force = dialog.getByRole('checkbox', { name: /强制指定 IP/ });
      const cooling = dialog.getByRole('radio', { name: /Full cooling/ });
      check(!await force.isChecked() && await cooling.isDisabled(), 'force must be explicit and initially off');
      await force.check(); check(await cooling.isEnabled(), 'force did not unlock full cooling node'); await cooling.check();
      check(await dialog.getByRole('radio', { name: /Usage cooling/ }).isEnabled(), 'usage cooldown remains blocked');
      for (const name of ['Force expired', 'Force empty', 'Force disabled', 'Force paused']) check(await dialog.getByRole('radio', { name: new RegExp(name) }).isDisabled(), 'force bypassed hard gate: ' + name);
      await force.uncheck(); check(!await cooling.isChecked() && await cooling.isDisabled(), 'turning force off kept a blocked selection');
      await force.check(); await cooling.check();
      await page.screenshot({ path: evidence + '/force-binding-desktop.png' });
      await dialog.getByRole('button', { name: '仅切换绑定 IP', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      check(submissions.at(-1) === 90 && forces.at(-1) === true && modes.at(-1) === false, 'binding-only force request mismatch');
      await entry.click(); check(!await dialog.getByRole('checkbox', { name: /强制指定 IP/ }).isChecked(), 'force persisted across dialogs');
      await dialog.getByRole('checkbox', { name: /强制指定 IP/ }).check();
      await dialog.getByRole('radio', { name: /Usage cooling/ }).check();
      await page.setViewportSize({ width: 375, height: 812 });
      check(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'force controls overflow on mobile');
      await page.screenshot({ path: evidence + '/force-binding-mobile.png' });
      await dialog.getByRole('button', { name: '切换并重新登录', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      check(submissions.at(-1) === 91 && forces.at(-1) === true && modes.at(-1) === true, 'relogin force request mismatch');
    } finally {
      if (await dialog.isVisible()) await dialog.getByRole('button', { name: '取消', exact: true }).click();
      nodes.splice(0, nodes.length, ...originals); bound = previousBound;
    }
  });
  await test('IP-binding-limit-settings-save-reopen-and-responsive-layout', async () => {
    await page.unroute('**/api/account-proxy-settings');
    let saved = { mode: 'sub2api', proxyUrl: '', allowDirectFallback: false, maxAccountsPerIp: 1 }, payload;
    await page.route('**/api/account-proxy-settings', route => {
      if (route.request().method() === 'POST') { payload = route.request().postDataJSON(); saved = { ...saved, ...payload }; }
      return route.fulfill({ json: { settings: saved } });
    });
    await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload();
    await page.locator('tbody .job-row').first().waitFor();
    check(await page.title() && new URL(page.url()).hostname === '127.0.0.1', 'wrong page identity');
    check(await page.locator('tbody .job-row').count() > 0 && await page.locator('vite-error-overlay').count() === 0, 'blank page or framework overlay');
    const open = () => page.getByRole('region', { name: '代理 IP 配置', exact: true }).getByRole('button', { name: '配置', exact: true }).click();
    const settingsDialog = page.getByRole('dialog', { name: '代理 IP 配置与检测', exact: true });
    await open(); const input = settingsDialog.getByRole('spinbutton', { name: '单个 IP 绑定账号上限', exact: true });
    check(await input.inputValue() === '1', 'default limit missing'); await input.fill('3');
    const response = page.waitForResponse(r => r.url().endsWith('/api/account-proxy-settings') && r.request().method() === 'POST');
    await settingsDialog.getByRole('button', { name: '保存代理配置', exact: true }).click(); await response;
    check(payload.maxAccountsPerIp === 3, 'limit was not sent as integer');
    await settingsDialog.getByRole('button', { name: '保存代理配置', exact: true }).waitFor({ state: 'visible' });
    await settingsDialog.getByRole('button', { name: '关闭代理 IP 配置', exact: true }).click();
    await open(); check(await input.inputValue() === '3', 'saved limit lost on reopen');
    await input.scrollIntoViewIfNeeded(); await page.screenshot({ path: evidence + '/binding-limit-desktop.png' });
    await page.setViewportSize({ width: 375, height: 812 }); await input.scrollIntoViewIfNeeded();
    check(await settingsDialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'settings overflow on mobile');
    await page.screenshot({ path: evidence + '/binding-limit-mobile.png' });
    await settingsDialog.getByRole('button', { name: '关闭代理 IP 配置', exact: true }).click();
    check(errors.length === 0, errors.join('; '));
  });
  return { passed: results.filter(result => result.passed).length, total: results.length, results };
}

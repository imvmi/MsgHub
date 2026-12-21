import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { totpCode } from '../../worker/totp';

// Distinct simulated client IPs prevent independent browser flows sharing the login rate budget.
test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ 'CF-Connecting-IP': `192.0.2.${(info.line % 250) + 1}` });
});

async function localSecret(name: string) {
  const file = await readFile('.dev.vars', 'utf8');
  const line = file.split('\n').find((l) => l.startsWith(`${name}=`));
  return JSON.parse(line!.slice(name.length + 1)) as string;
}
async function fillAdminLogin(page: Page, captureTotp = false) {
  await page.getByLabel('用户名', { exact: true }).fill('admin');
  await page.getByLabel('密码', { exact: true }).fill(await localSecret('ADMIN_PASSWORD'));
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByLabel('验证码', { exact: true })).toBeVisible();
  if (captureTotp)
    await page.screenshot({ path: 'test-results/login-totp-desktop.png', fullPage: true });
  await page
    .getByLabel('验证码', { exact: true })
    .fill(await totpCode(await localSecret('ADMIN_TOTP_SECRET')));
  await page.getByRole('button', { name: '验证并登录', exact: true }).click();
}
test('browser console: login, channel, async message, safe Markdown, shares and Webhook', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const suffix = Date.now().toString(),
    name = `手机 📱 / ?#% ${suffix}`,
    title = `浏览器验证 ${suffix}`;
  await page.goto('/');
  await expect(page.locator('link[rel=icon]')).toHaveAttribute('href', '/favicon.svg');
  const icon = await page.request.get('/favicon.svg');
  expect(icon.status()).toBe(200);
  expect(icon.headers()['content-type']).toContain('image/svg+xml');
  expect(await icon.text()).toContain('<svg');
  await expect(page.getByPlaceholder('输入用户名')).toBeVisible();
  await expect(page.getByPlaceholder('输入密码')).toBeVisible();
  await expect(page.getByRole('heading', { name: '星驿', exact: true })).toBeVisible();
  await expect(page.locator('.login-mark svg')).toBeVisible();
  await expect(page.getByText('Telegram', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/登录会话有效期/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '管理员密码登录' })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/login-desktop.png', fullPage: true });
  await fillAdminLogin(page, true);
  await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  expect((await context.cookies()).find((c) => c.name === 'mp_session')?.httpOnly).toBe(true);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '指南', exact: true }).click();
  await expect(page.getByRole('tab', { name: '指南', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('.guide-url').first()).toHaveText(
    new URL('/push/admin', page.url()).href,
  );
  await expect(page.locator('.guide-code').first()).toContainText('"channel": "none"');
  await expect(page.locator('.guide-code').first()).not.toContainText('Authorization: Bearer');
  await expect(page.locator('.guide-code').nth(1)).toContainText('curl --get');
  await expect(
    page.getByRole('heading', { name: '通过 Webhook UUID 发送 · POST / GET' }),
  ).toBeVisible();
  await expect(page.locator('.guide-hook-url')).toContainText('/webhook/');
  await expect(page.locator('.guide-hook-code')).toContainText('curl --request POST');
  await page.screenshot({ path: 'test-results/guide-desktop.png', fullPage: true });

  await page.getByRole('link', { name: '渠道', exact: true }).click();
  await page.getByRole('button', { name: '添加渠道', exact: true }).click();
  await page.getByLabel('渠道名称').fill(name);
  await page.getByLabel('渠道类型').selectOption('none');
  await page.getByRole('button', { name: '保存渠道' }).click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/channels-desktop.png', fullPage: true });
  const card = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
  await card.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('渠道名称')).toHaveValue(name);
  await page.getByRole('button', { name: '保存渠道' }).click();
  await card.getByRole('button', { name: '停用', exact: true }).click();
  await expect(card.getByText('已停用', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: '启用', exact: true }).click();
  await expect(card.getByText('已启用', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: '消息', exact: true }).click();
  await page.getByRole('button', { name: '发送消息', exact: true }).first().click();
  await page.getByRole('combobox', { name: '推送渠道', exact: true }).selectOption(name);
  await page.getByLabel('标题', { exact: true }).fill(title);
  await page.getByLabel('简短描述').fill('界面与本地消息队列联调');
  await page
    .getByLabel('消息正文')
    .fill(
      '## 测试完成\n\n**Markdown 内容**\n\n<img src="x" onerror="window.__xss=1"><script>window.__xss=1</script>',
    );
  await page.getByRole('dialog').getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.getByRole('dialog').getByText('发送成功', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator('.message-body strong')).toHaveText('Markdown 内容');
  expect(await page.locator('.message-body img').count()).toBe(0);
  expect(await page.evaluate(() => Reflect.get(window, '__xss'))).toBeUndefined();
  await page.screenshot({ path: 'test-results/message-detail.png', fullPage: true });
  await page.getByRole('button', { name: '创建 24 小时分享链接' }).click();
  const share = await page.getByLabel('持有链接的人可查看正文').inputValue();
  const publicPage = await context.newPage();
  await publicPage.goto(share);
  await expect(publicPage.getByRole('heading', { name: title })).toBeVisible();
  expect(await publicPage.locator('.markdown img').count()).toBe(0);
  expect(await publicPage.evaluate(() => Reflect.get(window, '__xss'))).toBeUndefined();
  await page.getByRole('button', { name: '撤销分享', exact: true }).click();
  await publicPage.reload();
  await expect(publicPage.getByRole('alert')).toContainText('分享不存在或已过期');
  await publicPage.close();
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('textbox', { name: '搜索消息' }).fill(title);
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.getByRole('button', { name: title, exact: true })).toHaveCount(1);
  await page.screenshot({ path: 'test-results/messages-desktop.png', fullPage: true });
  const messageRow = page.getByRole('row').filter({ hasText: title });
  await messageRow.getByRole('checkbox').check();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '批量删除 (1)', exact: true }).click();
  await expect(messageRow).toHaveCount(0);
  await expect(page.getByText('已删除 1 条消息', { exact: true })).toBeVisible();
  const batchTitles = [`批量删除 ${suffix} A`, `批量删除 ${suffix} B`];
  for (const batchTitle of batchTitles)
    await page.evaluate(async (title) => {
      await fetch('/api/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: 'none',
          title,
          description: '批量删除验证',
          content: '',
          render_mode: 'raw',
          async: false,
        }),
      });
    }, batchTitle);
  await page.getByRole('textbox', { name: '搜索消息' }).fill(`批量删除 ${suffix}`);
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  for (const batchTitle of batchTitles)
    await page.getByRole('checkbox', { name: `选择消息 ${batchTitle}` }).check();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '批量删除 (2)', exact: true }).click();
  for (const batchTitle of batchTitles)
    await expect(page.getByRole('button', { name: batchTitle, exact: true })).toHaveCount(0);
  await expect(page.getByText('已删除 2 条消息', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: '回调', exact: true }).click();
  await page.getByRole('button', { name: '创建 Webhook', exact: true }).click();
  await expect(page.getByText('左边是给取出的内容起的变量名')).toBeVisible();
  await page.getByRole('button', { name: '查看提取规则示例' }).click();
  await expect(page.getByText('假设向 Webhook 地址 POST 这段 JSON：')).toBeVisible();
  await page.getByRole('button', { name: '收起示例' }).click();
  await page.getByRole('button', { name: '查看消息构造规则示例' }).click();
  await expect(page.getByText('发送到目标渠道的消息就会是：')).toBeVisible();
  await page.getByRole('button', { name: '收起示例' }).click();
  await expect(page.getByText('尚未添加条件处理规则')).toBeVisible();
  await page.getByRole('button', { name: '添加处理规则' }).click();
  await page.getByLabel('规则 1 条件 1 字段').selectOption('event');
  await page.getByLabel('规则 1 条件 1 比较值').fill('browser-test');
  await page.getByLabel('规则 1 赋值 1 字段').selectOption('text');
  await page.getByLabel('规则 1 赋值 1 新值').fill('收到：');
  await page.getByLabel('规则 1 赋值 1 插入变量').selectOption('event');
  await expect(page.getByLabel('规则 1 赋值 1 新值')).toHaveValue('收到：{{event}}');
  await page.screenshot({ path: 'test-results/webhook-editor-help.png', fullPage: true });
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(`hook-${suffix}`);
  await page.getByRole('combobox', { name: '目标渠道', exact: true }).selectOption(name);
  await page.getByLabel('启用 Authorization 请求头鉴权').check();
  await page.getByRole('button', { name: '保存 Webhook' }).click();
  const path = await page.getByLabel('调用地址').inputValue();
  const auth = await page.getByLabel('Authorization 请求头').inputValue();
  const triggered = await page.request.post(path, {
    headers: { Authorization: auth },
    data: { event: 'browser-test', message: 'Webhook 本地验证' },
  });
  expect(triggered.status()).toBe(200);
  const triggeredResult = await triggered.json();
  const webhookMessage = await (
    await page.request.get(`/api/message/${triggeredResult.uuid}`)
  ).json();
  expect(webhookMessage.data.payload.description).toBe('收到：browser-test');
  expect((await page.request.get(path)).status()).toBe(401);
  const getTriggered = await page.request.get(path, {
    headers: { Authorization: auth },
    params: { event: 'browser-test', message: 'GET 回调验证' },
  });
  expect(getTriggered.status()).toBe(200);
  const getResult = await getTriggered.json();
  const getMessage = await (await page.request.get(`/api/message/${getResult.uuid}`)).json();
  expect(getMessage.data.payload.description).toBe('收到：browser-test');
  await page.getByRole('button', { name: '已保存，关闭' }).click();
  await expect(page.getByText(`hook-${suffix}`, { exact: true })).toBeVisible();
  const hookRow = page.getByRole('row').filter({ hasText: `hook-${suffix}` });
  await hookRow.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('规则 1 条件 1 比较值')).toHaveValue('browser-test');
  await expect(page.getByLabel('规则 1 赋值 1 新值')).toHaveValue('收到：{{event}}');
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await page.screenshot({ path: 'test-results/webhooks-desktop.png', fullPage: true });
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '指南', exact: true }).click();
  await page.getByLabel('选择 Webhook').selectOption(path.split('/').pop()!);
  await expect(page.locator('.guide-hook-url')).toHaveText(path);
  await expect(page.locator('.guide-hook-code')).toContainText(
    'Authorization: Bearer <WEBHOOK_TOKEN>',
  );
  await expect(page.locator('.guide-hook-code')).toContainText('"message": "示例text"');
  await expect(page.locator('.guide-hook-get-code')).toContainText('curl --get');
  await expect(page.locator('.guide-hook-get-code')).toContainText(
    "--data-urlencode 'message=示例text'",
  );
  await expect(page.locator('.guide-hook-get-code')).toContainText(
    'Authorization: Bearer <WEBHOOK_TOKEN>',
  );
  await page.screenshot({ path: 'test-results/guide-webhook-desktop.png', fullPage: true });
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  expect((await page.request.get('/api/channel')).status()).toBe(401);
  expect(errors).toEqual([]);
});

test('mobile navigation and layout remain usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await fillAdminLogin(page);
  await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/messages-mobile.png', fullPage: true });
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '指南', exact: true }).click();
  await expect(page.getByRole('tab', { name: '指南', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/guide-mobile.png', fullPage: true });
  await page.getByRole('link', { name: '渠道', exact: true }).click();
  await expect(page.getByRole('button', { name: '添加渠道', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/channels-mobile.png', fullPage: true });
  await page.getByRole('link', { name: '回调', exact: true }).click();
  await page.getByRole('button', { name: '创建 Webhook', exact: true }).click();
  await page.getByRole('button', { name: '查看提取规则示例' }).click();
  await expect(page.getByText('假设向 Webhook 地址 POST 这段 JSON：')).toBeVisible();
  await page.getByRole('button', { name: '添加处理规则' }).click();
  await expect(page.getByLabel('规则 1 条件 1 字段')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: 'test-results/webhook-editor-help-mobile.png', fullPage: true });
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await page.getByRole('button', { name: '退出登录' }).click();
});

// Simulate a recorded synchronous provider failure without contacting a real provider.
test('synchronous failure opens the saved message and exposes failed-only retry', async ({
  page,
}) => {
  await page.goto('/');
  await fillAdminLogin(page);
  await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
  const id = 'fixture-sync-failed';
  await page.route('**/api/send', (route) =>
    route.fulfill({
      json: { success: false, uuid: id, status: 3, message: '部分或全部渠道发送失败' },
    }),
  );
  await page.route(`**/api/message/${id}`, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          id,
          title: '同步失败',
          channel: 'corp-fixture',
          status: 3,
          async: 0,
          created_at: Math.floor(Date.now() / 1000),
          payload: { title: '同步失败', description: '通知正文', content: '', render_mode: 'raw' },
          deliveries: [
            {
              id: 'fixture-delivery',
              channel_name: 'corp-fixture',
              target: '',
              status: 'failed',
              attempts: 1,
              error: '测试：上游拒绝请求',
            },
          ],
        },
      },
    }),
  );
  await page.getByRole('button', { name: '发送消息', exact: true }).first().click();
  await page.getByLabel('简短描述').fill('通知正文');
  await page.getByLabel('异步发送，失败时自动重试').uncheck();
  await page.getByRole('dialog').getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(page.getByRole('heading', { name: '同步失败', exact: true })).toBeVisible();
  await expect(page.getByText('测试：上游拒绝请求', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '仅重发失败项' })).toBeEnabled();
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('button', { name: '退出登录' }).click();
});

test('WeChat test account configuration can be created, edited and deleted without sending', async ({
  page,
}) => {
  await page.goto('/');
  await fillAdminLogin(page);
  await page.getByRole('link', { name: '渠道', exact: true }).click();
  await page.getByRole('button', { name: '添加渠道', exact: true }).click();
  const name = `微信测试号 ${Date.now()}`;
  await page.getByLabel('渠道名称').fill(name);
  await page.getByRole('combobox', { name: '渠道类型' }).selectOption('test');
  await expect(page.getByLabel('Webhook URL', { exact: true })).toHaveCount(0);
  await page.getByLabel('AppSecret', { exact: true }).fill('fake-app-secret');
  await page.getByLabel('AppID', { exact: true }).fill('wx123');
  await page.getByLabel('模板 ID', { exact: true }).fill('template-id');
  await page.getByLabel('默认 OpenID', { exact: true }).fill('openid-example');
  await expect(page.getByRole('dialog').locator('pre')).toContainText('{{title.DATA}}');
  await page.screenshot({ path: 'test-results/wechat-test-editor.png', fullPage: true });
  await page.getByRole('button', { name: '保存渠道' }).click();
  const card = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('AppID', { exact: true })).toHaveValue('wx123');
  await expect(page.getByLabel('模板 ID', { exact: true })).toHaveValue('template-id');
  await expect(page.getByLabel('AppSecret', { exact: true })).toHaveValue('fake-app-secret');
  await page.getByLabel('默认 OpenID', { exact: true }).fill('openid-changed');
  await page.getByRole('button', { name: '保存渠道' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const response = await page.request.get(`/api/channel?name=${encodeURIComponent(name)}`);
  expect(await response.json()).toMatchObject({
    data: { has_secret: true, secret: 'fake-app-secret', config: { account_id: 'openid-changed' } },
  });
  page.once('dialog', (dialog) => dialog.accept());
  await card.getByRole('button', { name: '删除', exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: '退出登录' }).click();
});

test('administrator creates a user with a private workspace, resets password and disables access', async ({
  page,
  browser,
}) => {
  const username = `member_${Date.now()}`,
    password = 'Browser-Password-123',
    newPassword = 'Reset-Password-456';
  await page.goto('/');
  await fillAdminLogin(page);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '用户管理', exact: true }).click();
  await page.getByRole('button', { name: '创建用户', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByLabel(/^用户名/)
    .fill(username);
  await page.getByLabel('显示名称', { exact: true }).fill('浏览器新用户');
  await page.getByLabel(/^初始密码/).fill(password);
  await page.getByRole('dialog').getByRole('button', { name: '创建用户', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: username });
  await expect(row).toBeVisible();
  await page.screenshot({ path: 'test-results/users-desktop.png', fullPage: true });
  const context = await browser.newContext(),
    member = await context.newPage();
  try {
    await member.goto('http://localhost:8787');
    await member.getByLabel('用户名', { exact: true }).fill(username);
    await member.getByLabel('密码', { exact: true }).fill(password);
    await member.getByRole('button', { name: '登录', exact: true }).click();
    await expect(member.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
    await expect(member.getByRole('link', { name: '用户管理', exact: true })).toHaveCount(0);
    await expect(member.getByRole('tab', { name: '用户管理', exact: true })).toHaveCount(0);
    await expect(member.getByRole('heading', { name: '还没有消息', exact: true })).toBeVisible();
    await member.getByRole('link', { name: '设置', exact: true }).click();
    await member.getByRole('tab', { name: '指南', exact: true }).click();
    await expect(member.locator('.guide-url').first()).toHaveText(
      `http://localhost:8787/push/${username}`,
    );
    await member.getByRole('link', { name: '渠道', exact: true }).click();
    await member.getByRole('button', { name: '添加渠道', exact: true }).click();
    await member.getByLabel('渠道名称').fill('我的私人渠道');
    await member.getByRole('combobox', { name: '渠道类型' }).selectOption('none');
    await member.getByRole('button', { name: '保存渠道' }).click();
    await expect(member.getByRole('heading', { name: '我的私人渠道', exact: true })).toBeVisible();
    const ownerChannels = await (await page.request.get('/api/channel')).json();
    expect(ownerChannels.data.some((c: { name: string }) => c.name === '我的私人渠道')).toBe(false);
    await member.getByRole('link', { name: '设置', exact: true }).click();
    await member.getByLabel('启用推送 Token 鉴权').check();
    await member.getByRole('button', { name: '生成推送 Token', exact: true }).click();
    const token = await member.getByLabel(/^新推送 Token/).inputValue();
    const send = await member.request.post(`/push/${username}`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { channel: '我的私人渠道', description: '用户隔离验证' },
    });
    expect((await send.json()).status).toBe(2);
    await page
      .getByRole('row')
      .filter({ hasText: username })
      .getByRole('button', { name: '编辑 / 重置密码' })
      .click();
    await page.getByLabel('重置密码（留空不修改）').fill(newPassword);
    await page.getByRole('button', { name: '保存用户' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await member.reload();
    await expect(member.getByRole('button', { name: '登录', exact: true })).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: '禁用', exact: true }).click();
    await expect(row.getByText('已禁用', { exact: true })).toBeVisible();
    await member.getByLabel('用户名', { exact: true }).fill(username);
    await member.getByLabel('密码', { exact: true }).fill(newPassword);
    await member.getByRole('button', { name: '登录', exact: true }).click();
    await expect(member.getByRole('alert')).toContainText('账号已禁用');
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: '启用', exact: true }).click();
    await expect(row.getByText('已启用', { exact: true })).toBeVisible();
    await member.getByRole('button', { name: '登录', exact: true }).click();
    await expect(member.getByRole('heading', { name: '设置' })).toBeVisible();
    await member.getByRole('button', { name: '退出登录' }).click();
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: '禁用', exact: true }).click();
    await expect(row.getByText('已禁用', { exact: true })).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: '删除', exact: true }).click();
    await expect(row).toHaveCount(0);
  } finally {
    await context.close();
  }
  await page.getByRole('button', { name: '退出登录' }).click();
});

test('all remaining channel editors preserve credentials without sending notifications', async ({
  page,
}) => {
  await page.goto('/');
  await fillAdminLogin(page);
  await page.getByRole('link', { name: '渠道', exact: true }).click();
  const cases = [
    {
      type: 'email',
      fields: {
        'Resend API Key': 're-fake-key',
        发件邮箱: 'notify@example.com',
        默认收件邮箱: 'user@example.com',
      },
    },
    {
      type: 'lark_app',
      fields: { AppSecret: 'fake-secret', AppID: 'cli_fake', 默认飞书接收人: 'open_id:ou_fake' },
    },
    {
      type: 'corp_app',
      fields: {
        '应用 Secret': 'fake-secret',
        'CorpID | AgentID': 'wwExample|1000002',
        默认企业微信接收人: 'user1',
      },
    },
    {
      type: 'one_bot',
      fields: {
        'OneBot 服务器 URL': 'https://bot.example.com',
        'OneBot Access Token（选填）': 'fake-token',
        '默认 OneBot 接收人': 'group_123',
      },
    },
    {
      type: 'tencent_alarm',
      fields: {
        SecretKey: 'fake-secret',
        SecretId: 'AKIDexample',
        '告警策略 ID': 'policy-test',
        腾讯云地域: 'ap-guangzhou',
      },
    },
  ];
  for (const fixture of cases) {
    const name = `editor-${fixture.type}-${Date.now()}`;
    await page.getByRole('button', { name: '添加渠道', exact: true }).click();
    await page.getByLabel('渠道名称').fill(name);
    await page.getByLabel('渠道类型').selectOption(fixture.type);
    for (const [label, value] of Object.entries(fixture.fields))
      await page.getByLabel(label, { exact: true }).fill(value!);
    if (fixture.type === 'corp_app')
      await page.screenshot({ path: `test-results/editor-${fixture.type}.png`, fullPage: true });
    await page.getByRole('button', { name: '保存渠道' }).click();
    const card = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name, exact: true }) });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(page.getByRole('button', { name: '保存渠道' })).toBeEnabled();
    await page.getByRole('button', { name: '保存渠道' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    page.once('dialog', (d) => d.accept());
    await card.getByRole('button', { name: '删除', exact: true }).click();
    await expect(card).toHaveCount(0);
  }
  await page.getByRole('button', { name: '退出登录' }).click();
});

test('Webhook authorization is off by default and can be enabled or removed in the editor', async ({
  page,
}) => {
  await page.goto('/');
  await fillAdminLogin(page);
  await page.getByRole('link', { name: '回调', exact: true }).click();
  await page.getByRole('button', { name: '创建 Webhook', exact: true }).click();
  const name = `optional-auth-${Date.now()}`;
  await page.getByRole('dialog').getByLabel('名称', { exact: true }).fill(name);
  await expect(page.getByLabel('启用 Authorization 请求头鉴权')).not.toBeChecked();
  await page.getByRole('button', { name: '保存 Webhook' }).click();
  const path = await page.getByLabel('调用地址').inputValue();
  await expect(
    page.getByRole('textbox', { name: 'Authorization 请求头', exact: true }),
  ).toHaveCount(0);
  expect(
    (
      await page.request.post(path, { data: { event: 'test', message: 'no header required' } })
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: '已保存，关闭' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row.getByRole('button', { name: '重置 Token' })).toHaveCount(0);
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('启用 Authorization 请求头鉴权').check();
  await page.getByRole('button', { name: '保存 Webhook' }).click();
  const auth = await page
    .getByRole('textbox', { name: 'Authorization 请求头', exact: true })
    .inputValue();
  expect(
    (await page.request.post(path, { data: { event: 'test', message: 'blocked' } })).status(),
  ).toBe(401);
  expect(
    (
      await page.request.post(path, {
        headers: { Authorization: auth },
        data: { event: 'test', message: 'allowed' },
      })
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: '已保存，关闭' }).click();
  await row.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('启用 Authorization 请求头鉴权').uncheck();
  await page.getByRole('button', { name: '保存 Webhook' }).click();
  await expect(page.getByLabel('调用地址')).toHaveValue(path);
  await expect(
    page.getByRole('textbox', { name: 'Authorization 请求头', exact: true }),
  ).toHaveCount(0);
  await page.screenshot({ path: 'test-results/webhook-optional-auth.png', fullPage: true });
  await page.getByRole('button', { name: '已保存，关闭' }).click();
  page.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: '删除', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: '退出登录' }).click();
});

test('owner manages optional push authentication entirely in settings', async ({ page }) => {
  await page.goto('/');
  await fillAdminLogin(page);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  const checkbox = page.getByLabel('启用推送 Token 鉴权');
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await page.getByLabel('推送 Token（选填）', { exact: true }).fill('browser-configured-token');
  await page.getByRole('button', { name: '保存推送设置', exact: true }).click();
  await expect(page.getByRole('textbox', { name: /新推送 Token/ })).toHaveValue(
    'browser-configured-token',
  );
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '指南', exact: true }).click();
  await expect(page.locator('.guide-code').first()).toContainText(
    'Authorization: Bearer <PUSH_TOKEN>',
  );
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await expect(page.getByLabel('推送地址')).toHaveValue('http://localhost:8787/push/admin');
  expect(
    (
      await page.request.post('/push/admin', { data: { channel: 'none', description: 'blocked' } })
    ).status(),
  ).toBe(401);
  const response = await page.request.post('/push/admin', {
    headers: { Authorization: 'Bearer browser-configured-token' },
    data: { channel: 'none', description: 'UI token' },
  });
  expect(response.status()).toBe(200);
  const message = await response.json();
  await checkbox.uncheck();
  await page.getByRole('button', { name: '保存推送设置', exact: true }).click();
  await expect
    .poll(async () => {
      const result = await (await page.request.get('/api/user/self')).json();
      return result.data.push_auth_required;
    })
    .toBe(false);
  await expect(page.getByRole('textbox', { name: /新推送 Token/ })).toHaveCount(0);
  const open = await page.request.post('/push/admin', {
    data: { channel: 'none', description: 'no token' },
  });
  expect(open.status()).toBe(200);
  const second = await open.json();
  await page.reload();
  await expect(checkbox).not.toBeChecked();
  await page.screenshot({ path: 'test-results/push-auth-settings.png', fullPage: true });
  for (const id of [message.uuid, second.uuid])
    expect(
      (
        await page.request.delete('/api/message/' + id, {
          headers: { Origin: 'http://localhost:8787' },
        })
      ).status(),
    ).toBe(200);
  await page.getByRole('button', { name: '退出登录' }).click();
});

for (const width of [390, 1440])
  test(`Webhook list templates can be previewed, saved and reopened at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await fillAdminLogin(page);
    await page.getByRole('navigation').getByRole('link', { name: '回调', exact: true }).click();
    const before = await (await page.request.get('/api/message')).json();
    await page.getByRole('button', { name: '创建 Webhook', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '创建 Webhook' });
    const name = `list-preview-${width}-${Date.now()}`;
    await editor.getByLabel('名称', { exact: true }).fill(name);
    await editor
      .getByLabel('提取规则', { exact: true })
      .fill(JSON.stringify({ service: 'service', items: 'items' }));
    await expect(editor.getByLabel('启用列表循环模板')).not.toBeChecked();
    await editor.getByLabel('启用列表循环模板').check();
    expect(
      JSON.parse(await editor.getByLabel('消息构造规则', { exact: true }).inputValue()).$version,
    ).toBe(2);
    const construct = {
      $version: 2,
      title: '{{service}} 检查结果',
      content:
        '{{#each items}}{{@number}}. {{item.name}}：{{item.status}}\n{{else}}暂无项目{{/each}}',
    };
    await editor
      .getByLabel('消息构造规则', { exact: true })
      .fill(JSON.stringify(construct, null, 2));
    await editor.locator('summary').filter({ hasText: '预览消息' }).click();
    const input = editor.getByLabel('示例请求 JSON');
    await input.fill(
      JSON.stringify({
        service: '订单服务',
        items: [
          { name: '数据库', status: '正常' },
          { name: '缓存', status: '异常' },
        ],
      }),
    );
    await editor.getByRole('button', { name: '生成预览' }).click();
    const preview = editor.getByRole('region', { name: '消息预览' });
    await expect(preview.getByRole('listitem')).toHaveText(['数据库：正常', '缓存：异常']);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(await editor.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/webhook-list-preview-${width}.png` });
    await input.fill(JSON.stringify({ service: '订单服务', items: [] }));
    await expect(preview).toHaveCount(0);
    await editor.getByRole('button', { name: '生成预览' }).click();
    await expect(preview).toContainText('暂无项目');
    await input.fill(JSON.stringify({ service: '订单服务', items: [{ name: '缺少状态' }] }));
    await editor.getByRole('button', { name: '生成预览' }).click();
    await expect(editor.getByRole('alert')).toContainText('第 1 项缺少字段 item.status');
    const after = await (await page.request.get('/api/message')).json();
    expect(after.total).toBe(before.total);
    await editor.getByRole('button', { name: '保存 Webhook', exact: true }).click();
    const url = await page.getByLabel('调用地址').inputValue();
    await page.getByRole('button', { name: '已保存，关闭' }).click();
    await page
      .getByRole('row')
      .filter({ hasText: name })
      .getByRole('button', { name: '编辑', exact: true })
      .click();
    await expect(page.getByLabel('启用列表循环模板')).toBeChecked();
    expect(JSON.parse(await page.getByLabel('消息构造规则', { exact: true }).inputValue())).toEqual(
      construct,
    );
    await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: '指南', exact: true }).click();
    await page.getByLabel('选择 Webhook').selectOption(url.split('/').pop()!);
    await expect(page.locator('.guide-hook-code')).toContainText('"items": [');
    await expect(page.locator('.guide-hook-code')).toContainText('"status": "示例status"');
    expect(
      (
        await page.request.delete(`/api/webhook/${url.split('/').pop()}`, {
          headers: { Origin: new URL(page.url()).origin },
        })
      ).status(),
    ).toBe(200);
  });

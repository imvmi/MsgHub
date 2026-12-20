import { test, expect, type Page, type Locator } from '@playwright/test';

const longName = '移动端长名称-' + 'abcdefghij'.repeat(6);
const message = {
  id: 'mobile-message',
  title: longName,
  channel: longName,
  status: 3,
  async: 0,
  created_at: 1791800000,
};
const account = {
  id: 'owner',
  username: 'mobile_owner',
  display_name: '手机管理员',
  role: 'owner',
};
const hook = {
  id: 'mobile-webhook',
  name: longName,
  channel: longName,
  enabled: 1,
  auth_required: 1,
  extract_rule: '{"event":"event","text":"message"}',
  condition_rule: '[]',
  construct_rule: '{"description":"{{text}}"}',
};

// Deterministic long content exercises layout without sending notifications or changing data.
async function fixture(page: Page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const responses: Record<string, unknown> = {
      '/api/session': account,
      '/api/overview': { statuses: [{ status: 3, n: 61 }] },
      '/api/channel': [{ name: longName, type: 'none', enabled: true }],
      '/api/message': [
        message,
        { ...message, id: 'pending-message', title: '等待中的消息', status: 4 },
      ],
      '/api/message/mobile-message': {
        ...message,
        payload: {
          title: longName,
          description: longName,
          content: ('正文 ' + longName + '\n\n').repeat(12),
          render_mode: 'markdown',
        },
        deliveries: [
          {
            id: 'delivery',
            channel_name: longName,
            target: longName,
            status: 'failed',
            attempts: 1,
            error: longName,
          },
        ],
      },
      '/api/webhook': [hook],
      '/api/user': [
        {
          id: 'member',
          username: 'member',
          display_name: longName,
          role: 'user',
          enabled: true,
          created_at: 1791800000,
        },
      ],
      '/api/user/self': {
        ...account,
        has_password: true,
        push_path: '/push/mobile_owner',
        push_auth_required: true,
        has_push_token: true,
      },
      '/api/settings': { retention_days: 0 },
    };
    await route.fulfill({
      json: {
        success: true,
        data: responses[url.pathname],
        total: url.pathname === '/api/message' ? 61 : 1,
        ...(url.pathname === '/api/send' ? { uuid: message.id } : {}),
      },
    });
  });
}

async function fits(page: Page, container?: Locator) {
  expect(await page.evaluate(() => window.innerWidth)).toBe(page.viewportSize()!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  if (container)
    expect(
      await container.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    ).toBe(true);
}

async function tapTarget(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(box?.width).toBeGreaterThanOrEqual(44);
}

async function navigate(page: Page, name: string) {
  const link = page.getByRole('navigation').getByRole('link', { name, exact: true });
  await expect(link).toBeInViewport();
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}

test.describe('mobile workspace', () => {
  test.use({ isMobile: true, hasTouch: true });
  for (const width of [320, 390, 760, 820, 1024]) {
    test(`records and forms work without sideways scrolling at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await fixture(page);
      await page.goto('/');
      await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
      expect((await page.locator('.sidebar-header').boundingBox())!.height).toBeLessThan(90);
      const tabs = page.getByRole('navigation');
      await expect(tabs).toBeInViewport();
      const bar = (await tabs.boundingBox())!;
      // Phones dock the bar to the bottom edge; tablets float it slightly above.
      expect(bar.y + bar.height).toBeGreaterThan(820);
      expect(bar.y + bar.height).toBeLessThanOrEqual(844);
      for (const link of await tabs.getByRole('link').all()) {
        await tapTarget(link);
        expect((await link.boundingBox())!.y).toBeGreaterThanOrEqual(bar.y);
      }
      await expect(tabs.getByRole('link', { name: '消息', exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await tapTarget(page.getByRole('button', { name: '退出登录', exact: true }));
      if (width === 390) await page.screenshot({ path: 'test-results/mobile-navigation-390.png' });
      await fits(page, page.locator('.table-wrap'));
      await page.getByLabel('全选当前页可删除消息').check();
      await expect(page.getByLabel(`选择消息 ${longName}`, { exact: true })).toBeChecked();
      await expect(page.getByLabel('选择消息 等待中的消息')).toBeDisabled();
      await expect(page.getByRole('button', { name: '批量删除 (1)', exact: true })).toBeEnabled();
      const next = page.getByRole('button', { name: '下一页', exact: true });
      await tapTarget(next);
      await next.click();
      await expect(page.getByText('共 61 条记录 · 第 2 / 4 页')).toBeVisible();
      for (const button of await page.locator('.pagination-pages button').all())
        await tapTarget(button);
      await fits(page, page.locator('.pagination'));
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `test-results/mobile-records-${width}.png`, fullPage: true });

      await page.getByRole('button', { name: longName, exact: true }).click();
      const detail = page.getByRole('dialog', { name: '消息详情' });
      await expect(detail).toBeVisible();
      await fits(page, detail);
      await expect(page.locator('body')).toHaveCSS('position', 'fixed');
      await tapTarget(detail.getByRole('button', { name: '关闭', exact: true }).first());
      await detail.getByRole('button', { name: '关闭', exact: true }).last().click();
      await expect(detail).toHaveCount(0);
      await expect(page.locator('body')).not.toHaveCSS('position', 'fixed');

      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      const compose = page.getByRole('dialog', { name: '发送消息' });
      await expect(compose.getByRole('heading', { name: '发送消息', exact: true })).toBeFocused();
      await compose.getByLabel('简短描述').fill('手机发送验证');
      await fits(page, compose);
      const sent = page.waitForRequest(
        (request) => new URL(request.url()).pathname === '/api/send',
      );
      await compose.getByRole('button', { name: '发送消息', exact: true }).click();
      expect((await sent).postDataJSON()).toMatchObject({
        description: '手机发送验证',
        channel: 'none',
      });
      await expect(detail).toBeVisible();
      await detail.getByRole('button', { name: '关闭', exact: true }).first().click();

      await navigate(page, '回调');
      await expect(page.locator('.webhooks-table')).toBeVisible();
      await fits(page, page.locator('.table-wrap'));
      const row = page.getByRole('row').filter({ hasText: longName });
      for (const button of await row.getByRole('button').all()) await tapTarget(button);
      await row.getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑 Webhook' });
      const help = editor.getByRole('button', { name: '查看提取规则示例' });
      await help.tap();
      await expect(help).toHaveAttribute('aria-expanded', 'true');
      await expect(editor.getByText('假设向 Webhook 地址 POST 这段 JSON：')).toBeVisible();
      await editor.getByRole('button', { name: '收起示例' }).tap();
      await expect(help).toHaveAttribute('aria-expanded', 'false');
      await editor.getByRole('button', { name: '添加处理规则' }).click();
      await editor.getByLabel('规则 1 条件 1 比较值').fill('mobile');
      await editor.getByLabel('规则 1 赋值 1 新值').fill('手机编辑');
      await fits(page, editor);
      for (const field of await editor.locator('input:not([type=checkbox]),select,textarea').all())
        await expect(field).toHaveCSS('font-size', '16px');
      await page.screenshot({ path: `test-results/mobile-editor-${width}.png`, fullPage: true });
      await page.setViewportSize({ width, height: 360 });
      await editor
        .getByRole('button', { name: '保存 Webhook', exact: true })
        .scrollIntoViewIfNeeded();
      await expect(
        editor.getByRole('button', { name: '保存 Webhook', exact: true }),
      ).toBeInViewport();
      await fits(page, editor);
      await editor.getByRole('button', { name: '关闭', exact: true }).click();
      await page.setViewportSize({ width, height: 844 });

      await navigate(page, '设置');
      await page.getByRole('tab', { name: '用户管理', exact: true }).click();
      await expect(page.getByRole('button', { name: '编辑 / 重置密码' })).toBeVisible();
      await fits(page, page.locator('.table-wrap'));
      await page.getByRole('button', { name: '编辑 / 重置密码' }).click();
      await page.getByLabel('重置密码（留空不修改）').fill('mobile-password');
      await fits(page, page.getByRole('dialog'));
      await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();

      for (const name of ['渠道', '指南', '设置']) {
        if (name === '指南') {
          await navigate(page, '设置');
          await page.getByRole('tab', { name: '指南', exact: true }).click();
        } else await navigate(page, name);
        if (name === '渠道')
          await expect(page.getByRole('heading', { name: longName, exact: true })).toBeVisible();
        if (name === '指南')
          await expect(page.locator('.guide-hook-url')).toContainText('mobile-webhook');
        if (name === '设置')
          await expect(page.getByLabel('推送地址')).toHaveValue(
            new URL('/push/mobile_owner', page.url()).href,
          );
        await fits(page);
      }
      await expect(page.getByLabel('推送地址')).toHaveValue(
        new URL('/push/mobile_owner', page.url()).href,
      );
      await page.screenshot({ path: `test-results/mobile-settings-${width}.png`, fullPage: true });
    });
  }

  test('bottom tab bar stays reachable and follows viewport and history changes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.getByRole('navigation')).toBeInViewport();
    // The last row of content must not hide behind the tab bar.
    const bar = (await page.getByRole('navigation').boundingBox())!;
    const last = (await page.locator('.pagination').boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
    await expect(page.getByRole('navigation').getByRole('link')).toHaveText([
      '消息',
      '渠道',
      '回调',
      '设置',
    ]);
    await page.goto('/#guide');
    await expect(page).toHaveURL(/#settings\/guide$/);
    await expect(page.getByRole('tab', { name: '指南', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.goBack();
    await expect(page.getByRole('heading', { name: '消息', exact: true })).toBeVisible();
    await expect(
      page.getByRole('navigation').getByRole('link', { name: '消息', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(page.getByRole('navigation')).toBeVisible();
    expect((await page.getByRole('navigation').boundingBox())!.x).toBeLessThan(220);
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
    await expect(page.getByRole('button', { name: '退出登录' })).toHaveCount(1);
    await fits(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.getByRole('navigation')).toBeInViewport();
    await expect(page.getByRole('button', { name: '退出登录' })).toBeInViewport();
    await fits(page);
  });

  test('bottom tab bar hides while scrolling down and returns on scroll up', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await fixture(page);
    await page.goto('/#settings');
    await expect(page.getByRole('heading', { name: '设置' })).toBeVisible();
    const tabs = page.getByRole('navigation');
    expect((await page.locator('.sidebar-header').boundingBox())!.height).toBeLessThanOrEqual(56);
    await page.mouse.wheel(0, 300);
    await expect(tabs).not.toBeInViewport();
    await page.mouse.wheel(0, -100);
    await expect(tabs).toBeInViewport();
    await page.mouse.wheel(0, 200);
    await expect(tabs).not.toBeInViewport();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(tabs).toBeInViewport();
  });

  test('shared Markdown handles long titles, code and wide tables on a small phone', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route('**/api/shared/**', (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            title: longName,
            description: longName,
            content: `\`\`\`\n${longName.repeat(4)}\n\`\`\`\n\n| first | second | third |\n| --- | --- | --- |\n| ${longName} | ${longName} | ${longName} |`,
            render_mode: 'markdown',
            created_at: 1791800000,
          },
        },
      }),
    );
    await page.goto('/share/mobile');
    await expect(page.getByRole('heading', { name: longName, exact: true })).toBeVisible();
    await fits(page, page.locator('.shared-article'));
  });

  test('login fields fit a small phone without focus zoom', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route('**/api/session', (route) =>
      route.fulfill({ status: 401, json: { success: false } }),
    );
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill('mobile');
    await page.getByLabel('密码', { exact: true }).fill('mobile-password');
    await expect(page.getByLabel('密码', { exact: true })).toHaveCSS('font-size', '16px');
    await tapTarget(page.getByRole('button', { name: '登录', exact: true }));
    await fits(page);
    await page.screenshot({ path: 'test-results/mobile-login-320.png', fullPage: true });
  });
  test('theme follows the system and can be overridden in settings', async ({ page }) => {
    await fixture(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/#settings');
    const root = page.locator('html'),
      theme = page.getByRole('combobox', { name: /^主题/ });
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await expect(theme).toHaveValue('system');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(root).toHaveAttribute('data-theme', 'light');
    await theme.selectOption('dark');
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(root).toHaveAttribute('data-theme', 'dark');
    await expect(theme).toHaveValue('dark');
    await theme.selectOption('system');
    await expect(root).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => localStorage.getItem('msghub-theme'))).toBeNull();
  });
});

import type { BrowserContext, Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect, test } from '../fixtures';

async function seedWorkspace(context: BrowserContext) {
  const profile = { id: 'workspace-admin', username: 'workspace-admin', role: 10, token: 'fixture-token' };
  await context.addInitScript((user) => {
    if (!localStorage.getItem('workspace-fixture-initialized')) {
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('workspace-fixture-initialized', '1');
    }
    localStorage.setItem('i18nextLng', 'zh');
  }, profile);
  await context.route('**/api/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/v1/public/status': { system_name: 'Router', version: 'v0.0.0', quota_per_unit: 500000 },
      '/api/v1/public/user/self': profile,
      '/api/v1/public/user/onboarding/progress': {
        has_available_models: true,
        has_token: false,
        has_api_call: false,
      },
      '/api/v1/public/notice': '',
    };
    return route.fulfill({ json: { success: true, data: responses[path] ?? [] } });
  });
  return profile;
}

const workspaceSelect = (page: Page) => page.getByRole('combobox', { name: '工作区', exact: true });

test(localizedTitle('RT-UI-038 工作区偏好、双标签和后台深链', 'RT-UI-038 workspace preference, tabs and deep links'), async ({ page, context, baseURL }) => {
  test.skip(!baseURL, 'Router web URL is required');
  const profile = await seedWorkspace(context);
  const personal = await context.newPage();
  const adminReads: string[] = [];
  personal.on('request', (request) => {
    if (request.url().includes('/api/v1/admin/')) adminReads.push(request.url());
  });
  await personal.goto('/workspace/service/models?tab=health');
  await expect(personal.locator('.router-workspace-select')).toHaveText('个人工作区');
  await personal.locator('.router-header-toolbar-chip').click();
  await expect(personal.locator('.router-ui-menu-overlay:visible').getByRole('menuitem')).toHaveText([
    '开始使用', '账户', '日志', '产品简介', '使用指导', '退出',
  ]);
  await personal.keyboard.press('Escape');
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspace\/start$/);
  await page.bringToFront();
  await workspaceSelect(page).press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  await expect(page.locator('.router-workspace-select')).toHaveText('管理后台');
  await expect(personal).toHaveURL(/\/workspace\/service\/models\?tab=health$/);
  await expect(personal.locator('.router-workspace-select')).toHaveText('个人工作区');
  await page.goBack();
  await expect(page.locator('.router-workspace-select')).toHaveText('个人工作区');
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  expect(adminReads).toEqual([]);
  profile.id = 'workspace-second-admin';
  await page.evaluate((user) => localStorage.setItem('user', JSON.stringify(user)), profile);
  await page.goto('/');
  await expect(page).toHaveURL(/\/workspace\/start$/);
});

test(localizedTitle('RT-UI-039 渠道编辑中取消或确认切换', 'RT-UI-039 keep or discard a channel draft when switching'), async ({ page, context, baseURL }) => {
  test.skip(!baseURL, 'Router web URL is required');
  await seedWorkspace(context);
  await page.goto('/admin/channel/add');
  const name = page.getByRole('textbox', { name: '例如：openai-main' });
  await name.fill('draft-channel');
  await workspaceSelect(page).click();
  await page.locator('.ant-select-item-option').getByText('个人工作区', { exact: true }).click();
  await page.getByRole('button', { name: '留在此页' }).click();
  await expect(name).toHaveValue('draft-channel');
  await expect(page).toHaveURL(/\/admin\/channel\/add$/);
  await workspaceSelect(page).click();
  await page.locator('.ant-select-item-option').getByText('个人工作区', { exact: true }).click();
  await page.getByRole('button', { name: '放弃修改并切换' }).click();
  await expect(page).toHaveURL(/\/workspace\/start$/);
  await expect(page.locator('.router-workspace-select')).toHaveText('个人工作区');
});

test(localizedTitle('RT-UI-040 手机切换与后台撤权', 'RT-UI-040 mobile switch and revoked admin access'), async ({ page, context, baseURL }) => {
  test.skip(!baseURL, 'Router web URL is required');
  const profile = await seedWorkspace(context);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/workspace/token');
  const toggle = page.locator('.router-header-mobile-toggle');
  await toggle.click();
  await page.getByRole('button', { name: '切换到管理后台' }).click();
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  await expect(page.locator('.router-workspace-label')).toHaveText('管理后台');
  await page.setViewportSize({ width: 390, height: 844 });
  profile.role = 1;
  await page.evaluate(() => globalThis.dispatchEvent(new Event('online')));
  await expect(page).toHaveURL(/\/workspace\/start$/);
  await expect(page.locator('.router-workspace-label')).toHaveText('个人工作区');
  await toggle.click();
  await expect(page.getByRole('button', { name: '切换到管理后台' })).toHaveCount(0);
  await page.getByRole('button', { name: '我的调用日志' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/workspace/log');
  await page.goto('/admin/model');
  await expect(page).toHaveURL(/\/workspace\/start$/);
});

test(localizedTitle('RT-UI-041 后台权限暂时无法确认后原地重试', 'RT-UI-041 retry profile verification on an admin deep link'), async ({ page, context, baseURL }) => {
  test.skip(!baseURL, 'Router web URL is required');
  await seedWorkspace(context);
  await page.route('**/api/v1/public/user/self', (route) => route.fulfill({ json: { success: false } }));
  const path = '/admin/model?tab=ranking#current';
  await page.goto(path);
  const retry = page.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toBeVisible();
  await expect(workspaceSelect(page)).toHaveCount(0);
  await page.unroute('**/api/v1/public/user/self');
  await retry.click();
  await expect(page.locator('.router-workspace-select')).toHaveText('管理后台');
  expect(new URL(page.url()).href).toBe(new URL(path, baseURL).href);

  const restricted = '/admin/user/detail/peer-admin';
  const message = '无权获取同级或更高等级用户的信息';
  await page.route('**/api/v1/admin/user/peer-admin', (route) =>
    route.fulfill({ json: { success: false, message } }));
  await page.goto(restricted);
  await expect(page.getByText(message, { exact: true }).first()).toBeVisible();
  await expect(page.locator('.router-workspace-select')).toHaveText('管理后台');
  await expect(page).toHaveURL(new URL(restricted, baseURL).href);
});

test(localizedTitle('RT-UI-042 跨标签退出、重新登录和更换账号', 'RT-UI-042 sign out, sign back in and change account across tabs'), async ({ page, context, baseURL }) => {
  test.skip(!baseURL, 'Router web URL is required');
  const profile = await seedWorkspace(context);
  const destination = '/admin/model?tab=ranking&period=last_30_days#current';
  await page.goto(destination);
  await expect(page.locator('.router-workspace-select')).toHaveText('管理后台');

  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto('/workspace/token');
  await mobile.locator('.router-header-mobile-toggle').click();
  await mobile.getByRole('button', { name: /^退\s*出$/ }).click();
  await expect(mobile).toHaveURL(/\/login(?:\?|$)/);
  const loginPath = '/login?redirect=' + encodeURIComponent(destination);
  await expect(page).toHaveURL(new URL(loginPath, baseURL).href);
  await expect(workspaceSelect(page)).toHaveCount(0);

  const loginAPI = '**/api/v1/public/auth/identity/passkey/login/';
  await page.route(loginAPI + 'session', (route) => route.fulfill({
    json: { success: true, data: { session_id: 'workspace-login', verify_url: 'https://example.test/verify' } },
  }));
  await page.route(loginAPI + 'status*', (route) => route.fulfill({
    json: { success: true, data: { status: 'complete', user: profile } },
  }));
  await page.getByRole('button', { name: '切换通行证登录' }).click();
  await expect(page).toHaveURL(new URL(destination, baseURL).href);
  await expect(page.locator('.router-workspace-select')).toHaveText('管理后台');

  profile.id = 'workspace-personal';
  profile.username = 'workspace-personal';
  profile.role = 1;
  await mobile.evaluate((user) => localStorage.setItem('user', JSON.stringify(user)), profile);
  await expect(page).toHaveURL(/\/workspace\/start$/);
  await expect(page.locator('.router-header-toolbar-chip')).toHaveText(profile.username);
  await expect(workspaceSelect(page)).toHaveCount(0);
});

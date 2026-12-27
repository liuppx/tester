import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { applyAuth, apiContext } from '../../../shared/api';
import { expect, envFor } from '../fixtures';
import { test, confirm, nav, row, personal, createFolder, upload } from '../helpers/workspace';

// Keep credentials issued to the disposable users out of test artifacts.
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

async function passwordSession(page: Page, username: string, password: string) {
  await page.goto('/');
  const response = await page.request.post('/api/v1/public/auth/password/login', {
    data: { username, password },
  });
  expect(response.status()).toBe(200);
  const { data } = await response.json();
  await page.evaluate(
    ({ token, address }) => {
      localStorage.setItem('authToken', token);
      localStorage.setItem('currentAccount', address);
      localStorage.setItem('walletAddress', address);
    },
    { token: data.token as string, address: data.address as string },
  );
  await page.reload();
  await expect(nav(page, '我的资料')).toBeVisible();
}

test(
  localizedTitle(
    '【密钥管理 / UI】WH-UI-031 目录密钥创建、读取、撤销与删除',
    'WH-UI-031 read the bound file and verify revocation after reload',
  ),
  async ({ page, account }) => {
    const { name, api } = account;
    await createFolder(page, name);
    await row(page, name).getByText(name, { exact: true }).click();
    await expect(page.locator('.breadcrumb-link').last()).toHaveText(name);
    await upload(page, 'bound.txt');
    await expect(row(page, 'bound.txt')).toBeVisible();
    await nav(page, '密钥管理').click();
    const tab = page.getByRole('tabpanel', { name: 'WebDAV 凭证' });
    await tab.getByRole('button', { name: '新建', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '新建密钥' });
    await dialog.getByPlaceholder('例如：同步工具只读密钥').fill(name);
    await dialog.getByRole('button', { name: '创建密钥' }).click();
    const key = dialog.locator('.access-key-created-row');
    const username = await key.filter({ hasText: 'Key ID' }).locator('.mono').innerText();
    const password = await key.filter({ hasText: 'Key Secret' }).locator('.mono').innerText();
    const reader = await apiContext(api, applyAuth({}, { type: 'basic', username, password }));
    try {
      await dialog.getByRole('button', { name: '关闭' }).click();
      await page.reload();
      const entry = row(page, name);
      await expect(entry).toContainText('/personal/' + name);
      await expect(entry).toContainText('生效中');
      const file = personal + '/' + name + '/bound.txt';
      const before = await reader.get(file);
      expect(before.status()).toBe(200);
      expect(await before.text()).toBe('content-bound.txt');
      await entry.getByRole('button', { name: '撤销' }).click();
      await confirm(page);
      await expect(entry).toContainText('已撤销');
      await page.reload();
      await expect(entry).toContainText('已撤销');
      expect([401, 403]).toContain((await reader.get(file)).status());
      await entry.getByRole('button', { name: '删除' }).click();
      await confirm(page);
      await expect(tab.getByText('暂无 WebDAV 密钥')).toBeVisible();
    } finally {
      await reader.dispose();
    }
  },
);

test(
  localizedTitle(
    '【用户管理 / UI】WH-UI-032 管理员列表与普通用户权限隔离',
    'WH-UI-032 verify user management visibility and a saved quota across roles',
  ),
  async ({ page, account, browser, baseURL }) => {
    const profile = await account.client.get('/api/v1/public/webdav/user/info');
    expect(profile.status()).toBe(200);
    const { username, capabilities } = await profile.json();
    expect(capabilities.manageUsers).toBe(false);
    await expect(nav(page, '个人资产')).toBeVisible();
    await expect(nav(page, '用户管理')).toHaveCount(0);
    expect((await account.client.get('/api/v1/admin/users/list')).status()).toBe(403);
    const admin = await browser.newPage({ baseURL });
    try {
      const env = envFor('warehouse');
      await passwordSession(admin, env['WAREHOUSE_USER']!, env['WAREHOUSE_PASS']!);
      await nav(admin, '用户管理').click();
      const user = row(admin, username);
      await expect(user).toBeVisible();
      await user.getByRole('button', { name: '修改额度' }).click();
      const dialog = admin.getByRole('dialog', { name: '修改用户额度' });
      await dialog.getByPlaceholder('输入 0 表示不限额').fill('37');
      await dialog.locator('.el-select').click();
      await admin.getByRole('option', { name: 'MB', exact: true }).click();
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden();
      // Reproduce spaces loading before capabilities without replacing either response.
      const spaces = admin.waitForResponse('**/api/v1/public/assets/spaces');
      await admin.route(
        '**/api/v1/public/webdav/user/info',
        async (route) => {
          await (await spaces).finished();
          await route.continue();
        },
        { times: 1 },
      );
      await admin.reload();
      await expect(user.getByRole('cell', { name: '37 M', exact: true })).toBeVisible();
      const quota = await account.client.get('/api/v1/public/webdav/quota');
      expect(quota.status()).toBe(200);
      expect((await quota.json()).quota).toBe(37 * 1024 * 1024);
    } finally {
      await admin.close();
    }
  },
);

test(
  localizedTitle(
    '【我的资料 / UI】WH-UI-038 设置和修改密码后重新登录',
    'WH-UI-038 persist password changes and sign in again in a fresh browser',
  ),
  async ({ page, account, browser, baseURL }) => {
    const profile = await account.client.get('/api/v1/public/webdav/user/info');
    const { username } = await profile.json();
    const initial = randomUUID();
    const updated = randomUUID();
    await nav(page, '我的资料').click();
    const passwordRow = page.locator('.user-row').filter({ hasText: '登录密码' });
    const dialog = page.getByRole('dialog', { name: '设置登录密码' });
    async function save(values: string[]) {
      const inputs = dialog.locator('input');
      await expect(inputs).toHaveCount(values.length);
      for (const [i, value] of values.entries()) await inputs.nth(i).fill(value);
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden();
    }
    await passwordRow.getByRole('button', { name: '设置', exact: true }).click();
    await save([initial, initial]);
    await page.reload();
    await expect(passwordRow).toContainText('已设置');
    await passwordRow.getByRole('button', { name: '修改', exact: true }).click();
    await save([initial, updated, updated]);
    const fresh = await browser.newPage({ baseURL });
    try {
      await passwordSession(fresh, username, updated);
      await nav(fresh, '我的资料').click();
      await expect(fresh.locator('.user-card').getByText(username, { exact: true })).toBeVisible();
      await expect(fresh.locator('.user-row').filter({ hasText: '登录密码' })).toContainText(
        '已设置',
      );
    } finally {
      await fresh.close();
    }
  },
);

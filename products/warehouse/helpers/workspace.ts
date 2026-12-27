import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { Wallet } from 'ethers';
import { test as base, expect, envFor } from '../fixtures';
import { authedRequest } from './auth';
import { seedAuthenticatedSession } from './session';

const dav = (envFor('warehouse')['WAREHOUSE_WEBDAV_PREFIX'] ?? '/dav').replace(/\/$/, '');
export const personal = dav + '/personal';

export function nav(page: Page, name: string) {
  return page.locator('aside.side-panel').getByRole('button', { name, exact: true });
}

export function row(page: Page, name: string) {
  return page.locator('.el-table__row').filter({ has: page.getByText(name, { exact: true }) });
}

export async function menu(page: Page, name: string, action: string) {
  await row(page, name).locator('.actions .el-dropdown button').hover();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

export async function confirm(page: Page) {
  await page.locator('.el-message-box').getByRole('button', { name: '确定', exact: true }).click();
}

export async function createFolder(page: Page, name: string, encrypted = false, password?: string) {
  await page.locator('.action-cluster .el-button--primary').first().click();
  const dialog = page.getByRole('dialog', { name: '新建文件夹' });
  await dialog.getByPlaceholder('请输入文件夹名称').fill(name);
  if (encrypted) await dialog.getByText('创建为加密目录', { exact: true }).click();
  if (password) {
    await dialog.getByText('钱包密钥 + 额外密码', { exact: true }).click();
    await dialog.getByPlaceholder('请输入额外密码').fill(password);
    await dialog.getByPlaceholder('请再次输入额外密码').fill(password);
  }
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(row(page, name)).toBeVisible();
}

export function upload(page: Page, ...names: string[]) {
  return page
    .locator('input[type=file]:not([webkitdirectory])')
    .first()
    .setInputFiles(
      names.map((name) => ({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from('content-' + name),
      })),
    );
}

export async function readFile(client: APIRequestContext, path: string) {
  const response = await client.get(personal + '/' + path);
  expect(response.status()).toBe(200);
  return response.text();
}

// A new account has only this one grant. Check the completed response too,
// since the empty state can briefly render while the list is still loading.
export async function expectShareRemoved(recipient: Page) {
  const [response] = await Promise.all([
    recipient.waitForResponse('**/api/v1/public/share/user/received'),
    recipient.reload(),
  ]);
  expect(response.status()).toBe(200);
  expect((await response.json()).items).toEqual([]);
  await expect(recipient.getByText('当前还没有收到任何共享', { exact: true })).toBeVisible();
}

interface Account {
  api: string;
  address: string;
  client: APIRequestContext;
  name: string;
}

// These journeys add accounts, invitations and recycle records. The local source
// runner disposes of the entire database and file tree, including on failure.
export const test = base.extend<{ account: Account }>({
  account: async ({ page, requireBaseURL, skipIfMissing }, use) => {
    skipIfMissing('TESTER_LOCAL_SOURCE_MANIFEST', 'Requires an isolated Warehouse source run');
    const api = envFor('warehouse')['WAREHOUSE_WEBDAV_URL'];
    if (!api) throw new Error('WAREHOUSE_WEBDAV_URL is required');
    const web = requireBaseURL();
    for (const url of [web, api]) {
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)) {
        throw new Error('Isolated Warehouse tests require local Web and API endpoints');
      }
    }
    await page.goto('/');
    const user = await seedAuthenticatedSession(page, web, Wallet.createRandom().privateKey, true);
    const client = await authedRequest(api, user.token);
    try {
      await use({ api, client, address: user.address, name: 'case-' + randomUUID().slice(0, 12) });
    } finally {
      await client.dispose();
    }
  },
});

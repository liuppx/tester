import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import {
  test,
  createFolder,
  row,
  menu,
  nav,
  confirm,
  personal,
  readFile,
  upload,
} from '../helpers/workspace';

async function removeFolder(page: Page, name: string) {
  await menu(page, name, '删除');
  await confirm(page);
  await expect(row(page, name)).toHaveCount(0);
}

async function restoreAs(page: Page, name: string, restored: string) {
  await row(page, name).locator('.recycle-action-button:not(.recycle-action-danger)').click();
  await confirm(page);
  const prompt = page.locator('.el-message-box').filter({ hasText: '原路径已存在同名项目' });
  await prompt.getByRole('textbox').fill(restored);
  await prompt.getByRole('button', { name: '重命名并恢复' }).click();
  await expect(row(page, name)).toHaveCount(0);
  await nav(page, '个人资产').click();
  await expect(row(page, restored)).toBeVisible();
  await expect(row(page, name)).toBeVisible();
}

test(
  localizedTitle(
    '【回收站 / UI】WH-UI-028 同名重建与改名恢复隔离加密状态',
    'WH-UI-028 isolate encryption after recreating a folder and restoring its predecessor',
  ),
  async ({ page, account }) => {
    const { client, name } = account;
    const restored = name + '-original';
    const marker = (folder: string) =>
      client.get(personal + '/' + folder + '/.warehouse-crypto.json');
    await createFolder(page, name, true);
    await expect(row(page, name).getByText('加密', { exact: true })).toBeVisible();
    const original = await marker(name);
    expect(original.status()).toBe(200);
    expect(await original.json()).toMatchObject({ encrypted: true });
    await removeFolder(page, name);
    await createFolder(page, name);
    await expect(row(page, name).getByText('加密', { exact: true })).toHaveCount(0);
    expect((await marker(name)).status()).toBe(404);

    await nav(page, '回收站').click();
    await restoreAs(page, name, restored);
    await expect(row(page, restored).getByText('加密', { exact: true })).toBeVisible();
    await row(page, restored).locator('.actions .el-dropdown button').hover();
    await expect(page.getByRole('menuitem', { name: '加密项暂不支持分享' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '创建链接' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await row(page, name).getByText(name, { exact: true }).click();
    await expect(page.locator('.breadcrumb-link').last()).toHaveText(name);
    await expect(page.locator('.crypto-pill')).toHaveCount(0);
    await upload(page, 'plain.txt');
    await expect(row(page, 'plain.txt')).toBeVisible();
    expect(await readFile(client, name + '/plain.txt')).toBe('content-plain.txt');
    await page.locator('.breadcrumb-link').first().click();
    await row(page, restored).getByText(restored, { exact: true }).click();
    await expect(page.locator('.crypto-pill')).toContainText('加密目录');
    await page.reload();
    await expect(page.locator('.crypto-pill')).toContainText('加密目录');
    expect(await (await marker(restored)).json()).toEqual(await original.json());
    expect((await marker(name)).status()).toBe(404);
  },
);

test(
  localizedTitle(
    '【回收站 / UI】WH-UI-029 多级目录浏览和改名恢复保留两份内容',
    'WH-UI-029 browse nested recycle entries and restore without overwriting current contents',
  ),
  async ({ page, account }) => {
    const { client, name } = account;
    const restored = name + '-restored';
    const path = personal + '/' + name;
    for (const part of ['', '/one', '/one/two']) {
      expect((await client.fetch(path + part, { method: 'MKCOL' })).status()).toBe(201);
    }
    expect((await client.put(path + '/one/two/data.txt', { data: 'original' })).status()).toBe(201);
    await page.reload();
    await removeFolder(page, name);
    await createFolder(page, name);
    expect((await client.put(path + '/data.txt', { data: 'replacement' })).status()).toBe(201);
    await nav(page, '回收站').click();
    for (const part of [name, 'one', 'two'])
      await row(page, part).getByText(part, { exact: true }).click();
    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button');
    await expect(crumbs).toHaveText(['回收站', name, 'one', 'two']);
    await expect(row(page, 'data.txt')).toBeVisible();
    await expect(page.locator('.recycle-action-button')).toHaveCount(0);
    await crumbs.nth(2).click();
    await expect(row(page, 'two')).toBeVisible();
    await crumbs.first().click();
    await restoreAs(page, name, restored);
    expect(await readFile(client, restored + '/one/two/data.txt')).toBe('original');
    expect(await readFile(client, name + '/data.txt')).toBe('replacement');
  },
);

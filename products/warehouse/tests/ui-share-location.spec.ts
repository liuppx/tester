import type { Locator, Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import { test } from '../helpers/share-navigation';

async function shareRow(page: Page, name: string, direct = false) {
  await page.locator('aside.side-panel').getByRole('button', { name: '分享', exact: true }).click();
  if (direct) await page.getByRole('button', { name: '分享对象', exact: true }).click();
  const row = page.locator('.el-table__row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row).toBeVisible();
  return row;
}

async function locate(page: Page, row: Locator) {
  // Earlier builds expose only a tooltip. Check the action before clicking it
  // so those builds reach the actual directory assertion too.
  const button = row.locator('.actions > button');
  await button.hover();
  await expect(page.getByText('打开所在资产', { exact: true })).toBeVisible();
  await button.click();
}

function fileRow(page: Page, name: string) {
  return page.locator('.el-table__row').getByText(name, { exact: true });
}

async function expectFolder(page: Page, root: string, received = false) {
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button');
  await expect(crumbs).toHaveText([received ? '收到的分享' : '个人资产', root, 'router']);
}

test(
  localizedTitle(
    '【分享 / UI】WH-UI-016 文件定位到父目录',
    'WH-UI-016 locate a shared file in its parent',
  ),
  async ({ assets, viewer, page }) => {
    await assets.tree(viewer);
    await assets.publish(viewer, assets.directory + '/' + assets.file);
    await locate(page, await shareRow(page, assets.file));
    await expectFolder(page, assets.name);
    await expect(fileRow(page, assets.file)).toBeVisible();
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-017 目录定位到自身',
    'WH-UI-017 open the shared directory itself',
  ),
  async ({ assets, viewer, page }) => {
    await assets.tree(viewer);
    await assets.publish(viewer, assets.directory);
    await locate(page, await shareRow(page, 'router'));
    await expectFolder(page, assets.name);
    await expect(fileRow(page, assets.file)).toBeVisible();
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-018 二次分享定位到收到的子目录',
    'WH-UI-018 locate a re-shared file under the received directory',
  ),
  async ({ assets, viewer, other, page }) => {
    await assets.reshare(other, viewer);
    await locate(page, await shareRow(page, assets.file));
    await expectFolder(page, assets.name, true);
    await expect(fileRow(page, assets.file)).toBeVisible();
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-019 同名目录保留分享来源',
    'WH-UI-019 distinguish received and personal directories with the same path',
  ),
  async ({ assets, viewer, other, page }) => {
    await assets.tree(viewer, 'personal-only.txt');
    await assets.reshare(other, viewer);
    await locate(page, await shareRow(page, assets.file));
    await expectFolder(page, assets.name, true);
    await expect(fileRow(page, assets.file)).toBeVisible();
    await expect(page.getByText('personal-only.txt', { exact: true })).toHaveCount(0);
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-024 来源撤销后拒绝定位',
    'WH-UI-024 report revoked access without falling back to personal files',
  ),
  async ({ assets, viewer, other, page }) => {
    await assets.tree(viewer, 'personal-only.txt');
    const revoke = await assets.reshare(other, viewer);
    const row = await shareRow(page, assets.file);
    await revoke();
    await locate(page, row);
    await expect(page.getByText('原分享已失效或没有读取权限', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(row).toBeVisible();
    await expect(page.getByText('personal-only.txt', { exact: true })).toHaveCount(0);
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-025 新窗口和复制链接打开同一目录',
    'WH-UI-025 open the same directory in a popup and a fresh anonymous session',
  ),
  async ({ assets, viewer, page, browser, baseURL }) => {
    await assets.tree(viewer);
    const path = await assets.publish(viewer, assets.directory);
    const url = new URL(path, baseURL).href;
    const row = await shareRow(page, 'router');
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      row.getByRole('link', { name: 'router', exact: true }).click(),
    ]);
    await expect(popup).toHaveURL(url);
    await expect(popup.getByText(assets.file, { exact: true })).toBeVisible();
    await popup.close();

    await page
      .context()
      .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    await page.bringToFront();
    await row.locator('.el-dropdown button').hover();
    await page.getByRole('menuitem', { name: '复制链接' }).click();
    await expect(page.getByText('分享链接已复制', { exact: true })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied === url, 'Clipboard contains the expected public link').toBe(true);
    const visitor = await browser.newPage();
    try {
      await visitor.goto(copied);
      await expect(visitor.getByRole('heading', { name: 'router' })).toBeVisible();
      await expect(visitor.getByText(assets.file, { exact: true })).toBeVisible();
    } finally {
      await visitor.close();
    }
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-026 分享对象中的目录进入个人资产',
    'WH-UI-026 open an owned directory from directed shares',
  ),
  async ({ assets, viewer, other, page }) => {
    await assets.tree(viewer);
    await assets.direct(viewer, other, assets.directory);
    const row = await shareRow(page, 'router', true);
    await expect(row.getByText('我分享的')).toBeVisible();
    await row.getByText('router', { exact: true }).click();
    await expectFolder(page, assets.name);
    await expect(fileRow(page, assets.file)).toBeVisible();
  },
);

test(
  localizedTitle(
    '【分享 / UI】WH-UI-027 定位后清空资产搜索条件',
    'WH-UI-027 clear a stale asset search on navigation',
  ),
  async ({ assets, viewer, page }) => {
    await assets.tree(viewer);
    await assets.publish(viewer, assets.directory + '/' + assets.file);
    const search = page.getByPlaceholder('搜索文件或目录');
    await search.fill('exclude-all-files');
    await expect(search).toHaveValue('exclude-all-files');
    await locate(page, await shareRow(page, assets.file));
    await expect(search).toHaveValue('');
    await expectFolder(page, assets.name);
    await expect(fileRow(page, assets.file)).toBeVisible();
  },
);

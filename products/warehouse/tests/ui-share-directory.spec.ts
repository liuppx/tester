import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import { test } from '../helpers/share-navigation';

// The owner uses the API only. The default browser page stays anonymous.
async function expectDirectory(page: Page, root: string, folders: string[], entry: string) {
  const nav = page.getByRole('navigation', { name: '目录位置' });
  await expect(nav.getByRole('link')).toHaveText([root, ...folders].slice(0, -1));
  await expect(nav.locator('[aria-current="location"]')).toHaveText(folders.at(-1) ?? root);
  await expect(page.getByRole('listitem').getByText(entry, { exact: true })).toBeVisible();
}

test(
  localizedTitle(
    '【公开分享 / UI】WH-UI-020 通过 path 参数直达子目录',
    'WH-UI-020 open a nested directory via the path query',
  ),
  async ({ assets, other, page }) => {
    await assets.tree(other, assets.file, 'v1');
    const root = await assets.publish(other, assets.root);
    await page.goto(root + '?path=router/v1');
    await expectDirectory(page, assets.name, ['router', 'v1'], assets.file);

    await page.goto(root + '?path=missing');
    await expect(page.getByRole('alert')).toContainText('这个分享暂时无法访问');
    await expect(page.getByText(assets.file, { exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: '返回分享根目录' }).click();
    await expect(page).toHaveURL(root);
    await expectDirectory(page, assets.name, [], 'router');
  },
);

test(
  localizedTitle(
    '【公开分享 / UI】WH-UI-021 直接打开多级目录链接',
    'WH-UI-021 open and reload a nested URL with path segments',
  ),
  async ({ assets, other, page }) => {
    await assets.tree(other, assets.file, 'v1');
    const root = await assets.publish(other, assets.root);
    const path = root + '/router/v1';
    await page.goto(path);
    await expectDirectory(page, assets.name, ['router', 'v1'], assets.file);
    await page.reload();
    await expect(page).toHaveURL(path);
    await expectDirectory(page, assets.name, ['router', 'v1'], assets.file);
    await page.getByRole('link', { name: 'router', exact: true }).click();
    await expect(page).toHaveURL(root + '?path=router');
    await expectDirectory(page, assets.name, ['router'], 'v1');
  },
);

test(
  localizedTitle(
    '【公开分享 / UI】WH-UI-022 刷新与前进后退保持目录一致',
    'WH-UI-022 keep the URL, breadcrumbs and contents in sync with browser history',
  ),
  async ({ assets, other, page }) => {
    await assets.tree(other);
    const root = await assets.publish(other, assets.root);
    const child = root + '?path=router';
    await page.goto(root);
    const link = page.getByRole('link', { name: 'router', exact: true });
    await expect(link).toHaveAttribute('href', child);
    await link.click();
    await expect(page).toHaveURL(child);
    await expectDirectory(page, assets.name, ['router'], assets.file);
    await page.reload();
    await expectDirectory(page, assets.name, ['router'], assets.file);
    await page.goBack();
    await expect(page).toHaveURL(root);
    await expectDirectory(page, assets.name, [], 'router');
    await page.goForward();
    await expect(page).toHaveURL(child);
    await expectDirectory(page, assets.name, ['router'], assets.file);
    await page.getByRole('button', { name: '返回上一级目录' }).click();
    await expect(page).toHaveURL(root);
    await expectDirectory(page, assets.name, [], 'router');
  },
);

test(
  localizedTitle(
    '【公开分享 / UI】WH-UI-023 中文及特殊字符目录链接保持原名',
    'WH-UI-023 preserve Unicode and reserved characters in both directory URL forms',
  ),
  async ({ assets, other, page }) => {
    const folder = '版本 + #&%';
    await assets.tree(other, assets.file, folder);
    const root = await assets.publish(other, assets.root);
    await page.goto(root + '/router/' + encodeURIComponent(folder));
    await expectDirectory(page, assets.name, ['router', folder], assets.file);
    await page.getByRole('link', { name: 'router', exact: true }).click();
    await page.getByRole('link', { name: folder, exact: true }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === root && url.searchParams.get('path') === 'router/' + folder && !url.hash,
    );
    await page.reload();
    await expectDirectory(page, assets.name, ['router', folder], assets.file);
  },
);

import { Wallet } from 'ethers';
import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import { seedAuthenticatedSession } from '../helpers/session';
import {
  test,
  nav,
  menu,
  confirm,
  createFolder,
  row,
  personal,
  readFile,
  expectShareRemoved,
} from '../helpers/workspace';

async function revoke(page: Page, name: string) {
  await menu(page, name, '取消分享');
  await confirm(page);
  await expect(row(page, name)).toHaveCount(0);
}

test(
  localizedTitle(
    '【公开分享 / UI】WH-UI-033 创建目录链接、匿名读取与取消分享',
    'WH-UI-033 publish a folder from the UI and revoke anonymous access',
  ),
  async ({ page, account, browser, baseURL }) => {
    const { name, client } = account;
    await createFolder(page, name);
    expect((await client.put(personal + '/' + name + '/public.txt', { data: name })).status()).toBe(
      201,
    );
    await page
      .context()
      .grantPermissions(['clipboard-write'], { origin: new URL(baseURL!).origin });
    await menu(page, name, '创建链接');
    const dialog = page.getByRole('dialog', { name: '创建分享链接' });
    await dialog.getByText('浏览器打开', { exact: true }).click();
    await dialog.getByRole('button', { name: '创建并复制' }).click();
    await expect(dialog).toBeHidden();
    await nav(page, '分享').click();
    const link = row(page, name).getByRole('link', { name, exact: true });
    await expect(link).toBeVisible();
    const path = await link.getAttribute('href');
    const visitor = await browser.newPage({ baseURL });
    try {
      await visitor.goto(path!);
      await expect(visitor.getByRole('heading', { name })).toBeVisible();
      const open = visitor.getByRole('link', { name: '在浏览器中打开 public.txt' });
      const file = await open.getAttribute('href');
      const contents = await visitor.request.get(file!);
      expect(contents.status()).toBe(200);
      expect(await contents.text()).toBe(name);
      await revoke(page, name);
      await visitor.reload();
      await expect(visitor.getByRole('alert')).toContainText('这个分享暂时无法访问');
      await expect(visitor.getByText('public.txt', { exact: true })).toHaveCount(0);
      expect([403, 404, 410]).toContain((await visitor.request.get(file!)).status());
    } finally {
      await visitor.close();
    }
  },
);

test(
  localizedTitle(
    '【定向分享 / UI】WH-UI-034 撤销只读授权、重新授予上传权限并收回',
    'WH-UI-034 replace a read-only grant with upload permission then revoke access',
  ),
  async ({ page, account, browser, baseURL }) => {
    const { name, client } = account;
    await createFolder(page, name);
    expect((await client.put(personal + '/' + name + '/owner.txt', { data: name })).status()).toBe(
      201,
    );
    const recipient = await browser.newPage({ baseURL });
    try {
      await recipient.goto('/');
      const member = await seedAuthenticatedSession(
        recipient,
        baseURL!,
        Wallet.createRandom().privateKey,
        true,
      );
      async function grant(create: boolean) {
        await menu(page, name, '分享');
        const dialog = page.getByRole('dialog', { name: '共享', exact: true });
        if (create) await dialog.getByText('上传', { exact: true }).click();
        const address = dialog.getByRole('combobox', { name: '目标地址' });
        const addressSelect = address.locator(
          'xpath=ancestor::*[contains(@class, "el-select__wrapper")][1]',
        );
        await addressSelect.click();
        await address.fill(member.address);
        await page.getByRole('option', { name: member.address, exact: true }).click();
        await dialog.getByRole('heading', { name: '共享', exact: true }).click();
        await dialog.getByRole('button', { name: '确认共享' }).click();
        await expect(dialog).toBeHidden();
        await nav(page, '分享').click();
        await page.getByRole('button', { name: '分享对象', exact: true }).click();
        await expect(row(page, name)).toBeVisible();
      }
      async function open() {
        await row(recipient, name).getByText(name, { exact: true }).click();
        await expect(row(recipient, 'owner.txt')).toBeVisible();
      }
      const actions = recipient.locator('.list-actions .el-button--primary');
      await grant(false);
      await nav(recipient, '收到的分享').click();
      await open();
      await expect(actions).toHaveCount(0);
      await revoke(page, name);
      await expectShareRemoved(recipient);
      await nav(page, '个人资产').click();
      await grant(true);
      await recipient.reload();
      await open();
      const uploadButton = actions.nth(1);
      await uploadButton.hover();
      await expect(recipient.getByRole('tooltip', { name: '上传文件' })).toBeVisible();
      const [chooser] = await Promise.all([
        recipient.waitForEvent('filechooser'),
        uploadButton.click(),
      ]);
      await chooser.setFiles({
        name: 'from-member.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('content-from-member.txt'),
      });
      await expect(row(recipient, 'from-member.txt')).toBeVisible();
      expect(await readFile(client, name + '/from-member.txt')).toBe('content-from-member.txt');
      await revoke(page, name);
      await expectShareRemoved(recipient);
      await expect(row(recipient, 'owner.txt')).toHaveCount(0);
    } finally {
      await recipient.close();
    }
  },
);

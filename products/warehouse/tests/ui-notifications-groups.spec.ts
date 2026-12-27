import { Wallet } from 'ethers';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import { authedRequest, loginWithWallet } from '../helpers/auth';
import { seedAuthenticatedSession } from '../helpers/session';
import {
  test,
  nav,
  row,
  confirm,
  createFolder,
  personal,
  expectShareRemoved,
} from '../helpers/workspace';

const group = '/api/v1/public/webdav/group';

test(
  localizedTitle(
    '【通知 / UI】WH-UI-030 全部已读后角标和消息状态跨刷新保持一致',
    'WH-UI-030 clear the badge and persist read state across reloads',
  ),
  async ({ page, account }) => {
    const { api, address, name, client } = account;
    const sender = await loginWithWallet(api, Wallet.createRandom().privateKey);
    const source = await authedRequest(api, sender.token);
    try {
      for (const suffix of ['-first', '-second']) {
        const res = await source.post(group + '/groups/create', { data: { name: name + suffix } });
        expect(res.status()).toBe(200);
        const invite = await source.post(group + '/members/create', {
          data: {
            groupId: (await res.json()).id,
            target: address,
            walletAddress: address,
            name: address,
          },
        });
        expect(invite.status()).toBe(200);
      }
    } finally {
      await source.dispose();
    }
    const count = async () => {
      const res = await client.get('/api/v1/public/notifications/unread-count');
      expect(res.status()).toBe(200);
      return (await res.json()).count;
    };
    await expect.poll(count).toBeGreaterThanOrEqual(2);
    await page.reload();
    const bell = page.locator('.notification-button');
    const badge = bell.locator('.el-badge__content');
    await expect(badge).toBeVisible();
    await bell.click();
    const messages = page.locator('.notification-item').filter({ hasText: name });
    await expect(messages.and(page.locator('.unread'))).toHaveCount(2);
    await page.getByRole('button', { name: '全部已读' }).click();
    await expect(badge).toBeHidden();
    await expect(page.locator('.notification-item.unread')).toHaveCount(0);
    await expect.poll(count).toBe(0);
    await page.reload();
    await bell.click();
    await expect(messages).toHaveCount(2);
    await expect(page.locator('.notification-item.unread')).toHaveCount(0);
    await expect(badge).toBeHidden();
  },
);

test(
  localizedTitle(
    '【分组 / UI】WH-UI-037 创建分组、邀请确认与移除成员后收回访问权限',
    'WH-UI-037 join via invitation and lose access to group shares on removal',
  ),
  async ({ page, account, browser, baseURL }) => {
    const { name, client } = account;
    const recipient = await browser.newPage({ baseURL });
    try {
      await recipient.goto('/');
      const member = await seedAuthenticatedSession(
        recipient,
        baseURL!,
        Wallet.createRandom().privateKey,
        true,
      );
      await createFolder(page, name + '-folder');
      expect(
        (await client.put(personal + '/' + name + '-folder/team.txt', { data: name })).status(),
      ).toBe(201);
      await nav(page, '分组管理').click();
      await page.getByRole('button', { name: '新建分组' }).click();
      await page.getByPlaceholder('分组名称').fill(name);
      await page.getByRole('button', { name: '创建', exact: true }).click();
      await row(page, name).getByText(name, { exact: true }).click();
      await page.getByRole('button', { name: '添加成员' }).click();
      await page.getByPlaceholder('输入用户名或钱包地址').fill(member.address);
      await page.getByRole('button', { name: '添加', exact: true }).click();
      await expect(page.getByText('成员邀请已发送，等待对方确认', { exact: true })).toBeVisible();
      await recipient.locator('.notification-button').click();
      const invite = recipient.locator('.notification-item').filter({ hasText: name });
      await invite.getByRole('button', { name: '确认', exact: true }).click();
      await recipient.getByPlaceholder('请输入你在分组中展示的名称').fill('member-' + name);
      await recipient.getByRole('button', { name: '确认加入', exact: true }).click();
      await expect(invite).toHaveCount(0);
      await page.locator('.group-management-detail-page .refresh-button').click();
      const joined = row(page, 'member-' + name);
      await expect(joined).toContainText('已加入');
      const groups = await client.get(group + '/groups');
      const found = (await groups.json()).items.find((g: { name: string }) => g.name === name);
      expect(found?.id).toBeTruthy();
      const share = await client.post('/api/v1/public/share/user/create', {
        data: {
          targetMode: 'groups',
          groupIds: [found.id],
          path: '/personal/' + name + '-folder',
          permissions: ['read'],
          expiresValue: 1,
          expiresUnit: 'day',
        },
      });
      expect(share.status()).toBe(200);
      await recipient.reload();
      await nav(recipient, '收到的分享').click();
      await row(recipient, name + '-folder')
        .getByText(name + '-folder', { exact: true })
        .click();
      await expect(row(recipient, 'team.txt')).toBeVisible();
      await joined.locator('.member-actions button.el-button--danger').click();
      await confirm(page);
      await expect(joined).toHaveCount(0);
      await expectShareRemoved(recipient);
      await expect(row(recipient, 'team.txt')).toHaveCount(0);
    } finally {
      await recipient.close();
    }
  },
);

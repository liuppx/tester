import { randomUUID } from 'node:crypto';
import { getAddress } from 'ethers';
import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../../wallet/helpers/extension';
import {
  approveAccountRequest,
  createAndUnlockWallet,
  switchToEthereumNetwork,
  waitForApproval,
} from '../../wallet/helpers/popup';
import { stubPublicEndpoints } from '../../wallet/helpers/network';
import { confirm, createFolder, menu, nav, personal, row, upload } from '../helpers/workspace';

type WalletWindow = typeof globalThis & {
  ethereum?: {
    isYeYing?: boolean;
    request(input: { method: string; params: string[] }): Promise<string>;
  };
};
test.use({ screenshot: 'off', video: 'off', trace: 'off' });

async function connect(page: Page, extensionId: string) {
  await page.waitForFunction(() => (globalThis as WalletWindow).ethereum?.isYeYing === true);
  const accounts = (await approveAccountRequest(page, extensionId)) as string[];
  const address = getAddress(accounts[0]!);
  const challenge = await page.request.post('/api/v1/public/auth/challenge', { data: { address } });
  expect(challenge.status()).toBe(200);
  const message = (await challenge.json()).data.challenge;
  const [, signature] = await Promise.all([
    waitForApproval(page.context(), extensionId, { requestType: 'sign_message' }).then((approval) =>
      approval.locator('#approveSign').click(),
    ),
    page.evaluate(
      ({ address, message }) =>
        (globalThis as WalletWindow).ethereum!.request({
          method: 'personal_sign',
          params: [message, address],
        }),
      { message, address },
    ),
  ]);
  const verified = await page.request.post('/api/v1/public/auth/verify', {
    data: { address, signature },
  });
  expect(verified.status()).toBe(200);
  const { token } = (await verified.json()).data;
  await page.evaluate(
    ({ token, address }) => {
      localStorage.setItem('authToken', token);
      localStorage.setItem('currentAccount', address);
      localStorage.setItem('walletAddress', address);
    },
    { token, address },
  );
  await page.reload();
  return token;
}

const scenarios = [
  {
    legacy: false,
    extra: false,
    title: localizedTitle(
      '【加密目录 / UI】WH-UI-039 真实钱包在改名恢复后解密原文件',
      'WH-UI-039 read the original file with a real wallet after restoring under a new name',
    ),
  },
  {
    legacy: true,
    extra: false,
    title: localizedTitle(
      '【加密目录 / UI】WH-UI-040 旧版钱包目录改名恢复后继续读写',
      'WH-UI-040 preserve legacy wallet context across two restores',
    ),
  },
  {
    legacy: true,
    extra: true,
    title: localizedTitle(
      '【加密目录 / UI】WH-UI-041 旧版钱包和额外密码在改名恢复后继续读写',
      'WH-UI-041 preserve legacy wallet and password protection across two restores',
    ),
  },
];
for (const { title, legacy, extra } of scenarios) {
  test(title, async ({ requireBaseURL, skipIfMissing }) => {
    test.setTimeout(75000);
    skipIfMissing('TESTER_LOCAL_SOURCE_MANIFEST', 'Requires an isolated Warehouse source run');
    skipIfMissing('WALLET_EXTENSION_PATH', 'Requires the local YeYing wallet extension');
    const url = requireBaseURL();
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname))
      throw new Error('Local Warehouse required');
    const wallet = await loadWalletContext();
    try {
      await stubPublicEndpoints(wallet.context);
      const popup = await createAndUnlockWallet(wallet.context, wallet.extensionId, {
        password: randomUUID(),
      });
      await switchToEthereumNetwork(popup);
      await popup.close();

      const page = await wallet.context.newPage();
      await page.goto(url);
      const token = await connect(page, wallet.extensionId);

      const name = 'vault-' + randomUUID().slice(0, 8);
      const restored = name + '-restored';
      const file = 'note.txt';
      const password = extra ? randomUUID() : undefined;
      const headers = { Authorization: 'Bearer ' + token };
      const path = (folder: string, child: string) =>
        new URL(personal + '/' + folder + '/' + child, url).href;
      async function raw(folder: string, child: string) {
        const response = await page.request.get(path(folder, child), { headers });
        expect(response.status()).toBe(200);
        return response.text();
      }
      async function open(folder: string) {
        await row(page, folder).getByText(folder, { exact: true }).click();
        await expect(page.locator('.crypto-pill')).toContainText('加密目录');
      }
      async function preview(child: string, unlock = false) {
        await row(page, child).locator('.actions > button').first().click();
        if (unlock && password) {
          const prompt = page.locator('.el-message-box').filter({ hasText: '解锁加密目录' });
          await prompt.locator('input[type=password]').fill(password);
          await prompt.getByRole('button', { name: '确认', exact: true }).click();
        }
        const dialog = page.locator('.file-preview-dialog');
        await expect(dialog.locator('.preview-textarea textarea')).toHaveValue('content-' + child);
        // Move off the preview button before closing so its tooltip won't cover the next row.
        await dialog.hover();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      }
      async function restore(from: string, to: string) {
        await page.locator('.breadcrumb-link').first().click();
        await menu(page, from, '删除');
        await confirm(page);
        await expect(row(page, from)).toHaveCount(0);
        await createFolder(page, from);
        await nav(page, '回收站').click();
        await row(page, from).locator('.recycle-action-button:not(.recycle-action-danger)').click();
        await confirm(page);
        const prompt = page.locator('.el-message-box').filter({ hasText: '原路径已存在同名项目' });
        await prompt.getByRole('textbox').fill(to);
        await prompt.getByRole('button', { name: '重命名并恢复' }).click();
        await expect(row(page, from)).toHaveCount(0);
        await nav(page, '个人资产').click();
        await open(to);
        await page.reload();
        await expect(row(page, file)).toBeVisible();
      }
      await createFolder(page, name, true, password);
      await open(name);
      await upload(page, file);
      await expect(row(page, file)).toBeVisible({ timeout: 10000 });
      const original = JSON.parse(await raw(name, '.warehouse-crypto.json'));
      expect(original.passwordSource).toBe(extra ? 'wallet+password' : 'wallet');
      expect(original.passwordContext).toBe('/personal/' + name);
      const ciphertext = await raw(name, file);
      expect(ciphertext.length).toBeGreaterThan(0);
      expect(ciphertext.includes('content-' + file)).toBe(false);
      await preview(file);
      if (legacy) {
        // Recreate the original v1 marker using real WebDAV. No change to the ciphertext.
        const marker = '.warehouse-crypto.json';
        const metadata = JSON.parse(await raw(name, marker));
        delete metadata.passwordContext;
        const put = await page.request.put(path(name, marker), { headers, data: metadata });
        if (!put.ok()) throw new Error('Could not prepare the legacy marker: HTTP ' + put.status());
        await page.reload();
        await preview(file);
      }
      await restore(name, restored);
      expect((await raw(restored, file)) === ciphertext).toBe(true);
      await preview(file, true);
      const added = 'later.txt';
      await upload(page, added);
      await expect(row(page, added)).toBeVisible();
      await restore(restored, name + '-again');
      await preview(file, true);
      await preview(added);
      const twice = JSON.parse(await raw(name + '-again', '.warehouse-crypto.json'));
      expect(twice.passwordContext).toBe(original.passwordContext);
    } finally {
      await teardownWalletContext(wallet);
    }
  });
}

import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, createAndUnlockWallet, openPopup, sendSw, TEST_PASSWORD } from '../helpers/popup';

test(
  localizedTitle(
    '【钱包创建与初始化 / UI】 WL-UI-036 钱包存储读取失败时可安全重试并解锁原账户',
    'WL-UI-036: retry a failed storage read and unlock the original account',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const first = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      type Current = { account: { id: string; address: string } };
      const before = (await sendSw<Current>(first, 'GET_CURRENT_ACCOUNT')).account;
      expect(before.address).toBeTruthy();
      await sendSw(first, 'LOCK_WALLET');
      await first.close();

      const worker = ctx.context
        .serviceWorkers()
        .find((item) => item.url().startsWith(`chrome-extension://${ctx.extensionId}/`));
      if (!worker) throw new Error('Wallet service worker unavailable');
      await worker.evaluate(() => {
        type Storage = { get: (keys: unknown, ...args: unknown[]) => unknown };
        const storage = (
          globalThis as typeof globalThis & { chrome: { storage: { local: Storage } } }
        ).chrome.storage.local;
        const get = storage.get.bind(storage);
        storage.get = (keys: unknown, ...args: unknown[]) => {
          if (keys === 'wallets' || (Array.isArray(keys) && keys.includes('wallets'))) {
            storage.get = get;
            return Promise.reject(new Error('Simulated transient wallet storage error'));
          }
          return get(keys, ...args);
        };
      });
      const popup = await openPopup(ctx.context, ctx.extensionId);
      await expect(popup.locator('#walletReadErrorPage')).toBeVisible();
      await expect(popup.getByRole('alert')).toContainText('请勿卸载插件');
      await expect(byId(popup, 'welcomePage')).toBeHidden();
      await expect(byId(popup, 'importPage')).toBeHidden();
      await expect(byId(popup, 'unlockPassword')).toBeHidden();
      await recorder.step(popup, '读取失败时仅提供重新读取操作');
      await popup.locator('#retryWalletReadBtn').click();
      await expect(byId(popup, 'unlockPage')).toBeVisible();
      await byId(popup, 'unlockPassword').fill(TEST_PASSWORD);
      await byId(popup, 'unlockBtn').click();
      await expect(byId(popup, 'walletPage')).toBeVisible();
      const after = (await sendSw<Current>(popup, 'GET_CURRENT_ACCOUNT')).account;
      expect(after.id === before.id && after.address === before.address).toBe(true);
      await recorder.step(popup, '重试后成功解锁原账户');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

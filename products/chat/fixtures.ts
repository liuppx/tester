import type { Page } from '@playwright/test';
import { test as base, baseURLFor } from '../../shared/fixtures';
import { onboardWalletIdentity, type OnboardedIdentity } from '../router/helpers/identity';
import { loadWalletContext, teardownWalletContext } from '../wallet/helpers/extension';
import { stubPublicEndpoints } from '../wallet/helpers/network';
import { createAndUnlockWallet, TEST_PASSWORD, waitForApproval } from '../wallet/helpers/popup';

export interface ChatWallet {
  page: Page;
  identity: OnboardedIdentity;
  waitForApproval: () => Promise<Page>;
}

export const test = base.extend<{ chatWallet: ChatWallet; chatOrigin: string | undefined }>({
  chatOrigin: [baseURLFor('chat'), { option: true }],
  chatWallet: async ({ chatOrigin: baseURL }, use, testInfo) => {
    if (!baseURL) {
      // eslint-disable-next-line playwright/no-skipped-test -- The suite can be listed before service setup.
      base.skip(true, 'CHAT_BASE_URL not configured');
      return;
    }
    testInfo.setTimeout(150_000);
    const wallet = await loadWalletContext();
    try {
      await stubPublicEndpoints(wallet.context);
      const popup = await createAndUnlockWallet(wallet.context, wallet.extensionId);
      const identity = await onboardWalletIdentity({
        popup,
        request: wallet.context.request,
        password: TEST_PASSWORD,
      });
      const page = await wallet.context.newPage();
      // Keep Chat's labels stable while the wallet extension uses its own locale.
      await page.addInitScript((origin) => {
        if (location.origin === origin && localStorage.getItem('lang') === null) {
          localStorage.setItem('lang', 'en');
        }
      }, new URL(baseURL).origin);
      await page.goto(new URL('/#/auth', baseURL).href);
      await use({
        page,
        identity,
        waitForApproval: () => waitForApproval(wallet.context, wallet.extensionId, { requestType: 'connect' }),
      });
    } finally {
      await teardownWalletContext(wallet);
    }
  },
});

export { expect, envFor, baseURLFor, hasEnv } from '../../shared/fixtures';
export type { Page } from '../../shared/fixtures';

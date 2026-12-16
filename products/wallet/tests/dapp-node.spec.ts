/**
 * Wallet — dApp integration: real wallet extension drives the node SPA.
 *
 * Mirrors `dapp-router.spec.ts`. The node SPA is Vue + Element Plus
 * with a "连接钱包" (zh) / "Connect wallet and sign in" (en) action in the
 * login panel (`HomeView.vue`) wired to `connectToWallet()` which calls
 * `wallet_requestPermissions` → the wallet shows an approval window
 * → user approves → SIWE handshake starts.
 *
 * Each test:
 *
 *   1. Launches a persistent Chromium context with the wallet loaded.
 *   2. Stubs the wallet's default public endpoints.
 *   3. Creates + unlocks a wallet in the popup.
 *   4. Opens the node SPA, asserts the wallet injected itself
 *      (`window.ethereum.isYeYing === true`).
 *   5. Exercises either provider discovery or the approval flow.
 *
 * Skips if `NODE_BASE_URL` is unset or the SPA doesn't respond.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';

import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { createAndUnlockWallet, switchToEthereumNetwork, approveAccountRequest } from '../helpers/popup';

function skipIfNoNodeSPA() {
  test.skip(!baseURLFor('node'), 'NODE_BASE_URL not configured');
}

async function ensureNodeReachable(url: string) {
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5_000) });
    test.skip(res.status >= 500, `node SPA returned HTTP ${res.status}`);
  } catch (err) {
    test.skip(true, `node SPA unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

test(
  localizedTitle(
    '【dApp 连接与 Provider / DAPP】 WL-DAPP-006 真实钱包驱动节点SPA：window.ethereum是YeYing提供商',
    'WL-DAPP-006: real wallet drives node SPA with the YeYing provider',
  ),
  async () => {
    skipIfNoNodeSPA();
    const nodeURL = baseURLFor('node')!;
    await ensureNodeReachable(nodeURL);

    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      await switchToEthereumNetwork(popup);

      // Open the node SPA in a new tab. The extension's content script
      // auto-injects `window.ethereum` (EIP-1193) and fires eip6963:announceProvider.
      const dapp = await ctx.context.newPage();
      await dapp.goto(nodeURL, { waitUntil: 'domcontentloaded' });
      // Element Plus mounts after the SPA bundle loads; wait for the
      // header to actually attach.
      await dapp.waitForLoadState('networkidle');

      await dapp.waitForFunction(() => (globalThis as any).ethereum?.isYeYing === true, undefined, {
        timeout: 20_000,
      });
      const flags = await dapp.evaluate(() => {
        const p = (globalThis as any).ethereum;
        return {
          isYeYing: p?.isYeYing,
          isMetaMask: p?.isMetaMask,
          chainId: p?.chainId,
        };
      });
      expect(flags.isYeYing).toBe(true);
      expect(flags.isMetaMask).toBeFalsy();
      expect(flags.chainId).toMatch(/^0x[0-9a-fA-F]+$/);

      // The node defaults to email sign-in; select the wallet tab before checking
      // the wallet-specific action in the panel.
      await dapp.getByRole('tab', { name: /钱包|Wallet/i }).click();

      // The node SPA exposes the wallet entry in the login panel rather than the
      // page header. Assert the stable class and either locale's label.
      await expect(
        dapp
          .locator('.wallet-action')
          .filter({ hasText: /连接钱包|Connect wallet and sign in/i })
          .first(),
      ).toBeVisible({ timeout: 10_000 });
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【dApp 连接与 Provider / DAPP】 WL-DAPP-008 节点可以通过审批窗口请求帐户',
    'WL-DAPP-008: node can request an account via the approval window',
  ),
  async () => {
    skipIfNoNodeSPA();
    const nodeURL = baseURLFor('node')!;
    await ensureNodeReachable(nodeURL);

    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      await createAndUnlockWallet(ctx.context, ctx.extensionId);

      const dapp = await ctx.context.newPage();
      await dapp.goto(nodeURL, { waitUntil: 'domcontentloaded' });
      await dapp.waitForLoadState('networkidle');

      await dapp.waitForFunction(() => (globalThis as any).ethereum?.isYeYing === true, undefined, {
        timeout: 20_000,
      });

      const accounts = await approveAccountRequest(dapp, ctx.extensionId);
      expect(accounts).toEqual([expect.stringMatching(/^0x[\da-fA-F]{40}$/)]);
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【dApp 连接与 Provider / DAPP】 WL-DAPP-007 节点通过 EIP-6963 announceProvider 发现钱包',
    'WL-DAPP-007: node discovers the wallet via EIP-6963 announceProvider',
  ),
  async () => {
    skipIfNoNodeSPA();
    const nodeURL = baseURLFor('node')!;
    await ensureNodeReachable(nodeURL);

    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      await createAndUnlockWallet(ctx.context, ctx.extensionId);

      const dapp = await ctx.context.newPage();
      await dapp.goto(nodeURL, { waitUntil: 'domcontentloaded' });
      await dapp.waitForLoadState('networkidle');

      const info = await dapp.evaluate(
        () =>
          new Promise<any>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error('eip6963:announceProvider timed out after 10s')),
              10_000,
            );
            (globalThis as any).addEventListener(
              'eip6963:announceProvider',
              (event: any) => {
                clearTimeout(timer);
                resolve(event.detail?.info ?? null);
              },
              { once: true },
            );
            (globalThis as any).dispatchEvent(new Event('eip6963:requestProvider'));
          }),
      );

      expect(info).not.toBeNull();
      expect(info.name).toBe('YeYing Wallet');
      expect(info.rdns).toBe('io.github.yeying');
      expect(info.uuid).toMatch(/^[0-9a-f-]{36}$/i);
      expect(info.icon).toMatch(/^data:image\/svg\+xml/);
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

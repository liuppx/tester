/**
 * Wallet — dApp integration: real wallet extension drives the router SPA.
 *
 * Mirrors `dapp-warehouse.spec.ts`. The router SPA is React + Ant Design
 * with a wallet-login button at the landing page. The wallet
 * injects `window.ethereum` and the dApp calls `eth_requestAccounts` →
 * the wallet shows an approval window → user approves → SIWE handshake
 * starts.
 *
 * Each test:
 *
 *   1. Launches a persistent Chromium context with the wallet loaded.
 *   2. Stubs the wallet's default public endpoints.
 *   3. Creates + unlocks a wallet in the popup.
 *   4. Opens the router SPA, asserts the wallet injected itself
 *      (`window.ethereum.isYeYing === true`).
 *   5. Exercises either provider discovery or the approval flow.
 *
 * Skips if `ROUTER_WEB_URL` (or legacy `ROUTER_BASE_URL`) is unset or the SPA doesn't respond.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, routerWebURLFor } from '../fixtures';

import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { createAndUnlockWallet, approveAccountRequest } from '../helpers/popup';

function skipIfNoRouterSPA() {
  test.skip(!routerWebURLFor(), 'ROUTER_WEB_URL or ROUTER_BASE_URL not configured');
}

async function ensureRouterReachable(url: string) {
  try {
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5_000) });
    test.skip(res.status >= 500, `router SPA returned HTTP ${res.status}`);
  } catch (err) {
    test.skip(true, `router SPA unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }
}

test(localizedTitle("【dApp 连接与 Provider / DAPP】 WL-DAPP-006 真实钱包驱动路由器SPA：window.ethereum是YeYing提供商", "WL-DAPP-006: real wallet drives router SPA with the YeYing provider"), async () => {
  skipIfNoRouterSPA();
  const routerURL = routerWebURLFor()!;
  await ensureRouterReachable(routerURL);

  const ctx = await loadWalletContext();
  try {
    await stubPublicEndpoints(ctx.context);
    await createAndUnlockWallet(ctx.context, ctx.extensionId);

    // Open the router SPA in a new tab. The extension's content script
    // auto-injects `window.ethereum` (EIP-1193) and fires eip6963:announceProvider.
    const dapp = await ctx.context.newPage();
    await dapp.goto(routerURL, { waitUntil: 'domcontentloaded' });

    await dapp.waitForFunction(
      () => (globalThis as any).ethereum?.isYeYing === true,
      undefined,
      { timeout: 20_000 },
    );
    const flags = await dapp.evaluate(() => {
      const p = (globalThis as any).ethereum;
      return {
        isYeYing: p?.isYeYing,
        isMetaMask: p?.isMetaMask,
        hasRequest: typeof p?.request === 'function',
      };
    });
    expect(flags.isYeYing).toBe(true);
    expect(flags.isMetaMask).toBeFalsy();
    expect(flags.hasRequest).toBe(true);

    // The router localizes this entry point.
    await expect(dapp.getByRole('button', { name: /Wallet Login|钱包登陆/ })).toBeVisible({
      timeout: 10_000,
    });
  } finally {
    await teardownWalletContext(ctx);
  }
});

test(localizedTitle("【dApp 连接与 Provider / DAPP】 WL-DAPP-008 路由器可以通过批准窗口请求帐户", "WL-DAPP-008: router can request an account via the approval window"), async () => {
  skipIfNoRouterSPA();
  const routerURL = routerWebURLFor()!;
  await ensureRouterReachable(routerURL);

  const ctx = await loadWalletContext();
  try {
    await stubPublicEndpoints(ctx.context);
    await createAndUnlockWallet(ctx.context, ctx.extensionId);

    const dapp = await ctx.context.newPage();
    await dapp.goto(routerURL, { waitUntil: 'domcontentloaded' });

    await dapp.waitForFunction(
      () => (globalThis as any).ethereum?.isYeYing === true,
      undefined,
      { timeout: 20_000 },
    );

    const accounts = await approveAccountRequest(dapp, ctx.extensionId);
    expect(accounts).toEqual([expect.stringMatching(/^0x[\da-fA-F]{40}$/)]);
  } finally {
    await teardownWalletContext(ctx);
  }
});

test(localizedTitle("【dApp 连接与 Provider / DAPP】 WL-DAPP-007 路由器通过 EIP-6963 announceProvider 发现钱包", "WL-DAPP-007: router discovers the wallet via EIP-6963 announceProvider"), async () => {
  skipIfNoRouterSPA();
  const routerURL = routerWebURLFor()!;
  await ensureRouterReachable(routerURL);

  const ctx = await loadWalletContext();
  try {
    await stubPublicEndpoints(ctx.context);
    await createAndUnlockWallet(ctx.context, ctx.extensionId);

    const dapp = await ctx.context.newPage();
    await dapp.goto(routerURL, { waitUntil: 'domcontentloaded' });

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
});

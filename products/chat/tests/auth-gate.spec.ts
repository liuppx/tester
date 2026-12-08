/**
 * chat — auth / login gate (CH-008..CH-015).
 *
 * Wallet identity cases use a real extension and the Node authorization API.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import {
  loginWithWallet,
  PASSKEY_LOGIN_MODE,
  PASSKEY_LOGIN_TITLE,
  selectPasskeyLogin,
  selectWalletLogin,
  SIDEBAR,
  WALLET_LOGIN,
  WALLET_LOGIN_MODE,
} from '../helpers/chat-auth';

function skipIfNoService() {
  test.skip(!baseURLFor('chat'), 'CHAT_BASE_URL not configured');
}

// CH-008 — unauthenticated protected routes redirect to /auth?redirect=<path>.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-008 未登录访问受保护路由重定向到 /auth", "CH-008 unauth protected route redirects to /auth"), async ({ page }) => {
  skipIfNoService();
  test.slow(); // The first request can compile the application in local source mode.
  for (const target of ['/#/chat', '/#/settings']) {
    await page.goto(target, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/#\/auth\?redirect=/, { timeout: 20_000 });
    expect(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('redirect')).toBe(target.slice(2));
  }
});

// CH-009 — users can discover both sign-in methods from the auth page.
test(localizedTitle("【鉴权与登录准入 / UI】 CH-009 登录页提供钱包身份和通行证入口", "CH-009 auth page offers wallet identity and passkey sign-in"), async ({ page }) => {
  skipIfNoService();
  await page.goto('/#/auth');
  await expect(page.getByRole('heading', { name: PASSKEY_LOGIN_TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: PASSKEY_LOGIN_MODE })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: WALLET_LOGIN_MODE })).toBeVisible();
  await selectWalletLogin(page);
  await expect(page.getByRole('heading', { name: WALLET_LOGIN })).toBeVisible();
  await expect(page.getByRole('button', { name: WALLET_LOGIN })).toBeEnabled();
  await selectPasskeyLogin(page);
  await expect(page.getByRole('heading', { name: PASSKEY_LOGIN_TITLE })).toBeVisible();
});

// CH-010 — a missing extension leaves the user at the auth gate with the passkey option.
test(localizedTitle("【鉴权与登录准入 / UI】 CH-010 未安装钱包时提示使用通行证登录", "CH-010 a missing wallet prompts the user to use passkey sign-in"), async ({ page }) => {
  skipIfNoService();
  await page.goto('/#/auth');
  await selectWalletLogin(page);
  await page.getByRole('button', { name: WALLET_LOGIN }).click();
  await expect(page.getByText(/未检测到可用的钱包扩展|No wallet extension was detected/i)).toBeVisible({ timeout: 10_000 });
  await expect(page).toHaveURL(/#\/auth(?:\?|$)/);
  await expect(page.getByRole('button', { name: PASSKEY_LOGIN_MODE })).toBeEnabled();
  await selectPasskeyLogin(page);
  await expect(page.getByRole('heading', { name: PASSKEY_LOGIN_TITLE })).toBeVisible();
});

// CH-011 — the product exchanges Node's authorization code for a wallet session.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-011 钱包身份登录成功后进入应用", "CH-011 wallet identity login enters the app"), async ({ chatWallet }) => {
  const { page, identity } = chatWallet;
  const result = await loginWithWallet(chatWallet);
  expect(result.code).toBe(0);
  expect(result.data.did).toBe(identity.did);
  expect(result.data.walletAddress.toLowerCase()).toBe(identity.address.toLowerCase());
  expect(Boolean(result.data.ucanSession?.sessionToken)).toBe(true);
  await expect(page).not.toHaveURL(/#\/auth(?:\?|$)/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('currentIdentityDid'))).toBe(identity.did);
  await expect(page.locator(SIDEBAR).first()).toBeVisible({ timeout: 30_000 });
});

// CH-013 — canceling the wallet prompt leaves the application signed out.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-013 在钱包中拒绝身份授权后仍未登录", "CH-013 rejecting wallet identity keeps Chat signed out"), async ({ chatWallet }) => {
  const { page, waitForApproval } = chatWallet;
  await selectWalletLogin(page);
  const [approval] = await Promise.all([
    waitForApproval(),
    page.getByRole('button', { name: WALLET_LOGIN }).click(),
  ]);
  await approval.locator('#rejectConnect').click();
  await expect(page.getByText(/钱包登录失败|Wallet sign-in failed|Wallet login failed/i)).toBeVisible();
  await expect(page).toHaveURL(/#\/auth(?:\?|$)/);
  expect(await page.evaluate(() => localStorage.getItem('currentIdentityDid'))).toBeNull();
});

// CH-014 — an already-logged-in visit to /auth?redirect=<target> jumps to target.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-014 已登录访问 /auth 自动跳回目标页", "CH-014 logged-in /auth redirects to target"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await page.goto(new URL('/#/auth?redirect=%2Fsettings', page.url()).href);
  await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/settings(\?|$)/);
});

// CH-015 — logout clears the local UCAN session and returns to the auth gate.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-015 退出登录清除本地授权会话", "CH-015 logout clears the session"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await page.goto(new URL('/#/settings', page.url()).href);
  await page.getByRole('button', { name: /sign out|退出登录|退出/i }).first().click();
  await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/auth(\?|$)/);
  expect(await page.evaluate(() => localStorage.getItem('currentIdentityDid'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('currentAccount'))).toBeNull();
});

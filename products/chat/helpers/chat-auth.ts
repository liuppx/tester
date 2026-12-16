import { expect, type Page } from '@playwright/test';
import type { ChatWallet } from '../fixtures';

export const WALLET_LOGIN = /^(钱包身份登录|Wallet Identity)$/;
export const WALLET_LOGIN_MODE = /^(切换到钱包身份登录|Switch to wallet identity sign-in|钱包扩展|Wallet extension)$/;
export const PASSKEY_LOGIN_MODE = /^(切换到通行证登录|Switch to passkey sign-in|Node 通行证|Node passkey)$/;
export const PASSKEY_LOGIN_TITLE = /^(通行证登录|Passkey Sign In|Node 通行证登录|Node Passkey Sign In)$/;
export const SIDEBAR = '[class*="home_sidebar"], [class*="sidebar"]';

// The single-switch Web UI opens on wallet login. The two-button UI opens on Node passkey.
const LOGIN_METHODS = /^(选择登录方式|Choose a sign-in method)$/;

async function expectLoginMode(page: Page, mode: 'wallet' | 'passkey') {
  const wallet = mode === 'wallet';
  await expect(page.getByRole('heading', { name: wallet ? WALLET_LOGIN : PASSKEY_LOGIN_TITLE })).toBeVisible();
  await expect(page.getByRole('button', { name: wallet ? PASSKEY_LOGIN_MODE : WALLET_LOGIN_MODE })).toBeEnabled();
  const methods = page.getByRole('group', { name: LOGIN_METHODS });
  if (await methods.isVisible()) {
    await expect(methods.getByRole('button', { name: WALLET_LOGIN_MODE })).toHaveAttribute('aria-pressed', String(wallet));
    await expect(methods.getByRole('button', { name: PASSKEY_LOGIN_MODE })).toHaveAttribute('aria-pressed', String(!wallet));
  }
}

async function isWalletLoginVisible(page: Page) {
  const wallet = page.getByRole('heading', { name: WALLET_LOGIN });
  const passkey = page.getByRole('heading', { name: PASSKEY_LOGIN_TITLE });
  await expect(wallet.or(passkey)).toBeVisible({ timeout: 20_000 });
  return wallet.isVisible();
}

export async function expectInitialLoginMode(page: Page) {
  await isWalletLoginVisible(page);
  const grouped = await page.getByRole('group', { name: LOGIN_METHODS }).isVisible();
  await expectLoginMode(page, grouped ? 'passkey' : 'wallet');
}

export async function selectWalletLogin(page: Page): Promise<void> {
  if (!(await isWalletLoginVisible(page))) {
    await page.getByRole('button', { name: WALLET_LOGIN_MODE }).click();
  }
  await expectLoginMode(page, 'wallet');
}

export async function selectPasskeyLogin(page: Page): Promise<void> {
  await page.getByRole('button', { name: PASSKEY_LOGIN_MODE }).click();
  await expectLoginMode(page, 'passkey');
}

/** Approve the real extension prompt and wait for Chat's Workspace and sidebar. */
export async function loginWithWallet({ page, waitForApproval }: ChatWallet) {
  await selectWalletLogin(page);
  const [approval] = await Promise.all([
    waitForApproval(),
    page.getByRole('button', { name: WALLET_LOGIN }).click(),
  ]);
  const [exchange] = await Promise.all([
    page.waitForResponse((response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/public/identity/authorize/exchange'),
    approval.locator('#approveConnect').click(),
  ]);
  expect(exchange.ok(), `Node exchanges the wallet authorization code (HTTP ${exchange.status()})`).toBe(true);
  await waitForSidebar(page);
  return exchange.json();
}

export async function waitForSidebar(page: Page): Promise<void> {
  await expect(page.locator(SIDEBAR).first()).toBeVisible({ timeout: 30_000 });
}

export async function openRoute(page: Page, route: string): Promise<void> {
  await page.goto(new URL(`/#${route}`, page.url()).href);
}

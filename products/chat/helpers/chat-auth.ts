import { expect, type Page } from '@playwright/test';
import type { ChatWallet } from '../fixtures';

export const WALLET_LOGIN = /^(钱包身份登录|Wallet Identity)$/;
export const WALLET_LOGIN_MODE = /^(钱包扩展|Wallet extension)$/;
export const PASSKEY_LOGIN_MODE = /^(Node 通行证|Node passkey)$/;
export const PASSKEY_LOGIN_TITLE = /^(Node 通行证登录|Node Passkey Sign In)$/;
export const SIDEBAR = '[class*="home_sidebar"], [class*="sidebar"]';

export async function selectWalletLogin(page: Page): Promise<void> {
  await page.getByRole('button', { name: WALLET_LOGIN_MODE }).click();
  await expect(page.getByRole('button', { name: WALLET_LOGIN_MODE })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
}

export async function selectPasskeyLogin(page: Page): Promise<void> {
  await page.getByRole('button', { name: PASSKEY_LOGIN_MODE }).click();
  await expect(page.getByRole('button', { name: PASSKEY_LOGIN_MODE })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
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

/**
 * Helpers for driving the wallet's popup and approval UIs.
 *
 * The wallet's MV3 extension has two UI surfaces:
 *
 *   1. **Popup** (`html/popup.html`) — the main 380×600 view that owns the
 *      keyring, account list, transfer screen, etc. Opened via
 *      `chrome-extension://<id>/html/popup.html`.
 *   2. **Approval window** (`html/approval.html`) — a *separate*
 *      `chrome.windows.create({ type: 'popup' })` window that appears
 *      whenever a dApp requests an unlock-required action
 *      (`eth_requestAccounts`, `personal_sign`, etc.). The Playwright
 *      context fires a new `page` event when this window opens.
 *
 * Selectors are copied from `wallet/tests/e2e/extension-smoke.test.mjs`,
 * which is the source of truth for popup flows.
 */
import type { BrowserContext, Page } from '@playwright/test';
import type { Eip1193Provider } from 'ethers';

import { getExtensionId } from './extension';

/** Default popup dimensions — mirror `js/config/ui-config.js:POPUP_DIMENSIONS`. */
export const POPUP_WIDTH = 380;
export const POPUP_HEIGHT = 600;

export const SELECTORS = {
  welcomePage: '#welcomePage',
  welcomeCreateWalletBtn: '#welcomeCreateWalletBtn',
  welcomeImportWalletBtn: '#welcomeImportWalletBtn',

  setPasswordPage: '#setPasswordPage',
  setWalletName: '#setWalletName',
  setPasswordBtn: '#setPasswordBtn',
  passwordPromptInput: '#passwordPromptInput',
  passwordPromptConfirm: '#passwordPromptConfirm',
  createWalletTypeTrigger: '#createWalletTypeTrigger',
  createWalletTypeGroup: '#createWalletTypeGroup',

  walletPage: '#walletPage',
  accountAddress: '#accountAddress',
  accountName: '#accountName',
  walletHeaderMenuBtn: '#walletHeaderMenuBtn',
  walletHeaderMenu: '#walletHeaderMenu',
  lockWalletBtn: '#lockWalletBtn',

  // Account switcher (header) + accounts management page.
  accountHeader: '#accountHeader',
  accountDropdownBtn: '#accountDropdownBtn',
  accountSwitcherMenu: '#accountSwitcherMenu',
  accountSwitcherList: '#accountSwitcherList',
  manageAccountsBtn: '#manageAccountsBtn',
  accountsPage: '#accountsPage',
  walletList: '#walletList',
  accountsCreateWalletBtn: '#accountsCreateWalletBtn',
  accountsImportWalletBtn: '#accountsImportWalletBtn',
  createAccountModal: '#createAccountModal',
  newAccountName: '#newAccountName',
  confirmCreateAccount: '#confirmCreateAccount',

  // Account detail page (rename + QR / receive).
  accountDetailPage: '#accountDetailPage',
  accountDetailNameText: '#accountDetailNameText',
  editAccountNameBtn: '#editAccountNameBtn',
  accountDetailNameInput: '#accountDetailNameInput',
  saveAccountNameBtn: '#saveAccountNameBtn',
  accountDetailAddress: '#accountDetailAddress',
  accountDetailQr: '#accountDetailQr',
  copyAccountAddressBtn: '#copyAccountAddressBtn',

  // Activity tab + transaction history.
  activityTab: '#activityTab',
  transactionList: '#transactionList',
  clearTransactionsBtn: '#clearTransactionsBtn',

  // Contacts (address book).
  contactsBtn: '#contactsBtn',
  contactsPage: '#contactsPage',
  contactsList: '#contactsList',
  openAddContactBtn: '#openAddContactBtn',
  contactEditorModal: '#contactEditorModal',
  contactNameInput: '#contactNameInput',
  contactAddressInput: '#contactAddressInput',
  addContactBtn: '#addContactBtn',
  contactSelectorBtn: '#contactSelectorBtn',
  contactMenu: '#contactMenu',

  // Network management page + add/edit form.
  networkManagePage: '#networkManagePage',
  networkAddBtn: '#networkAddBtn',
  networkManageList: '#networkManageList',
  networkFormPage: '#networkFormPage',
  networkNameInput: '#networkNameInput',
  networkRpcInput: '#networkRpcInput',
  networkChainIdInput: '#networkChainIdInput',
  networkSymbolInput: '#networkSymbolInput',
  networkExplorerInput: '#networkExplorerInput',
  saveNetworkBtn: '#saveNetworkBtn',

  // Settings + security modals.
  settingsBtn: '#settingsBtn',
  settingsPage: '#settingsPage',
  changePasswordBtn: '#changePasswordBtn',
  changePasswordModal: '#changePasswordModal',
  oldPasswordInput: '#oldPasswordInput',
  newPasswordInput: '#newPasswordInput',
  confirmNewPasswordInput: '#confirmNewPasswordInput',
  confirmChangePasswordBtn: '#confirmChangePasswordBtn',
  secretDisplayModal: '#secretDisplayModal',
  secretDisplayValue: '#secretDisplayValue',
  confirmSecretDisplayBtn: '#confirmSecretDisplayBtn',

  // Dynamic password-prompt modal (created on demand).
  passwordPromptModal: '#passwordPromptModal',
  passwordPromptClose: '#passwordPromptClose',

  unlockPage: '#unlockPage',
  unlockPassword: '#unlockPassword',
  unlockBtn: '#unlockBtn',
  globalToast: '#globalToast',

  globalWaitingOverlay: '#globalWaitingOverlay',

  transferPage: '#transferPage',
  transferTokenSymbol: '#transferTokenSymbol',
  transferBtn: '#transferBtn',
  recipientAddress: '#recipientAddress',
  amount: '#amount',
  sendBtn: '#sendBtn',

  importPage: '#importPage',
  importMnemonic: '#importMnemonic',
  importPrivateKey: '#importPrivateKey',
  importWalletPassword: '#importWalletPassword',
  importBtn: '#importBtn',
  importAccountName: '#importAccountName',
  privateKeyImportSection: '#privateKeyImportSection',

  // Tron-specific UI surface (added in v1; secp256k1 second-chain support).
  createWalletTypeSelect: '#createWalletTypeSelect',
  createWalletTypeLabel: '#createWalletTypeLabel',
  createWalletTypeMenu: '#createWalletTypeMenu',
  tronCreateWalletFields: '#tronCreateWalletFields',
  tronCreateNetworkTrigger: '#tronCreateNetworkTrigger',
  tronCreateNetworkMenu: '#tronCreateNetworkMenu',
  tronCreateNetworkLabel: '#tronCreateNetworkLabel',
  tronCreateNetworkSelect: '#tronCreateNetworkSelect',
  transferFeeEstimate: '#transferFeeEstimate',

  // Solana-specific UI surface (Tier 3; ed25519 third-chain support).
  solanaCreateNetworkTrigger: '#solanaCreateNetworkTrigger',
  solanaCreateNetworkMenu: '#solanaCreateNetworkMenu',
  solanaCreateNetworkSelect: '#solanaCreateNetworkSelect',

  // Bitcoin-specific UI surface (Tier 3; bip122 UTXO chain, secp256k1 reuse).
  bitcoinCreateNetworkTrigger: '#bitcoinCreateNetworkTrigger',
  bitcoinCreateNetworkMenu: '#bitcoinCreateNetworkMenu',
  bitcoinCreateNetworkSelect: '#bitcoinCreateNetworkSelect',

  // 通用导入页控件（Tier 3 重构后：网络 + 助记词/私钥 switch，代替每链 tab）
  importNetworkTrigger: '#importNetworkTrigger',
  importNetworkMenu: '#importNetworkMenu',
  importNetworkSelect: '#importNetworkSelect',
  importNetworkLabel: '#importNetworkLabel',
  importMethodMnemonicOption: '#importMethodMnemonicOption',
  importMethodPrivateKeyOption: '#importMethodPrivateKeyOption',
  importReferenceGroup: '#importReferenceGroup',
  importReferenceTrigger: '#importReferenceTrigger',
  importReferenceMenu: '#importReferenceMenu',
  importReferenceSelect: '#importReferenceSelect',
  importReferenceLabel: '#importReferenceLabel',
} as const;

/** Open the main popup (380×600) and return the page. */
export async function openPopup(context: BrowserContext, extensionId?: string): Promise<Page> {
  const id = extensionId ?? (await getExtensionId(context));
  const page = await context.newPage();
  await page.setViewportSize({ width: POPUP_WIDTH, height: POPUP_HEIGHT });
  await page.goto(`chrome-extension://${id}/html/popup.html`);
  return page;
}

/** Convenience for typed lookups; returns a Playwright Locator. */
export function byId(page: Page, key: keyof typeof SELECTORS) {
  const sel = SELECTORS[key];
  return page.locator(sel);
}

/**
 * 在导入页选择目标网络（Ethereum / Tron / Solana / Bitcoin），并可选地切到「私钥」方法。
 * 取代旧 6 tab（tronPrivateKeyTab / solanaPrivateKeyTab / bitcoinPrivateKeyTab），
 * 新 UI 是「1 网络下拉 + 1 助记词/私钥 switch」。
 *
 * @param page popup page
 * @param network 网络值：'evm' | 'tron' | 'solana' | 'bitcoin'
 * @param method  'mnemonic' | 'privateKey'（默认 'privateKey'，与旧 import-privatekey 系列 spec 一致）
 */
export async function selectImportNetwork(
  page: Page,
  network: 'evm' | 'tron' | 'solana' | 'bitcoin',
  method: 'mnemonic' | 'privateKey' = 'privateKey',
): Promise<void> {
  await byId(page, 'importNetworkTrigger').click();
  await page.locator(`#importNetworkMenu .network-option[data-network-value="${network}"]`).click();
  if (method === 'privateKey') {
    await byId(page, 'importMethodPrivateKeyOption').click();
  } else {
    await byId(page, 'importMethodMnemonicOption').click();
  }
}

/** Default password + wallet name used by setup helpers. */
export const TEST_PASSWORD = 'E2E-password-2026';
export const TEST_WALLET_NAME = 'E2E Wallet';

/**
 * Create + unlock a fresh wallet in the given context and return the
 * popup page once `#walletPage` is visible. Used by all popup specs
 * that need a ready state without re-implementing the welcome →
 * set-password dance.
 */
export async function createAndUnlockWallet(
  context: BrowserContext,
  extensionId: string,
  options?: { password?: string; walletName?: string },
): Promise<Page> {
  const password = options?.password ?? TEST_PASSWORD;
  const walletName = options?.walletName ?? TEST_WALLET_NAME;
  const popup = await openPopup(context, extensionId);
  await byId(popup, 'welcomePage').waitFor({ state: 'visible' });
  await byId(popup, 'welcomeCreateWalletBtn').click();
  await byId(popup, 'setPasswordPage').waitFor({ state: 'visible' });
  await byId(popup, 'setWalletName').fill(walletName);
  await byId(popup, 'setPasswordBtn').click();
  await byId(popup, 'passwordPromptInput').fill(password);
  await byId(popup, 'passwordPromptConfirm').click();
  await byId(popup, 'walletPage').waitFor({ state: 'visible', timeout: 30_000 });
  return popup;
}

/**
 * Send a message to the extension's service worker from an extension page
 * (popup / approval). The SW's `chrome.runtime.onMessage` handler expects
 * `{ type, data }` and returns the handler's result object.
 *
 * Under parallel/headed load the SW can be cold: a freshly-opened popup
 * posts `sendMessage` before the listener is bound and gets back `undefined`.
 * `sendSw` here retries the message a few times with short backoff before
 * giving up, so callers don't have to special-case the SW-cold-start window.
 */
export async function sendSw<T = unknown>(
  page: Page,
  type: string,
  data: Record<string, unknown> = {},
  opts: { retries?: number; delayMs?: number } = {},
): Promise<T> {
  const retries = opts.retries ?? 5;
  const delayMs = opts.delayMs ?? 250;
  let lastErr: unknown;
  for (let i = 0; i < retries; i++) {
    try {
      const value = await page.evaluate(
        async ({ type, data }) => (globalThis as any).chrome.runtime.sendMessage({ type, data }),
        { type, data },
      );
      if (value !== undefined && value !== null) return value as T;
    } catch (err) {
      lastErr = err;
    }
    await page.waitForTimeout(delayMs);
  }
  // Final attempt — surface its value (possibly still undefined) for caller diagnostics.
  const final = await page.evaluate(
    async ({ type, data }) => (globalThis as any).chrome.runtime.sendMessage({ type, data }),
    { type, data },
  );
  if (final !== undefined && final !== null) return final as T;
  throw new Error(
    `sendSw(${type}) got undefined after ${retries} retries (SW cold start?)` +
      (lastErr ? ` — last error: ${String(lastErr)}` : ''),
  );
}

export interface CustomNetworkSpec {
  chainName: string;
  chainId: string; // hex, e.g. '0x539'
  rpcUrl: string;
  symbol?: string;
  explorer?: string;
  decimals?: number;
}

/**
 * Register a custom network directly through the SW message bus
 * (`ADD_CUSTOM_NETWORK`). This does NOT touch the RPC — it only validates
 * and stores — so it works even when the network's RPC is stubbed/aborted.
 * Returns `{ success, network?, error? }`.
 */
export async function addCustomNetwork(
  popup: Page,
  net: CustomNetworkSpec,
): Promise<{ success: boolean; network?: unknown; error?: string }> {
  return sendSw(popup, 'ADD_CUSTOM_NETWORK', {
    chainName: net.chainName,
    chainId: net.chainId,
    rpcUrl: net.rpcUrl,
    explorer: net.explorer ?? '',
    symbol: net.symbol ?? 'ETH',
    decimals: net.decimals ?? 18,
  });
}

/**
 * Open the transfer page. Entering it calls `prepareTransferSelectors`,
 * which refreshes the network-selector options — so any network registered
 * via {@link addCustomNetwork} after the popup loaded becomes selectable.
 */
export async function openTransferPage(popup: Page): Promise<void> {
  const transferButton = byId(popup, 'transferBtn');
  if (!(await transferButton.isVisible())) {
    // New wallets start on KnowDoGraph, which has no asset-transfer surface.
    // Transaction-flow tests explicitly enter an asset chain before opening
    // the transfer page.
    await switchToEthereumNetwork(popup);
    await transferButton.waitFor({ state: 'visible' });
  }
  await transferButton.click();
  await byId(popup, 'transferPage').waitFor({ state: 'visible' });
}

/** Select Ethereum before a test exercises EVM-specific dApp behavior. */
export async function switchToEthereumNetwork(popup: Page): Promise<void> {
  const switched = await sendSw<{ success?: boolean; error?: string }>(popup, 'SWITCH_NETWORK', {
    networkKey: 'ethereum',
  });
  if (!switched?.success) {
    throw new Error(`Unable to switch to Ethereum: ${switched?.error ?? 'unknown error'}`);
  }
}

/**
 * On the transfer page, open the network selector and pick the option whose
 * `data-value` is `rpcUrl`. Returns the selector locator so callers can
 * assert on the resulting `.network-label`.
 */
export async function pickTransferNetwork(popup: Page, rpcUrl: string) {
  const selector = popup.locator('#transferPage [data-network-selector="true"]').first();
  await selector.locator('.network-trigger').click();
  const option = selector.locator(`.network-option[data-value="${rpcUrl}"]`);
  await option.waitFor({ state: 'visible', timeout: 5_000 });
  await option.click();
  return selector;
}

/**
 * Wait for the next approval window to open, return it.
 *
 * `requestType` filters by the `type=...` query parameter the wallet uses
 * (`connect`, `transaction`, `sign`, `profile`). If omitted, returns the
 * first approval window regardless of type.
 *
 * The approval window has the URL pattern
 * `chrome-extension://<id>/html/approval.html?requestId=...&type=<type>`.
 */
export async function waitForApproval(
  context: BrowserContext,
  extensionId: string,
  options: { requestType?: string; timeout?: number } = {},
): Promise<Page> {
  const { requestType, timeout = 30_000 } = options;

  const approvalPage = await context.waitForEvent('page', {
    predicate: (page) => {
      const url = page.url();
      if (!url.startsWith(`chrome-extension://${extensionId}/html/approval.html`)) return false;
      if (!requestType) return true;
      return new URL(url).searchParams.get('type') === requestType;
    },
    timeout,
  });
  await approvalPage.bringToFront();
  await approvalPage.setViewportSize({ width: POPUP_WIDTH, height: POPUP_HEIGHT });
  await approvalPage.waitForLoadState('domcontentloaded');
  await approvalPage.locator('.request-view:not(.hidden)').first().waitFor({
    state: 'visible',
    timeout,
  });
  return approvalPage;
}

/** Listen before requesting accounts so a fast approval window cannot be missed. */
export async function approveAccountRequest(dapp: Page, extensionId: string): Promise<unknown> {
  const [, accounts] = await Promise.all([
    waitForApproval(dapp.context(), extensionId, { requestType: 'connect' }).then(async approval => {
      await approval.locator('#approveConnect').click({ timeout: 10_000 });
    }),
    dapp.evaluate(async () => {
      try {
        const { ethereum } = globalThis as typeof globalThis & { ethereum: Eip1193Provider };
        return await ethereum.request({ method: 'eth_requestAccounts' });
      } catch (error) {
        // Only expose the EIP-1193 code in reports, never arbitrary provider data.
        const code = (error as { code?: unknown } | null)?.code;
        throw new Error(`eth_requestAccounts rejected (code: ${Number.isInteger(code) ? code : 'unknown'})`);
      }
    }),
  ]);
  return accounts;
}

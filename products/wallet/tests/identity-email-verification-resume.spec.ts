/**
 * Wallet Identity email verification survives closing the extension popup while
 * the user switches to their inbox. The Node API and inbox are deterministic
 * fixtures so this regression never depends on a real mailbox.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import type { BrowserContext, CDPSession } from '@playwright/test';
import { stubPublicEndpoints } from '../helpers/network';
import { createAndUnlockWallet } from '../helpers/popup';
import { selectWalletLanguage } from '../helpers/language';

const NODE_ENDPOINT = 'https://node.yeying.pub';
const MAILBOX_URL = 'http://wallet-mail.test/';
const VERIFICATION_CODE = '418206';
const TEST_PASSWORD = 'E2E-password-2026';

interface ToolbarPopup {
  sessionId: string;
  targetId: string;
  evaluate<T>(expression: string): Promise<T>;
  input(method: string, params: Record<string, unknown>): Promise<void>;
}

async function waitFor<T>(read: () => Promise<T>, accept: (value: T) => boolean, description: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  let lastValue: T;
  do {
    lastValue = await read();
    if (accept(lastValue)) return lastValue;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}. Last value: ${String(lastValue)}`);
}

async function openToolbarPopup(context: BrowserContext, extensionId: string): Promise<{ popup: ToolbarPopup; cdp: CDPSession }> {
  const browser = context.browser();
  if (!browser) throw new Error('Persistent Chromium browser is unavailable');
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  const worker = context.serviceWorkers().find(candidate => candidate.url().includes(extensionId));
  if (!worker) throw new Error('Wallet extension service worker is unavailable');
  const opened = await worker.evaluate(async () => {
    const extensionApi = (globalThis as { chrome?: { action?: { openPopup: () => Promise<void> } } }).chrome;
    if (!extensionApi?.action?.openPopup) throw new Error('Chrome action.openPopup API is unavailable');
    await extensionApi.action.openPopup();
    return true;
  });
  if (!opened) throw new Error('Chrome did not open the toolbar popup');
  const target = await waitFor(async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    return targetInfos.find(item => item.url === `chrome-extension://${extensionId}/html/popup.html` && !item.attached);
  }, Boolean, 'the unattached toolbar popup target');
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target!.targetId, flatten: false });
  let commandId = 0;
  const sendCommand = <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    const id = ++commandId;
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cdp.off('Target.receivedMessageFromTarget', onMessage);
        reject(new Error(`Timed out sending ${method} to toolbar popup`));
      }, 10_000);
      const onMessage = (event: { sessionId: string; message: string }) => {
        if (event.sessionId !== sessionId) return;
        const response = JSON.parse(event.message) as { id?: number; result?: { result?: { value?: T }; exceptionDetails?: { text?: string } }; error?: { message?: string } };
        if (response.id !== id) return;
        clearTimeout(timeout);
        cdp.off('Target.receivedMessageFromTarget', onMessage);
        if (response.error || response.result?.exceptionDetails) {
          reject(new Error(response.error?.message || response.result?.exceptionDetails?.text || `${method} failed`));
        } else {
          resolve(response.result?.result?.value as T);
        }
      };
      cdp.on('Target.receivedMessageFromTarget', onMessage);
      void cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id, method, params }),
      }).catch(error => {
        clearTimeout(timeout);
        cdp.off('Target.receivedMessageFromTarget', onMessage);
        reject(error);
      });
    });
  };
  const popup: ToolbarPopup = {
    targetId: target!.targetId,
    sessionId,
    evaluate: <T>(expression: string) => sendCommand<T>('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    }),
    input: async (method: string, params: Record<string, unknown>) => {
      await sendCommand(method, params);
    },
  };
  await popup.evaluate('document.readyState');
  return { popup, cdp };
}

async function popupClick(popup: ToolbarPopup, selector: string): Promise<void> {
  const point = await popup.evaluate<{ x: number; y: number } | null>(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return null; element.scrollIntoView({ block: 'center', inline: 'center' }); const rect = element.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`);
  if (!point) throw new Error(`Toolbar popup element not found: ${selector}`);
  await popup.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await popup.input('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await popup.input('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
}

async function popupFill(popup: ToolbarPopup, selector: string, value: string): Promise<void> {
  const filled = await popup.evaluate<boolean>(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  if (!filled) throw new Error(`Toolbar popup input not found: ${selector}`);
}

async function popupVisible(popup: ToolbarPopup, selector: string): Promise<boolean> {
  return popup.evaluate<boolean>(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); return !!element && !element.classList.contains('hidden'); })()`);
}

function encodeBase64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function credential(type: string, subject: Record<string, unknown>): string {
  return `${encodeBase64Url({ alg: 'none' })}.${encodeBase64Url({
    iss: 'did:yeying:node:e2e',
    exp: Math.floor(Date.now() / 1000) + 3600,
    vc: { type: ['VerifiableCredential', type], credentialSubject: subject },
  })}.e2e`;
}

test(
  localizedTitle(
    '【钱包身份 / UI 回归】 WL-ID-001 邮箱验证码在关闭弹窗后可继续验证',
    'WL-ID-001: resume Wallet Identity email verification after the popup closes',
  ),
  async ({ recorder }) => {
    test.setTimeout(60_000);
    const ctx = await loadWalletContext();
    const verificationRequests: Array<Record<string, unknown>> = [];
    const confirmations: Array<Record<string, unknown>> = [];
    let inboxCode = '';

    try {
      await stubPublicEndpoints(ctx.context);
      await ctx.context.route(`${NODE_ENDPOINT}/api/v1/public/identity/**`, async route => {
        const url = new URL(route.request().url());
        const body = route.request().postDataJSON() as Record<string, unknown> | null;
        if (url.pathname.endsWith('/account-links/challenge')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ code: 0, data: {
              message: 'wallet-account-link-e2e',
              nonce: 'wallet-account-link-nonce',
              issuedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
            } }),
          });
          return;
        }
        if (url.pathname.endsWith('/account-links/verify')) {
          const address = (body?.account as { address?: string } | undefined)?.address || '';
          const accountCredential = credential('WalletAccountCredential', {
            id: String(body?.identity || ''), chainKey: 'eip155:1', address,
          });
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ code: 0, data: {
              verifiedAt: new Date().toISOString(),
              credential: { credential: accountCredential },
            } }),
          });
          return;
        }
        if (url.pathname.endsWith('/verifications/request')) {
          verificationRequests.push(body || {});
          inboxCode = VERIFICATION_CODE;
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ code: 0, data: {
              verificationId: 'email-verification-e2e-001',
              email: body?.email,
              expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
            } }),
          });
          return;
        }
        if (url.pathname.endsWith('/verifications/confirm')) {
          confirmations.push(body || {});
          const types = Array.isArray(body?.types) ? body.types as string[] : [];
          const credentials = types.map(type => credential(
            `${type[0]?.toUpperCase()}${type.slice(1)}Credential`,
            type === 'email'
              ? { id: String(body?.identity || ''), email: 'wallet-e2e@gmail.com' }
              : type === 'username'
                ? { id: String(body?.identity || ''), username: 'wallet_e2e' }
                : { id: String(body?.identity || ''), avatar: 'https://api.dicebear.com/9.x/identicon/svg?seed=wallet-e2e' },
          ));
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ code: 0, data: { credentials, email: 'wallet-e2e@gmail.com' } }),
          });
          return;
        }
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 404 }) });
      });
      await ctx.context.route(MAILBOX_URL, route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><title>Gmail E2E inbox</title><main><h1>Gmail</h1><p>Wallet verification code</p><output id="verificationCode">${inboxCode}</output></main>`,
      }));

      const setupPopup = await createAndUnlockWallet(ctx.context, ctx.extensionId, { password: TEST_PASSWORD });
      await selectWalletLanguage(setupPopup, 'zh-CN');
      await recorder.step(setupPopup, '测试钱包已创建并解锁');
      await setupPopup.close();
      let { popup, cdp } = await openToolbarPopup(ctx.context, ctx.extensionId);
      await waitFor(() => popupVisible(popup, '#walletPage'), Boolean, 'wallet home in the real toolbar popup');
      await popupClick(popup, '#walletHeaderMenuBtn');
      await waitFor(() => popup.evaluate<boolean>(`!document.querySelector('#walletHeaderMenu')?.classList.contains('hidden')`), Boolean, 'wallet header menu to open');
      await popupClick(popup, '#settingsBtn');
      await waitFor(() => popupVisible(popup, '#settingsPage'), Boolean, 'settings in the toolbar popup');
      await popupClick(popup, '#walletIdentityVerifyBtn');
      await waitFor(() => popupVisible(popup, '#walletIdentityEditPage'), Boolean, 'identity verification form');
      await popupFill(popup, '#walletIdentityEditEndpoint', NODE_ENDPOINT);
      await popupFill(popup, '#walletIdentityEditUsername', 'wallet_e2e');
      await popupFill(popup, '#walletIdentityEditEmail', 'wallet-e2e@gmail.com');
      await popupClick(popup, '#confirmWalletIdentityEditBtn');

      await waitFor(() => popup.evaluate<boolean>(`!!document.querySelector('#passwordPromptInput')`), Boolean, 'wallet password prompt');
      await popupFill(popup, '#passwordPromptInput', TEST_PASSWORD);
      await popupClick(popup, '#passwordPromptConfirm');
      await expect.poll(() => verificationRequests.length).toBe(1);
      await waitFor(() => popupVisible(popup, '#identityInputModal'), Boolean, 'verification-code prompt');

      const inbox = await ctx.context.newPage();
      await inbox.goto(MAILBOX_URL);
      await waitFor(async () => {
        const { targetInfos } = await cdp.send('Target.getTargets');
        return !targetInfos.some(item => item.targetId === popup.targetId);
      }, Boolean, 'Chrome to close the action popup after the inbox tab is opened');
      await expect(inbox.locator('#verificationCode')).toHaveText(VERIFICATION_CODE);
      await recorder.step(inbox, '真实工具栏弹窗已关闭，切换到隔离测试邮箱查看验证码');
      await inbox.close();
      await cdp.detach().catch(() => {});

      ({ popup, cdp } = await openToolbarPopup(ctx.context, ctx.extensionId));
      await waitFor(() => popupVisible(popup, '#settingsPage'), Boolean, 'restored settings page in toolbar popup');
      const restoredState = await popup.evaluate<{ button: string; email: string }>(`(() => ({ button: document.querySelector('#walletIdentityVerifyBtn')?.textContent?.trim() || '', email: document.querySelector('#walletIdentityStatusText')?.textContent || '' }))()`);
      expect(restoredState.button).toBe('继续验证');
      expect(restoredState.email).toContain('wallet-e2e@gmail.com');
      await popupClick(popup, '#walletIdentityVerifyBtn');
      await waitFor(() => popupVisible(popup, '#identityInputModal'), Boolean, 'resumed verification-code prompt');
      await popupFill(popup, '#identityInputValue', VERIFICATION_CODE);
      await popupClick(popup, '#confirmIdentityInputBtn');

      await expect.poll(() => confirmations.length).toBe(1);
      expect(verificationRequests).toHaveLength(1);
      expect(confirmations[0]).toMatchObject({
        verificationId: 'email-verification-e2e-001',
        code: VERIFICATION_CODE,
        types: ['email', 'username', 'avatar'],
      });
      expect(await popupVisible(popup, '#walletIdentityVerifyBtn')).toBe(false);
      const verifiedLabel = await popup.evaluate<string>(`document.querySelector('#walletIdentityStatusIcon')?.getAttribute('aria-label') || ''`);
      expect(verifiedLabel).toBe('已验证');
      await cdp.detach().catch(() => {});
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

/**
 * Real local-source integration for Wallet Identity email verification.
 * Unlike the focused UI regression, this test sends requests to local Node,
 * receives Node's SMTP message in Mailpit, then resumes the actual extension popup.
 */
import { randomBytes } from 'node:crypto';
import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { envFor, test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { createAndUnlockWallet } from '../helpers/popup';
import { selectWalletLanguage } from '../helpers/language';

interface ToolbarPopup {
  sessionId: string;
  targetId: string;
  evaluate<T>(expression: string): Promise<T>;
  input(method: string, params: Record<string, unknown>): Promise<void>;
}

async function waitFor<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  description: string,
): Promise<T> {
  const deadline = Date.now() + 10_000;
  let lastValue: T;
  do {
    lastValue = await read();
    if (accept(lastValue)) return lastValue;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}. Last value: ${String(lastValue)}`);
}

async function openToolbarPopup(
  context: BrowserContext,
  extensionId: string,
): Promise<{ popup: ToolbarPopup; cdp: CDPSession }> {
  const browser = context.browser();
  if (!browser) throw new Error('Persistent Chromium browser is unavailable');
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  const worker = context
    .serviceWorkers()
    .find((candidate) => candidate.url().includes(extensionId));
  if (!worker) throw new Error('Wallet extension service worker is unavailable');
  const opened = await worker.evaluate(async () => {
    const extensionApi = (
      globalThis as { chrome?: { action?: { openPopup: () => Promise<void> } } }
    ).chrome;
    if (!extensionApi?.action?.openPopup)
      throw new Error('Chrome action.openPopup API is unavailable');
    await extensionApi.action.openPopup();
    return true;
  });
  if (!opened) throw new Error('Chrome did not open the toolbar popup');
  const target = await waitFor(
    async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      return targetInfos.find(
        (item) =>
          item.url === `chrome-extension://${extensionId}/html/popup.html` && !item.attached,
      );
    },
    Boolean,
    'the unattached toolbar popup target',
  );
  const { sessionId } = await cdp.send('Target.attachToTarget', {
    targetId: target!.targetId,
    flatten: false,
  });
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
        const response = JSON.parse(event.message) as {
          id?: number;
          result?: { result?: { value?: T }; exceptionDetails?: { text?: string } };
          error?: { message?: string };
        };
        if (response.id !== id) return;
        clearTimeout(timeout);
        cdp.off('Target.receivedMessageFromTarget', onMessage);
        if (response.error || response.result?.exceptionDetails) {
          reject(
            new Error(
              response.error?.message ||
                response.result?.exceptionDetails?.text ||
                `${method} failed`,
            ),
          );
        } else {
          resolve(response.result?.result?.value as T);
        }
      };
      cdp.on('Target.receivedMessageFromTarget', onMessage);
      void cdp
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch((error) => {
          clearTimeout(timeout);
          cdp.off('Target.receivedMessageFromTarget', onMessage);
          reject(error);
        });
    });
  };
  const popup: ToolbarPopup = {
    targetId: target!.targetId,
    sessionId,
    evaluate: <T>(expression: string) =>
      sendCommand<T>('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      }),
    input: async (method: string, params: Record<string, unknown>) => {
      await sendCommand(method, params);
    },
  };
  await popup.evaluate('document.readyState');
  return { popup, cdp };
}

async function popupClick(popup: ToolbarPopup, selector: string): Promise<void> {
  const point = await popup.evaluate<{ x: number; y: number } | null>(
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return null; element.scrollIntoView({ block: 'center', inline: 'center' }); const rect = element.getBoundingClientRect(); return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; })()`,
  );
  if (!point) throw new Error(`Toolbar popup element not found: ${selector}`);
  await popup.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await popup.input('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  });
  await popup.input('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
  });
}

async function popupFill(popup: ToolbarPopup, selector: string, value: string): Promise<void> {
  const filled = await popup.evaluate<boolean>(
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.value = ${JSON.stringify(value)}; element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`,
  );
  if (!filled) throw new Error(`Toolbar popup input not found: ${selector}`);
}

async function popupVisible(popup: ToolbarPopup, selector: string): Promise<boolean> {
  return popup.evaluate<boolean>(
    `(() => { const element = document.querySelector(${JSON.stringify(selector)}); return !!element && !element.classList.contains('hidden'); })()`,
  );
}

function isLoopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname.toLowerCase());
}

// Mailpit lists verification codes in subjects as well as message bodies.
// Only retain named steps, never the inbox, an extension screen or a trace.
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

async function readMailpitCode(inbox: Page, email: string): Promise<string> {
  // The recipient is generated once per attempt. Never open an unrelated
  // message, even if Mailpit is receiving mail from other tests concurrently.
  const search = inbox.getByPlaceholder('Search mailbox');
  await search.fill(`to:${email}`);
  await search.press('Enter');
  await inbox.waitForURL(
    (url) => url.pathname.endsWith('/search') && url.searchParams.get('q') === `to:${email}`,
  );
  const message = inbox.locator('a.message').filter({ hasText: email });
  await expect(message).toHaveCount(1, { timeout: 30_000 });
  await message.click();
  await inbox.locator('#nav-plain-text-tab').click();
  const body = inbox.locator('#nav-plain-text .text-view');
  await expect(body).toBeVisible();
  // Do not include body text or the code in an assertion failure.
  const code = (await body.innerText()).match(/\b\d{6}\b/)?.[0];
  if (!code) throw new Error('The delivered email has no visible verification code');
  return code;
}

test(
  localizedTitle(
    '【钱包身份 / 本地源码集成】 WL-ID-002 通过 Node SMTP 和 Mailpit 查收验证码后继续验证',
    'WL-ID-002: receive local Node email in Mailpit and resume verification in Wallet',
  ),
  async () => {
    test.setTimeout(120_000);
    test.skip(process.env.TESTER_LOCAL_SOURCE_MODE !== '1', 'Requires Tester local-source mode');
    test.skip(process.env.TEST_ENV !== 'local', 'Requires TEST_ENV=local');
    const nodeEnv = envFor('node');
    const nodeUrl = nodeEnv.NODE_API_URL ?? nodeEnv.baseURL;
    test.skip(
      !nodeUrl || !isLoopback(new URL(nodeUrl!).hostname),
      'Requires a loopback local Node API',
    );
    const mailpitUrl = (nodeEnv.MAILPIT_URL?.trim() || 'http://127.0.0.1:8025').replace(/\/+$/, '');
    test.skip(!isLoopback(new URL(mailpitUrl).hostname), 'Requires a loopback Mailpit instance');

    const api = await (await import('@playwright/test')).request.newContext({ baseURL: nodeUrl });
    let ctx: Awaited<ReturnType<typeof loadWalletContext>> | undefined;
    let inbox: Page | undefined;
    let cdp: CDPSession | undefined;
    try {
      const health = await api.get('/api/v1/public/health').catch(() => null);
      test.skip(!health?.ok(), 'Local Node API is unavailable');
      const mailpitHealth = await api.get(`${mailpitUrl}/api/v1/info`).catch(() => null);
      test.skip(!mailpitHealth?.ok(), 'Local Mailpit is unavailable');

      const email = `wallet-e2e-${randomBytes(10).toString('hex')}@example.test`;
      const username = `wallet_${randomBytes(6).toString('hex')}`;
      const nodeEndpoint = nodeUrl!.replace(/\/+$/, '');
      const password = 'E2E-password-2026';
      ctx = await loadWalletContext();
      await stubPublicEndpoints(ctx.context);

      const setupPopup = await createAndUnlockWallet(ctx.context, ctx.extensionId, { password });
      await selectWalletLanguage(setupPopup, 'zh-CN');
      await setupPopup.close();
      let opened = await openToolbarPopup(ctx.context, ctx.extensionId);
      let popup = opened.popup;
      cdp = opened.cdp;
      await waitFor(
        () => popupVisible(popup, '#walletPage'),
        Boolean,
        'wallet home in toolbar popup',
      );
      await popupClick(popup, '#walletHeaderMenuBtn');
      await waitFor(
        () =>
          popup.evaluate<boolean>(
            `!document.querySelector('#walletHeaderMenu')?.classList.contains('hidden')`,
          ),
        Boolean,
        'wallet menu',
      );
      await popupClick(popup, '#settingsBtn');
      await waitFor(() => popupVisible(popup, '#settingsPage'), Boolean, 'wallet settings');
      await popupClick(popup, '#walletIdentityVerifyBtn');
      await waitFor(() => popupVisible(popup, '#walletIdentityEditPage'), Boolean, 'identity form');
      await popupFill(popup, '#walletIdentityEditEndpoint', nodeEndpoint);
      await popupFill(popup, '#walletIdentityEditUsername', username);
      await popupFill(popup, '#walletIdentityEditEmail', email);
      await popupClick(popup, '#confirmWalletIdentityEditBtn');
      await waitFor(
        () => popup.evaluate<boolean>(`!!document.querySelector('#passwordPromptInput')`),
        Boolean,
        'wallet password prompt',
      );
      await popupFill(popup, '#passwordPromptInput', password);
      await popupClick(popup, '#passwordPromptConfirm');
      await waitFor(
        () => popupVisible(popup, '#identityInputModal'),
        Boolean,
        'Node verification request to complete',
      );

      inbox = await ctx.context.newPage();
      await inbox.goto(`${mailpitUrl}/`);
      await waitFor(
        async () => {
          const { targetInfos } = await cdp!.send('Target.getTargets');
          return !targetInfos.some((item) => item.targetId === popup.targetId);
        },
        Boolean,
        'Chrome to close the action popup when switching to Mailpit',
      );
      const code = await test.step('在 Mailpit 搜索收件人并打开本次验证邮件', () =>
        readMailpitCode(inbox!, email));
      await inbox.close();
      inbox = undefined;
      await cdp.detach().catch(() => {});
      cdp = undefined;

      opened = await openToolbarPopup(ctx.context, ctx.extensionId);
      popup = opened.popup;
      cdp = opened.cdp;
      await waitFor(
        () => popupVisible(popup, '#settingsPage'),
        Boolean,
        'restored wallet settings',
      );
      const state = await popup.evaluate<{ button: string; email: string }>(
        `(() => ({ button: document.querySelector('#walletIdentityVerifyBtn')?.textContent?.trim() || '', email: document.querySelector('#walletIdentityStatusText')?.textContent || '' }))()`,
      );
      expect(state.button).toBe('继续验证');
      expect(state.email.includes(email)).toBe(true);
      await popupClick(popup, '#walletIdentityVerifyBtn');
      await waitFor(
        () => popupVisible(popup, '#identityInputModal'),
        Boolean,
        'resumed Node verification transaction',
      );
      await popupFill(popup, '#identityInputValue', code);
      await popupClick(popup, '#confirmIdentityInputBtn');
      await waitFor(
        () =>
          popup.evaluate<boolean>(
            `document.querySelector('#walletIdentityVerifyBtn')?.classList.contains('hidden')`,
          ),
        Boolean,
        'wallet to show verified identity status',
      );
      expect(await popupVisible(popup, '#walletIdentityVerifyBtn')).toBe(false);
      expect(
        await popup.evaluate<string>(
          `document.querySelector('#walletIdentityStatusIcon')?.getAttribute('aria-label') || ''`,
        ),
      ).toBe('已验证');
    } finally {
      await inbox?.close().catch(() => {});
      await cdp?.detach().catch(() => {});
      await api.dispose();
      if (ctx) await teardownWalletContext(ctx);
    }
  },
);

import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { localizedTitle } from '../../../shared/title';
import { test, expect, envFor } from '../fixtures';
import type { Envelope } from '../helpers/auth';

const spaURL = () => envFor('social')['SOCIAL_WEB_URL'];

// The QR contains a live login request. Keep it out of retained artifacts.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test(localizedTitle("【SPA 登录界面(钱包 / 通行证) / E2E】 SO-UI-011 二维码登录状态轮询成功后跳转聊天页", "SO-UI-011 QR-login polling success redirects to chat"), async ({ page }) => {
  const workerPath = process.env.SOCIAL_PASSPORT_PHONE_WORKER?.trim();
  test.skip(!workerPath, 'SOCIAL_PASSPORT_PHONE_WORKER is required for mobile passport approval');
  const socialURL = spaURL();
  test.skip(!socialURL, 'SOCIAL_WEB_URL not configured');
  test.setTimeout(135_000);
  if (!workerPath || !isAbsolute(workerPath)) throw new Error('Mobile worker path must be absolute');

  await page.goto(`${socialURL}/#/login`);
  const [session] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/identity/login/session'),
    page.locator('.login-mode-switch-box').click(),
  ]);
  const payload = (await session.json()) as Envelope<{ verifyUrl: string }>;
  if (!session.ok() || payload.code !== 200 || !payload.data?.verifyUrl) {
    throw new Error('Social did not create a passport login session');
  }
  const qr = page.locator('.login-qrcode-image');
  await expect(qr).toBeVisible({ timeout: 15_000 });
  const png = (await qr.screenshot()).toString('base64');

  await Promise.all([
    test.step('Android scans and approves the QR', async () => {
      await new Promise<void>((resolve, reject) => {
        const worker = spawn(process.execPath, [workerPath], {
          stdio: ['pipe', 'pipe', 'pipe'],
          signal: AbortSignal.timeout(110_000),
          windowsHide: true,
        });
        let status = '';
        let diagnostic = '';
        worker.stdout.setEncoding('utf8');
        worker.stdout.on('data', chunk => { status = (status + chunk).slice(-4096); });
        worker.stderr.setEncoding('utf8');
        worker.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
        worker.stdin.on('error', reject);
        worker.on('error', reject);
        worker.on('close', code => {
          const stages = new Set(status.split(/\r?\n/));
          if (code === 0 && ['QR_DECODED', 'PASSKEY_APPROVED', 'SOCIAL_CALLBACK_ACCEPTED'].every(stage => stages.has(stage))) {
            resolve();
          } else {
            const nodeError = diagnostic.match(/^NODE_APPROVAL_DENIED (IDENTITY_[A-Z0-9_]{3,80})\r?$/m)?.[1];
            const phoneError = diagnostic.match(/^ANDROID_PASSPORT_FAILED: (start scanner|read QR pixels on Android|complete Passkey and verify approval|deliver Social login callback)(?: \((Test vault locked|Appium (?:GET|POST) failed \([0-9]{3}\))\))?\r?$/m);
            const phase = stages.has('PASSKEY_APPROVED') ? 'Social callback' : stages.has('QR_DECODED') ? 'Node Passkey approval' : 'Android QR scan';
            const reason = nodeError || phoneError?.[2] || phoneError?.[1];
            reject(new Error(reason ? `${phase} failed (${reason})` : `${phase} failed`));
          }
        });
        worker.stdin.end(JSON.stringify({ png, verifyURL: payload.data.verifyUrl }));
      });
    }),
    test.step('Social opens the chat and loads the signed-in user', async () => {
      const profile = await page.waitForResponse(response => response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/user/self', { timeout: 115_000 });
      expect(profile.ok()).toBe(true);
      expect(((await profile.json()) as Envelope<unknown>).code).toBe(200);
      await expect(page).toHaveURL(/#\/home\/chat$/);
      await expect(page.locator('.navi-bar')).toBeVisible();
    }),
  ]);
});

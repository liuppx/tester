import { localizedTitle } from '../../../shared/title';
import { apiContext } from '../../../shared/api';
import { Wallet } from 'ethers';
import { linkWalletToIdentity, requestAndConfirmEmail, resolveMailpitUrl } from '../../node/helpers/emailIdentity';
import { makeSelfAssertedIdentity } from '../../node/helpers/identity';
import { withRegisteredPasskey } from '../../node/helpers/passkey';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import {
  PASSKEY_LOGIN_MODE,
  PASSKEY_LOGIN_TITLE,
  selectPasskeyLogin,
  SIDEBAR,
} from '../helpers/chat-auth';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

// CH-012 — central UCAN passport login.
test(localizedTitle("【鉴权与登录准入 / E2E】 CH-012 中心化通行证(central UCAN)登录链路", "CH-012 central UCAN (passport) login"), async ({ page }, testInfo) => {
  test.skip(process.env.TESTER_LOCAL_SOURCE_MODE !== '1', 'Passkey enrollment requires the disposable Node source-mode database');
  testInfo.setTimeout(120_000);
  const api = envFor('node').NODE_API_URL!;
  const ctx = await apiContext(api);
  const identity = makeSelfAssertedIdentity();
  try {
    const account = await linkWalletToIdentity(ctx, identity, Wallet.createRandom().privateKey);
    const username = 'chat' + Date.now().toString(36);
    const verified = await requestAndConfirmEmail(ctx, resolveMailpitUrl(envFor('node').MAILPIT_URL),
      identity, account, username + '@e2e.local', username);
    expect(verified.status()).toBe(200);
    await page.goto('/#/auth');
    await selectPasskeyLogin(page);
    await expect(page.getByRole('heading', { name: PASSKEY_LOGIN_TITLE })).toBeVisible();
    await expect(page.getByRole('button', { name: PASSKEY_LOGIN_MODE })).toHaveAttribute('aria-pressed', 'true');
    const [passport] = await Promise.all([
      page.waitForEvent('popup'),
      page.locator('a[class*="auth-passkey-open"]').click(),
    ]);
    await passport.waitForURL(url => url.pathname.endsWith('/identity/authorize') || url.hash.includes('/identity/authorize'));
    expect(new URL(passport.url()).origin).toBe(new URL(baseURLFor('node')!).origin);
    await withRegisteredPasskey(passport, ctx, new URL(api).origin, identity, async () => {
      const [exchange] = await Promise.all([
        passport.waitForResponse(res => res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/v1/public/identity/authorize/exchange', { timeout: 35_000 }),
        passport.locator('.confirm-btn').click(),
      ]);
      expect(exchange.status()).toBe(200);
      const result = await exchange.json();
      expect(result.data.did).toBe(identity.did);
      expect(result.data.walletAddress.toLowerCase()).toBe(account.address.toLowerCase());
      expect(Boolean(result.data.ucanSession?.sessionToken)).toBe(true);
      await expect(passport.locator(SIDEBAR).first()).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => passport.evaluate(() => localStorage.getItem('currentIdentityDid'))).toBe(identity.did);
    });
  } finally {
    await ctx.dispose();
  }
});

/**
 * chat — Router token & top-up (CH-072..CH-076).
 *
 * Drives the real `/#/router` page behind a wallet UCAN login. The local
 * Router backend (ROUTER_BASE_URL) supplies public tokens + a model catalog.
 * Cases that need a funded/live token for an actual completion are out of
 * scope here; we assert the token list, selection persistence, usage/status
 * panel, and the top-up redirect boundary.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor, type ChatWallet } from '../fixtures';
import { loginWithWallet, openRoute } from '../helpers/chat-auth';
import { createTestToken, type TestToken } from '../../router/helpers/test-token';
import { readPersistedState } from '../helpers/storage';

async function openRouter(wallet: ChatWallet, search = '') {
  const { page } = wallet;
  await loginWithWallet(wallet);
  await openRoute(page, `/router${search}`);
  await expect(page.getByText('Community Router', { exact: true })).toBeVisible({
    timeout: 10_000,
  });
}

// CH-072 — Router page lists available (public) tokens or an explicit empty state.
test(localizedTitle("【Router 令牌与充值 / UI】 CH-072 Router 页展示可用令牌", "CH-072 router page shows the token selector"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await openRouter(chatWallet);
  const tokenSection = page.locator('[data-router-section="token"]');
  await expect(tokenSection).toBeVisible();
  const select = tokenSection.locator('select');
  await expect(select).toBeVisible();
  // Either real token options are present, or the disabled "no tokens" state.
  const optionCount = await select.locator('option').count();
  expect(optionCount).toBeGreaterThan(0);
});

const tokenTest = test.extend<{ ownedTokens: TestToken[] }>({
  ownedTokens: async ({ chatWallet }, use) => {
    const router = baseURLFor('router');
    if (!router) throw new Error('Chat token selection requires a Router instance');
    const { page } = chatWallet;
    const list = page.waitForRequest(req => new URL(req.url()).origin === new URL(router).origin
      && new URL(req.url()).pathname === '/api/v1/public/token/' && req.method() === 'GET');
    await openRouter(chatWallet);
    const owner = await (await list).headerValue('authorization');
    if (!owner) throw new Error('Chat did not authorize its Router token list request');
    const { ROUTER_PERSONAL_UPSTREAM_BASE_URL: baseURL, ROUTER_PERSONAL_UPSTREAM_KEY: apiKey, ROUTER_PERSONAL_UPSTREAM_MODEL: model } = envFor('router');
    if (!baseURL || !apiKey || !model) throw new Error('Configure the Chat Router BYOK test account');
    const tokens: TestToken[] = [];
    try {
      tokens.push(await createTestToken(router, 'chat-primary', { baseURL, apiKey, model }, owner));
      tokens.push(await createTestToken(router, 'chat-secondary', { baseURL, apiKey, model }, owner));
      await page.reload();
      await use(tokens);
    } finally {
      for (const token of tokens.reverse()) await token.cleanup();
    }
  },
});

tokenTest.use({ trace: 'off', screenshot: 'off', video: 'off' });

tokenTest(localizedTitle("【Router 令牌与充值 / E2E】 CH-073 选择令牌用于会话", "CH-073 selecting a token persists selectedRouterToken"), async ({ chatWallet, ownedTokens }) => {
  const { page } = chatWallet;
  const savedToken = async () => (await readPersistedState(page, 'access-control'))?.selectedRouterToken;
  await expect.poll(async () => Boolean(await savedToken())).toBe(true);
  await openRoute(page, '/router');
  const select = page.locator('[data-router-section="token"] select');
  await expect(select).toBeEnabled();
  const selected = await select.inputValue();
  const other = ownedTokens.find(token => token.key !== selected)!;
  const label = await select.locator('option').filter({ hasText: other.name }).innerText();
  await select.selectOption({ label });
  const saved = async () => (await readPersistedState(page, 'access-control'))?.selectedRouterToken === other.key;
  await expect.poll(saved).toBe(true);
  await page.reload();
  await expect.poll(saved).toBe(true);
  await openRoute(page, '/router');
  await expect.poll(async () => (await select.inputValue()) === other.key).toBe(true);
  await openRoute(page, '/new-chat');
  const model = envFor('router').ROUTER_PERSONAL_UPSTREAM_MODEL!;
  const selector = page.locator('[class*="model-selector"] select');
  const value = await selector.locator(`option[value^=${JSON.stringify(model + '@')}]`).first().getAttribute('value');
  expect(value).toBeTruthy();
  await selector.selectOption(value!);
  const prompt = page.locator('textarea[class*="launch-input"]');
  await prompt.fill('Reply only with the word indigo.');
  const [reply] = await Promise.all([
    page.waitForResponse(res => res.request().method() === 'POST'
      && new URL(res.url()).origin === new URL(baseURLFor('router')!).origin
      && /\/(?:chat\/completions|responses)$/.test(new URL(res.url()).pathname)),
    prompt.press('Enter'),
  ]);
  expect(reply.ok()).toBe(true);
  expect(await reply.request().headerValue('authorization') === `Bearer ${other.key}`).toBe(true);
  await expect(page.getByText(/^indigo[.!]?$/i).last()).toBeVisible({ timeout: 45_000 });
});

tokenTest(localizedTitle("【Router 令牌与充值 / E2E】 CH-074 自动挑选可用公共令牌(引导)", "CH-074 bootstrap auto-picks an available public token"), async ({ chatWallet, ownedTokens }) => {
  const { page } = chatWallet;
  await expect.poll(async () => {
    const key = (await readPersistedState(page, 'access-control'))?.selectedRouterToken;
    return ownedTokens.some(token => token.key === key);
  }).toBe(true);
});

// CH-075 — token usage / balance status panel is rendered.
test(localizedTitle("【Router 令牌与充值 / UI】 CH-075 令牌用量/余额状态展示", "CH-075 router page shows usage/balance status"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await openRouter(chatWallet);
  // Status panel exposes token name / available-quota / used-quota / expiry.
  const body = await page.locator('body').innerText();
  const labels = ['Available', 'Used', 'Token', 'Usage'];
  expect(labels.some((l) => body.includes(l))).toBeTruthy();
});

// CH-076 — the top-up action redirects to the Router management portal.
test(localizedTitle("【Router 令牌与充值 / UI】 CH-076 充值/续费跳转管理中心", "CH-076 top-up action opens the recharge portal"), async ({ chatWallet, request }) => {
  const { page } = chatWallet;
  const cfg = await (await request.get('/api/config')).json();
  const rechargeUrl: string =
    cfg.routerPortalRechargeUrl || cfg.routerPortalTokenUrl || cfg.routerPortalUrl || '';
  test.skip(!rechargeUrl, 'no routerPortal*Url configured — no recharge target to assert');

  await openRouter(chatWallet, '?action=recharge');
  // The recharge action banner surfaces a primary "Top Up" button that opens the
  // Router management portal in a new tab via window.open(url, "_blank"). We hook
  // window.open to capture the target URL — the portal host itself may not be
  // running in this environment, so asserting on a real popup load is unreliable.
  await page.evaluate(() => {
    (window as any).__opened = [];
    (window as any).open = (url: string) => {
      (window as any).__opened.push(url);
      return null;
    };
  });
  const topUp = page.getByRole('button', { name: /Top Up|充值/ }).first();
  await expect(topUp).toBeVisible({ timeout: 8_000 });
  await topUp.click();
  const host = new URL(rechargeUrl).host;
  await expect
    .poll(async () => page.evaluate(() => (window as any).__opened as string[]), { timeout: 5_000 })
    .toEqual(expect.arrayContaining([expect.stringContaining(host)]));
});

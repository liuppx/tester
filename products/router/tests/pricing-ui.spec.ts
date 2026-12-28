import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor, routerWebURLFor } from '../fixtures';
import { seedWalletSession } from '../helpers/session';

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

// RT-UI-024 (P2)
test(localizedTitle("【pricing ui / UI】 定价页面展示套餐卡片或无套餐空状态", "the pricing page shows package cards or the empty state"), async ({ page, baseURL, recorder }) => {
  skipIfNoService();
  test.skip(!envFor('router')['ROUTER_WALLET_PRIVATE_KEY'], 'ROUTER_WALLET_PRIVATE_KEY not configured');
  await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
  await seedWalletSession(page, baseURL!, envFor('router')['ROUTER_WALLET_PRIVATE_KEY']!);

  await page.goto(`${baseURL}/workspace/service/pricing`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#pricing-package-section')).toBeVisible({ timeout: 15_000 });

  const cards = page.locator('.router-package-purchase-card');
  const emptyState = page.getByText(/No purchasable packages|暂无可购买套餐/);
  await expect
    .poll(async () => (await cards.count()) > 0 || (await emptyState.isVisible()), {
      timeout: 15_000,
    })
    .toBe(true);

  const hasCards = (await cards.count()) > 0;
  const card = cards.first();
  const hasValidPackageSurface = hasCards
    ? (await card.locator('.router-package-purchase-card-title').isVisible()) &&
      (await card.locator('.router-package-purchase-price').isVisible())
    : await emptyState.isVisible();
  expect(hasValidPackageSurface).toBe(true);

  if (hasCards) {
    await recorder.step(page, '套餐购买页展示套餐卡片');
  } else {
    await recorder.step(page, '套餐购买页展示无可购套餐的空状态');
  }
});

test(localizedTitle(
  '【余额与兑换码 / UI】 RT-UI-025 工作台显示账户余额、总额度、已用和剩余额度',
  'RT-UI-025 the workspace shows credits, total, used and remaining quota',
), async ({ page, baseURL }) => {
  skipIfNoService();
  test.skip(!envFor('router').ROUTER_WALLET_PRIVATE_KEY, 'Router wallet is required');
  await page.goto(baseURL!);
  await seedWalletSession(page, baseURL!);
  await page.evaluate(() => localStorage.setItem('topup_display_currency', 'USD'));
  const [overview] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/v1/public/user/quota/overview'),
    page.goto('/workspace/topup'),
  ]);
  const body = await overview.json();
  expect(body.success).toBe(true);
  await page.getByText(/^(完整数值|Exact)$/).click();
  for (const [value, label] of [
    [body.data.total_amount, /总额度|Total Quota/i],
    [body.data.used_amount, /已用额度|Used Quota/i],
    [body.data.remaining_amount, /剩余额度|Remaining Quota/i],
    [body.data.balance.current_amount, /账户余额|Credits/i],
  ] as const) {
    const card = page.locator('.router-quota-summary-item').filter({ hasText: label });
    expect(Number.isSafeInteger(value)).toBe(true);
    const amount = await page.evaluate((n: number) => Math.abs(n).toLocaleString(), value);
    await expect(card.locator('.router-topup-amount-trigger')).toHaveText(`${value < 0 ? '-' : ''}Ɏ${amount}`);
  }
});

test(
  localizedTitle(
    '【额度 / UI】 RT-UI-046 中文额度简写与精确查看',
    'RT-UI-046 Chinese quota display toggles compact and exact amounts',
  ),
  async ({ page }) => {
    test.skip(!routerWebURLFor(), 'Router web URL not configured');
    const user = { id: 'demo', username: 'demo', role: 1, token: 'fixture' };
    await page.addInitScript((value) => {
      localStorage.setItem('user', JSON.stringify(value));
      localStorage.setItem('i18nextLng', 'zh');
    }, user);
    const amounts = {
      total_amount: 3_000_000_000,
      used_amount: 300_870_699,
      remaining_amount: 2_699_129_301,
    };
    const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
    await page.route('**/api/v1/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let data: unknown = [];
      if (path.endsWith('/status'))
        data = { system_name: 'Router', logo: '/logo.png', footer_html: '' };
      if (path.endsWith('/user/self')) data = user;
      if (path.endsWith('/quota/overview'))
        data = {
          ...amounts,
          balance: { current_amount: amounts.remaining_amount },
          package: { remaining_amount: 0 },
        };
      if (path.endsWith('/quota/cards'))
        data = {
          items: [
            { ...amounts, id: 'balance', kind: 'topup', status: 'active', name: '测试充值' },
            {
              id: 'count',
              kind: 'package',
              status: 'active',
              metric: 'request_count',
              name: '次数套餐',
              package: { period_limit: 20000 },
              total_amount: 20000,
              used_amount: 5000,
              remaining_amount: 15000,
            },
          ],
        };
      if (path.endsWith('/user/dashboard'))
        data = [{ Day: today, charge_amount: amounts.remaining_amount, PromptTokens: 250, CompletionTokens: 75 }];
      if (path.endsWith('/billing/currencies'))
        data = [{ code: 'USD', charge_rate: 1_000_000 }];
      await route.fulfill({ json: { success: true, data } });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/workspace/topup');
    const nav = page.locator('.router-admin-nav-menu');
    await expect(nav.getByText('令牌', { exact: true })).toBeVisible();
    await expect(nav.getByText(/API Token|模型报价|比较报价/i)).toHaveCount(0);
    const remaining = page.locator('.router-quota-summary-item').filter({ hasText: '剩余额度' });
    const balance = page.locator('.router-quota-card').filter({ hasText: '测试充值' });
    const count = page.locator('.router-quota-card').filter({ hasText: '次数套餐' });
    const plan = page.locator('.router-quota-summary-item').filter({ hasText: '今日套餐剩余' });
    const total = page.locator('.quota-calendar-total strong');
    const units = page.locator('.quota-calendar-controls');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [mode, amount] of [
        ['简写', 'Ɏ26.99亿'],
        ['完整数值', 'Ɏ2,699,129,301'],
      ] as const) {
        await page.getByText(mode, { exact: true }).click();
        await expect(remaining.locator('.router-topup-amount-trigger')).toHaveText(amount);
        await expect(plan.locator('.router-topup-amount-trigger')).toHaveText('Ɏ0');
        await expect(balance.locator('.router-quota-card-primary strong')).toHaveText(amount);
        await expect(total).toHaveText(amount);
        await expect(count).toContainText(/15,?000 次/);
        await expect(count).not.toContainText(/Ɏ|YYC/);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
      }
      await units.getByText('美元', { exact: true }).click();
      await expect(total).toHaveText('2,699.129301 美元');
      await units.getByText('模型词元', { exact: true }).click();
      await expect(total).toHaveText('325 模型词元');
      await units.getByText('YYC', { exact: true }).click();
      await expect(total).toHaveText('Ɏ2,699,129,301');
    }
  },
);

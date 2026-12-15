/**
 * router — top-up order-creation boundary (NO real payment).
 *
 * Stub plans, order creation and order status. A pending order opens about:blank.
 * Payment confirmation and credit fulfillment are separate states. Use another
 * amount on the fulfilled order to catch clients reusing the plan estimate.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor } from '../fixtures';

import { seedWalletSession } from '../helpers/session';

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

test(localizedTitle("【令牌、充值与余额 / UI】 充值区分付款、预计到账和实际到账（模拟订单）", "top-up separates payment, estimated credits and fulfilled credits (stubbed orders)"), async ({
  page,
  baseURL,
  recorder,
}) => {
  skipIfNoService();
  const env = envFor('router');
  test.skip(!env['ROUTER_WALLET_PRIVATE_KEY'], 'ROUTER_WALLET_PRIVATE_KEY not configured');

  // A synthetic plan so at least one 立即充值 card renders regardless of the
  // account's real catalogue.
  await page.route('**/api/v1/public/user/topup/plans*', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        message: '',
        data: [
          {
            id: 'e2e-plan',
            group_id: 'e2e-group',
            group_name: 'E2E Group A',
            name: 'E2E 充值套餐',
            amount: 10,
            amount_currency: 'CNY',
            quota_amount: 10,
            quota_currency: 'USD',
            credit_amount: 5000000,
            validity_days: 0,
            supported_models: [],
          },
          {
            id: 'e2e-unavailable',
            group_id: 'e2e-group',
            name: 'E2E 缺少折算汇率',
            amount: 20,
            amount_currency: 'CNY',
            quota_amount: 20,
            quota_currency: 'EUR',
          },
        ],
      }),
    });
  });

  // Stub the order creation so no real payment gateway is touched. Pending
  // status + about:blank redirect keeps the flow on the redirect branch.
  let orderPostCount = 0;
  let orderBody: Record<string, unknown> = {};
  await page.route('**/api/v1/public/user/topup/orders', async route => {
    orderPostCount += 1;
    orderBody = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        message: '',
        data: {
          id: 'e2e-order',
          transaction_id: 'e2e-tx',
          status: 'pending',
          redirect_url: 'about:blank',
          created_at: 0,
        },
      }),
    });
  });

  const order = { id: 'e2e-order', business_type: 'balance_topup', yyc_version: 1, quota: 2375001, display_credit_amount: 4750002 };
  await page.route('**/api/v1/public/user/topup/orders/e2e-order', route =>
    route.fulfill({ json: { success: true, data: { ...order, status: 'paid' } } }),
  );
  await page.route('**/api/v1/public/user/topup/orders/e2e-order/refresh', route =>
    route.fulfill({ json: { success: true, data: { ...order, status: 'fulfilled' } } }),
  );

  await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
  await seedWalletSession(page, baseURL!, env['ROUTER_WALLET_PRIVATE_KEY']!);

  await page.goto(`${baseURL}/workspace/service/pricing`, { waitUntil: 'domcontentloaded' });

  const cards = page.locator('.router-balance-topup-card');
  const card = cards.filter({ hasText: 'E2E 充值套餐' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.router-balance-group')).toHaveText('E2E Group A');
  await expect(card.locator('.router-balance-topup-payline')).toContainText('CNY 10.00');
  await expect(card.locator('.router-balance-topup-quota')).toHaveText('5,000,000 YYC');
  const unavailable = cards.filter({ hasText: 'E2E 缺少折算汇率' });
  await expect(unavailable.getByRole('button', { name: /立即充值|Top Up Now/ })).toBeDisabled();
  await recorder.step(page, '核对付款金额、预计到账的 YYC 和不可购买档位');

  // Click 立即充值 → the app opens a popup first, then POSTs the order.
  const [popup, orderRes] = await Promise.all([
    page.waitForEvent('popup', { timeout: 15_000 }),
    page.waitForResponse(
      r =>
        r.url().includes('/api/v1/public/user/topup/orders') && r.request().method() === 'POST',
      { timeout: 15_000 },
    ),
    card.getByRole('button', { name: /立即充值|Top Up Now/ }).click(),
  ]);

  // Boundary assertions: popup opened, order POST fired with the right body,
  // stubbed order came back pending. No real payment beyond this point.
  expect(popup).toBeTruthy();
  expect(orderPostCount).toBe(1);
  expect(orderBody['business_type']).toBe('balance_topup');
  expect(orderBody['plan_id']).toBe('e2e-plan');
  expect(orderRes.ok()).toBe(true);
  await recorder.step(page, '已创建订单并打开支付弹窗（到下单边界为止）');

  await popup.close().catch(() => {});
  const result = page.locator('.router-topup-return-page');
  await expect(result.getByText(/支付成功|Payment successful/)).toBeVisible();
  await expect(result).not.toContainText(/已到账|Credits added/);
  await result.getByRole('button', { name: /重新同步|Re-sync/ }).click();
  await expect(result.getByText(/已到账|Credits added/)).toContainText('4,750,002 YYC');
  await recorder.step(page, '核对实际到账的 YYC 取自已完成订单');
});

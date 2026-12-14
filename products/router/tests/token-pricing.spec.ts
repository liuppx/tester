import type { Page } from '@playwright/test';
import { apiContext } from '../../../shared/api';
import { withResponsesFixture } from '../helpers/responses-fixture';
import { successful } from '../helpers/test-channel';
import { localizedTitle } from '../../../shared/title';
import { test, expect, routerWebURLFor } from '../fixtures';

async function installPriceFixtures(page: Page) {
  const user = { id: 'pricing-fixture', username: 'pricing-user', role: 1, token: 'fixture-token' };
  await page.addInitScript((value) => {
    localStorage.setItem('user', JSON.stringify(value));
    localStorage.setItem('i18nextLng', 'zh');
  }, user);
  const offer = {
    id: 'offer-fixture',
    offer_id: 'offer-fixture',
    service_id: 'service-fixture',
    model: 'fixture-text-model',
    publisher_display_name: 'Fixture Publisher',
    service_name: 'Fixture Channel',
    status: 'draft',
    scope: 'public',
    currency: 'USD',
    input_price_micros: 300_000,
    output_price_micros: 1_200_000,
  };
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/status'))
      data = { system_name: 'Router', wallet_login: true, quota_per_unit: 500_000 };
    if (path.endsWith('/user/self')) data = user;
    if (path.endsWith('/model-services/offers') || path.endsWith('/publisher/offers'))
      data = [offer];
    if (path.endsWith('/publisher/profile'))
      data = { id: 'publisher', status: 'active', display_name: 'Fixture Publisher' };
    if (path.endsWith('/publisher/services'))
      data = [
        {
          id: 'service-fixture',
          name: 'Fixture Channel',
          status: 'ready',
          models: [{ model: offer.model }],
        },
      ];
    await route.fulfill({ json: { success: true, data } });
  });
}

test(
  localizedTitle(
    '【Token 计价 / UI】 PRC-UI-001 目录按美元每百万 Token 展示微美元报价',
    'PRC-UI-001 offer discovery displays USD per million tokens',
  ),
  async ({ page, baseURL }) => {
    test.skip(!routerWebURLFor(), 'Router web URL not configured');
    await installPriceFixtures(page);
    await page.goto(`${baseURL}/workspace/community-services`);
    const row = page.getByRole('row').filter({ hasText: 'fixture-text-model' });
    await expect(
      row.getByRole('cell', { name: '0.3 USD / 百万 Token', exact: true }),
    ).toBeVisible();
    await expect(
      row.getByRole('cell', { name: '1.2 USD / 百万 Token', exact: true }),
    ).toBeVisible();
  },
);

test(
  localizedTitle(
    '【Token 计价 / UI】 PRC-UI-002 报价编辑回显美元并按微美元精确提交',
    'PRC-UI-002 offer editing roundtrips USD and micro-USD',
  ),
  async ({ page, baseURL }) => {
    test.skip(!routerWebURLFor(), 'Router web URL not configured');
    await installPriceFixtures(page);
    await page.goto(`${baseURL}/workspace/channels?tab=supply`);
    await page.getByRole('tab', { name: '报价', exact: true }).click();
    await page
      .getByRole('row')
      .filter({ hasText: 'fixture-text-model' })
      .getByRole('button', { name: /编\s*辑/ })
      .click();
    const dialog = page.getByRole('dialog');
    const prices = dialog.getByRole('spinbutton');
    await expect(prices.nth(0)).toHaveValue('0.300000');
    await expect(prices.nth(1)).toHaveValue('1.200000');
    await prices.nth(0).fill('0.000001');
    await prices.nth(1).fill('1.234567');
    const requestPromise = page.waitForRequest(
      (request) =>
        request.method() === 'PUT' &&
        new URL(request.url()).pathname.endsWith('/publisher/offers/offer-fixture'),
    );
    await dialog.getByRole('button', { name: /保\s*存/ }).click();
    const payload = (await requestPromise).postDataJSON() as Record<string, unknown>;
    expect(payload.input_price_micros).toBe(1);
    expect(payload.output_price_micros).toBe(1_234_567);
    expect(payload).not.toHaveProperty('input_price_usd');
    expect(payload).not.toHaveProperty('output_price_usd');
  },
);

test('PRC-API-001 拒绝千 Token 主价与分项且保留原渠道模型', async () => {
  test.skip(process.env.ROUTER_RESPONSES_E2E_ENABLED !== 'true', 'Requires a disposable Router');
  await withResponsesFixture(async ({ routerURL, primaryChannelID, adminToken }) => {
    const api = await apiContext(routerURL, { Authorization: `Bearer ${adminToken}` });
    const path = `/api/v1/admin/channel/${primaryChannelID}/models`;
    const read = async () =>
      successful<{ items: Array<Record<string, unknown>> }>(await api.get(path), 'Read models');
    try {
      const before = await read();
      expect(before.items.length).toBeGreaterThan(0);
      for (const override of [
        { price_unit: 'per_1k_tokens' },
        {
          price_unit: 'per_1m_tokens',
          price_components: [{ component: 'text_cache_read', price_unit: 'per_1k_tokens' }],
        },
      ]) {
        const response = await api.put(path, {
          data: { channel_models: [{ ...before.items[0], input_price: 13, ...override }] },
        });
        expect(await response.json()).toMatchObject({
          success: false,
          message: expect.stringContaining('per_1m_tokens'),
        });
        expect((await read()).items).toEqual(before.items);
      }
    } finally {
      await api.dispose();
    }
  });
});

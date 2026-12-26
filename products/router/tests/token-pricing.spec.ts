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
  const catalog = [offer, { ...offer, offer_id: 'second', service_name: 'Second Channel' }];
  const writes: unknown[] = [];
  let pinned: { model: string; offer_id: string } | undefined;
  const pinsPath = '/api/v1/public/community-offer-routing/model-routes';
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path.endsWith('/status'))
      data = { system_name: 'Router', wallet_login: true, logo: '/logo.png', footer_html: '' };
    if (path.endsWith('/user/self')) data = user;
    if (path.endsWith('/model-services/offers')) data = catalog;
    if (path.endsWith('/publisher/offers')) data = [offer];
    if (path === pinsPath) {
      if (route.request().method() === 'PUT') {
        pinned = route.request().postDataJSON();
        writes.push(pinned);
      }
      data = pinned ? [pinned] : [];
    }
    if (path.startsWith(`${pinsPath}/`) && route.request().method() === 'DELETE') {
      writes.push(path);
      pinned = undefined;
    }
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
  return { catalog, writes, pinsPath };
}

test(
  localizedTitle(
    '【模型计价 / UI】 PRC-UI-001 比较每百万词元报价，固定、更换和解除来源',
    'PRC-UI-001 compare USD per million tokens, pin, replace and unpin offers',
  ),
  async ({ page, baseURL }) => {
    test.skip(!routerWebURLFor(), 'Router web URL not configured');
    const { catalog, writes, pinsPath } = await installPriceFixtures(page);
    await page.goto(`${baseURL}/workspace/channels?tab=routes`);
    await page.getByRole('button', { name: '比较报价' }).click();
    await expect(page.getByText('美元 / 百万词元', { exact: true })).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: 'Fixture Channel' });
    await expect(row.getByRole('cell', { name: '0.3', exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: '1.2', exact: true })).toBeVisible();
    const dialog = page.getByRole('dialog');
    const pin = row.getByRole('button', { name: '固定来源' });
    await pin.click();
    await expect(dialog).toContainText('账户余额');
    await expect(dialog).toContainText('不会自动切换');
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toHaveLength(0);
    await pin.click();
    await dialog.getByRole('button', { name: '固定来源' }).click();
    await expect(row.getByText('已固定')).toBeVisible();
    expect(writes).toEqual([{ model: 'fixture-text-model', offer_id: 'offer-fixture' }]);
    const second = page.getByRole('row').filter({ hasText: 'Second Channel' });
    await second.getByRole('button', { name: '更换来源' }).click();
    await dialog.getByRole('button', { name: '更换来源' }).click();
    await expect(second.getByText('已固定')).toBeVisible();
    expect(writes[1]).toEqual({ model: 'fixture-text-model', offer_id: 'second' });
    catalog.length = 0;
    await page.getByRole('button', { name: '路由策略' }).click();
    const unpin = page.getByRole('button', { name: '解除固定' });
    await unpin.click();
    await dialog.getByRole('button', { name: '解除固定' }).click();
    await expect(unpin).toHaveCount(0);
    expect(writes[2]).toBe(`${pinsPath}/fixture-text-model`);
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

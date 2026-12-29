import { localizedTitle } from '../../../shared/title';
import { expect, routerWebURLFor, test } from '../fixtures';

const groupID = 'group-price-fixture';
const modelName = 'model-price-fixture';
const group = { id: groupID, name: '价格验收分组', enabled: true, description: '' };

test(
  localizedTitle(
    'PRC-UI-003 管理员在分组页面保存并重新读取模型 YYC 售价',
    'PRC-UI-003 admin saves and reloads a group model YYC price',
  ),
  async ({ page }) => {
    test.skip(!routerWebURLFor(), 'ROUTER_WEB_URL not configured');

    const user = {
      id: 'group-price-admin-fixture',
      username: 'group-price-admin',
      role: 10,
      token: 'group-price-admin-fixture-token',
    };
    let pricing = {
      input_price: 12,
      output_price: 34,
      price_unit: 'per_1m_tokens',
      price_components: [] as Array<Record<string, unknown>>,
    };
    let savedPayload: Record<string, unknown> | undefined;

    await page.addInitScript((profile) => {
      localStorage.setItem('user', JSON.stringify(profile));
      localStorage.setItem('i18nextLng', 'zh');
    }, user);

    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      let data: unknown = [];

      if (path === '/api/v1/public/status') {
        data = { system_name: 'Router', logo: '/logo.png', footer_html: '' };
      } else if (path === '/api/v1/public/user/self') {
        data = user;
      } else if (path === `/api/v1/admin/group/${groupID}` && method === 'GET') {
        data = group;
      } else if (path === `/api/v1/admin/group/${groupID}/channels` && method === 'GET') {
        data = [
          {
            id: 'channel-price-fixture',
            name: '价格验收渠道',
            status: 1,
            bound: true,
            priority: 10,
          },
        ];
      } else if (path === `/api/v1/admin/group/${groupID}/models` && method === 'GET') {
        data = {
          items: [
            {
              model: modelName,
              provider: 'openai',
              enabled: true,
              pricing_configured: true,
              ...pricing,
              channels: [
                {
                  channel_id: 'channel-price-fixture',
                  channel_name: '价格验收渠道',
                  channel_status: 1,
                  upstream_model: modelName,
                  cost_ready: true,
                },
              ],
            },
          ],
        };
      } else if (
        path === `/api/v1/admin/group/${groupID}/models/${modelName}/pricing` &&
        method === 'PUT'
      ) {
        savedPayload = request.postDataJSON() as Record<string, unknown>;
        pricing = {
          input_price: Number(savedPayload.input_price),
          output_price: Number(savedPayload.output_price),
          price_unit: String(savedPayload.price_unit),
          price_components: Array.isArray(savedPayload.price_components)
            ? (savedPayload.price_components as Array<Record<string, unknown>>)
            : [],
        };
      }

      await route.fulfill({ json: { success: true, data } });
    });

    await page.goto(`/admin/group/detail/${groupID}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '模型', exact: true }).click();
    const modelRow = page.locator('tr').filter({ hasText: modelName });
    await expect(modelRow).toBeVisible();

    await modelRow.getByRole('button', { name: '编辑售价' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`设置 ${modelName} 售价`);
    const prices = dialog.getByRole('spinbutton');
    await expect(prices).toHaveCount(2);
    await expect(prices.nth(0)).toHaveValue('12.000000');
    await expect(prices.nth(1)).toHaveValue('34.000000');
    await prices.nth(0).fill('56');
    await prices.nth(1).fill('78');
    await dialog.getByRole('button', { name: /确\s*认/ }).click();

    await expect(dialog).toHaveCount(0);
    expect(savedPayload).toMatchObject({
      input_price: 56,
      output_price: 78,
      price_unit: 'per_1m_tokens',
      price_components: [],
    });
    await expect(modelRow).toContainText('Ɏ56');
    await expect(modelRow).toContainText('Ɏ78');
    await expect(modelRow).toContainText('输入');
    await expect(modelRow).toContainText('输出');

    await modelRow.getByRole('button', { name: '编辑售价' }).click();
    const reopenedDialog = page.getByRole('dialog');
    await expect(reopenedDialog.getByRole('spinbutton').nth(0)).toHaveValue('56.000000');
    await expect(reopenedDialog.getByRole('spinbutton').nth(1)).toHaveValue('78.000000');
  },
);

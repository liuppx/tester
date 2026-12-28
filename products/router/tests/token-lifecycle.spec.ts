/**
 * router — API token create → verify → delete loop (mutating flow).
 *
 * Fills the workspace create-token form and submits a real request to
 * `POST /api/v1/public/token/`. The outcome depends on the account:
 *
 *   - Funded account (has available models): the token is created, appears in
 *     the list, and is deleted in `finally` — a full idempotent loop.
 *   - Unfunded account: the backend gates creation with "当前账号暂无可用模型…"
 *     (models require a purchase/top-up, which is the external-payment
 *     boundary we don't cross). We then assert the request was well-formed
 *     and reached that gate — the create flow is proven wired to the boundary.
 *
 * Either way the assertions are honest about what happened. Naming uses the
 * `e2e-tok-<ts>` prefix.
 *
 * The form gets both model availability and the required group order from
 * the same response. Preserve entitlements even when enabling the submit
 * button on an account that has no models.
 *
 * Selectors verified against router `web/src/pages/Token/**` +
 * `web/src/components/TokensTable.jsx`. Labels follow the browser locale.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import { seedWalletSession } from '../helpers/session';

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

test(localizedTitle("【令牌、充值与余额 / API】 通过工作区创建 API 令牌，然后将其删除", "create an API token through the workspace, then delete it"), async ({
  page,
  baseURL,
  request,
  recorder,
}) => {
  skipIfNoService();
  const env = envFor('router');
  test.skip(!env['ROUTER_WALLET_PRIVATE_KEY'], 'ROUTER_WALLET_PRIVATE_KEY not configured');

  const ts = Date.now();
  const tokenName = `e2e-tok-${ts}`;
  let createdId = '';
  let groupIds: string[] = [];
  await page.route('**/api/v1/public/user/models/available*', async route => {
    const response = await route.fetch();
    const payload = await response.json();
    expect(response.ok()).toBe(true);
    expect(payload.success).toBe(true);
    const sources: { group_id?: string }[] = payload.sources ?? [];
    groupIds = [...new Set(sources.map(source => source.group_id?.trim() ?? '').filter(Boolean))];
    // The default group order excludes a user's private channels.
    const items: { sources?: { source_type: string }[] }[] = payload.items ?? [];
    const personalOnly = items.length > 0 && items.every(item =>
      item.sources?.length && item.sources.every(source => source.source_type === 'personal_provider'),
    );
    if (!payload.data?.length || personalOnly) {
      payload.data = [...(payload.data ?? []), 'e2e-placeholder'];
    }
    await route.fulfill({ response, json: payload });
  });

  await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
  const session = await seedWalletSession(page, baseURL!, env['ROUTER_WALLET_PRIVATE_KEY']!);

  try {
    // --- Open the create-token page ----------------------------------------
    await page.goto(`${baseURL}/workspace/token`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /新增令牌|Add API Token/ }).click();

    const nameInput = page.getByPlaceholder(/请输入名称|Please enter name/);
    await nameInput.waitFor({ state: 'visible', timeout: 15_000 });
    await nameInput.fill(tokenName);
    const spendingLimit = page.locator('.router-token-quota-field').filter({
      hasText: /剩余消费限额|Remaining spending limit/i,
    });
    await expect(spendingLimit.locator('.router-section-input-unit-dropdown')).toHaveText('YYC');
    await spendingLimit.getByRole('spinbutton').fill('812345');
    await recorder.step(page, `填写令牌名称 ${tokenName}`);

    // --- Confirm → real POST /token/ ---------------------------------------
    const [createRes] = await Promise.all([
      page.waitForResponse(
        r => r.url().includes('/api/v1/public/token/') && r.request().method() === 'POST',
        { timeout: 20_000 },
      ),
      page.getByRole('button', { name: /^确\s*认$|^Confirm$/ }).click(),
    ]);

    const createBody = (await createRes.json()) as {
      success?: boolean;
      message?: string;
      data?: { id?: string };
    };
    if (createBody.success) createdId = String(createBody.data?.id ?? '');

    // The UI must have wired the typed name into the request body regardless
    // of the backend's decision.
    const requestBody = createRes.request().postDataJSON();
    expect(requestBody).toMatchObject({
      name: tokenName,
      remaining_amount: 812345,
      unlimited_quota: false,
    });
    expect(requestBody.group_route_order).toEqual(expect.arrayContaining(groupIds));
    expect(requestBody).not.toHaveProperty('remain_quota');

    if (createBody.success) {
      // Funded account → full create → verify → delete loop.
      expect(createBody.data).not.toHaveProperty('remain_quota');
      expect(createBody.data).not.toHaveProperty('used_quota');
      expect(createdId).not.toBe('');

      // The one-time key card (title from token.created.title, i18n-driven → follows
      // the app language, so match zh/en) confirms the create.
      await expect(
        page.getByRole('heading', { name: /令牌已创建|API Token created/ }),
      ).toBeVisible({ timeout: 15_000 });
      await recorder.step(page, '令牌已创建');

      // Back to the list → the new token row is present.
      await page.goto(`${baseURL}/workspace/token`, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('.router-list-table')).toBeVisible({ timeout: 15_000 });
      await expect(
        page.locator('.router-list-table .ant-table-row', { hasText: tokenName }).first(),
      ).toBeVisible({ timeout: 15_000 });
      await recorder.step(page, '令牌出现在列表');
    } else {
      // Unfunded account → backend gates creation on available models, which
      // require a purchase/top-up (the external-payment boundary). The create
      // flow is verified wired up to that gate; nothing was written.
      expect(createBody.message ?? '').toMatch(/暂无可用模型|available model|购买套餐|top.?up/i);
      test.info().annotations.push({
        type: 'boundary',
        description: 'account has no available models; token create verified to backend gate only',
      });
      await recorder.step(page, '创建到达后端模型门槛（未下发令牌）');
    }
  } finally {
    // Delete via the real API (Bearer only) so the run leaves nothing behind.
    if (createdId) {
      const deleted = await request.delete(`/api/v1/public/token/${createdId}`, {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (!deleted.ok() || !(await deleted.json()).success) {
        throw new Error('Could not remove the temporary Router token');
      }
    }
  }
});

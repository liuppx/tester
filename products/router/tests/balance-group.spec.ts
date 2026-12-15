import type { APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { Wallet } from 'ethers';
import { apiContext } from '../../../shared/api';
import { localizedTitle } from '../../../shared/title';
import { expect, baseURLFor, envFor } from '../fixtures';
import { acquireAdminToken, loginWithWallet } from '../helpers/auth';
import { seedWalletSession } from '../helpers/session';
import { test } from '../helpers/topup-catalog';

const topup = '/api/v1/public/user/topup';
const groups = '/api/v1/admin/group/';
const plans = '/api/v1/admin/topup/plan';
const codes = '/api/v1/admin/redemption';

async function result(response: Promise<APIResponse>, success = true) {
  const res = await response;
  expect(res.ok(), new URL(res.url()).pathname).toBe(true);
  const body = await res.json();
  expect(body.success, body.message).toBe(success);
  return body.data;
}

// The catalog fixture verifies a local, disposable database and a loopback
// redirect cashier. Its database owns the immutable orders and redeemed code.
test(
  localizedTitle(
    '【余额归属 / API 与 UI】 RT-BAL-001 档位改组、兑换归档与原组恢复',
    'RT-BAL-001 balance ownership across plan changes, code archival and group recovery',
  ),
  async ({ catalog, page, baseURL, recorder }) => {
    // eslint-disable-next-line playwright/no-skipped-test -- Never exercise payment callbacks outside the disposable fixture.
    test.skip(!catalog, 'Requires the disposable local Router checkout fixture');
    test.setTimeout(120_000);
    const api = baseURLFor('router')!;
    const key = Wallet.createRandom().privateKey;
    const wallet = await loginWithWallet(api, key);
    const root = await acquireAdminToken(api);
    expect(wallet.userId).not.toBe(root.userId);
    const admin = await apiContext(api, { Authorization: `Bearer ${root.token}` });
    const user = await apiContext(api, { Authorization: `Bearer ${wallet.token}` });
    const name = `balance-${randomUUID().slice(0, 8)}`;
    const createGroup = (suffix: string) =>
      result(
        admin.post(groups, {
          data: { name: `${name}-${suffix}`, channel_ids: [], models: [] },
        }),
      );
    const summary = () => result(user.get(`${topup}/balance/summary`));
    const lots = () => result(user.get(`${topup}/balance/lots`));
    const transactions = () => result(user.get(`${topup}/balance/transactions`));
    try {
      const a = await createGroup('A');
      const b = await createGroup('B');
      const enableA = (enabled: boolean) =>
        result(
          admin.put(groups, {
            data: { id: a.id, name: a.name, enabled },
          }),
        );
      const plan = {
        name,
        group_id: a.id,
        amount: 1,
        amount_currency: 'CNY',
        quota_amount: 1000000,
        quota_currency: 'YYC',
        enabled: true,
        public_visible: true,
      };
      await result(admin.post(plans, { data: { ...plan, group_id: '' } }), false);
      const { id } = await result(admin.post(plans, { data: plan }));
      const grant = () =>
        admin.post(`/api/v1/admin/user/${wallet.userId}/topup/grant`, {
          data: { plan_id: id },
        });
      const order = () =>
        result(
          user.post(`${topup}/orders`, {
            data: { business_type: 'balance_topup', plan_id: id },
          }),
        );
      await result(
        user.post(`${topup}/orders`, {
          data: { business_type: 'balance_topup', amount: 1, quota: 1000000 },
        }),
        false,
      );
      const giftA = await result(grant());
      const pendingA = await order();
      const [code] = await result(
        admin.post(`${codes}/`, {
          data: { name, count: 1, entitlement_product_id: id },
        }),
      );
      await result(admin.put(plans, { data: { ...plan, id, group_id: b.id } }));
      const pendingB = await order();
      expect(pendingB.id).not.toBe(pendingA.id);
      const giftB = await result(grant());
      const payA = () =>
        result(
          user.post('/api/v1/public/topup/callback', {
            headers: { 'X-Topup-Callback-Token': catalog!.callbackToken },
            data: { order_id: pendingA.id, status: 'paid' },
          }),
        );
      const payments = await Promise.all([payA(), payA()]);
      for (const payment of payments) expect(payment.status).toBe('fulfilled');
      await result(user.post(`${topup}/orders/${pendingB.id}/cancel`));
      const redeemed = await result(user.post(topup, { data: { code } }));
      const codeID = redeemed.redemption_id;
      expect(redeemed.group_id).toBe(a.id);
      const before = await lots();
      expect(before.total).toBe(4);
      for (const [source, group] of [
        [giftA.id, a.id],
        [giftB.id, b.id],
        [pendingA.id, a.id],
        [codeID, a.id],
      ]) {
        expect(before.items).toContainEqual(
          expect.objectContaining({
            source_id: source,
            group_id: group,
            group_status: 'enabled',
            remaining_amount: 1000000,
          }),
        );
      }
      const original = await summary();
      expect(original.total_balance_amount).toBe(4000000);
      expect(original.groups).toHaveLength(2);
      expect(original.groups).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ group_id: a.id, available_amount: 3000000 }),
          expect.objectContaining({ group_id: b.id, available_amount: 1000000 }),
        ]),
      );

      const ledger = await transactions();
      expect(ledger.total).toBe(4);
      await result(admin.delete(`${codes}/${codeID}`), false);
      await result(
        admin.put(`${codes}/?status_only=true`, { data: { id: codeID, status: 1 } }),
        false,
      );
      const archive = () => result(admin.post(`${codes}/${codeID}/archive`));
      await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
      await seedWalletSession(page, baseURL!, envFor('router').ROUTER_ADMIN_PRIVATE_KEY);
      await page.goto(`${baseURL}/admin/redemption?q=${name}`);
      const row = page.getByRole('row').filter({ hasText: name });
      await expect(row.getByRole('button', { name: /归档|Archive/ })).toBeVisible();
      await expect(row.getByRole('button', { name: /删除|Delete|启用|Enable/ })).toHaveCount(0);
      const archived = page.waitForResponse((res) => {
        const pathname = new URL(res.url()).pathname;
        return (
          res.request().method() === 'POST' &&
          pathname.startsWith(`${codes}/`) &&
          pathname.endsWith('/archive')
        );
      });
      await row.getByRole('button', { name: /归档|Archive/ }).click();
      await page.locator('.ant-popconfirm .ant-btn-primary').click();
      const archivedResponse = await archived;
      expect(archivedResponse.ok()).toBe(true);
      expect((await archivedResponse.json()).success).toBe(true);
      await expect(row).toHaveCount(0);
      await archive();
      const detail = await result(admin.get(`${codes}/${codeID}`));
      expect(detail.status).toBe(3);
      expect(detail.archived_at).toBeGreaterThan(0);
      expect(await result(admin.get(`${codes}/search?keyword=${name}`))).toEqual([]);
      await result(user.post(topup, { data: { code } }), false);
      expect(await transactions()).toEqual(ledger);
      expect(await lots()).toEqual(before);

      await enableA(false);
      const paused = await summary();
      expect(paused.total_balance_amount).toBe(original.total_balance_amount);
      expect(paused.groups).toContainEqual(
        expect.objectContaining({
          group_id: a.id,
          group_status: 'disabled',
          remaining_amount: 3000000,
          available_amount: 0,
        }),
      );
      await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
      await seedWalletSession(page, baseURL!, key);
      await page.goto(`${baseURL}/workspace/topup`, { waitUntil: 'domcontentloaded' });
      const groupA = page.locator('.router-quota-group-row').filter({ hasText: a.name });
      await expect(groupA).toContainText(/原分组已停用|Original group disabled/);
      await expect(page.locator('.router-quota-card').filter({ hasText: a.name })).toHaveCount(3);
      await recorder.step(page, '核对停用分组的保留余额与原始批次');
      await enableA(true);
      expect(await summary()).toEqual(original);
      await page.reload();
      await expect(groupA.locator('strong')).toBeVisible();
      await page.locator('.router-quota-card').filter({ hasText: a.name }).first().click();
      await expect(
        page.locator('.router-quota-detail-grid .router-balance-group').filter({ hasText: a.name }),
      ).toBeVisible();
      await recorder.step(page, '核对原组恢复和批次归属');
    } finally {
      await Promise.all([admin.dispose(), user.dispose()]);
    }
  },
);

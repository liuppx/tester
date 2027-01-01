import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localizedTitle } from '../../../shared/title';

const cases = [
  [
    '003',
    'Recovery',
    'Node 漏通知后只充值一次，退款订单不发放额度',
    'Cashier recovery credits once and withholds refunded orders',
  ],
  ['004', 'Resume', '下单响应丢失后找回同一笔交易', 'Recover one checkout after response loss'],
  [
    '005',
    'Early',
    '回调早于建单响应和跨日补查均只履约一次',
    'Early and cross-day payment confirmation fulfill once',
  ],
  ['006', 'Conflict', '交易归属和金额冲突阻止错误履约', 'Reject conflicting payment evidence'],
  [
    '007',
    'Cancel',
    '取消、过期和付款竞争时保留真实结果',
    'Cancel and expire without losing payments',
  ],
  [
    '008',
    'Check',
    '跨实例合并查单并恢复过期租约',
    'Coalesce order checks and reclaim expired leases',
  ],
  ['009', 'Refund', '退款只累计一次并保护履约', 'Deduplicate refunds and guard fulfillment'],
  [
    '010',
    'Renew',
    '套餐续费去重与时长累计',
    'Deduplicate renewals and accumulate entitlement time',
  ],
  ['011', 'Audit', '新订单履约核对与差异恢复', 'Audit order grants and resolve differences'],
  ['012', 'GatewayAudit', 'Node 商户明细双向核对', 'Reconcile Node merchant records both ways'],
];

test('FIN-E2E-008 支付返回页和订单详情自动轮询只读本地订单', async ({ page, baseURL }) => {
  test.skip(!baseURL, 'ROUTER_WEB_URL not configured');
  test.setTimeout(60_000);
  const user = { id: 'cashier-test', username: 'cashier', role: 1, status: 1 };
  await page.addInitScript((profile) => {
    const expires = Date.now() + 3600_000;
    const token = `header.${btoa(JSON.stringify({ exp: Math.floor(expires / 1000) }))}.signature`;
    localStorage.setItem('wallet_token', token);
    localStorage.setItem('wallet_token_expires_at', new Date(expires).toISOString());
    localStorage.setItem('user', JSON.stringify({ ...profile, token }));
  }, user);
  await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
  await page.route('**/api/v1/public/user/self', (route) =>
    route.fulfill({ json: { success: true, data: user } }),
  );
  const methods: string[] = [];
  await page.route('**/api/v1/public/user/topup/orders/fin008**', (route) => {
    methods.push(route.request().method());
    const data = {
      id: 'fin008',
      status: 'created',
      business_type: 'balance_topup',
      currency: 'CNY',
      amount: 1,
    };
    return route.fulfill({ json: { success: true, data } });
  });
  for (const [path, name] of [
    ['/workspace/topup/return?order=fin008', /重新同步|Re-sync/],
    ['/workspace/topup/orders/fin008', /同步支付状态|Sync Payment Status/],
  ] as const) {
    methods.length = 0;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const sync = page.getByRole('button', { name });
    await expect(sync).toBeEnabled({ timeout: 15_000 });
    const initial = methods.length;
    await expect
      .poll(() => methods.length, { timeout: 10_000, intervals: [5200, 500] })
      .toBeGreaterThan(initial);
    const polled = methods.length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => methods.length, { timeout: 2000 }).toBeGreaterThan(polled);
    expect(methods.every((method) => method === 'GET')).toBeTruthy();
    await expect(page.getByRole('button', { name: /继续支付|Continue Payment/ })).toHaveCount(0);
    await sync.click();
    await expect.poll(() => methods.filter((method) => method === 'POST').length).toBe(1);
  }
});

test('FIN-E2E-011 管理员查看履约核对差异与原订单', async ({ page, baseURL }) => {
  test.skip(!baseURL, 'ROUTER_WEB_URL not configured');
  const user = { id: 'audit-admin', username: 'auditor', role: 10, status: 1, token: 'test-token' };
  await page.addInitScript((profile) => {
    localStorage.setItem('user', JSON.stringify(profile));
    localStorage.setItem('i18nextLng', 'zh');
  }, user);
  await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
  await page.route('**/api/v1/public/user/self', (route) =>
    route.fulfill({ json: { success: true, data: user } }),
  );
  await page.route('**/api/v1/admin/flow/payment/audit**', (route) => {
    const resolved = new URL(route.request().url()).searchParams.get('status') === 'resolved';
    return route.fulfill({
      json: {
        success: true,
        data: {
          summary: { from_at: 1798646400, through: 1798732800, checked_at: 1798733160, orders: 4 },
          open: 1,
          total: 1,
          items: [
            {
              order_id: resolved ? 'fin-resolved' : 'fin-open',
              reason: 'credit_count',
              evidence: '1 / 0',
              detected_at: 1798733160,
              resolved_at: resolved ? 1798733200 : 0,
            },
          ],
        },
      },
    });
  });
  await page.goto('/admin/finance?tab=records&flow=audit');
  await expect(page.getByRole('link', { name: 'fin-open' })).toBeVisible();
  await page.getByText('已恢复', { exact: true }).first().click();
  await page.getByRole('link', { name: 'fin-resolved' }).click();
  await expect(page).toHaveURL(/\/admin\/entitlement\/topup\/payment\/fin-resolved/);
});

test('FIN-E2E-012 管理员能够查看 Node 独有交易与 Router 订单差异', async ({ page, baseURL }) => {
  test.skip(!baseURL, 'ROUTER_WEB_URL not configured');
  const user = { id: 'audit-admin', username: 'auditor', role: 10, status: 1, token: 'test-token' };
  await page.addInitScript((profile) => {
    localStorage.setItem('user', JSON.stringify(profile));
    localStorage.setItem('i18nextLng', 'zh');
  }, user);
  await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
  await page.route('**/api/v1/public/user/self', (route) =>
    route.fulfill({ json: { success: true, data: user } }),
  );
  await page.route('**/api/v1/admin/flow/payment/audit**', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          summary: { enabled_at: 1798646400, from_at: 1798646400, through: 1798732800, checked_at: 1798733160 },
          merchant_audit: {
            transaction: { id: 'transaction', enabled_at: 1798646400, through: 1798732800, checked_at: 1798733160, failed_at: 0 },
            refund: { id: 'refund', enabled_at: 1798646400, through: 1798732800, checked_at: 0, failed_at: 0 },
          },
          open: 2,
          total: 2,
          items: [
            { order_id: '', resource_type: 'transaction', record_id: 'node-trade-only', reason: 'node_only_transaction', evidence: 'Node transaction has no matching Router order', detected_at: 1798733160, resolved_at: 0 },
            { order_id: 'router-order-only', resource_type: 'transaction', record_id: 'node-trade-missing', reason: 'router_transaction_missing_node', evidence: 'Router trade is absent from Node', detected_at: 1798733160, resolved_at: 0 },
          ],
        },
      },
    }),
  );
  await page.goto('/admin/finance?tab=records&flow=audit');
  const transactionScan = page.locator('.ant-tag').filter({ hasText: '交易明细' });
  const refundScan = page.locator('.ant-tag').filter({ hasText: '退款明细' });
  await expect(transactionScan).toContainText('已检查');
  await expect(refundScan).toContainText('待检查');
  await expect(page.getByText('node-trade-only', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'node-trade-only' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'router-order-only' })).toBeVisible();
  await expect(page.getByText('Node 有交易，Router 无订单', { exact: true })).toBeVisible();
});

async function paymentSource(project: 'router' | 'node', marker: string) {
  const variable = `${project.toUpperCase()}_REPO_PATH`;
  const checkout = process.env[variable]?.trim();
  if (!checkout && process.env.TESTER_LOCAL_SOURCE_MODE === '1') {
    throw new Error(`Payment fixture requires ${variable} from the local-source runner`);
  }
  const root = process.env.YEYING_SOURCE_ROOT || join(import.meta.dirname, '../../../..');
  const path = resolve(checkout || join(root, project));
  try {
    await access(join(path, marker));
  } catch {
    throw new Error(
      `Payment fixture missing ${project}/${marker}. Check ${variable} and dependencies.`,
    );
  }
  return path;
}

for (const [id, scenario, zh, en] of cases) {
  test(localizedTitle(`FIN-E2E-${id} ${zh}`, `FIN-E2E-${id} ${en}`), async () => {
    const recoveryOnly = id === '003';
    const testName = 'TestCashier' + scenario;
    test.setTimeout(150_000);
    const router = await paymentSource('router', 'go.mod');
    const node = await paymentSource('node', 'node_modules/ts-node/package.json');
    const helpers = resolve(import.meta.dirname, '../helpers/payment');
    const work = await mkdtemp(join(tmpdir(), 'cashier-'));
    try {
      // Use an overlay so the two product checkouts and their runtime configuration stay intact.
      const overlay = join(work, 'overlay.json');
      const target = join(router, 'internal/admin/controller/cashier_recovery_test.go');
      const config = join(work, 'node.json');
      await writeFile(
        config,
        JSON.stringify({ app: { env: 'test' }, payment: { enabled: true, provider: 'mock' } }),
      );
      await writeFile(
        overlay,
        JSON.stringify({
          Replace: {
            [target]: join(helpers, recoveryOnly ? 'recovery_test.go' : 'checkout_test.go'),
          },
        }),
      );
      let stdout = '';
      try {
        ({ stdout } = await promisify(execFile)(
          'go',
          [
            'test',
            '-overlay',
            overlay,
            '-v',
            '-count=1',
            '-run',
            `^${testName}$`,
            './internal/admin/controller',
          ],
          {
            cwd: router,
            timeout: 120_000,
            env: {
              ...process.env,
              NODE_ENV: 'test',
              APP_CONFIG_PATH: config,
              CASHIER_NODE_ROOT: node,
              CASHIER_NODE_FIXTURE: join(helpers, recoveryOnly ? 'cashier.cjs' : 'checkout.cjs'),
            },
          },
        ));
      } catch (error) {
        const failure = error as Error & { stdout?: string; stderr?: string };
        throw new Error([failure.message, failure.stdout, failure.stderr].filter(Boolean).join('\n'));
      }
      expect(stdout).toContain(`--- PASS: ${testName}`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}

import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
];
for (const [id, scenario, zh, en] of cases) {
  test(localizedTitle(`FIN-E2E-${id} ${zh}`, `FIN-E2E-${id} ${en}`), async () => {
    const recoveryOnly = id === '003';
    const testName = 'TestCashier' + scenario;
    test.setTimeout(150_000);
    const root = resolve(
      process.env.YEYING_SOURCE_ROOT || join(import.meta.dirname, '../../../..'),
    );
    const helpers = resolve(import.meta.dirname, '../helpers/payment');
    const work = await mkdtemp(join(tmpdir(), 'cashier-'));
    try {
      // Use an overlay so the two product checkouts and their runtime configuration stay intact.
      const overlay = join(work, 'overlay.json');
      const target = join(root, 'router/internal/admin/controller/cashier_recovery_test.go');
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
      const { stdout } = await promisify(execFile)(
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
          cwd: join(root, 'router'),
          timeout: 120_000,
          env: {
            ...process.env,
            NODE_ENV: 'test',
            APP_CONFIG_PATH: config,
            CASHIER_NODE_ROOT: join(root, 'node'),
            CASHIER_NODE_FIXTURE: join(helpers, recoveryOnly ? 'cashier.cjs' : 'checkout.cjs'),
          },
        },
      );
      expect(stdout).toContain(`--- PASS: ${testName}`);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });
}

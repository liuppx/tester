import { test, expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { localizedTitle } from '../../../shared/title';

test(
  localizedTitle(
    'FIN-E2E-003 Node 漏通知后只充值一次，退款订单不发放额度',
    'FIN-E2E-003 Cashier recovery credits once and withholds refunded orders',
  ),
  async () => {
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
        JSON.stringify({ Replace: { [target]: join(helpers, 'recovery_test.go') } }),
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
          '^TestCashierRecovery$',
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
            CASHIER_NODE_FIXTURE: join(helpers, 'cashier.cjs'),
          },
        },
      );
      expect(stdout).toContain('--- PASS: TestCashierRecovery');
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

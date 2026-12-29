import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, createAndUnlockWallet, openPopup, sendSw, TEST_PASSWORD } from '../helpers/popup';
import {
  CUSTODY_ENDPOINT,
  type CustodyRecord,
  encryptSecret,
  hdSecret,
  stubCustody,
  TEST_ADDRESS_1,
  TEST_MNEMONIC,
} from '../helpers/custody';

const options = { password: TEST_PASSWORD, endpoint: CUSTODY_ENDPOINT };
type Result = {
  success: boolean;
  error?: string;
  account?: AccountRef & { namespace: string };
  result?: { record: CustodyRecord };
  file?: Record<string, unknown>;
};

async function ok(page: Page, type: string, data: Record<string, unknown> = {}) {
  const response = await sendSw<Result>(page, type, data);
  expect(response.success, type + ' ' + (response.error || '')).toBe(true);
  return response;
}

// Compare all persisted fields, including encrypted records. Only return a digest
// so an assertion failure cannot print wallet contents in the test report.
async function snapshot(page: Page) {
  return page.evaluate(async () => {
    type Local = { get(keys: string[]): Promise<Record<string, unknown>> };
    const { chrome } = globalThis as typeof globalThis & { chrome: { storage: { local: Local } } };
    const data = await chrome.storage.local.get([
      'wallets',
      'accounts',
      'current_account_id',
      'wallet_identities',
      'selected_wallet_identity_id',
      'custody_bases',
    ]);
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
  });
}

async function device(cloud: Map<string, CustodyRecord>, create = false) {
  const ctx = await loadWalletContext();
  try {
    await stubPublicEndpoints(ctx.context);
    const stub = await stubCustody(ctx.context, { cloud, status: { passkeyBound: true } });
    const page = create
      ? await createAndUnlockWallet(ctx.context, ctx.extensionId)
      : await openPopup(ctx.context, ctx.extensionId);
    if (!create) await expect(byId(page, 'welcomePage')).toBeVisible();
    return { ctx, page, stub };
  } catch (error) {
    await teardownWalletContext(ctx);
    throw error;
  }
}

const recovery = (walletId: string) => ({
  ...options,
  walletId,
  recoveryToken: 'fixture-recovery',
});

test(
  localizedTitle(
    '【云端密钥托管与恢复 / E2E】 CUST-079 从账户管理导入旧文件后保留新凭证和云端版本',
    'CUST-079: importing an old file from account management preserves identity and cloud data',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const { ctx, page, stub } = await device(cloud, true);
    try {
      await sendSw(page, 'IDENTITY_CREATE', { password: TEST_PASSWORD });
      const file = (await ok(page, 'EXPORT_ACCOUNTS_FILE', options)).file!;
      await page.evaluate(async () => {
        type Local = {
          get(keys: string[]): Promise<{
            wallet_identities: Record<string, { credentials: unknown[] }>;
            selected_wallet_identity_id: string;
          }>;
          set(values: Record<string, unknown>): Promise<void>;
        };
        const { chrome } = globalThis as typeof globalThis & {
          chrome: { storage: { local: Local } };
        };
        const data = await chrome.storage.local.get([
          'wallet_identities',
          'selected_wallet_identity_id',
        ]);
        data.wallet_identities[data.selected_wallet_identity_id]!.credentials = [
          { type: 'new-fixture-credential' },
        ];
        await chrome.storage.local.set({ wallet_identities: data.wallet_identities });
      });
      await ok(page, 'CUSTODY_ENABLE', options);
      const before = await snapshot(page);
      const remote = structuredClone([...cloud]);
      expect(remote).toHaveLength(1);
      await page.reload();
      await byId(page, 'accountDropdownBtn').click();
      await byId(page, 'manageAccountsBtn').click();
      await page.locator('#accountsImportWalletBtn').click();
      await page.locator('.import-source-tab[data-source=file]').click();
      await page.locator('#importAccountsFile').setInputFiles({
        name: 'old.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(file)),
      });
      await byId(page, 'importWalletPassword').fill(TEST_PASSWORD);
      await byId(page, 'importBtn').click();
      const warning = byId(page, 'globalToast');
      await expect(warning).toContainText(/已保留本机资料|kept the local/i);
      await expect(warning).toBeVisible();
      await expect(byId(page, 'walletPage')).toBeVisible();
      await recorder.step(page, '从账户管理导入旧备份，同一身份的新资料保留');
      await ok(page, 'LOCK_WALLET');
      await ok(page, 'UNLOCK_WALLET', { password: TEST_PASSWORD });
      expect(await snapshot(page)).toEqual(before);
      expect([...cloud]).toEqual(remote);
      expect(stub.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
      await recorder.step(page, '解锁后本机完整快照与云端密文、版本均未改变');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-080 校验失败不留下部分账户，按原链恢复主账户',
    'CUST-080: reject inconsistent cloud backups atomically and restore a Tron primary',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const { ctx, page } = await device(cloud);
    try {
      const other = await device(new Map());
      let tron;
      try {
        tron = (
          await ok(other.page, 'IMPORT_TRON_HD_WALLET', {
            mnemonic: TEST_MNEMONIC,
            accountName: 'Tron',
            password: TEST_PASSWORD,
          })
        ).account!;
      } finally {
        await teardownWalletContext(other.ctx);
      }
      const secret = hdSecret();
      const walletId = secret.wallet.id;
      const primary = {
        index: 0,
        namespace: 'tron',
        chainKey: 'tron:mainnet',
        name: 'Tron',
        address: tron.address,
      };
      const before = await snapshot(page);
      for (const [address, value] of [
        [TEST_ADDRESS_1, secret],
        [
          secret.accounts[0]!.address,
          {
            ...secret,
            wallet: { ...secret.wallet, accountCount: 2 },
            accounts: [...secret.accounts, { ...primary, index: 1 }],
          },
        ],
      ] as const) {
        cloud.set(walletId, {
          walletId,
          address,
          ciphertext: await encryptSecret(page, value, TEST_PASSWORD),
        });
        const remote = structuredClone([...cloud]);
        const failed = await sendSw<Result>(page, 'CUSTODY_RESTORE_SECRET', recovery(walletId));
        expect(failed.success).toBe(false);
        expect(failed.error).toContain('地址');
        expect(await snapshot(page)).toEqual(before);
        expect([...cloud]).toEqual(remote);
      }
      cloud.set(walletId, {
        walletId,
        address: tron.address,
        ciphertext: await encryptSecret(page, { ...secret, accounts: [primary] }, TEST_PASSWORD),
      });
      const restored = await ok(page, 'CUSTODY_RESTORE_SECRET', recovery(walletId));
      expect(restored.account).toMatchObject({ address: tron.address, namespace: 'tron' });
      await recorder.step(page, '拒绝错误绑定地址和错误子账户后，按原链恢复 Tron 主账户');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-081 两台设备相同索引不同链，拒绝覆盖并保留旧版本',
    'CUST-081: divergent child chains must preserve local accounts and the previous baseline',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const a = await device(cloud, true);
    try {
      const { walletId } = (await ok(a.page, 'CUSTODY_ENABLE', options)).result!.record;
      const b = await device(cloud);
      try {
        const { account } = await ok(b.page, 'CUSTODY_RESTORE_SECRET', recovery(walletId));
        await ok(b.page, 'CREATE_SUB_ACCOUNT', {
          walletId: account!.walletId,
          accountName: 'B',
          password: TEST_PASSWORD,
        });
        await ok(a.page, 'CREATE_TRON_SUB_ACCOUNT', { walletId, password: TEST_PASSWORD });
        await ok(a.page, 'CUSTODY_ENABLE', options);
        const before = await snapshot(b.page);
        const remote = structuredClone([...cloud]);
        const failed = await sendSw<Result>(b.page, 'CUSTODY_RESTORE_SECRET', recovery(walletId));
        expect(failed.success).toBe(false);
        expect(failed.error).toContain('索引');
        expect(await snapshot(b.page)).toEqual(before);
        expect((await sendSw<Result>(b.page, 'CUSTODY_ENABLE', options)).success).toBe(false);
        expect([...cloud]).toEqual(remote);
        await recorder.step(b.page, '相同索引对应不同链，恢复与过期写入均被拒绝');
      } finally {
        await teardownWalletContext(b.ctx);
      }
    } finally {
      await teardownWalletContext(a.ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-082 云端与本机密码分开校验，恢复后仍可改密',
    'CUST-082: restore into an unlocked wallet protected by a different password',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const a = await device(cloud, true);
    try {
      await sendSw(a.page, 'IDENTITY_CREATE', { password: TEST_PASSWORD });
      const { walletId } = (await ok(a.page, 'CUSTODY_ENABLE', options)).result!.record;
      const remote = structuredClone([...cloud]);
      const b = await device(cloud, true);
      try {
        const localPassword = 'Device-B-Test-22';
        await ok(b.page, 'CHANGE_PASSWORD', {
          oldPassword: TEST_PASSWORD,
          newPassword: localPassword,
        });
        const before = await snapshot(b.page);
        const denied = await sendSw<Result>(b.page, 'CUSTODY_RESTORE_SECRET', recovery(walletId));
        expect(denied.success).toBe(false);
        expect(denied.error).toContain('本机钱包密码');
        expect(await snapshot(b.page)).toEqual(before);
        await ok(b.page, 'CUSTODY_RESTORE_SECRET', { ...recovery(walletId), localPassword });
        const nextPassword = 'Device-B-Test-33';
        await ok(b.page, 'CHANGE_PASSWORD', {
          oldPassword: localPassword,
          newPassword: nextPassword,
        });
        await ok(b.page, 'LOCK_WALLET');
        await ok(b.page, 'UNLOCK_WALLET', { password: nextPassword });
        const exported = await ok(b.page, 'EXPORT_ACCOUNTS_FILE', { password: nextPassword });
        expect(exported).toMatchObject({ walletCount: 2, accountCount: 2, identityCount: 1 });
        expect([...cloud]).toEqual(remote);
        await recorder.step(b.page, '设备 B 改密和解锁后仍能完整导出两个钱包及恢复的身份');
      } finally {
        await teardownWalletContext(b.ctx);
      }
    } finally {
      await teardownWalletContext(a.ctx);
    }
  },
);

type AccountRef = { id: string; walletId: string; address: string; index: number };

async function prepareSingleIndex(page: Page, password: string, index: 0 | 2) {
  const main = (
    await ok(page, 'IMPORT_HD_WALLET', {
      mnemonic: TEST_MNEMONIC,
      password,
      accountName: 'Main',
    })
  ).account!;
  expect(main.index).toBe(0);
  if (index === 0) return main;
  const create = async (accountName: string) =>
    (await ok(page, 'CREATE_SUB_ACCOUNT', { walletId: main.walletId, accountName, password }))
      .account!;
  const middle = await create('Middle');
  const third = await create('Third');
  expect(third.index).toBe(2);
  for (const account of [middle, main]) {
    await ok(page, 'DELETE_ACCOUNT', { accountId: account.id, password });
  }
  return third;
}

for (const sourceIndex of [0, 2] as const) {
  const caseId = sourceIndex === 0 ? 'CUST-083' : 'CUST-084';
  const description =
    sourceIndex === 0 ? '仅剩子账户时补回主账户' : '从旧文件补回索引为 2 的子账户';
  test(
    localizedTitle(
      '【备份文件恢复 / E2E】 ' + caseId + ' ' + description,
      caseId +
        ': restore missing HD account at index ' +
        sourceIndex +
        ' with independent passwords',
    ),
    async ({ recorder }) => {
      const source = await device(new Map());
      let file: Record<string, unknown>;
      let original: AccountRef;
      try {
        original = await prepareSingleIndex(source.page, TEST_PASSWORD, sourceIndex);
        file = (await ok(source.page, 'EXPORT_ACCOUNTS_FILE', { password: TEST_PASSWORD })).file!;
        expect(file.format).toBe('yeying-wallet-accounts');
      } finally {
        await teardownWalletContext(source.ctx);
      }

      const localPassword = 'Different-Device-B-Password';
      const { ctx, page, stub } = await device(new Map());
      try {
        const local = await prepareSingleIndex(page, localPassword, sourceIndex === 0 ? 2 : 0);
        expect(local.walletId).not.toBe(original.walletId);
        const checkAccounts = async (popup: Page) => {
          const result = await sendSw<{ wallets: { id: string; accounts: AccountRef[] }[] }>(
            popup,
            'GET_ALL_WALLETS',
          );
          expect(result.wallets.length).toBe(1);
          const wallet = result.wallets[0]!;
          expect(wallet.id).toBe(local.walletId);
          expect(wallet.accounts.map((account) => account.index).sort()).toEqual([0, 2]);
          for (const account of [original, local]) {
            const restored = wallet.accounts.find((item) => item.index === account.index);
            expect(restored?.address).toBe(account.address);
            expect(restored?.walletId).toBe(local.walletId);
          }
        };
        // Deleting the only unlocked key can lock the popup. Start both
        // profiles at the same explicit unlock step before navigating.
        await ok(page, 'LOCK_WALLET');
        await page.reload();
        await byId(page, 'unlockPassword').fill(localPassword);
        await byId(page, 'unlockBtn').click();
        await expect(byId(page, 'walletPage')).toBeVisible();
        for (const imported of [1, 0]) {
          await byId(page, 'accountDropdownBtn').click();
          await byId(page, 'manageAccountsBtn').click();
          await expect(page.locator('#walletList .account-item')).toHaveCount(2 - imported);
          await page.locator('#accountsImportWalletBtn').click();
          await page.locator('.import-source-tab[data-source=file]').click();
          await page.locator('#importAccountsFile').setInputFiles({
            name: 'device-a.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(file)),
          });
          await page.locator('#importBackupPassword').fill(TEST_PASSWORD);
          await byId(page, 'importWalletPassword').fill(localPassword);
          await byId(page, 'importBtn').click();
          await expect(byId(page, 'globalToast')).toContainText('导入 ' + imported + ' 个账户');
          await expect(byId(page, 'walletPage')).toBeVisible();
          await checkAccounts(page);
        }
        await recorder.step(page, '使用不同密码重复导入，保持同一钱包和两个原始地址');
        await byId(page, 'walletHeaderMenuBtn').click();
        await byId(page, 'lockWalletBtn').click();
        await expect(byId(page, 'unlockPage')).toBeVisible();
        await page.close();
        const reopened = await openPopup(ctx.context, ctx.extensionId);
        await byId(reopened, 'unlockPassword').fill(localPassword);
        await byId(reopened, 'unlockBtn').click();
        await byId(reopened, 'accountDropdownBtn').click();
        await byId(reopened, 'manageAccountsBtn').click();
        await expect(reopened.locator('#walletList .wallet-card')).toHaveCount(1);
        await expect(reopened.locator('#walletList .account-item')).toHaveCount(2);
        await checkAccounts(reopened);
        expect(stub.requests.filter((r) => r.method !== 'GET').length).toBe(0);
        await recorder.step(reopened, '锁定并重开弹窗，用设备 B 的密码解锁后账户完整');
      } finally {
        await teardownWalletContext(ctx);
      }
    },
  );
}

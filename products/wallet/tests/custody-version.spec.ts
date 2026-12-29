import type { Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, createAndUnlockWallet, openPopup, sendSw, TEST_PASSWORD } from '../helpers/popup';
import { CUSTODY_ENDPOINT, stubCustody, type CustodyRecord } from '../helpers/custody';

const options = { password: TEST_PASSWORD, endpoint: CUSTODY_ENDPOINT };
type Operation = {
  success: boolean;
  error?: string;
  settings?: { enabled: boolean; lastConflict: string };
  result?: { record: { walletId: string; updatedAt: string } };
  account?: { walletId: string; address: string };
  totalAccounts?: number;
};

async function ok(page: Page, type: string, data: Record<string, unknown> = {}) {
  const response = await sendSw<Operation>(page, type, data);
  expect(response.success, type + ' ' + (response.error || '')).toBe(true);
  return response;
}

async function relock(page: Page, password = TEST_PASSWORD) {
  await ok(page, 'LOCK_WALLET');
  await ok(page, 'UNLOCK_WALLET', { password });
}

// Simulate a wallet restored before the extension began storing cloud versions.
async function forgetVersionInTestProfile(page: Page) {
  await page.evaluate(async () => {
    type Local = { remove: (key: string) => Promise<void> };
    const { chrome } = globalThis as typeof globalThis & { chrome: { storage: { local: Local } } };
    await chrome.storage.local.remove('custody_bases');
  });
}

async function openSettings(page: Page) {
  await byId(page, 'walletHeaderMenuBtn').click();
  await byId(page, 'settingsBtn').click();
  await expect(page.locator('#custodySettingsSection')).toBeVisible();
}

async function enableFromSettings(page: Page) {
  await page.locator('#custodySettingsSection .settings-switch').click();
  await page.locator('#passwordPromptInput').fill(TEST_PASSWORD);
  await page.locator('#passwordPromptConfirm').click();
}

test(
  localizedTitle(
    '【云端密钥托管与恢复 / E2E】 CUST-074 两台设备恢复后拒绝过期更新和删除',
    'CUST-074: prevent stale updates and deletes after recovery on another device',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const ctxA = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctxA.context);
      const a = await createAndUnlockWallet(ctxA.context, ctxA.extensionId);
      const stubA = await stubCustody(ctxA.context, { cloud, status: { passkeyBound: true } });
      const first = (await ok(a, 'CUSTODY_ENABLE', options)).result!.record;
      const { walletId, updatedAt } = first;
      expect(updatedAt).toBeTruthy();
      expect(cloud.size).toBe(1);
      const ctxB = await loadWalletContext();
      try {
        await stubPublicEndpoints(ctxB.context);
        const stubB = await stubCustody(ctxB.context, { cloud, status: { passkeyBound: true } });
        const b = await openPopup(ctxB.context, ctxB.extensionId);
        await expect(byId(b, 'welcomePage')).toBeVisible();
        await ok(b, 'CUSTODY_UPDATE_SETTINGS', { updates: { endpoint: CUSTODY_ENDPOINT } });
        const restore = { ...options, walletId, recoveryToken: 'temporary-test-recovery' };
        const restored = await ok(b, 'CUSTODY_RESTORE_SECRET', restore);
        expect(restored.account!.walletId).not.toBe(walletId);
        expect((await ok(b, 'CUSTODY_GET_SETTINGS')).settings!.enabled).toBe(false);
        expect(stubB.requests.every((req) => req.method === 'GET')).toBe(true);
        await ok(a, 'CREATE_SUB_ACCOUNT', {
          walletId,
          accountName: '新增账户',
          password: TEST_PASSWORD,
        });
        const identity = await sendSw<{ document: { id: string } }>(a, 'IDENTITY_CREATE', {
          password: TEST_PASSWORD,
        });
        expect(identity.document?.id).toMatch(/^did:yeying:wid_/);
        await relock(a);
        await expect.poll(() => cloud.get(walletId)?.metadata?.accountCount).toBe(2);
        const current = cloud.get(walletId)!;
        expect(current.metadata?.identityCount).toBe(1);
        expect(current.updatedAt).not.toBe(updatedAt);
        const writes = stubA.requests.filter((req) => req.method === 'POST');
        expect(writes).toHaveLength(2);
        expect(JSON.parse(writes[1]!.postData!).expectedUpdatedAt).toBe(updatedAt);
        await recorder.step(a, '设备 A 新增账户和身份后再次解锁，云端备份版本递增');

        // Reading status must never silently adopt the new version on B.
        await ok(b, 'CUSTODY_GET_STATUS', options);
        for (const type of ['CUSTODY_ENABLE', 'CUSTODY_DELETE']) {
          const stale = await sendSw<Operation>(b, type, {
            ...options,
            confirmed: true,
            walletId,
            expectedUpdatedAt: updatedAt,
          });
          expect(stale.success).toBe(false);
          expect(stale.error).toContain('请先导出本机钱包');
          expect(cloud.get(walletId) === current).toBe(true);
          expect(cloud.size).toBe(1);
        }
        const staleWrites = stubB.requests.filter((req) => ['POST', 'DELETE'].includes(req.method));
        expect(staleWrites.map((req) => req.method)).toEqual(['POST', 'DELETE']);
        for (const req of staleWrites) {
          expect(JSON.parse(req.postData!).expectedUpdatedAt).toBe(updatedAt);
        }
        expect(JSON.parse(staleWrites[0]!.postData!).walletId).toBe(walletId);
        expect(staleWrites[1]!.path.endsWith('/' + walletId)).toBe(true);
        await b.reload();
        await openSettings(b);
        await b.locator('#custodyDetailBtn').click();
        await expect(b.locator('#custodyConflictSummary')).toContainText('请先导出本机钱包');
        await recorder.step(b, '设备 B 的旧版本写入和删除都被拒绝，重开页面仍可看到处理提示');

        const addressA = (await ok(a, 'GET_CURRENT_ACCOUNT')).account!.address;
        await ok(a, 'LOCK_WALLET');
        await a.close();
        await ok(b, 'CUSTODY_RESTORE_SECRET', { ...restore, recoveryToken: 'new-test-recovery' });
        const updated = await ok(b, 'CUSTODY_ENABLE', options);
        expect(updated.settings?.lastConflict).toBeFalsy();
        expect(updated.result!.record.walletId).toBe(walletId);
        expect(cloud.size).toBe(1);
        expect(cloud.get(walletId)?.metadata).toMatchObject({ accountCount: 2, identityCount: 1 });
        expect(cloud.get(walletId)?.updatedAt).not.toBe(current.updatedAt);

        // Return to A after B restored and explicitly advanced the cloud version.
        const syncedByB = cloud.get(walletId);
        const reopened = await openPopup(ctxA.context, ctxA.extensionId);
        await expect(byId(reopened, 'unlockPage')).toBeVisible();
        await expect(byId(reopened, 'welcomePage')).toBeHidden();
        await byId(reopened, 'unlockPassword').fill(TEST_PASSWORD);
        await byId(reopened, 'unlockBtn').click();
        await expect(byId(reopened, 'walletPage')).toBeVisible();
        const local = (await ok(reopened, 'GET_CURRENT_ACCOUNT')).account!;
        expect(local.walletId === walletId && local.address === addressA).toBe(true);
        expect((await ok(reopened, 'GET_ALL_WALLETS')).totalAccounts).toBe(2);
        const identities = await sendSw<{ selectedIdentityId: string }>(reopened, 'IDENTITY_LIST');
        expect('did:yeying:' + identities.selectedIdentityId === identity.document.id).toBe(true);
        await recorder.step(reopened, '设备 B 恢复并同步后，设备 A 重开仍能解锁原钱包和身份');

        await ok(reopened, 'CREATE_SUB_ACCOUNT', {
          walletId,
          accountName: '仅设备 A 的账户',
          password: TEST_PASSWORD,
        });
        await relock(reopened);
        await expect
          .poll(async () => (await ok(reopened, 'CUSTODY_GET_SETTINGS')).settings!.lastConflict)
          .toContain('请先导出本机钱包');
        expect((await ok(reopened, 'GET_ALL_WALLETS')).totalAccounts).toBe(3);
        expect(cloud.get(walletId) === syncedByB).toBe(true);
        const attempts = stubA.requests.filter((req) => req.method === 'POST');
        expect(attempts).toHaveLength(3);
        expect(JSON.parse(attempts[2]!.postData!).expectedUpdatedAt).toBe(current.updatedAt);
        await recorder.step(reopened, '设备 A 自动上传冲突后，本机三个账户和云端两个账户均保留');
      } finally {
        await teardownWalletContext(ctxB);
      }
    } finally {
      await teardownWalletContext(ctxA);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / UI】 CUST-077 旧版恢复的钱包核对一致后只读关联已有备份',
    'CUST-077: reconnect an identical backup after upgrading a restored wallet without writing',
  ),
  async ({ recorder }) => {
    const cloud = new Map<string, CustodyRecord>();
    const ctxA = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctxA.context);
      const a = await createAndUnlockWallet(ctxA.context, ctxA.extensionId);
      await stubCustody(ctxA.context, { cloud, status: { passkeyBound: true } });
      const identity = await sendSw<{ document: { id: string } }>(a, 'IDENTITY_CREATE', {
        password: TEST_PASSWORD,
      });
      expect(identity.document?.id).toMatch(/^did:yeying:wid_/);
      const first = (await ok(a, 'CUSTODY_ENABLE', options)).result!.record;
      const original = cloud.get(first.walletId)!;
      const ctxB = await loadWalletContext();
      try {
        await stubPublicEndpoints(ctxB.context);
        const stub = await stubCustody(ctxB.context, { cloud, status: { passkeyBound: true } });
        const b = await openPopup(ctxB.context, ctxB.extensionId);
        const { account } = await ok(b, 'CUSTODY_RESTORE_SECRET', {
          ...options,
          walletId: first.walletId,
          recoveryToken: 'test-recovery',
        });
        expect(account!.walletId !== first.walletId).toBe(true);
        await forgetVersionInTestProfile(b);
        await ok(b, 'CUSTODY_UPDATE_SETTINGS', { updates: { endpoint: CUSTODY_ENDPOINT } });
        await b.reload();
        await openSettings(b);
        await enableFromSettings(b);
        await expect(byId(b, 'globalToast')).toContainText('已关联云端备份');
        await expect(b.locator('#custodyEnabledToggle')).toBeChecked();
        expect(
          stub.requests.some((req) => req.path.endsWith('/custody/secrets/' + first.walletId)),
        ).toBe(true);
        expect(stub.requests.every((req) => req.method === 'GET')).toBe(true);
        expect(cloud.get(first.walletId) === original).toBe(true);
        await b.reload();
        const settings = (await ok(b, 'CUSTODY_GET_SETTINGS')).settings!;
        expect(settings.enabled).toBe(true);
        expect(settings.lastConflict).toBeFalsy();
        expect((await ok(b, 'GET_CURRENT_ACCOUNT')).account!.walletId === account!.walletId).toBe(
          true,
        );
        await recorder.step(b, '从设置开启托管后沿用原云端备份，本机钱包保持不变');
        await ok(b, 'CREATE_SUB_ACCOUNT', {
          walletId: account!.walletId,
          accountName: '补充账户',
          password: TEST_PASSWORD,
        });
        await relock(b);
        await expect.poll(() => cloud.get(first.walletId)?.metadata?.accountCount).toBe(2);
        const writes = stub.requests.filter((req) => req.method === 'POST');
        expect(writes).toHaveLength(1);
        expect(JSON.parse(writes[0]!.postData!).expectedUpdatedAt).toBe(first.updatedAt);
        expect(cloud.size).toBe(1);
        expect(cloud.get(first.walletId)?.metadata?.identityCount).toBe(1);
      } finally {
        await teardownWalletContext(ctxB);
      }
    } finally {
      await teardownWalletContext(ctxA);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / UI】 CUST-078 同地址备份内容有差异时保留本机和云端资料',
    'CUST-078: keep both copies when a legacy wallet differs from its cloud backup',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const page = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const cloud = new Map<string, CustodyRecord>();
      const stub = await stubCustody(ctx.context, { cloud, status: { passkeyBound: true } });
      const first = (await ok(page, 'CUSTODY_ENABLE', options)).result!.record;
      const original = cloud.get(first.walletId)!;
      await forgetVersionInTestProfile(page);
      await ok(page, 'CUSTODY_UPDATE_SETTINGS', { updates: { enabled: false } });
      await ok(page, 'CREATE_SUB_ACCOUNT', {
        walletId: first.walletId,
        accountName: '本机新增账户',
        password: TEST_PASSWORD,
      });
      stub.requests.length = 0;
      await page.reload();
      await openSettings(page);
      await enableFromSettings(page);
      await expect(page.locator('#custodyToggleHint')).toContainText('资料有差异');
      await expect(page.locator('#custodyEnabledToggle')).not.toBeChecked();
      await page.reload();
      await expect(page.locator('#custodyToggleHint')).toBeVisible();
      await expect(page.locator('#custodyToggleHint')).toContainText('先导出本机钱包');
      await recorder.step(page, '重开后仍提示保留本机资料，未覆盖云端备份');
      expect((await ok(page, 'GET_ALL_WALLETS')).totalAccounts).toBe(2);
      const deletion = await sendSw<Operation>(page, 'CUSTODY_DELETE', {
        ...options,
        confirmed: true,
      });
      expect(deletion.success).toBe(false);
      expect(
        stub.requests.some((req) => req.path.endsWith('/custody/secrets/' + first.walletId)),
      ).toBe(true);
      expect(stub.requests.every((req) => req.method === 'GET')).toBe(true);
      expect(cloud.get(first.walletId) === original).toBe(true);
      expect(cloud.size).toBe(1);
      expect(original.metadata?.accountCount).toBe(1);
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-075 缺少本机版本或服务尚未升级时禁止写入',
    'CUST-075: refuse writes without a local baseline or version-aware service',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const page = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const { address } = (await ok(page, 'GET_CURRENT_ACCOUNT')).account!;
      const cloud = new Map<string, CustodyRecord>();
      cloud.set('old-id', {
        walletId: 'old-id',
        address,
        ciphertext: 'fixture',
        updatedAt: new Date().toISOString(),
      });
      const status: Record<string, unknown> = { versionedWrites: true, passkeyBound: true };
      const authorizedSecrets: Record<string, CustodyRecord> = {};
      const stub = await stubCustody(ctx.context, { cloud, status, authorizedSecrets });
      const missing = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
      expect(missing.success).toBe(false);
      expect(missing.error).toContain('无法用当前密码核对已有备份');
      const deletion = await sendSw<Operation>(page, 'CUSTODY_DELETE', {
        ...options,
        confirmed: true,
      });
      expect(deletion.success).toBe(false);
      expect(deletion.error).toContain('缺少云端备份版本');
      const record = cloud.get('old-id')!;
      cloud.set('second-id', { ...record, walletId: 'second-id' });
      const ambiguous = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
      expect(ambiguous.success).toBe(false);
      expect(ambiguous.error).toContain('无法确定对应的云端备份');
      expect(stub.requests.at(-1)?.path).toMatch(/\/custody\/status$/);
      cloud.delete('second-id');
      for (const records of [[], [null], [{ walletId: 'old-id' }]]) {
        status.records = records;
        const incomplete = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
        expect(incomplete.success).toBe(false);
        expect(incomplete.error).toContain('无法确定对应的云端备份');
      }
      delete status.records;
      authorizedSecrets['old-id'] = { ...record, updatedAt: 'new-version' };
      const changed = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
      expect(changed.success).toBe(false);
      expect(changed.error).toContain('云端备份已更新');
      status.records = [{ ...record, walletId: 'deleted-before-read' }];
      const deleted = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
      expect(deleted.success).toBe(false);
      expect(deleted.error).toContain('已删除');
      delete status.records;
      status.versionedWrites = false;
      const legacy = await sendSw<Operation>(page, 'CUSTODY_ENABLE', options);
      expect(legacy.success).toBe(false);
      expect(legacy.error).toContain('尚不支持版本校验');
      expect(stub.requests.every((req) => req.method === 'GET')).toBe(true);
      expect((await ok(page, 'CUSTODY_GET_SETTINGS')).settings!.enabled).toBe(false);
      await recorder.step(page, '缺少本机版本或服务尚未升级时，远端仅收到读取请求');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-076 本机改密后须手动同步才能更改备份密码',
    'CUST-076: a local password change requires explicit backup confirmation',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const page = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const cloud = new Map<string, CustodyRecord>();
      const stub = await stubCustody(ctx.context, { cloud, status: { passkeyBound: true } });
      const first = (await ok(page, 'CUSTODY_ENABLE', options)).result!.record;
      const newPassword = 'New-test-password-2026';
      await ok(page, 'CHANGE_PASSWORD', { oldPassword: TEST_PASSWORD, newPassword });
      await relock(page, newPassword);
      await expect
        .poll(async () => (await ok(page, 'CUSTODY_GET_SETTINGS')).settings!.lastConflict)
        .toContain('立即同步');
      expect(cloud.get(first.walletId)?.updatedAt).toBe(first.updatedAt);
      expect(stub.requests.filter((req) => req.method === 'POST')).toHaveLength(1);
      const confirmed = await ok(page, 'CUSTODY_ENABLE', { ...options, password: newPassword });
      expect(confirmed.settings?.lastConflict).toBeFalsy();
      expect(cloud.get(first.walletId)?.updatedAt).not.toBe(first.updatedAt);
      await recorder.step(page, '改密后解锁保留旧备份，手动同步后更新版本');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

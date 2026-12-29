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
  await page.waitForFunction(
    () =>
      ['walletPage', 'unlockPage', 'settingsPage', 'custodyDetailPage', 'welcomePage'].some(
        (id) => {
          const element = document.getElementById(id);
          return element && !element.classList.contains('hidden');
        },
      ),
    undefined,
    { timeout: 20_000 },
  );
  const settingsPage = page.locator('#settingsPage');
  const custodyDetailPage = page.locator('#custodyDetailPage');
  if (await custodyDetailPage.isVisible().catch(() => false)) {
    await custodyDetailPage.locator('.back-btn').click();
  }
  if (!(await settingsPage.isVisible().catch(() => false))) {
    const unlockPage = byId(page, 'unlockPage');
    if (await unlockPage.isVisible().catch(() => false)) {
      await byId(page, 'unlockPassword').fill(TEST_PASSWORD);
      await byId(page, 'unlockBtn').click();
      await byId(page, 'walletPage').waitFor({ state: 'visible', timeout: 20_000 });
    }
    await byId(page, 'walletHeaderMenuBtn').click();
    await byId(page, 'settingsBtn').click();
  }
  await expect(settingsPage).toBeVisible();
  await expect(page.locator('#custodySettingsSection')).toBeVisible();
}

async function configureCustodyEndpoint(page: Page) {
  await page.locator('#custodyDetailBtn').click();
  await page.locator('#custodyDetailPage').waitFor({ state: 'visible' });
  await page.locator('#custodyConfigBtn').click();
  await page.locator('#custodyEndpointInput').fill(CUSTODY_ENDPOINT);
  await page.locator('#custodySaveBtn').click();
  await expect(page.locator('#custodyConfigModal')).toBeHidden();
  await page.locator('#custodyDetailPage .back-btn').click();
  await expect(page.locator('#custodySettingsSection')).toBeVisible();
}

async function waitForWalletHome(page: Page) {
  const unlockPage = byId(page, 'unlockPage');
  if (await unlockPage.isVisible().catch(() => false)) {
    await byId(page, 'unlockPassword').fill(TEST_PASSWORD);
    await byId(page, 'unlockBtn').click();
  }
  await byId(page, 'walletPage').waitFor({ state: 'visible', timeout: 20_000 });
}

async function enableFromSettings(page: Page) {
  await page.locator('#custodySettingsSection .settings-switch').click();
  await page.locator('#passwordPromptInput').fill(TEST_PASSWORD);
  await page.locator('#passwordPromptConfirm').click();
}

test(
  localizedTitle(
    '【云端密钥托管与恢复 / 集成】 CUST-074 两台设备恢复后拒绝过期更新和删除',
    'CUST-074: reject stale writes and deletes across restored wallet profiles',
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
      const stubA = await stubCustody(ctxA.context, { cloud, status: { passkeyBound: true } });
      const identity = await sendSw<{ document: { id: string } }>(a, 'IDENTITY_CREATE', {
        password: TEST_PASSWORD,
      });
      expect(identity.document?.id).toMatch(/^did:yeying:wid_/);
      const sourceAccount = (await ok(a, 'GET_CURRENT_ACCOUNT')).account!;
      await openSettings(a);
      await configureCustodyEndpoint(a);
      await enableFromSettings(a);
      await expect(byId(a, 'globalToast')).toContainText('云端密钥托管已开启');
      const first = cloud.values().next().value as CustodyRecord | undefined;
      if (!first?.walletId || !first.updatedAt)
        throw new Error('source profile did not create a cloud backup');
      const original = cloud.get(first.walletId)!;
      const ctxB = await loadWalletContext();
      try {
        await stubPublicEndpoints(ctxB.context);
        const stub = await stubCustody(ctxB.context, {
          cloud,
          status: { passkeyBound: true },
          identityDid: identity.document.id,
          authorizationDid: identity.document.id,
        });
        let b = await openPopup(ctxB.context, ctxB.extensionId);
        await byId(b, 'welcomePage').waitFor({ state: 'visible' });

        // Follow the same recovery path as a new device: request Node identity
        // authorization, approve it in the hosted page, resume the extension
        // callback, select the listed backup, and enter its password.
        const authorizationPagePromise = ctxB.context.waitForEvent('page', { timeout: 15_000 });
        await b.locator('#welcomeRecoverWalletBtn').click();
        await b.locator('#custodyRecoveryEndpointModal').waitFor({ state: 'visible' });
        await b.locator('#custodyRecoveryEndpointInput').fill(CUSTODY_ENDPOINT);
        await b.locator('#confirmCustodyRecoveryEndpointBtn').click();
        await expect
          .poll(() =>
            stub.requests.some(
              (req) => req.method === 'POST' && req.path.endsWith('/identity/authorize/request'),
            ),
          )
          .toBe(true);
        const authorizationPage = await authorizationPagePromise;
        await authorizationPage.waitForURL(
          (url) => url.href.startsWith(`${CUSTODY_ENDPOINT}/identity/authorize`),
          { timeout: 15_000 },
        );
        await authorizationPage.locator('#approveRecovery').click();
        await authorizationPage.waitForURL(/recovery-callback\.html\?/, { timeout: 15_000 });
        await b.reload();
        await byId(b, 'importPage').waitFor({ state: 'visible', timeout: 20_000 });
        await expect(b.locator('#custodyRecoveryCount')).toHaveText('共 1 个云端托管钱包');
        await expect(b.locator('#custodyRecoveryList')).toContainText(identity.document.id);
        const authRequest = stub.requests.find(
          (req) => req.method === 'POST' && req.path.endsWith('/identity/authorize/request'),
        );
        const authExchange = stub.requests.find(
          (req) => req.method === 'POST' && req.path.endsWith('/identity/authorize/exchange'),
        );
        expect(authRequest?.postData).toContain('custody.recovery');
        expect(authExchange?.postData).toContain('codeVerifier');
        await b.locator('#custodyRecoveryPassword').fill(TEST_PASSWORD);
        await byId(b, 'importBtn').click();
        await byId(b, 'walletPage').waitFor({ state: 'visible', timeout: 30_000 });
        await expect(byId(b, 'globalToast')).toContainText(/钱包已恢复|钱包恢复成功/);

        const restoredAccount = (await ok(b, 'GET_CURRENT_ACCOUNT')).account!;
        expect(restoredAccount.address).toBe(sourceAccount.address);
        expect(restoredAccount.walletId).not.toBe(first.walletId);
        const restoredIdentity = await sendSw<{ selectedIdentityId: string }>(b, 'IDENTITY_LIST');
        expect('did:yeying:' + restoredIdentity.selectedIdentityId).toBe(identity.document.id);

        // Model an older install that completed recovery before it persisted
        // the cloud baseline. The current profile still has the real restored
        // wallet and identity, while only the version marker is absent.
        await forgetVersionInTestProfile(b);
        await b.close();
        b = await openPopup(ctxB.context, ctxB.extensionId);
        await waitForWalletHome(b);
        await openSettings(b);
        await configureCustodyEndpoint(b);
        await enableFromSettings(b);
        await expect(byId(b, 'globalToast')).toContainText('已关联云端备份');
        await expect(b.locator('#custodyEnabledToggle')).toBeChecked();
        expect(
          stub.requests.some((req) => req.path.endsWith('/custody/secrets/' + first.walletId)),
        ).toBe(true);
        const custodyReads = stub.requests.filter((req) => req.path.includes('/custody/'));
        expect(custodyReads.length).toBeGreaterThan(0);
        expect(custodyReads.every((req) => req.method === 'GET')).toBe(true);
        expect(cloud.get(first.walletId) === original).toBe(true);
        await b.close();
        b = await openPopup(ctxB.context, ctxB.extensionId);
        const reopenedUi = await b.evaluate(() => ({
          visiblePages: Array.from(document.querySelectorAll<HTMLElement>('.page'))
            .filter((page) => !page.classList.contains('hidden'))
            .map((page) => page.id),
          waitingVisible: !document
            .getElementById('globalWaitingOverlay')
            ?.classList.contains('hidden'),
          bodyText: document.body.innerText.slice(0, 240),
        }));
        if (!reopenedUi.visiblePages.length)
          throw new Error(`popup reopened without a page: ${JSON.stringify(reopenedUi)}`);
        await openSettings(b);
        await expect(b.locator('#custodyEnabledToggle')).toBeChecked();
        expect((await ok(b, 'GET_CURRENT_ACCOUNT')).account!.walletId).toBe(
          restoredAccount.walletId,
        );
        expect(
          (await sendSw<{ selectedIdentityId: string }>(b, 'IDENTITY_LIST')).selectedIdentityId,
        ).toBe(restoredIdentity.selectedIdentityId);
        await recorder.step(b, '新设备授权恢复后，设置页关联原云端版本且重载状态仍在');

        await b.locator('#settingsBackBtn').click();
        await byId(b, 'walletPage').waitFor({ state: 'visible' });
        await byId(b, 'accountDropdownBtn').click();
        await byId(b, 'manageAccountsBtn').click();
        await byId(b, 'accountsPage').waitFor({ state: 'visible' });
        await b.locator('#walletList .wallet-card .add-account-btn').first().click();
        await byId(b, 'createAccountModal').waitFor({ state: 'visible' });
        await byId(b, 'newAccountName').fill('恢复后新增账户');
        await byId(b, 'confirmCreateAccount').click();
        const passwordPrompt = b.locator('#passwordPromptModal');
        const passwordPromptShown = await passwordPrompt
          .waitFor({ state: 'visible', timeout: 3_000 })
          .then(() => true)
          .catch(() => false);
        if (passwordPromptShown) {
          await byId(b, 'passwordPromptInput').fill(TEST_PASSWORD);
          await byId(b, 'passwordPromptConfirm').click();
          await passwordPrompt.waitFor({ state: 'hidden', timeout: 10_000 });
        }
        await byId(b, 'createAccountModal').waitFor({ state: 'hidden', timeout: 10_000 });
        const accountCountAfterCreate = (await ok(b, 'GET_ALL_WALLETS')).totalAccounts;
        expect(
          accountCountAfterCreate,
          'account management should persist the new sub-account',
        ).toBe(2);
        if (!(await byId(b, 'walletPage').isVisible())) {
          await b.locator('#accountsPage .back-btn:visible').first().click();
        }
        await byId(b, 'walletPage').waitFor({ state: 'visible' });
        await byId(b, 'walletHeaderMenuBtn').click();
        await byId(b, 'lockWalletBtn').click();
        await byId(b, 'unlockPage').waitFor({ state: 'visible' });
        await byId(b, 'unlockPassword').fill(TEST_PASSWORD);
        await byId(b, 'unlockBtn').click();
        await byId(b, 'walletPage').waitFor({ state: 'visible', timeout: 20_000 });
        await expect
          .poll(async () => ({
            cloudAccountCount: cloud.get(first.walletId)?.metadata?.accountCount,
            localConflict: (await ok(b, 'CUSTODY_GET_SETTINGS')).settings?.lastConflict,
            custodyWriteCount: stub.requests.filter(
              (req) => req.path.endsWith('/custody/secrets') && req.method === 'POST',
            ).length,
          }))
          .toEqual({ cloudAccountCount: 2, localConflict: '', custodyWriteCount: 1 });
        const writes = stub.requests.filter((req) => req.method === 'POST');
        const custodyWrites = writes.filter((req) => req.path.endsWith('/custody/secrets'));
        expect(custodyWrites).toHaveLength(1);
        expect(JSON.parse(custodyWrites[0]!.postData!).walletId).toBe(first.walletId);
        expect(JSON.parse(custodyWrites[0]!.postData!).expectedUpdatedAt).toBe(first.updatedAt);
        expect(cloud.size).toBe(1);
        expect(cloud.get(first.walletId)?.metadata?.identityCount).toBe(1);
        expect(cloud.get(first.walletId)?.updatedAt).not.toBe(first.updatedAt);
        expect(stubA.requests.filter((req) => req.method === 'POST')).toHaveLength(1);
        expect((await ok(b, 'GET_ALL_WALLETS')).totalAccounts).toBe(2);
        await recorder.step(b, '恢复后新增账户并重新解锁，使用原版本更新同一份云端备份');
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

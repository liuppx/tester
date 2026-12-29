/**
 * Wallet — 云端密钥托管:启用/停用在线回路(CUST-011 / CUST-012 / CUST-070 / CUST-071)。
 *
 * CUST-011 — enable is gated by the custody service's `passkeyBound` flag; with
 * it false the SW throws `打开托管服务前，请先绑定通行证` BEFORE any upload.
 *
 * CUST-012 — with the wallet LOCKED (keyring + cached password cleared), an
 * `enable` call carrying the WRONG password cannot re-derive the coordinator
 * signing key: `createWalletInstance` fails to decrypt and throws the
 * canonical `Invalid password` / `密码错误` inside `ensureTargetUcanToken`,
 * before any custody HTTP. We assert that error and that nothing hit the
 * custody host — proof the local UCAN/decrypt gate (not a stub-miss) rejected it.
 *
 * CUST-070 exercises the actual toggle, cancel, confirm and password prompt.
 * CUST-071 keeps the current backup if explicit deletion fails.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';

import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, createAndUnlockWallet, sendSw, TEST_PASSWORD } from '../helpers/popup';
import { type CustodyRecord, CUSTODY_ENDPOINT, stubCustody } from '../helpers/custody';

interface CustodyOpResult {
  success: boolean;
  error?: string;
  settings?: { enabled: boolean };
  result?: { record: { walletId: string; updatedAt: string } };
  status?: unknown;
}
interface SettingsResult {
  success: boolean;
  settings?: { enabled: boolean; endpoint: string };
}

async function settings(popup: import('@playwright/test').Page) {
  const res = await sendSw<SettingsResult>(popup, 'CUSTODY_GET_SETTINGS');
  return res.settings!;
}

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-011 未绑定通行证开启被拒',
    'CUST-011: enable fails when custody service reports passkey unbound',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const stub = await stubCustody(ctx.context, {
        status: { passkeyBound: false, recordCount: 0 },
      });

      const res = await sendSw<CustodyOpResult>(popup, 'CUSTODY_ENABLE', {
        password: 'E2E-password-2026',
        endpoint: CUSTODY_ENDPOINT,
      });
      expect(res?.success, `enable should fail: ${res?.error}`).toBe(false);
      expect(res.error).toMatch(/通行(证|密钥)/);
      // No payload upload should have been attempted.
      const upserts = stub.requests.filter(
        (r) => r.method === 'POST' && r.path.endsWith('/secrets'),
      );
      expect(upserts, 'no POST /secrets when passkey unbound').toHaveLength(0);
      expect((await settings(popup)).enabled).toBe(false);
      await recorder.step(popup, 'CUST-011 未绑定通行证开启被拒');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-012 锁定 + 错误密码开启被拒',
    'CUST-012: enable with the wallet locked + wrong password fails before any HTTP upload',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const stub = await stubCustody(ctx.context, {
        status: { passkeyBound: true, recordCount: 0 },
      });

      // Force the lock — the coordinator signing key (selected HD account) is
      // only held while the wallet is unlocked. Locking clears the keyring and
      // the cached password, so a wrong password can no longer re-derive it.
      await sendSw(popup, 'LOCK_WALLET');

      const res = await sendSw<CustodyOpResult>(popup, 'CUSTODY_ENABLE', {
        password: 'Wrong-Password-9999',
        endpoint: CUSTODY_ENDPOINT,
      });
      expect(res?.success, `enable should fail: ${res?.error}`).toBe(false);
      expect(res.error).toMatch(/Invalid password|密码错误/);
      // The decrypt/UCAN gate must fail before any custody HTTP is attempted.
      expect(stub.requests, 'no custody HTTP on a wrong-password enable').toHaveLength(0);
      expect((await settings(popup)).enabled).toBe(false);
      await recorder.step(popup, 'CUST-012 锁定+错误密码开启被拒');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / E2E】 CUST-070 关闭托管保留备份，确认后独立删除',
    'CUST-070: pause preserves the backup until explicit deletion',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const cloud = new Map<string, CustodyRecord>();
      const stub = await stubCustody(ctx.context, { cloud, status: { passkeyBound: true } });
      const enabled = await sendSw<CustodyOpResult>(popup, 'CUSTODY_ENABLE', {
        password: TEST_PASSWORD,
        endpoint: CUSTODY_ENDPOINT,
      });
      expect(enabled.success, enabled.error).toBe(true);
      const { walletId, updatedAt } = enabled.result!.record;
      const before = structuredClone([...cloud]);
      await popup.reload();
      await byId(popup, 'walletHeaderMenuBtn').click();
      await byId(popup, 'settingsBtn').click();
      await expect(popup.locator('#custodyEnabledToggle')).toBeChecked();
      await popup.locator('#custodySettingsSection .settings-switch').click();
      await expect.poll(async () => (await settings(popup)).enabled).toBe(false);
      await expect(popup.locator('#passwordPromptInput')).toBeHidden();
      expect([...cloud]).toEqual(before);
      await recorder.step(popup, '关闭托管，云端密文和版本保持不变');
      await popup.locator('#custodyDetailBtn').click();
      popup.once('dialog', (dialog) => dialog.dismiss());
      await popup.locator('#custodyDeleteBtn').click();
      await expect(popup.locator('#passwordPromptInput')).toBeHidden();
      expect([...cloud]).toEqual(before);
      expect(stub.requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
      let warning = '';
      popup.once('dialog', async (dialog) => {
        warning = dialog.message();
        await dialog.accept();
      });
      await popup.locator('#custodyDeleteBtn').click();
      expect(warning).toContain(walletId);
      expect(warning).toContain(updatedAt);
      await popup.locator('#passwordPromptInput').fill(TEST_PASSWORD);
      await byId(popup, 'passwordPromptConfirm').click();
      await expect.poll(() => cloud.size).toBe(0);
      await expect(popup.locator('#custodyDeleteBtn')).toBeHidden();
      const deletes = stub.requests.filter(
        (r) => r.method === 'DELETE' && /\/secrets\/[^/]+$/.test(r.path),
      );
      expect(deletes, 'exactly one DELETE /secrets/{walletId}').toHaveLength(1);
      expect(JSON.parse(deletes[0]!.postData || '{}').expectedUpdatedAt).toBe(
        enabled.result!.record.updatedAt,
      );
      await recorder.step(popup, 'CUST-070 确认删除并验证密码后删除一次');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

test(
  localizedTitle(
    '【云端密钥托管与恢复 / API】 CUST-071 删除失败保留开启',
    'CUST-071: explicit deletion with DELETE 500 fails and keeps enabled=true',
  ),
  async ({ recorder }) => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId);
      const stub = await stubCustody(ctx.context, {
        status: { passkeyBound: true },
        deleteStatus: 500,
      });

      const enabled = await sendSw<CustodyOpResult>(popup, 'CUSTODY_ENABLE', {
        password: TEST_PASSWORD,
        endpoint: CUSTODY_ENDPOINT,
      });
      expect(enabled.success, enabled.error).toBe(true);
      expect(enabled.result?.record.updatedAt).toBeTruthy();

      const { walletId, updatedAt } = enabled.result!.record;
      const res = await sendSw<CustodyOpResult>(popup, 'CUSTODY_DELETE', {
        endpoint: CUSTODY_ENDPOINT,
        password: TEST_PASSWORD,
        confirmed: true,
        walletId,
        expectedUpdatedAt: updatedAt,
      });
      expect(res?.success, `explicit deletion should fail when DELETE errors: ${res?.error}`).toBe(
        false,
      );
      expect(
        (await settings(popup)).enabled,
        'enabled must remain true when the server delete fails',
      ).toBe(true);
      const deletes = stub.requests.filter(
        (r) => r.method === 'DELETE' && /\/secrets\/[^/]+$/.test(r.path),
      );
      expect(deletes, 'the failing DELETE was issued').toHaveLength(1);
      expect(JSON.parse(deletes[0]!.postData || '{}').expectedUpdatedAt).toBe(
        enabled.result!.record.updatedAt,
      );
      await recorder.step(popup, 'CUST-071 删除失败保留开启');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

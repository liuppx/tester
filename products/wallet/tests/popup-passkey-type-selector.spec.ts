import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, openPopup } from '../helpers/popup';

test(
  localizedTitle(
    '【钱包身份 / UI】 WL-UI-152 通行密钥列表可进入添加页并选择使用方式',
    'WL-UI-152: open passkey registration from the list and choose an authenticator',
  ),
  async () => {
    const ctx = await loadWalletContext();
    try {
      await stubPublicEndpoints(ctx.context);
      const popup = await openPopup(ctx.context, ctx.extensionId);
      await byId(popup, 'welcomePage').waitFor({ state: 'visible' });

      // Exercise popup navigation without requiring a verified identity or hardware.
      await popup.locator('#manageWalletIdentityPasskeysBtn').dispatchEvent('click');
      const list = popup.locator('#walletIdentityPasskeyPage');
      const add = list.locator('.page-header #addWalletIdentityPasskeyBtn');
      const form = popup.locator('#walletIdentityPasskeyAddPage');
      await expect(list).toBeVisible();
      await expect(list.locator('#walletIdentityPasskeyListPage')).toHaveCount(1);
      await expect(list.locator('#refreshWalletIdentityPasskeysBtn')).toBeVisible();
      await expect(form).toBeHidden();
      await add.click();
      await expect(list).toBeHidden();
      await expect(form).toBeVisible();

      const name = form.locator('#walletIdentityPasskeyDeviceNameInput');
      const select = form.locator('#walletIdentityPasskeyTypeSelect');
      const trigger = form.locator('.custom-select-trigger');
      const options = form.locator('.custom-select-option');
      await expect(name).toHaveAttribute('type', 'text');
      await name.fill('Test phone');
      await expect(select).toHaveValue('platform');
      await expect(trigger).toHaveText('本机设备认证器');
      await trigger.click();
      await expect(options).toHaveCount(2);
      await expect(options.first()).toHaveAttribute('data-value', 'platform');
      await expect(options.last()).toHaveAttribute('data-value', 'cross-platform');
      await expect(options.last()).toHaveText('手机扫码 / 安全密钥');
      await options.last().click();
      await expect(trigger).toHaveText('手机扫码 / 安全密钥');
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(select).toHaveValue('cross-platform');
      await expect(name).toHaveValue('Test phone');
      await expect(form.locator('#registerWalletIdentityPasskeyBtn')).toBeEnabled();

      await form.locator('.back-btn').click();
      await expect(list).toBeVisible();
      await expect(form).toBeHidden();
      await add.click();
      await expect(name).toHaveValue('');
      await expect(select).toHaveValue('platform');
      await expect(trigger).toHaveText('本机设备认证器');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

import { recordInteraction } from '../../../shared/failure-video';
import { captureStep } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, openPopup } from '../helpers/popup';

test(
  localizedTitle(
    '【钱包身份 / UI】 WL-UI-152 通行密钥列表可进入简化的添加页',
    'WL-UI-152: open simplified passkey registration from the list',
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
      await captureStep(list.locator('.page-header'), '通行密钥管理入口');
      await recordInteraction(popup, 'WL-UI-152', async () => {
        await add.click();
        await expect(list).toBeHidden();
        await expect(form).toBeVisible();
      });
      const name = form.locator('#walletIdentityPasskeyDeviceNameInput');
      await expect(name).toHaveAttribute('type', 'text');
      await expect(form.locator('label[for="walletIdentityPasskeyDeviceNameInput"]')).toHaveText('通行密钥名称（选填）');
      await expect(form.locator('select')).toHaveCount(0);
      await expect(form).toContainText('同一个钱包身份可以添加多个通行密钥');
      await expect(form).toContainText('请只在你信任的设备或密码管理器中创建');
      await name.fill('Test phone');
      await expect(form.locator('#registerWalletIdentityPasskeyBtn')).toBeEnabled();

      // At the actual 380 x 600 popup size, text scrolls independently of the CTA.
      const hints = form.locator('.identity-passkey-type-hint');
      await hints.last().scrollIntoViewIfNeeded();
      const hintBounds = await hints.last().boundingBox();
      const submitBounds = await form.locator('#registerWalletIdentityPasskeyBtn').boundingBox();
      expect(hintBounds).not.toBeNull();
      expect(submitBounds).not.toBeNull();
      expect(hintBounds!.y + hintBounds!.height).toBeLessThanOrEqual(submitBounds!.y);
      expect(submitBounds!.y + submitBounds!.height).toBeLessThanOrEqual(600);
      expect(await form.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await captureStep(form, '添加通行密钥的说明和按钮', [name]);

      await form.locator('.back-btn').click();
      await expect(list).toBeVisible();
      await expect(form).toBeHidden();
      await add.click();
      await expect(name).toHaveValue('');
      await captureStep(form, '再次进入后名称已清空');
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

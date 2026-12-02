/**
 * social — SPA navigation, settings, logout + auth-guard redirect (8082).
 *
 * Drives the real Vue 3 SPA. Authenticated cases seed a real SIWE-issued JWT
 * into sessionStorage (see helpers/session) and land on `#/home/...`; the
 * login-page cases run unauthenticated.
 *
 * Selectors come from social/web/src/view/{Home,Login}.vue and
 * components/setting/Setting.vue.
 *
 * Env:
 *  - SOCIAL_WEB_URL       Vue 3 SPA (8082)
 *  - SOCIAL_BASE_URL      platform backend (8888)
 *  - SOCIAL_IDENTITY_URL  web3-identity (8901) — mints the seeded session
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import { befriend, newSiweIdentity, platformCtx, type Envelope } from '../helpers/auth';
import { openOnlineSession, seedSession } from '../helpers/session';

import { loadWalletContext, teardownWalletContext } from '../../wallet/helpers/extension';
import { createAndUnlockWallet, TEST_PASSWORD, waitForApproval } from '../../wallet/helpers/popup';
import { stubPublicEndpoints } from '../../wallet/helpers/network';
import { onboardWalletIdentity, resolveNodeUrl } from '../../router/helpers/identity';

const spaURL = () => envFor('social')['SOCIAL_WEB_URL'];
const platformURL = () => baseURLFor('social');
const identityURL = () => envFor('social')['SOCIAL_IDENTITY_URL'];

function skipIfNoStack() {
  test.skip(
    !spaURL() || !platformURL() || !identityURL(),
    'SOCIAL_WEB_URL / SOCIAL_BASE_URL / SOCIAL_IDENTITY_URL required',
  );
}
function skipIfNoSPA() {
  test.skip(!spaURL(), 'SOCIAL_WEB_URL not configured');
}

// SO-UI-010 (P1) — the "use local passport" entry opens verifyUrl in a new tab.
test(localizedTitle("【SPA 登录界面(钱包 / 通行证) / UI】 SO-UI-010 本机通行证入口在新标签打开 verifyUrl", "SO-UI-010 passport entry opens verifyUrl in a new tab"), async ({ page }) => {
  skipIfNoSPA();
  await page.goto(`${spaURL()}/#/login`);
  // Switch to identity mode; the SPA creates a passport session and renders the QR.
  await page.locator('.login-mode-switch-box').click();
  // Wait for the rendered QR image — proves session.verifyUrl is set (not just loading).
  await expect(page.locator('.login-qrcode-image')).toBeVisible({ timeout: 15_000 });

  const [popup] = await Promise.all([
    page.context().waitForEvent('page'),
    page.locator('.login-passport-local').click(),
  ]);
  // window.open sets the URL synchronously even if the passport page itself is slow.
  await popup.waitForLoadState('domcontentloaded').catch(() => {});
  expect(popup.url()).toContain('/identity/authorize');
});

// SO-UI-011 (P1) — QR-login polling success -> redirect to chat.
test(localizedTitle("【SPA 登录界面(钱包 / 通行证) / E2E】 SO-UI-011 二维码登录状态轮询成功后跳转聊天页", "SO-UI-011 QR-login polling success redirects to chat"), async ({ page, request }, testInfo) => {
  skipIfNoStack();
  testInfo.setTimeout(120_000);
  const wallet = await loadWalletContext();
  try {
    await stubPublicEndpoints(wallet.context);
    const popup = await createAndUnlockWallet(wallet.context, wallet.extensionId);
    const identity = await onboardWalletIdentity({ popup, request, password: TEST_PASSWORD });
    await page.goto(new URL('/#/login', spaURL()).href);
    const [created] = await Promise.all([
      page.waitForResponse(res => new URL(res.url()).pathname === '/api/identity/login/session'),
      page.locator('.login-mode-switch-box').click(),
    ]);
    const { data: session } = await created.json();
    await expect(page.locator('.login-qrcode-image')).toBeVisible();
    expect(new URL(session.verifyUrl).searchParams.get('requestId')).toBe(session.requestId);

    // A second browser holds the verified wallet. The original browser must
    // discover approval by polling, without cookies or callback-window events.
    const device = await wallet.context.newPage();
    await device.goto(new URL('/#/login', spaURL()).href);
    await device.waitForFunction(() => Boolean((window as any).ethereum?.isYeYing));
    const approval = waitForApproval(wallet.context, wallet.extensionId, { requestType: 'connect' });
    const accounts = device.evaluate(() => (window as any).ethereum.request({ method: 'eth_requestAccounts' }));
    await (await approval).locator('#approveConnect').click();
    await accounts;
    const { audience, nonce, scopes } = session;
    const presentation = await device.evaluate(params => (window as any).ethereum.request({
      method: 'wallet_identity_presentation', params: [params],
    }), { audience, nonce, scopes });
    const approved = await request.post(new URL('/api/v1/public/identity/authorize/approve', resolveNodeUrl()).href, {
      data: { requestId: session.requestId, presentation },
    });
    expect(approved.status()).toBe(200);
    const callback = new URL((await approved.json()).data.redirectTo);
    expect(callback.origin).toBe(new URL(spaURL()!).origin);
    expect(callback.pathname).toBe('/api/identity/callback');
    expect((await request.get(callback.href)).ok()).toBe(true);
    await expect(page).toHaveURL(/#\/home\/chat/, { timeout: 20_000 });
    const profile = await page.evaluate(async () => {
      const token = sessionStorage.getItem('accessToken');
      const response = await fetch('/api/user/self', { headers: { accessToken: token ?? '' } });
      const { data } = await response.json();
      return { walletAddress: data?.walletAddress, refreshed: Boolean(sessionStorage.getItem('refreshToken')) };
    });
    expect(profile.walletAddress?.toLowerCase()).toBe(identity.address.toLowerCase());
    expect(profile.refreshed).toBe(true);
  } finally {
    await teardownWalletContext(wallet);
  }
});

// SO-UI-013 (P1) — left nav renders chat / friends / groups entries.
test(localizedTitle("【前端导航与聊天界面 / UI】 SO-UI-013 左侧导航渲染聊天/好友/群组三入口", "SO-UI-013 left nav renders chat/friends/groups entries"), async ({ page }) => {
  skipIfNoStack();
  const user = await newSiweIdentity(platformURL()!, identityURL()!);
  await seedSession(page, user.login);
  await page.goto(`${spaURL()}/#/home/chat`);

  await expect(page.locator('.navi-bar')).toBeVisible({ timeout: 15_000 });
  // Three router-links in the menu.
  await expect(page.locator('.navi-bar .menu .link')).toHaveCount(3);
  await expect(page.locator('.navi-bar .icon-chat')).toBeVisible();
  await expect(page.locator('.navi-bar .icon-friend')).toBeVisible();
  await expect(page.locator('.navi-bar .icon-group')).toBeVisible();
});

// SO-UI-014 (P1) — switch between chat/friends/groups views in place (SPA, hash only).
test(localizedTitle("【前端导航与聊天界面 / UI】 SO-UI-014 在聊天/好友/群组视图间原地切换", "SO-UI-014 switch between chat/friends/groups views in place"), async ({ page }) => {
  skipIfNoStack();
  const user = await newSiweIdentity(platformURL()!, identityURL()!);
  await seedSession(page, user.login);
  await page.goto(`${spaURL()}/#/home/chat`);
  await expect(page.locator('.navi-bar')).toBeVisible({ timeout: 15_000 });

  await page.locator('.navi-bar .icon-friend').click();
  await expect(page).toHaveURL(/#\/home\/friend$/);
  await expect(page.locator('.navi-bar')).toBeVisible(); // stayed in the SPA shell

  await page.locator('.navi-bar .icon-group').click();
  await expect(page).toHaveURL(/#\/home\/group$/);
  await expect(page.locator('.navi-bar')).toBeVisible();

  await page.locator('.navi-bar .icon-chat').click();
  await expect(page).toHaveURL(/#\/home\/chat$/);
  await expect(page.locator('.content-box')).toBeVisible();
});

// SO-UI-015 (P1) — open the settings dialog and edit the profile nickName.
test(localizedTitle("【前端导航与聊天界面 / UI】 SO-UI-015 打开设置弹窗编辑资料", "SO-UI-015 open settings dialog to edit profile"), async ({ page }) => {
  skipIfNoStack();
  const user = await newSiweIdentity(platformURL()!, identityURL()!);
  await seedSession(page, user.login);
  await page.goto(`${spaURL()}/#/home/chat`);
  await expect(page.locator('.navi-bar')).toBeVisible({ timeout: 15_000 });

  // Bottom settings icon opens the Setting dialog.
  await page.locator('.navi-bar .icon-setting').click();
  const dialog = page.locator('.el-dialog:visible');
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.locator('.el-dialog__title')).toHaveText('设置');

  // Edit the nickName input. Target the "昵称" form-item specifically — the first
  // enabled input in the dialog is the hidden avatar-upload <input type=file>.
  const nickInput = dialog
    .locator('.el-form-item', { hasText: '昵称' })
    .locator('input:not([disabled])');
  await expect(nickInput).toBeVisible();
  const newNick = `E2E${Date.now() % 100000}`;
  await nickInput.fill(newNick);

  // Submit ("确 定"); a successful PUT /user/update closes the dialog.
  await dialog.getByRole('button', { name: /确\s*定/ }).click();
  await expect(page.locator('.el-dialog:visible')).toHaveCount(0, { timeout: 10_000 });
});

// SO-UI-016 (P1) — logout clears the session and returns to the login page.
test(localizedTitle("【前端导航与聊天界面 / E2E】 SO-UI-016 退出登录清除会话回到登录页", "SO-UI-016 logout clears session and returns to login"), async ({ page }) => {
  skipIfNoStack();
  const user = await newSiweIdentity(platformURL()!, identityURL()!);
  await seedSession(page, user.login);
  await page.goto(`${spaURL()}/#/home/chat`);
  await expect(page.locator('.navi-bar')).toBeVisible({ timeout: 15_000 });

  await page.locator('.navi-bar .icon-exit').click();
  await expect(page).toHaveURL(/#\/login$/, { timeout: 15_000 });
  // sessionStorage tokens were cleared by onExit().
  const token = await page.evaluate(() => sessionStorage.getItem('accessToken'));
  expect(token).toBeNull();
});

test(localizedTitle("【前端导航与聊天界面 / UI】 SO-UI-019 群聊 @ 成员", "SO-UI-019 group chat @ member"), async ({ page }) => {
  skipIfNoStack();
  test.slow();
  const owner = await newSiweIdentity(platformURL()!, identityURL()!);
  const member = await newSiweIdentity(platformURL()!, identityURL()!);
  await befriend(platformURL()!, owner, member);
  const ctx = await platformCtx(platformURL()!, owner.login.accessToken);
  const groupName = `mention-${Date.now().toString(36)}`;
  let groupId: number | undefined;
  try {
    const created = (await (await ctx.post('/group/create', { data: { name: groupName } })).json()) as Envelope<{ id: number }>;
    expect(created.code).toBe(200);
    groupId = created.data.id;
    const invite = await ctx.post('/group/invite', { data: { groupId, friendIds: [member.userId] } });
    expect((await invite.json()).code).toBe(200);
    const roster = (await (await ctx.get(`/group/members/${groupId}`)).json()) as Envelope<{ userId: number; showNickName: string }[]>;
    expect(roster.code).toBe(200);
    const memberName = roster.data.find((row) => row.userId === member.userId)?.showNickName;
    expect(memberName).toBeTruthy();

    await seedSession(page, owner.login);
    await page.goto(`${spaURL()}/#/home/group`);
    await page.locator('.group-items').getByText(groupName, { exact: true }).click();
    await page.getByRole('button', { name: '发消息' }).click();
    await expect(page).toHaveURL(/#\/home\/chat$/);
    const chat = page.locator('.chat-box');
    await expect(chat.getByText(groupName + '(2)', { exact: true })).toBeVisible();
    const editor = chat.locator('.edit-container[contenteditable="true"]');
    await editor.press('@');
    await chat.locator('.chat-at-box').getByText(memberName!, { exact: true }).click();
    const text = 'social mention fixture';
    await editor.press('End');
    await page.keyboard.insertText(text);

    const [response] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/message/group/send')),
      chat.getByRole('button', { name: '发送', exact: true }).click(),
    ]);
    expect((await response.json()).code).toBe(200);
    expect(response.request().postDataJSON().atUserIds.map(String)).toEqual([String(member.userId)]);
    await expect(chat.locator('.chat-message-item').getByText(text, { exact: false })).toBeVisible();
  } finally {
    if (groupId !== undefined) {
      await ctx.delete(`/group/delete/${groupId}`);
    }
    await ctx.dispose();
  }
});

test(localizedTitle("【前端导航与聊天界面 / UI】 SO-UI-021 从聊天窗口发起语音/视频通话弹出通话面板", "SO-UI-021 starts a video call and shows it on both clients"), async ({ browser, page }) => {
  skipIfNoStack();
  test.slow();
  const caller = await newSiweIdentity(platformURL()!, identityURL()!);
  const callee = await newSiweIdentity(platformURL()!, identityURL()!);
  await befriend(platformURL()!, caller, callee);
  await openOnlineSession(page, spaURL()!, caller.login, '/home/friend');
  const receiver = await browser.newContext();
  try {
    const receiverPage = await receiver.newPage();
    await openOnlineSession(receiverPage, spaURL()!, callee.login);
    await page.locator('.friend-item').first().click();
    await page.getByRole('button', { name: '发消息' }).click();
    const [call] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/webrtc/private/call')),
      page.locator('.chat-box').getByTitle('视频通话').click(),
    ]);
    expect(call.ok()).toBe(true);
    expect((await call.json()).code).toBe(200);
    const panel = page.locator('.rtc-private-video-dialog');
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/呼叫中/)).toBeVisible();
    await expect(receiverPage.getByTitle('接受', { exact: true })).toBeVisible();
    const [cancel] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/webrtc/private/cancel')),
      panel.getByTitle('取消', { exact: true }).click(),
    ]);
    expect(cancel.ok()).toBe(true);
    expect((await cancel.json()).code).toBe(200);
    await expect(receiverPage.getByTitle('接受', { exact: true })).toBeHidden();
  } finally {
    await receiver.close();
  }
});

// SO-UI-020 (P1) — unauthenticated chat access is redirected to login via API 401/400.
test(localizedTitle("【前端导航与聊天界面 / E2E】 SO-UI-020 未登录访问聊天页因 API 401 重定向回登录", "SO-UI-020 unauth chat access redirects to login"), async ({ page }) => {
  skipIfNoSPA();
  // No session seeded: Home.vue's GET /user/self returns NO_LOGIN (code 400),
  // and the axios interceptor does location.href = "/" -> hash redirect to /login.
  await page.goto(`${spaURL()}/#/home/chat`);
  await expect(page).toHaveURL(/#\/login$/, { timeout: 15_000 });
});

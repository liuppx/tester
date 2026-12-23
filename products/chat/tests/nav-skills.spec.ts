/**
 * chat — sidebar navigation, new-chat, setup gating, help, and skills
 * (CH-017..CH-022, CH-025, CH-027, CH-029).
 *
 * Logged-in cases authorize through the wallet extension and Node. Live model
 * scenarios import an isolated Router token from the local-source fixture.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { loginWithWallet, openRoute, SIDEBAR } from '../helpers/chat-auth';
import { liveTest } from '../helpers/live-conversation';
import { readPersistedState } from '../helpers/storage';

function skipIfNoService() {
  test.skip(!baseURLFor('chat'), 'CHAT_BASE_URL not configured');
}

// CH-017 — sidebar shows Discovery / NewChat main buttons plus help, settings, account.
test(
  localizedTitle(
    '【首页导航与路由 / UI】 CH-017 侧栏渲染发现/新建会话/帮助/设置入口',
    'CH-017 sidebar renders navigation entries',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await expect(page.locator(SIDEBAR).first()).toBeVisible();
    const barButtons = page.locator('[class*="sidebar-bar-button"]');
    await expect(barButtons).toHaveCount(2); // Discovery + NewChat(Session)
    await expect(page.locator('a[href="#/help"]')).toBeVisible();
    await expect(page.locator('a[href="#/settings"]')).toBeVisible();
    await expect(page.locator('[class*="sidebar-title"]').first()).toBeVisible();
  },
);

// CH-018 — clicking the NewChat main button navigates to /new-chat in-SPA.
test(
  localizedTitle(
    '【首页导航与路由 / UI】 CH-018 点击新建会话进入 /new-chat',
    'CH-018 new-chat button navigates to /new-chat',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await page
      .locator('button[class*="sidebar-bar-button"]')
      .filter({ hasText: /^(会话|Session)$/ })
      .click();
    await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/new-chat/);
    await expect(page.locator('[class*="new-chat"]').first()).toBeVisible();
  },
);

// CH-019 — home auto-redirects to /new-chat when a model is ready but no sessions exist.
liveTest(
  localizedTitle(
    '【首页导航与路由 / E2E】 CH-019 首页在无会话时自动进入新建会话',
    'CH-019 empty-session home redirects to /new-chat',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    expect(liveConversation).toBeDefined();
    await openRoute(page, '/');
    await expect(page).toHaveURL(/#\/new-chat(?:\?|$)/);
    await expect(page.locator('[class*="new-chat"]').first()).toBeVisible();
  },
);

// CH-020 — with no usable model, protected navigation is guided to /setup.
test(
  localizedTitle(
    '【首页导航与路由 / E2E】 CH-020 无可用模型时引导到 Setup 页',
    'CH-020 no-model navigation is guided to /setup',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await page.goto(new URL('/#/chat', page.url()).href);
    await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/setup/);
    await expect(page.locator('[class*="setup-page"]').first()).toBeVisible();
    await expect(page.locator('[class*="setup-title"]').first()).toBeVisible();
  },
);

// CH-021 — model-load failure shows a Bootstrap error with a retry entry.
liveTest(
  localizedTitle(
    '【首页导航与路由 / UI】 CH-021 模型加载失败展示重试入口',
    'CH-021 model-load failure shows retry',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    expect(liveConversation).toBeDefined();
    let modelRequests = 0;
    let catalogUnavailable = true;
    await page.route('**/v1/models**', async (route) => {
      modelRequests += 1;
      if (catalogUnavailable) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: '{"error":"temporarily unavailable"}',
        });
        return;
      }
      await route.continue();
    });

    await page.reload();
    const retry = page.getByRole('button', { name: /Reload|Retry|重新加载|重试/i });
    await expect(retry).toBeVisible({ timeout: 15_000 });
    catalogUnavailable = false;
    await retry.click();
    await expect(page.locator('[class*="model-selector"] select')).toBeVisible({ timeout: 30_000 });
    expect(modelRequests).toBeGreaterThanOrEqual(2);
  },
);

// CH-022 — /help is reachable without logging in.
test(
  localizedTitle(
    '【首页导航与路由 / UI】 CH-022 帮助页 /help 免登录可访问',
    'CH-022 help page is accessible without login',
  ),
  async ({ page }) => {
    skipIfNoService();
    await page.goto('/#/help');
    // Not bounced to /auth (help is an allowed unauth path).
    await expect.poll(() => page.url(), { timeout: 10_000 }).toMatch(/#\/help/);
    // Help renders its header title even for an unauthenticated visitor.
    await expect(page.locator('.window-header-main-title').first()).toBeVisible({
      timeout: 15_000,
    });
  },
);

// CH-025 — new-chat renders the featured-skills area (or its empty state).
test(
  localizedTitle(
    '【新建对话(new-chat) / UI】 CH-025 精选技能列表渲染',
    'CH-025 new-chat renders featured skills area',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await page.goto(new URL('/#/new-chat', page.url()).href);
    await expect(page.locator('[class*="new-chat"]').first()).toBeVisible();
    // Either populated featured masks or the documented empty-skills placeholder.
    const featured = page.locator('[class*="featured-masks"]');
    const empty = page.locator('[class*="empty-skills"]');
    await expect(featured.or(empty).first()).toBeVisible({ timeout: 15_000 });
  },
);

// CH-027 — the "More/All" entry jumps to /discovery?type=skill.
test(
  localizedTitle(
    '【新建对话(new-chat) / UI】 CH-027 "更多/探索技能"跳转发现页',
    'CH-027 more-skills navigates to discovery',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await page.goto(new URL('/#/new-chat', page.url()).href);
    await expect(page.locator('[class*="new-chat"]').first()).toBeVisible();
    const more = page
      .locator('[class*="section-header"] button')
      .filter({ hasText: /^(全部|All)$/ });
    await more.click();
    await expect.poll(() => page.url(), { timeout: 15_000 }).toMatch(/#\/discovery\?type=skill/);
  },
);

// CH-029 — the Return button navigates back to the home route.
test(
  localizedTitle(
    '【新建对话(new-chat) / UI】 CH-029 返回按钮回到首页',
    'CH-029 new-chat return goes home',
  ),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await page.goto(new URL('/#/new-chat', page.url()).href);
    await expect(page.locator('[class*="new-chat"]').first()).toBeVisible();
    await page
      .getByRole('button', { name: /Return|返回/ })
      .first()
      .click();
    await expect
      .poll(() => new URL(page.url()).hash, { timeout: 15_000 })
      .toMatch(/^#\/($|setup|new-chat)/); // home resolves to setup here (no model)
  },
);

// CH-023 / CH-024 / CH-026 / CH-028 need a ready model or a deletable custom skill.
liveTest(
  localizedTitle(
    '【新建对话(new-chat) / E2E】 CH-023 空白会话:输入草稿后开始对话',
    'CH-023 blank-session draft starts a chat',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start('Reply with exactly the word started.');
    await expect(page).toHaveURL(/#\/chat(?:\?|$)/);
    await expect(liveConversation.reply(/^started[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  },
);
liveTest(
  localizedTitle(
    '【新建对话(new-chat) / UI】 CH-024 新建会话模型下拉选择',
    'CH-024 new-chat model dropdown selection',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    expect(liveConversation).toBeDefined();
    const modelSelect = page.locator('[class*="model-selector"] select');
    await expect(modelSelect).toBeVisible();
    const modelOptions = await modelSelect
      .locator('option')
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).filter(Boolean),
      );
    expect(modelOptions.length).toBeGreaterThan(0);
    const selectedModel = modelOptions[0];
    if (!selectedModel) throw new Error('Chat did not provide a selectable model option');
    await modelSelect.selectOption(selectedModel);
    await expect(modelSelect).toHaveValue(selectedModel);
  },
);
liveTest(
  localizedTitle(
    '【新建对话(new-chat) / E2E】 CH-026 点击精选技能创建对应会话',
    'CH-026 featured skill creates a session',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    expect(liveConversation).toBeDefined();
    const featuredSkill = page.locator('[class*="featured-masks"]').first();
    await expect(featuredSkill).toBeVisible({ timeout: 15_000 });
    await featuredSkill.click();
    const input = page.locator('textarea[class*="launch-input"]');
    await expect(input).toBeVisible();
    await input.fill('Reply with exactly the word skill.');
    await liveConversation.send(() => input.press('Enter'));
    await expect(liveConversation.reply(/^skill[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  },
);
test(
  localizedTitle('【新建对话(new-chat) / UI】 CH-028 删除技能卡片', 'CH-028 delete a skill card'),
  async ({ chatWallet }) => {
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await openRoute(page, '/skills');
    await expect(page.getByText('Skills', { exact: true }).first()).toBeVisible();

    const skillCount = async () => {
      const state = await readPersistedState(page, 'skill-store');
      return state?.skills ? Object.keys(state.skills).length : 0;
    };
    const before = await skillCount();
    const name = 'Removable skill ' + Date.now();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: /Import/ }).click(),
    ]);
    await chooser.setFiles({
      name: 'skill.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ name, description: 'A launchable local test skill' })),
    });
    await expect.poll(skillCount).toBe(before + 1);
    const customSkill = page.locator('[class*="mask-item"]').filter({ has: page.getByText(name, { exact: true }) });
    await customSkill.hover();
    await customSkill.getByRole('button', { name: /Delete|删除/i }).click();
    const confirm = page
      .locator('.modal-mask')
      .last()
      .getByRole('button', { name: /Confirm|确认/ });
    await confirm.click();
    await expect.poll(skillCount).toBe(before);
    await expect(customSkill).toHaveCount(0);
    await page.reload();
    await expect(page.locator(SIDEBAR).first()).toBeVisible({ timeout: 30_000 });
    await openRoute(page, '/skills');
    await expect(page.getByPlaceholder('Search Skills')).toBeVisible({ timeout: 15_000 });
    await expect(customSkill).toHaveCount(0);
  },
);

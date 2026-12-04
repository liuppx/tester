import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { loginWithWallet, openRoute } from '../helpers/chat-auth';
import { readPersistedState } from '../helpers/storage';

function skipNoService() {
  test.skip(!baseURLFor('chat'), 'CHAT_BASE_URL not configured');
}

// CH-077 — discovery page browses skills / tools.
test(localizedTitle("【技能/面具/插件/工具/发现 / UI】 CH-077 发现页浏览技能/工具", "CH-077 discovery page renders skill and tool entries"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/discovery?type=skill');
  await expect(page.getByText('Discovery', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });
  // Switching the marketplace type keeps the page rendered (skill/tool views).
  await openRoute(page, '/discovery?type=tool');
  await expect(page.getByText('Discovery', { exact: true }).first()).toBeVisible();
});

// CH-078 — skill editor creates a local (custom) skill persisted to skill-store.
test(localizedTitle("【技能/面具/插件/工具/发现 / E2E】 CH-078 技能编辑器创建自定义技能", "CH-078 skill editor creates a local skill"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/skills');
  await expect(page.getByText('Skills', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });

  const skillCount = async () => {
    const state = await readPersistedState(page, 'skill-store');
    const skills = state?.skills; // Record<string, Skill>
    return skills ? Object.keys(skills).length : 0;
  };
  const before = await skillCount();

  await page.getByText('Create Local Skill', { exact: true }).click();
  // The skill editor opens with an editable bot-name field.
  await expect(page.locator('input[aria-label="Bot Name"]').first()).toBeVisible({
    timeout: 5_000,
  });

  await expect.poll(skillCount, { timeout: 5_000 }).toBe(before + 1);
});

// CH-079 — /masks reuses the skill editor (compat route).
test(localizedTitle("【技能/面具/插件/工具/发现 / UI】 CH-079 面具路由 /masks 兼容旧入口", "CH-079 masks route reuses the skill editor"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/masks');
  // Same page shell as /skills.
  await expect(page.getByText('Skills', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByText('Create Local Skill', { exact: true })).toBeVisible();
});

// CH-080 — plugins page manages plugins.
test(localizedTitle("【技能/面具/插件/工具/发现 / UI】 CH-080 插件页 /plugins 管理", "CH-080 plugins page renders"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/plugins');
  await expect(page.getByText('OpenAPI Import', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });
});

test(localizedTitle("【技能/面具/插件/工具/发现 / UI】 CH-081 工具市场 /tools 浏览", "CH-081 users can browse the tool marketplace"), async ({ chatWallet, request }) => {
  const config = await request.get('/api/config');
  expect(config.ok()).toBe(true);
  test.skip(!(await config.json()).enableTools, 'Tool marketplace requires ENABLE_TOOLS=1');
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/tools');
  await expect(page.getByPlaceholder('Search tools')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^\d+ tools configured$/)).toBeVisible();
});

test(localizedTitle("【技能/面具/插件/工具/发现 / E2E】 CH-082 启用工具运行时(ENABLE_TOOLS)", "CH-082 enabled tool runtime loads its configuration"), async ({ chatWallet, request }) => {
  const config = await request.get('/api/config');
  expect(config.ok()).toBe(true);
  test.skip(!(await config.json()).enableTools, 'Tool runtime requires ENABLE_TOOLS=1');
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/tools');
  await expect(page.getByRole('button', { name: 'Restart All' })).toBeEnabled({ timeout: 15_000 });
  // The tool page can retain the setup redirect query while the authenticated
  // workspace finishes restoring its model configuration. The rendered page
  // and enabled runtime control are the contract under test here.
  await expect(page.getByPlaceholder('Search tools')).toBeVisible();
});

test.describe('disabled tool runtime', () => {
  const url = process.env.CHAT_ACCESS_CODE_BASE_URL || baseURLFor('chat');
  test.use({ baseURL: url, chatOrigin: url });

  test(localizedTitle("【技能/面具/插件/工具/发现 / UI】 CH-083 工具未启用时降级", "CH-083 disabled tool runtime redirects users out of the tool marketplace"), async ({ chatWallet, request }) => {
    const config = await request.get('/api/config', { timeout: 60_000 });
    expect(config.ok()).toBe(true);
    const enabled = (await config.json()).enableTools;
    if (process.env.TESTER_LOCAL_SOURCE_MODE === '1') {
      expect(enabled).toBe(false);
    } else {
      test.skip(enabled, 'Disabled tool runtime scenario requires ENABLE_TOOLS=0');
    }
    const { page } = chatWallet;
    await loginWithWallet(chatWallet);
    await openRoute(page, '/tools');
    await expect(page).toHaveURL(/#\/(?:setup(?:\?.*)?)?$/, { timeout: 20_000 });
    await expect(page.getByPlaceholder('Search tools')).toBeHidden();
  });
});

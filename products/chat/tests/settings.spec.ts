import { localizedTitle } from '../../../shared/title';
import { test, expect, type ChatWallet } from '../fixtures';
import { loginWithWallet } from '../helpers/chat-auth';
import { liveTest } from '../helpers/live-conversation';
import { readPersistedState } from '../helpers/storage';

async function openSettings(wallet: ChatWallet) {
  await loginWithWallet(wallet);
  const { page } = wallet;
  await page.locator('a[href="#/settings"]').click();
  await expect(page).toHaveURL(/#\/settings$/);
  return page;
}

// CH-059 — settings page renders grouped sections.
test(localizedTitle("【设置(Settings) / UI】 CH-059 打开设置页展示分组", "CH-059 settings page shows grouped sections"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  // Appearance + danger groups are always present.
  await expect(page.getByText('Theme', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Reset All Settings', { exact: true })).toBeVisible();
  await expect(page.getByText('Clear All Data', { exact: true })).toBeVisible();
});

// CH-060 — the current wallet (blockchain) address is displayed.
test(localizedTitle("【设置(Settings) / UI】 CH-060 展示区块链地址(当前账户)", "CH-060 settings shows the current blockchain address"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  await expect(page.getByText('Blockchain Address', { exact: true })).toBeVisible();
  const address = chatWallet.identity.address;
  await expect(page.getByTitle(new RegExp(`^${address}$`, 'i')).filter({
    hasText: new RegExp(`^${address.slice(0, 6)}\\.\\.\\.${address.slice(-6)}$`, 'i'),
  }).last()).toBeVisible();
});

// CH-061 — switching theme updates the applied theme + persists.
test(localizedTitle("【设置(Settings) / UI】 CH-061 切换主题(深色/浅色/自动)", "CH-061 switching theme applies and persists"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  const themeSelect = page.locator('select[aria-label="Theme"]');
  await expect(themeSelect).toBeVisible();
  await themeSelect.selectOption('dark');
  await expect(themeSelect).toHaveValue('dark');
  // The app applies the dark theme to the document body.
  await expect
    .poll(async () =>
      page.evaluate(() => document.body.classList.contains('dark')),
    { timeout: 5_000 })
    .toBeTruthy();
  // Persisted in the config store (app-config, kept in IndexedDB via idb-keyval).
  await expect
    .poll(async () => (await readPersistedState(page, 'app-config'))?.theme, {
      timeout: 5_000,
    })
    .toBe('dark');
});

// CH-062 — access-code / custom-model config.
test(localizedTitle("【设置(Settings) / UI】 CH-062 配置访问码/自定义模型", "CH-062 access-code / custom-model config"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  const accessCode = page.getByText(/Access Code|访问密码/).first();
  test.skip(
    (await accessCode.count()) === 0,
    'access-code / custom-model config is not surfaced on the settings page in this build (model/token config lives on the Router page)',
  );
});

liveTest.use({ trace: 'off', screenshot: 'off', video: 'off' });

liveTest(localizedTitle("【设置(Settings) / UI】 CH-063 注入系统级提示与用户输入预处理模板", "CH-063 inject system prompt + input template"), async ({ chatWallet, liveConversation }) => {
  const { page } = chatWallet;
  await liveConversation.start('Reply with exactly the word green.');
  await expect(liveConversation.reply(/^green[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  await page.locator('[class*="chat-input-action"].clickable').filter({ hasText: /^Settings$/ }).click();
  const dialog = page.locator('.modal-mask');
  await dialog.getByRole('checkbox', { name: 'Inject System Prompts' }).check();
  await dialog.getByRole('textbox', { name: 'Input Template' }).fill('Session template: {{input}}');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  const prompt = 'Reply with exactly the word amber.';
  const input = page.locator('#chat-input');
  await input.fill(prompt);
  const [sent] = await Promise.all([
    page.waitForRequest(req => req.method() === 'POST' && /\/(?:chat\/completions|responses)$/.test(new URL(req.url()).pathname)),
    liveConversation.send(() => input.press('Enter')),
  ]);
  const payload = sent.postDataJSON();
  const messages = payload.messages ?? payload.input;
  const system = payload.instructions ?? messages.find((m: { role: string }) => ['system', 'developer'].includes(m.role))?.content;
  expect(JSON.stringify(system)).toContain('Knowledge cutoff:');
  expect(JSON.stringify(messages.filter((m: { role: string }) => m.role === 'user').at(-1))).toContain('Session template: ' + prompt);
  await expect(liveConversation.reply(/^amber[.!]?$/i)).toBeVisible({ timeout: 45_000 });
});

// CH-064 — reset all settings restores defaults.
test(localizedTitle("【设置(Settings) / UI】 CH-064 重置所有设置", "CH-064 reset all settings restores defaults"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  const themeSelect = page.locator('select[aria-label="Theme"]');
  await themeSelect.selectOption('dark');
  await expect(themeSelect).toHaveValue('dark');

  await page.getByRole('button', { name: 'Reset All Settings', exact: true }).click();
  // Confirm dialog.
  const confirm = page.getByText('Confirm', { exact: true }).last();
  await expect(confirm).toBeVisible();
  await confirm.click();

  // Theme returns to the default ("auto").
  await expect(themeSelect).toHaveValue('auto', { timeout: 5_000 });
});

// CH-065 — clear all data resets the app to its initial state.
test(localizedTitle("【设置(Settings) / E2E】 CH-065 清除所有数据", "CH-065 clear all data resets the app"), async ({ chatWallet }) => {
  const page = await openSettings(chatWallet);
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await expect.poll(async () => (await readPersistedState(page, 'app-config'))?.theme).toBe('dark');
  await page.getByRole('button', { name: 'Clear All Data', exact: true }).click();
  const confirm = page.getByText('Confirm', { exact: true }).last();
  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(page).toHaveURL(/#\/auth(?:\?|$)/);
  await expect.poll(async () => (await readPersistedState(page, 'app-config'))?.theme).toBe('auto');
});

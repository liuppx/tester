import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readPersistedState } from '../helpers/storage';
import type { Page } from '@playwright/test';
import { liveTest } from '../helpers/live-conversation';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loginWithWallet, waitForSidebar, SIDEBAR } from '../helpers/chat-auth';

// CH-043 — the sidebar session list renders items with title and message-count subtitle.
test(localizedTitle("【会话管理 / UI】 CH-043 会话列表展示与切换", "CH-043 session list renders with count subtitle"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await expect(page.locator(SIDEBAR).first()).toBeVisible();
  const items = page.locator('[class*="chat-item"]');
  await expect(items.first()).toBeVisible({ timeout: 15_000 });
  expect(await items.count()).toBeGreaterThanOrEqual(1);
  await expect(page.locator('[class*="chat-item-title"]').first()).toBeVisible();
  // Subtitle "N messages" (Locale.ChatItem.ChatItemCount).
  await expect(page.locator('[class*="chat-item-count"]').first()).toBeVisible();
});

// CH-048 — /search-chat renders the search UI and accepts a query.
test(localizedTitle("【会话管理 / UI】 CH-048 搜索会话 /search-chat", "CH-048 search-chat page accepts a query"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await page.goto(new URL('/#/search-chat', page.url()).href);
  const bar = page.locator('input[class*="search-bar"]');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.window-header-main-title')).toBeVisible();
  await bar.fill('hello');
  // No crash and the query is retained.
  await expect(bar).toHaveValue('hello');
});

// CH-049 — sessions persist across a reload (chat-next-web-store).
test(localizedTitle("【会话管理 / E2E】 CH-049 会话持久化(刷新后恢复)", "CH-049 sessions persist across reload"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await expect(page.locator(SIDEBAR).first()).toBeVisible();
  const items = page.locator('[class*="chat-item"]');
  await expect(items.first()).toBeVisible({ timeout: 15_000 });
  const before = await items.count();
  expect(before).toBeGreaterThanOrEqual(1);
  await page.reload();
  await waitForSidebar(page);
  await expect
    .poll(() => page.locator('[class*="chat-item"]').count(), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(before);
});

liveTest.use({ trace: 'off', screenshot: 'off', video: 'off' });

async function renameSession(page: Page, title: string) {
  const header = page.locator('[class*="chat-body-main-title"]');
  await header.click();
  const dialog = page.locator('.modal-mask');
  await dialog.locator('input[type="text"]').fill(title);
  await dialog.getByRole('button', { name: /Confirm/ }).click();
  await expect(header).toHaveText(title);
}

liveTest(localizedTitle("【会话管理 / E2E】 CH-044 新建并删除会话", "CH-044 create and delete a session"), async ({ chatWallet, liveConversation }) => {
  const { page } = chatWallet;
  const titles = page.locator('[class*="chat-item-title"]');
  await expect(titles.first()).toBeVisible();
  const originalTitles = await titles.allTextContents();
  await liveConversation.start('Reply with exactly the word blue.');
  await expect(liveConversation.reply(/^blue[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  await expect(titles).toHaveCount(originalTitles.length + 1);
  const selected = page.locator('[class*="chat-item-selected"]');
  await selected.hover();
  await selected.locator('[class*="chat-item-delete"]').click();
  await expect(titles).toHaveText(originalTitles);
  await page.reload();
  await expect(titles).toHaveText(originalTitles);
});

liveTest(localizedTitle("【会话管理 / UI】 CH-045 修改会话标题", "CH-045 rename a session title"), async ({ chatWallet, liveConversation }) => {
  const { page } = chatWallet;
  await liveConversation.start('Reply with exactly the word violet.');
  await expect(liveConversation.reply(/^violet[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  const title = 'Renamed conversation ' + Date.now();
  await renameSession(page, title);
  await page.reload();
  await expect(page.locator('[class*="chat-body-main-title"]')).toHaveText(title);
  await expect(page.locator('[class*="chat-item-selected"] [class*="chat-item-title"]')).toHaveText(title);
});

liveTest(localizedTitle("【会话管理 / UI】 CH-046 刷新/自动生成标题", "CH-046 refresh / auto-generate title"), async ({ chatWallet, liveConversation }) => {
  const { page } = chatWallet;
  await liveConversation.start('The topic is Saturn. What planet has rings? Reply with just Saturn.');
  await expect(liveConversation.reply(/^Saturn[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  await renameSession(page, 'Before refresh');
  const [response] = await Promise.all([
    page.waitForResponse(item => item.request().method() === 'POST' &&
      /\/(?:chat\/completions|responses)$/.test(new URL(item.url()).pathname), { timeout: 45_000 }),
    page.getByTitle('Refresh Title', { exact: true }).click(),
  ]);
  expect(response.ok(), 'Title generation HTTP ' + response.status()).toBe(true);
  await expect(page.locator('[class*="chat-body-main-title"]')).toHaveText(/Saturn|rings?|土星|行星环/i, { timeout: 45_000 });
});
test(localizedTitle("【会话管理 / UI】 CH-047 会话置顶/取消置顶", "CH-047 pin / unpin a session"), async () => {
  test.skip(
    true,
    'no session-level pin feature exists in this build — the Pin action is message-level (Chat.Actions.Pin), not a sidebar session pin. Flagged as a product gap vs. the case spec.',
  );
});
liveTest(localizedTitle("【会话管理 / E2E】 CH-050 会话数据导入/合并", "CH-050 import / merge session data"), async ({ chatWallet, liveConversation }) => {
  const { page } = chatWallet;
  await liveConversation.start('Reply with exactly the word aqua.');
  await expect(liveConversation.reply(/^aqua[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  await renameSession(page, 'Local conversation');
  await page.goto(new URL('/#/storage', page.url()).href);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Local dataExport' }).click(),
  ]);
  const file = await download.path();
  if (!file) throw new Error('Chat did not produce a local backup file');
  const backup = JSON.parse(await readFile(file, 'utf8'));
  await download.delete();
  type Session = { id: string; topic: string; messages: { id: string; content: string }[] };
  const chat = backup['chat-next-web-store'] as { sessions: Session[] };
  const local = chat.sessions.find(item => item.topic === 'Local conversation');
  if (!local) throw new Error('Exported backup is missing the current conversation');
  const imported = { ...local, id: randomUUID(), topic: 'Imported conversation',
    messages: local.messages.map(message => ({ ...message, id: randomUUID() })) };
  chat.sessions.push(imported);
  const payload = { name: 'conversation-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) };
  const titles = page.locator('[class*="chat-item-title"]');
  for (let attempt = 0; attempt < 2; attempt++) {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Local dataImport' }).click(),
    ]);
    await Promise.all([page.waitForEvent('domcontentloaded'), chooser.setFiles(payload)]);
    for (const session of [local, imported]) {
      await expect(titles.filter({ hasText: session.topic })).toHaveCount(1);
      const state = await readPersistedState<{ sessions: Session[] }>(page, 'chat-next-web-store');
      const saved = state?.sessions.find(item => item.id === session.id);
      expect(saved?.messages.map(m => m.id)).toEqual(session.messages.map(m => m.id));
      expect(saved?.messages.some(m => typeof m.content === 'string' && /^aqua[.!]?$/i.test(m.content.trim()))).toBe(true);
    }
  }
});

import { randomBytes } from 'node:crypto';
import { localizedTitle } from '../../../shared/title';
import { expect, baseURLFor } from '../fixtures';
import { readPersistedState } from '../helpers/storage';
import { liveTest } from '../helpers/live-conversation';

liveTest.use({ trace: 'off', screenshot: 'off', video: 'off' });

liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-030 发送消息获得流式回复',
    'CH-030 send message gets streamed reply',
  ),
  async ({ liveConversation }) => {
    await liveConversation.start('Reply with exactly the word green.');
    await expect(liveConversation.reply(/^green[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  },
);

liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-031 多轮上下文连续对话',
    'CH-031 multi-turn context continuity',
  ),
  async ({ chatWallet, liveConversation }) => {
    const planetName = `Orba-${randomBytes(4).toString('hex')}`;
    await liveConversation.start(
      `In this fictional story the planet is called ${planetName}. Reply only "acknowledged".`,
    );
    await expect(liveConversation.reply(/^acknowledged[.!]?$/i)).toBeVisible({ timeout: 45_000 });
    const input = chatWallet.page.locator('#chat-input');
    await input.fill('What is the name of the planet in this story? Reply with only its name.');
    await liveConversation.send(() => input.press('Enter'));
    await expect(liveConversation.reply(new RegExp(`^${planetName}[.!]?$`, 'i'))).toBeVisible({
      timeout: 45_000,
    });
  },
);

liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-032 流式过程中"停止响应"中断',
    'CH-032 stop streaming mid-response',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    const input = page.locator('textarea[class*="launch-input"]');
    await input.fill('Write a long numbered list with at least 300 items. Start now.');
    await liveConversation.send(() => input.press('Enter'));

    const assistantMessage = page
      .locator('[class*="chat-message-container"]')
      .filter({ has: page.locator('[class*="chat-model-name"]') })
      .last();
    await assistantMessage.hover();
    const stop = assistantMessage
      .locator('[class*="chat-input-action"].clickable')
      .filter({ hasText: /^Stop$/ });
    await expect(stop).toBeVisible({ timeout: 15_000 });
    await stop.click();
    await expect(stop).toHaveCount(0, { timeout: 15_000 });
    await expect(assistantMessage.locator('[class*="chat-message-item"]')).not.toBeEmpty();
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-033 重试/重新生成回复',
    'CH-033 retry / regenerate reply',
  ),
  async ({ chatWallet, liveConversation }) => {
    const prompt = 'Reply with exactly the word violet.';
    await liveConversation.start(prompt);
    const reply = liveConversation.reply(/^violet[.!]?$/i);
    await expect(reply).toBeVisible({ timeout: 45_000 });
    const message = chatWallet.page
      .locator('[class*="chat-message-container"]')
      .filter({ has: chatWallet.page.getByText(/^violet[.!]?$/i) });
    await message.hover();
    const retry = message
      .locator('[class*="chat-input-action"].clickable')
      .filter({ has: chatWallet.page.getByText('Retry', { exact: true }) });
    await liveConversation.send(() => retry.click());
    await expect(reply).toBeVisible({ timeout: 45_000 });
    await expect(
      chatWallet.page.locator('[class*="chat-message-item"]').getByText(prompt, { exact: true }),
    ).toHaveCount(1);
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-034 编辑已发送消息并重发',
    'CH-034 edit a sent message and resend',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start('Reply with exactly the word violet.');

    const oldPrompt = 'Reply with exactly the word violet.';
    const updatedPrompt = 'Reply with exactly the word amber.';
    const userMessage = page.locator('[class*="chat-message-user"]').filter({ hasText: oldPrompt });
    await userMessage.hover();
    await userMessage.getByRole('button', { name: /Edit/i }).click();

    const editDialog = page.locator('.modal-mask').last();
    await editDialog.locator('textarea').fill(updatedPrompt);
    await editDialog.getByRole('button', { name: /Confirm|确认/ }).click();
    await expect(userMessage).toHaveCount(0);
    const editedMessage = page.locator('[class*="chat-message-user"]').filter({ hasText: updatedPrompt });
    await editedMessage.hover();

    const retry = editedMessage
      .locator('[class*="chat-input-action"].clickable')
      .filter({ hasText: /^Retry$/ });
    await liveConversation.send(() => retry.click());
    await expect(liveConversation.reply(/^amber[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / UI】 CH-035 删除单条消息',
    'CH-035 delete a single message',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    const answer = 'Reply with exactly the word teal.';
    await liveConversation.start(answer);
    const assistantMessage = page
      .locator('[class*="chat-message-container"]')
      .filter({ has: page.getByText(/^teal[.!]?$/i) })
      .last();
    await assistantMessage.hover({ timeout: 45_000 });
    await assistantMessage
      .locator('[class*="chat-input-action"].clickable')
      .filter({ hasText: /^Delete$/ })
      .click();
    await expect(liveConversation.reply(/^teal[.!]?$/i)).toHaveCount(0);
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / UI】 CH-036 复制消息内容',
    'CH-036 copy message content',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await liveConversation.start('Reply with exactly the word indigo.');

    const assistantMessage = page
      .locator('[class*="chat-message-container"]')
      .filter({ has: page.getByText(/^indigo[.!]?$/i) })
      .last();
    await assistantMessage.hover({ timeout: 45_000 });
    await assistantMessage
      .locator('[class*="chat-input-action"].clickable')
      .filter({ hasText: /^Copy$/ })
      .click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            navigator as unknown as {
              clipboard: { readText: () => Promise<string> };
            }
          ).clipboard.readText(),
        ),
      )
      .toBe('indigo');
  },
);
liveTest.describe('Conversation model selection', () => {
  liveTest.use({ includeSwitchModel: true });

  liveTest(localizedTitle(
    '【LLM 会话(依赖 key/令牌) / UI】 CH-037 会话内切换模型',
    'CH-037 switch model within a conversation',
  ), async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    const firstModel = process.env.ROUTER_PERSONAL_UPSTREAM_MODEL!.trim();
    const secondModel = process.env.CHAT_SWITCH_MODEL!.trim();
    await liveConversation.start('Reply with exactly the word blue.');
    await expect(liveConversation.reply(/^blue[.!]?$/i)).toBeVisible({ timeout: 45_000 });

    const controls = page.locator('[class*="chat-input-action"].clickable');
    await controls.filter({ has: page.getByText(firstModel, { exact: true }) }).click();
    const choices = page.locator('[class*="selector-content"]');
    await choices.getByText(secondModel + ' (', { exact: false }).click();
    await expect(controls.filter({ has: page.getByText(secondModel, { exact: true }) })).toBeVisible();

    const input = page.locator('#chat-input');
    await input.fill('Reply with exactly the word orange.');
    const [inference] = await Promise.all([
      page.waitForRequest(req => req.method() === 'POST' && /\/(?:chat\/completions|responses)$/.test(new URL(req.url()).pathname)
        && JSON.stringify(req.postDataJSON()).includes('exactly the word orange')),
      liveConversation.send(() => input.press('Enter')),
    ]);
    expect(inference.postDataJSON().model).toBe(secondModel);
    await expect(liveConversation.reply(/^orange[.!]?$/i)).toBeVisible({ timeout: 45_000 });
  });
});
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / UI】 CH-038 Markdown/代码块渲染',
    'CH-038 markdown / code block rendering',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start(
      'Return a short TypeScript code block that declares `const answer = 42;` and no other text.',
    );
    const assistantMessage = page
      .locator('[class*="chat-message-container"]')
      .filter({ has: page.locator('[class*="chat-model-name"]') })
      .last();
    await expect(assistantMessage.locator('pre code')).toContainText('const answer = 42');
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-039 上传图片进行多模态提问',
    'CH-039 multimodal image-upload question',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start('Reply with exactly the word ready.');
    await expect(liveConversation.reply(/^ready[.!]?$/i)).toBeVisible({ timeout: 45_000 });
    const colors = ['red', 'green', 'blue', 'yellow'];
    const color = colors[randomBytes(1).readUInt8(0) % colors.length];
    if (!color) throw new Error('Missing fixture color');
    const png = await page.evaluate((fill) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
    }, color);
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('[class*="chat-input-action"].clickable').filter({ hasText: /^Upload Images$/ }).click(),
    ]);
    await chooser.setFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    const preview = page.locator('[class*="attach-image"][style*="background-image"]');
    await expect(preview).toBeVisible();
    const input = page.locator('#chat-input');
    await input.fill('Name the solid color in the attached image. Reply with just one English color word.');
    const inference = page.waitForRequest(req => req.method() === 'POST'
      && /\/(?:chat\/completions|responses)$/.test(new URL(req.url()).pathname));
    await Promise.all([
      inference.then(req => {
        const payload = req.postDataJSON();
        const messages = payload.messages ?? payload.input;
        const parts = messages.flatMap((message: { content?: unknown }) => Array.isArray(message.content) ? message.content : []);
        const image = parts.find((part: { type: string }) => ['image_url', 'input_image'].includes(part.type));
        const url = typeof image?.image_url === 'string' ? image.image_url : image?.image_url?.url;
        expect(typeof url, 'Inference request includes an image URL').toBe('string');
        expect(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname),
          'The remote vision model cannot download a loopback image URL from the inference request').toBe(false);
      }),
      liveConversation.send(() => input.press('Enter')),
    ]);
    await expect(liveConversation.reply(new RegExp('^' + color + '[.!]?$', 'i'))).toBeVisible({ timeout: 45_000 });
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-040 无效/错误 API Key 时优雅报错',
    'CH-040 invalid/wrong API key graceful error',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    const routerURL = baseURLFor('router');
    if (!routerURL) throw new Error('CH-040 requires the local Router source service');
    const routerOrigin = new URL(routerURL).origin;
    await page.route((url) => {
      const requestURL = new URL(url);
      return requestURL.origin === routerOrigin
        && /\/(?:chat\/completions|responses)$/.test(requestURL.pathname);
    }, async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { message: 'Incorrect API key provided', type: 'invalid_api_key' },
        }),
      });
    });

    const input = page.locator('textarea[class*="launch-input"]');
    await input.fill('This request should show the upstream authentication error.');
    const response = await liveConversation.submit(() => input.press('Enter'));
    expect(response.status()).toBe(401);
    const assistantMessage = page
      .locator('[class*="chat-message-container"]')
      .filter({ has: page.locator('[class*="chat-model-name"]') })
      .last();
    await expect(assistantMessage).toContainText('Incorrect API key provided');
    await expect(assistantMessage).toContainText('invalid_api_key');
    await expect(assistantMessage).not.toContainText('empty response from server');
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / UI】 CH-041 清除当前会话上下文',
    'CH-041 clear current conversation context',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start('Reply with exactly the word context.');
    await page.keyboard.press('Control+Shift+Backspace');
    const divider = page.locator('[class*="clear-context-tips"]');
    await expect(divider).toBeVisible();
    await expect(divider).toContainText(/Clear|清除/);
  },
);
liveTest(
  localizedTitle(
    '【LLM 会话(依赖 key/令牌) / E2E】 CH-042 历史过长自动摘要压缩',
    'CH-042 auto-summary compression of long history',
  ),
  async ({ chatWallet, liveConversation }) => {
    const { page } = chatWallet;
    await liveConversation.start('Reply with exactly the word ready.');
    await expect(liveConversation.reply(/^ready[.!]?$/i)).toBeVisible({ timeout: 45_000 });
    await page.locator('[class*="chat-input-action"].clickable').filter({ hasText: /^Settings$/ }).click();
    const dialog = page.locator('.modal-mask');
    await dialog.getByRole('checkbox', { name: 'Memory Prompt' }).check();
    await dialog.getByRole('spinbutton', { name: 'History Compression Threshold' }).fill('500');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    const code = 'Orba-' + randomBytes(3).toString('hex');
    const input = page.locator('#chat-input');
    const background = 'The crew reviewed the launch checklist. '.repeat(72);
    await input.fill('Mission briefing for ' + code + '. ' + background
      + 'The mission code is the one detail to retain for the handover. What is our mission code?');
    await liveConversation.send(() => input.press('Enter'));
    await expect(liveConversation.reply(new RegExp(code))).toBeVisible({ timeout: 45_000 });
    const memory = async () => {
      const state = await readPersistedState(page, 'chat-next-web-store');
      const current = state?.sessions?.[state.currentSessionIndex];
      return current?.lastSummarizeIndex > 0 ? String(current.memoryPrompt) : '';
    };
    await expect.poll(memory, { timeout: 60_000 }).toContain(code);
    const summary = await memory();
    await input.fill('What is the mission code? Reply only with the code.');
    const [sent] = await Promise.all([
      page.waitForRequest(req => req.method() === 'POST' && /\/(?:chat\/completions|responses)$/.test(new URL(req.url()).pathname)),
      liveConversation.send(() => input.press('Enter')),
    ]);
    const payload = sent.postDataJSON();
    const messages = payload.messages ?? payload.input;
    const instructions = [payload.instructions, ...messages
      .filter((message: { role: string }) => ['system', 'developer'].includes(message.role))
      .map((message: { content: unknown }) => message.content)];
    expect(JSON.stringify(instructions)).toContain(JSON.stringify(summary).slice(1, -1));
    await expect(liveConversation.reply(new RegExp(code))).toBeVisible({ timeout: 45_000 });
  },
);

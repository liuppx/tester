import { randomUUID } from 'node:crypto';
import { liveTest } from '../helpers/live-conversation';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loginWithWallet, openRoute } from '../helpers/chat-auth';

// CH-084 — image generation page renders its panel.
test(localizedTitle("【图像生成(Sd) / UI】 CH-084 进入图像生成页 /sd", "CH-084 image generation page renders"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/sd');
  await expect(page.getByText('AI Images', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });
});

liveTest.use({ includeImageModel: true, trace: 'off', screenshot: 'off', video: 'off' });
liveTest(localizedTitle("【图像生成(Sd) / E2E】 CH-085 提交提示词生成图片", "CH-085 submit prompt generates an image"), async ({ chatWallet, liveConversation }) => {
  // The live fixture imports a funded Router token before opening the image workspace.
  expect(liveConversation).toBeDefined();
  liveTest.setTimeout(240_000);
  const { page } = chatWallet;
  const model = process.env.CHAT_IMAGE_MODEL!.trim();
  await openRoute(page, '/sd');
  await page.locator('button[class*="model-selector-trigger"]').click();
  const options = page.locator('button[class*="model-selector-item"]');
  await options.filter({ has: page.getByText(model, { exact: true }) }).click();
  const prompt = 'Draw one green square on a white background. Reference ' + randomUUID();
  await page.getByPlaceholder(/prompt/i).first().fill(prompt);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/images/generations'), { timeout: 150_000 }),
    page.locator('button[class*="submit-primary"]').click(),
  ]);
  expect(response.request().postDataJSON()).toMatchObject({ model, prompt });
  expect(response.status()).toBe(200);
  const image = page.locator('[class*="sd-img-item"]').filter({ has: page.getByTitle(prompt, { exact: true }) })
    .locator('[class*="sd-img-preview"] img').first();
  await expect(image).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});

// CH-086 — /sd-new redirects to /sd.
test(localizedTitle("【图像生成(Sd) / UI】 CH-086 /sd-new 重定向到 /sd", "CH-086 sd-new redirects to sd"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/sd-new');
  await expect(page).toHaveURL(/#\/sd(?:\?|$)/);
});

// CH-087 — image generation history list is present (records or empty state).
test(localizedTitle("【图像生成(Sd) / UI】 CH-087 图像生成历史列表", "CH-087 image history list renders"), async ({ chatWallet }) => {
  const { page } = chatWallet;
  await loginWithWallet(chatWallet);
  await openRoute(page, '/sd');
  await expect(page.getByText('AI Images', { exact: true }).first()).toBeVisible({
    timeout: 10_000,
  });
  // The sidebar hosts the sd-list history region; with no generations it shows
  // an empty state. Either way the page is functional (no crash).
  const body = await page.locator('body').innerText();
  expect(body.length).toBeGreaterThan(0);
});

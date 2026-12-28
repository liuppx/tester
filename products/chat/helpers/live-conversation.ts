import type { Locator, Response } from '@playwright/test';
import { createTestToken } from '../../router/helpers/test-token';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import { loginWithWallet, openRoute } from './chat-auth';

interface LiveConversation {
  start: (prompt: string) => Promise<void>;
  submit: (action: () => Promise<void>) => Promise<Response>;
  send: (action: () => Promise<void>) => Promise<void>;
  reply: (text: RegExp) => Locator;
}

export const liveTest = test.extend<{ liveConversation: LiveConversation; includeSwitchModel: boolean; includeImageModel: boolean }>({
  includeSwitchModel: [false, { option: true }],
  includeImageModel: [false, { option: true }],
  liveConversation: [
    async ({ chatWallet, request, includeSwitchModel, includeImageModel }, use) => {
      test.skip(process.env.TESTER_LOCAL_SOURCE_MODE !== '1', 'The live Router connection fixture requires source mode');
      const routerURL = baseURLFor('router');
      const { ROUTER_PERSONAL_UPSTREAM_BASE_URL: baseURL, ROUTER_PERSONAL_UPSTREAM_KEY: apiKey, ROUTER_PERSONAL_UPSTREAM_MODEL: model } = envFor('router');
      if (!routerURL || !baseURL || !apiKey || !model) {
        throw new Error('Configure the Router BYOK URL, key and model for Chat');
      }
      const switchModel = process.env.CHAT_SWITCH_MODEL?.trim();
      if (includeSwitchModel && (!switchModel || switchModel === model)) {
        throw new Error('CH-037 requires CHAT_SWITCH_MODEL to name a second text model on the same BYOK upstream');
      }
      const imageModel = process.env.CHAT_IMAGE_MODEL?.trim();
      test.skip(includeImageModel && !imageModel, 'Configure CHAT_IMAGE_MODEL for a BYOK model offering /v1/images/generations');
      const additionalModels = [includeSwitchModel && switchModel, includeImageModel && imageModel]
        .filter((value): value is string => typeof value === 'string' && !!value && value !== model);
      const routerOrigin = new URL(routerURL).origin;
      const token = await createTestToken(routerURL, `chat-e2e-${Date.now().toString(36)}`, {
        baseURL, apiKey, model, additionalModels,
      });
      const { page } = chatWallet;
      try {
        const catalog = await request.get(new URL('/v1/models', routerURL).href, {
          headers: { Authorization: `Bearer ${token.key}` },
        });
        expect(catalog.ok(), 'Router model catalog HTTP ' + catalog.status()).toBe(true);
        const modelsForToken = (await catalog.json()).data as { id: string; supported_endpoints?: string[] }[];
        const advertisedModel = modelsForToken.find(({ id }) => id === model);
        expect(
          Boolean(advertisedModel && advertisedModel.supported_endpoints?.length),
          `Router model catalog entries=${modelsForToken.length}, matchingModel=${Boolean(advertisedModel)}, supportedEndpointCount=${advertisedModel?.supported_endpoints?.length ?? 0}`,
        ).toBe(true);
        await loginWithWallet(chatWallet);
        await openRoute(page, `/router?${new URLSearchParams({ token: token.key })}`);
        await expect.poll(() => new URL(page.url()).hash === '#/router', {
          message: 'Chat applies the imported Router token and removes the query parameter',
        }).toBe(true);
        await openRoute(page, '/new-chat');
        const models = page.locator('[class*="model-selector"] select');
        const option = models.locator(`option[value^=${JSON.stringify(model + '@')}]`).first();
        const modelValue = await option.getAttribute('value', { timeout: 20_000 });
        if (!modelValue) throw new Error('Chat did not offer the live BYOK model');
        await models.selectOption(modelValue);
        const submit = async (action: () => Promise<void>) => {
          const [response] = await Promise.all([
            page.waitForResponse((item) => {
              const url = new URL(item.url());
              return url.origin === routerOrigin
                && /\/(?:chat\/completions|responses)$/.test(url.pathname)
                && item.request().method() === 'POST';
            }, { timeout: 45_000 }),
            action(),
          ]);
          expect((await response.request().headerValue('authorization')) === `Bearer ${token.key}`,
            'Chat sends the imported Router token with the inference request').toBe(true);
          return response;
        };
        const send = async (action: () => Promise<void>) => {
          const response = await submit(action);
          expect(response.ok(), 'Live Router returned HTTP ' + response.status()).toBe(true);
          expect(response.headers()['content-type']).toContain('text/event-stream');
        };
        const reply = (text: RegExp) => page.locator('[class*="chat-message-container"]')
          .filter({ has: page.locator('[class*="chat-model-name"]') })
          .locator('[class*="chat-message-item"]').getByText(text).last();
        const start = async (prompt: string) => {
          const draft = page.locator('textarea[class*="launch-input"]');
          await draft.fill(prompt);
          await send(() => draft.press('Enter'));
          await expect(page).toHaveURL(/#\/chat(?:\?|$)/);
        };
        await use({ submit, send, reply, start });
      } finally {
        await token.cleanup();
      }
    },
    { timeout: 150_000 },
  ],
});


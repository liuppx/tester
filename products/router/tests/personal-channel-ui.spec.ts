import type { BrowserContext, Route } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { expect, test } from '../fixtures';

async function seedPersonalWorkspace(context: BrowserContext) {
  const user = {
    id: 'personal-channel-admin',
    username: 'personal-channel-admin',
    role: 10,
    token: 'fixture-token',
  };
  await context.addInitScript((profile) => {
    localStorage.setItem('user', JSON.stringify(profile));
    localStorage.setItem('i18nextLng', 'zh');
  }, user);

  let connection = {
    id: 'deepseek-channel',
    name: 'DeepSeek',
    protocol: 'openai',
    base_url: 'https://api.deepseek.com/anthropic',
    models: ['deepseek-v4-pro'],
    priority: 0,
    status: 1,
    credential_configured: true,
    last_checked_at: 0,
    last_check_ok: false,
    last_check_error: '',
    runtime_metrics: {},
  };
  let savedProtocol = '';

  await context.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const data: Record<string, unknown> = {
      '/api/v1/public/status': { system_name: 'Router', version: 'v0.0.0' },
      '/api/v1/public/user/self': user,
      '/api/v1/public/user/onboarding/progress': { has_api_call: false },
      '/api/v1/public/personal/channels/models/routes': [],
      '/api/v1/public/community-offer-routing/model-routes': [],
      '/api/v1/public/personal/channels/routing/quota': {},
      '/api/v1/public/user/models/available': ['deepseek-v4-pro'],
    };
    await route.fulfill({ json: { success: true, data: data[path] ?? [] } });
  });
  await context.route('**/api/v1/public/personal/channels/connections**', async (route: Route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as typeof connection;
      savedProtocol = body.protocol;
      connection = { ...connection, ...body };
      await route.fulfill({ json: { success: true, data: connection } });
      return;
    }
    await route.fulfill({ json: { success: true, data: [connection] } });
  });

  return {
    getSavedProtocol: () => savedProtocol,
  };
}

test(
  localizedTitle(
    'RT-UI-043 编辑个人渠道时协议变更保存到服务端',
    'RT-UI-043 editing a personal channel persists the selected protocol',
  ),
  async ({ page, context, baseURL }) => {
    test.skip(!baseURL, 'Router web URL is required');
    const fixture = await seedPersonalWorkspace(context);
    await page.goto('/workspace/channels?tab=channels');
    await page.getByRole('button', { name: /编\s*辑/ }).click();

    await page.getByRole('dialog').getByRole('combobox').click();
    await page.getByText('Anthropic', { exact: true }).last().click();
    await page.getByRole('button', { name: /保\s*存/ }).click();

    await expect.poll(fixture.getSavedProtocol).toBe('anthropic');
    await expect(page.getByText('Anthropic', { exact: true }).first()).toBeVisible();
  },
);

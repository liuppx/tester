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
    status: 2,
    credential_configured: true,
    last_checked_at: 0,
    last_check_ok: false,
    last_check_error: '',
    runtime_metrics: {
      points: [
        {
          bucket_start: 1800000000,
          bucket_end: 1800000299,
          state: 'failure',
          total_count: 0,
          probe_count: 1,
          probe_failure_count: 1,
        },
      ],
    },
  };
  let savedProtocol = '';
  const savedStatuses: number[] = [];

  await context.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const data: Record<string, unknown> = {
      '/api/v1/public/status': { system_name: 'Router', version: 'v0.0.0' },
      '/api/v1/public/user/self': user,
      '/api/v1/public/user/onboarding/progress': {
        has_available_models: true,
        has_token: false,
        has_api_call: false,
      },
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
      savedStatuses.push(body.status);
      connection = { ...connection, ...body };
      await route.fulfill({ json: { success: true, data: connection } });
      return;
    }
    await route.fulfill({ json: { success: true, data: [connection] } });
  });

  return {
    getSavedProtocol: () => savedProtocol,
    getSavedStatuses: () => [...savedStatuses],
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
    await expect(
      page
        .getByRole('img', { name: /DeepSeek/ })
        .locator('span')
        .first(),
    ).toHaveAttribute('title', '0 成功 / 0 失败 · 探测 1');
    await page.getByRole('button', { name: /编\s*辑/ }).click();

    const dialog = page.getByRole('dialog');
    const enabled = page.getByRole('switch', { name: '启用 DeepSeek', exact: true });
    const saveAndReload = async () => {
      // The fixture records the PUT before the SPA has received the response.
      // Wait for the successful save to close the dialog before navigating.
      const saved = page.waitForResponse((response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/api/v1/public/personal/channels/connections/deepseek-channel');
      await dialog.getByRole('button', { name: /保\s*存/ }).click();
      expect((await saved).ok()).toBe(true);
      await expect(dialog).toBeHidden();
      await page.reload();
      // A document load does not mean the workspace has fetched its rows.
      await enabled.waitFor({ state: 'visible' });
    };
    await expect(dialog.getByRole('switch', { name: '启用连接' })).not.toBeChecked();
    await dialog.getByRole('combobox').click();
    await expect(
      page.locator('.ant-select-dropdown:visible .ant-select-item-option-content'),
    ).toHaveText(['OpenAI', 'Anthropic', 'Gemini', 'Qwen', 'DeepSeek', 'MiniMax']);
    await page.getByText('Anthropic', { exact: true }).last().click();
    await saveAndReload();

    await expect.poll(fixture.getSavedProtocol).toBe('anthropic');
    await expect.poll(fixture.getSavedStatuses).toEqual([2]);
    await expect(enabled).not.toBeChecked();
    await page.getByRole('button', { name: /编\s*辑/ }).click();
    await expect(dialog.getByText('Anthropic', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('switch', { name: '启用连接' })).not.toBeChecked();
    await dialog.getByRole('button', { name: /取\s*消/ }).click();

    for (const { toggle, status, savedStatuses } of [
      { toggle: true, status: 1, savedStatuses: [2, 1] },
      { toggle: false, status: 1, savedStatuses: [2, 1, 1] },
      { toggle: true, status: 2, savedStatuses: [2, 1, 1, 2] },
    ]) {
      await page.getByRole('button', { name: /编\s*辑/ }).click();
      if (toggle) await dialog.getByRole('switch', { name: '启用连接' }).click();
      await saveAndReload();
      await expect.poll(fixture.getSavedStatuses).toEqual(savedStatuses);
      await expect(enabled).toBeChecked({
        checked: status === 1,
      });
    }

    await page.getByRole('button', { name: /编\s*辑/ }).click();
    await dialog.getByRole('combobox').click();
    await page.getByText('DeepSeek', { exact: true }).last().click();
    await dialog
      .getByRole('textbox', { name: 'https://api.example.com/v1' })
      .fill('https://api.deepseek.com');
    await saveAndReload();
    await expect.poll(fixture.getSavedProtocol).toBe('deepseek');
    await expect(
      page.getByRole('article').getByText('https://api.deepseek.com', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: /编\s*辑/ }).click();
    await expect(dialog.getByText('DeepSeek', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('switch', { name: '启用连接' })).not.toBeChecked();
  },
);

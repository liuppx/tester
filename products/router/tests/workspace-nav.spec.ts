/**
 * router — authenticated workspace navigation & read surfaces
 * (RT-UI-011 / 012 / 015 / 019 / 020).
 *
 * All seed a wallet message-signature API session via `seedWalletSession`. The UI language
 * follows the browser locale (en-US in headless Chromium → English labels; the
 * zh fallback is also accepted), so text assertions match either language.
 *
 * Selectors verified against router web/src: AdminSidebar (`.router-admin-nav-menu`
 * — note `.router-user-nav-menu` in the doc is orphaned/unmounted, the live
 * layout renders AdminSidebar), Header language dropdown, UserWorkspaceEntryRedirect,
 * WorkspaceModels, and TopUp/QuotaPage.
 */
import { recordInteraction } from '../../../shared/failure-video';
import { captureStep } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import { seedWalletSession } from '../helpers/session';

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

async function seed(page: import('@playwright/test').Page, baseURL: string) {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await seedWalletSession(page, baseURL, envFor('router')['ROUTER_WALLET_PRIVATE_KEY']!);
}

// RT-UI-011 (P2)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】 经过身份验证的侧边栏导航呈现分组的菜单项',
    'the authenticated sidebar nav renders the grouped menu items',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await seed(page, baseURL!);

    await page.goto(`${baseURL}/workspace/token`, { waitUntil: 'domcontentloaded' });
    // The live UserWorkspaceLayout renders AdminSidebar → `.router-admin-nav-menu`.
    const nav = page.locator('.router-admin-nav-menu');
    await expect(nav).toBeVisible({ timeout: 15_000 });
    // A normal-user session renders the flat workspace menu (buildUserWorkspaceMenuItems):
    // 模型中心 / 令牌 / 我的渠道 / 额度.
    for (const label of [
      /模型中心|Model Center/,
      /令牌|API Tokens/,
      /我的渠道|My channels/,
      /额度|Quota/,
    ]) {
      await expect(nav.getByText(label).first()).toBeVisible();
    }
    await expect(nav.getByText(/模型报价|比较报价|Model offers|Compare offers/i)).toHaveCount(0);
    await recorder.step(page, '已鉴权侧栏导航分组');
    await captureStep(nav, '工作台菜单分组');
  },
);

// RT-UI-012 (P2)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】 标题语言下拉菜单切换 UI 语言',
    'the header language dropdown switches the UI language',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await seed(page, baseURL!);
    await page.goto(`${baseURL}/workspace/token`, { waitUntil: 'domcontentloaded' });

    const nav = page.locator('.router-admin-nav-menu');
    await expect(nav).toBeVisible({ timeout: 15_000 });

    // Open the language dropdown (first `.router-header-dropdown`, the one holding
    // the language icon; the second is the user chip) and switch to the *other*
    // language, then assert a known nav label flips accordingly.
    const langTrigger = page.locator('.router-header-dropdown').first();
    await langTrigger.click();

    const modelItem = nav.getByText(/模型中心|Model Center/).first();
    await expect(modelItem).toBeVisible();
    const switchToChinese = /Model Center/.test(await modelItem.innerText());
    await captureStep(nav, '切换语言前的导航');
    await page
      .getByText(switchToChinese ? '中文' : 'English', { exact: true })
      .first()
      .click();

    await expect(modelItem).toHaveText(switchToChinese ? '模型中心' : 'Model Center');
    await expect(
      nav.getByText(switchToChinese ? '令牌' : 'API Tokens', { exact: true }),
    ).toBeVisible();
    await recorder.step(page, '语言切换生效');
    await captureStep(nav, '切换语言后的导航');
  },
);

// RT-UI-015 (P2)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】 /workspace/entry 依据 API 调用进度重定向',
    '/workspace/entry redirects by API-call progress',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await seed(page, baseURL!);

    const onboarding = await page.evaluate(async () => {
      const browserGlobal = globalThis as unknown as {
        localStorage: { getItem(key: string): string | null };
        fetch: (
          input: string,
          init: { headers: Record<string, string> },
        ) => Promise<{
          ok: boolean;
          json: () => Promise<{
            success?: boolean;
            data?: {
              has_available_models?: boolean;
              has_token?: boolean;
              has_api_call?: boolean;
            };
          }>;
        }>;
      };
      const user = JSON.parse(browserGlobal.localStorage.getItem('user') || '{}');
      const response = await browserGlobal.fetch('/api/v1/public/user/onboarding/progress', {
        headers: { Authorization: `Bearer ${user.token || ''}` },
      });
      const body: {
        success?: boolean;
        data?: {
          has_available_models?: boolean;
          has_token?: boolean;
          has_api_call?: boolean;
        };
      } = await response.json();
      return { ok: response.ok, body };
    });
    expect(onboarding.body.success).toBe(true);
    expect(typeof onboarding.body.data?.has_available_models).toBe('boolean');
    expect(typeof onboarding.body.data?.has_token).toBe('boolean');
    expect(typeof onboarding.body.data?.has_api_call).toBe('boolean');
    const hasApiCall = Boolean(
      onboarding.ok && onboarding.body.success && onboarding.body.data?.has_api_call,
    );

    await page.goto(`${baseURL}/workspace/entry`, { waitUntil: 'domcontentloaded' });
    // UserWorkspaceEntryRedirect sends users with a successful API call to quota;
    // users who have not made one yet go to the getting-started page.
    await expect(page).toHaveURL(
      hasApiCall ? /\/workspace\/topup\?tab=quota$/ : /\/workspace\/start$/,
      { timeout: 15_000 },
    );
    await recorder.step(page, 'workspace/entry 依据 onboarding 进度重定向');
  },
);

// RT-UI-019 (P2)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】 RT-UI-019 模型页面呈现可用模型标签（或空状态）',
    'RT-UI-019 the models page renders available-model tags (or an empty state)',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await seed(page, baseURL!);

    await page.goto(`${baseURL}/workspace/service/models`, { waitUntil: 'domcontentloaded' });
    const toolbar = page.locator('.workspace-models-search-row');
    await expect(toolbar.locator('.workspace-models-refresh')).toBeVisible({ timeout: 15_000 });
    await recordInteraction(page, 'RT-UI-019', async () => {
      const [refresh] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/v1/public/model/status'),
        toolbar.locator('.workspace-models-refresh').click(),
      ]);
      expect(refresh.ok()).toBe(true);
      expect((await refresh.json()).success).toBe(true);
      // Tags in the sidebar and header say nothing about the actual catalogue.
      const status = page.locator('.workspace-model-card-status .router-tag').first();
      const empty = page.locator('.workspace-models-empty');
      await expect(status.or(empty)).toBeVisible({ timeout: 15_000 });
      await captureStep(toolbar, '模型目录刷新入口和数量');
      if (await empty.isVisible()) {
        await captureStep(empty, '模型目录为空');
      } else {
        await captureStep(status, '模型可用状态');
      }
    });
    await recorder.step(page, '模型页渲染可用模型标签');
  },
);

// RT-UI-020 (P2)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】 配额页面显示支出日历',
    'the quota page shows the spending calendar',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await seed(page, baseURL!);

    await page.goto(`${baseURL}/workspace/topup?tab=quota`, { waitUntil: 'domcontentloaded' });
    // QuotaPage renders SpendingCalendar inside `.dashboard-spend-stack`, itself
    // inside `.dashboard-spend-section`.
    await expect(page.locator('.dashboard-spend-section')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.dashboard-spend-stack')).toBeVisible({ timeout: 15_000 });
    await recorder.step(page, '额度总览页展示消费日历');
  },
);

/**
 * Router getting-started flow (RT-UI-047).
 * The progress endpoint is controlled per state so the real workspace UI can
 * be checked without changing user billing, channel, token, or log data.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor, envFor } from '../fixtures';
import { seedWalletSession } from '../helpers/session';

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

test(
  localizedTitle(
    '【个人工作区 / UI】 RT-UI-047 开始使用页按模型访问展示下一步',
    'RT-UI-047 the getting-started page shows the next action from model access',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    test.skip(
      !envFor('router')['ROUTER_WALLET_PRIVATE_KEY'],
      'ROUTER_WALLET_PRIVATE_KEY not configured',
    );
    await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
    await seedWalletSession(page, baseURL!, envFor('router')['ROUTER_WALLET_PRIVATE_KEY']!);
    await page.route('**/api/v1/public/status*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({
        response,
        json: {
          ...body,
          data: { ...body.data, chat_link: `${baseURL}/workspace/chat` },
        },
      });
    });

    let progress = {
      has_available_models: false,
      has_token: false,
      has_api_call: false,
    };
    let returnError = false;
    await page.route('**/api/v1/public/user/onboarding/progress*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          returnError
            ? { success: false, message: 'temporary failure' }
            : { success: true, data: progress },
        ),
      });
    });

    const pageRoot = page.locator('.router-workspace-start-page');
    const progressBar = page.getByRole('progressbar');
    const visitStart = async () => {
      await page.goto(`${baseURL}/workspace/start`, { waitUntil: 'domcontentloaded' });
    };

    await visitStart();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '0');
    await expect(progressBar).toHaveAccessibleName(/进度 0\/3|Getting started progress 0\/3/);
    await expect(pageRoot.getByRole('button', { name: /购买套餐|Buy a package/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /配置个人渠道|Set up a personal channel/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /创建令牌|Create API Token/ })).toHaveCount(0);
    await expect(page.locator('.router-header-onboarding-ring')).toHaveAttribute('aria-label', /0\/3/);
    await recorder.step(page, '无可用模型时展示模型来源入口');

    await pageRoot.getByRole('button', { name: /配置个人渠道|Set up a personal channel/ }).click();
    await expect(page).toHaveURL(/\/workspace\/channels$/);
    await visitStart();
    await pageRoot.getByRole('button', { name: /购买套餐|Buy a package/ }).click();
    await expect(page).toHaveURL(/\/workspace\/service\/pricing$/);
    await visitStart();

    progress = { ...progress, has_available_models: true };
    await visitStart();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '1');
    await expect(page.locator('.router-header-onboarding-ring')).toHaveAttribute('aria-label', /1\/3/);
    await expect(pageRoot.getByRole('button', { name: /创建令牌|Create API Token/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /购买套餐|Buy a package/ })).toHaveCount(0);
    await recorder.step(page, '有模型访问后引导创建令牌');

    await pageRoot.getByRole('button', { name: /创建令牌|Create API Token/ }).click();
    await expect(page).toHaveURL(/\/workspace\/token\/add$/);
    await visitStart();

    progress = { ...progress, has_token: true };
    await visitStart();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '2');
    await expect(page.locator('.router-header-onboarding-ring')).toHaveAttribute('aria-label', /2\/3/);
    await expect(pageRoot.getByRole('button', { name: /打开聊天|Open Chat/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /使用说明|Usage guide/ })).toBeVisible();
    await recorder.step(page, '有令牌后引导发起调用');

    await pageRoot.getByRole('button', { name: /使用说明|Usage guide/ }).click();
    await expect(page).toHaveURL(/\/workspace\/service\/cli-guide$/);
    await visitStart();

    progress = { ...progress, has_api_call: true };
    await visitStart();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '3');
    await expect(page.locator('.router-header-onboarding-ring')).toHaveCount(0);
    await expect(pageRoot.getByText(/已完成|Complete/, { exact: true })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /打开聊天|Open Chat/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /创建令牌|Create API Token/ })).toHaveCount(0);
    await recorder.step(page, '完成后仅保留直接使用入口');

    progress = {
      has_available_models: false,
      has_token: true,
      has_api_call: true,
    };
    await visitStart();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '0');
    await expect(
      pageRoot.getByRole('listitem', { name: /获取模型，当前步骤|Get model access, Current step/ }),
    ).toBeVisible();
    await expect(
      pageRoot.getByRole('listitem', { name: /创建令牌，待开始|Create API Token, Not started/ }),
    ).toBeVisible();
    await recorder.step(page, '模型访问失效时按依赖顺序重置进度');

    returnError = true;
    await visitStart();
    await expect(pageRoot.getByRole('alert')).toContainText(/暂时无法加载进度|temporarily unavailable/);
    await expect(progressBar).toHaveCount(0);
    returnError = false;
    progress = {
      has_available_models: false,
      has_token: false,
      has_api_call: false,
    };
    await pageRoot.getByRole('button', { name: /重试|Retry/ }).click();
    await expect(progressBar).toHaveAttribute('aria-valuenow', '0');
    await expect(pageRoot.getByRole('button', { name: /配置个人渠道|Set up a personal channel/ })).toBeVisible();
    await recorder.step(page, '进度错误可重试且不会显示零进度');

    await page.setViewportSize({ width: 390, height: 844 });
    await visitStart();
    await expect(pageRoot.getByRole('button', { name: /购买套餐|Buy a package/ })).toBeVisible();
    const pageWidths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    expect(pageWidths.content).toBeLessThanOrEqual(pageWidths.viewport);
    await recorder.step(page, '390px 手机宽度保持可见且无横向溢出');

    progress = {
      has_available_models: true,
      has_token: true,
      has_api_call: false,
    };
    await page.setViewportSize({ width: 320, height: 720 });
    await visitStart();
    await expect(pageRoot.getByRole('button', { name: /打开聊天|Open Chat/ })).toBeVisible();
    await expect(pageRoot.getByRole('button', { name: /使用说明|Usage guide/ })).toBeVisible();
    const narrowPageWidths = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    expect(narrowPageWidths.content).toBeLessThanOrEqual(narrowPageWidths.viewport);
    await recorder.step(page, '320px 窄屏下发起调用的入口均可见');
  },
);

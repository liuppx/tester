/**
 * Authenticated browser-session recovery when a user returns after inactivity.
 *
 * These tests isolate the browser contract by stubbing the refresh and profile
 * endpoints. They cover successful credential refresh, definitive refresh
 * rejection, and a transient profile request failure that succeeds on retry.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';

const USER = {
  id: 'session-recovery-user',
  username: 'session-recovery',
  role: 1,
  status: 1,
  wallet_address: '0x0000000000000000000000000000000000000001',
};

function createJwt(expirationSeconds: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: expirationSeconds })).toString('base64url');
  return `header.${payload}.signature`;
}

async function seedBrowserSession(
  page: import('@playwright/test').Page,
  baseURL: string,
  token: string,
  expiresAt = 0,
) {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ({ sessionUser, sessionToken, expiresAt: storedExpiresAt }) => {
      localStorage.setItem('wallet_token', sessionToken);
      localStorage.setItem('wallet_token_expires_at', new Date(storedExpiresAt).toISOString());
      localStorage.setItem('user', JSON.stringify({ ...sessionUser, token: sessionToken }));
    },
    { sessionUser: USER, sessionToken: token, expiresAt },
  );
  await page.goto(`${baseURL}/workspace/token`, { waitUntil: 'domcontentloaded' });
}

function skipIfNoService() {
  test.skip(!baseURLFor('router'), 'ROUTER_BASE_URL not configured');
}

// RT-UI-035 (P1)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】过期会话恢复成功后继续保持登录（RT-UI-035）',
    'an expired session is refreshed and remains signed in (RT-UI-035)',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    const expiredToken = createJwt(Math.floor(Date.now() / 1000) - 60);
    const refreshedToken = createJwt(Math.floor(Date.now() / 1000) + 3600);
    let refreshRequests = 0;
    let profileRequests = 0;

    await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
    await page.route('**/api/v1/public/status', (route) =>
      route.fulfill({ json: { success: true, data: { system_name: 'Router' } } }),
    );
    await page.route('**/api/v1/public/auth/refresh', (route) => {
      refreshRequests += 1;
      return route.fulfill({
        json: { success: true, data: { token: refreshedToken } },
      });
    });
    await page.route('**/api/v1/public/user/self', (route) => {
      profileRequests += 1;
      return route.fulfill({ json: { success: true, data: USER } });
    });

    await seedBrowserSession(page, baseURL!, expiredToken);
    await expect.poll(() => refreshRequests).toBeGreaterThan(0);
    await expect.poll(() => profileRequests).toBeGreaterThan(0);
    await expect(page).not.toHaveURL(/\/login/);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const user = JSON.parse(localStorage.getItem('user') || '{}');
          return {
            token: localStorage.getItem('wallet_token'),
            userToken: user.token,
            username: user.username,
          };
        }),
      )
      .toEqual({
        token: refreshedToken,
        userToken: refreshedToken,
        username: USER.username,
      });

    await recorder.step(page, '过期会话刷新成功并继续保持登录');
  },
);

// RT-UI-036 (P1)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】刷新凭证失效后跳转登录页（RT-UI-036）',
    'an unrecoverable refresh credential redirects to login (RT-UI-036)',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    const expiredToken = createJwt(Math.floor(Date.now() / 1000) - 60);
    let refreshRequests = 0;

    await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
    await page.route('**/api/v1/public/status', (route) =>
      route.fulfill({ json: { success: true, data: { system_name: 'Router' } } }),
    );
    await page.route('**/api/v1/public/auth/refresh', (route) => {
      refreshRequests += 1;
      return route.fulfill({
        status: 401,
        json: { success: false, message: 'refresh credential expired' },
      });
    });
    await page.route('**/api/v1/public/user/self', (route) =>
      route.fulfill({
        status: 401,
        json: { success: false, message: 'unauthorized' },
      }),
    );

    await seedBrowserSession(page, baseURL!, expiredToken);
    await expect(page).toHaveURL(/\/login\?.*expired=/, { timeout: 15_000 });
    expect(refreshRequests).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: /Use wallet identity|钱包身份/ })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => ({
          user: localStorage.getItem('user'),
          token: localStorage.getItem('wallet_token'),
          expiresAt: localStorage.getItem('wallet_token_expires_at'),
        })),
      )
      .toEqual({ user: null, token: null, expiresAt: null });
    await expect.poll(() => refreshRequests).toBe(2);
    await expect(page).toHaveURL(/\/login/);
    await recorder.step(page, '刷新凭证明确失效后转到登录页');
  },
);

test('RT-UI-036 legacy user cache is cleared without reloading the login page', async ({ page, baseURL }) => {
  skipIfNoService();
  let profiles = 0;
  await page.route('**/api/v1/public/user/self', (route) => {
    profiles++;
    return route.fulfill({ status: 401, json: { success: false } });
  });
  await page.goto(baseURL! + '/login');
  await page.evaluate((user) => {
    localStorage.setItem('user', JSON.stringify({ ...user, token: 'expired-test-token' }));
    localStorage.removeItem('wallet_token');
  }, USER);
  let documents = 0;
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect.poll(() => profiles).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('user'))).toBeNull();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page).toHaveURL(/\/login$/);
  expect(documents).toBe(1);
});

// RT-UI-037 (P1)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】连续资料请求网络失败后后台恢复会话（RT-UI-037）',
    'session recovery continues after repeated profile network failures (RT-UI-037)',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    const validToken = createJwt(Math.floor(Date.now() / 1000) + 3600);
    let profileRequests = 0;

    await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
    await page.route('**/api/v1/public/status', (route) =>
      route.fulfill({ json: { success: true, data: { system_name: 'Router' } } }),
    );
    await page.route('**/api/v1/public/user/self', (route) => {
      profileRequests += 1;
      if (profileRequests <= 3) {
        return route.abort('connectionfailed');
      }
      return route.fulfill({ json: { success: true, data: USER } });
    });

    await seedBrowserSession(page, baseURL!, validToken);
    await expect
      .poll(() => profileRequests, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(4);
    await expect(page).not.toHaveURL(/\/login/);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const user = JSON.parse(localStorage.getItem('user') || '{}');
          return user.username;
        }),
      )
      .toBe(USER.username);
    await expect(page.getByText(/Network Error|无法连接到服务器|服务器不可用/i)).toHaveCount(0);

    await recorder.step(page, '连续资料请求网络失败后后台重试成功并保持登录');
  },
);

// RT-UI-044 (P1)
test(
  localizedTitle(
    '【管理后台与工作台 / UI】钱包刷新网络失败后后台恢复会话（RT-UI-044）',
    'wallet refresh recovers in the background after a network failure (RT-UI-044)',
  ),
  async ({ page, baseURL, recorder }) => {
    skipIfNoService();
    const validToken = createJwt(Math.floor(Date.now() / 1000) + 3600);
    const refreshedToken = createJwt(Math.floor(Date.now() / 1000) + 7200);
    let refreshRequests = 0;
    let profileRequests = 0;

    await page.route('**/api/**', (route) => route.fulfill({ json: { success: true, data: {} } }));
    await page.route('**/api/v1/public/status', (route) =>
      route.fulfill({ json: { success: true, data: { system_name: 'Router' } } }),
    );
    await page.route('**/api/v1/public/auth/refresh', (route) => {
      refreshRequests += 1;
      if (refreshRequests === 1) return route.abort('connectionfailed');
      return route.fulfill({
        json: { success: true, data: { token: refreshedToken } },
      });
    });
    await page.route('**/api/v1/public/user/self', (route) => {
      profileRequests += 1;
      if (profileRequests <= 2) {
        return route.fulfill({ status: 401, json: { success: false } });
      }
      return route.fulfill({ json: { success: true, data: USER } });
    });

    await seedBrowserSession(
      page,
      baseURL!,
      validToken,
      Date.now() + 60 * 60 * 1000,
    );
    await expect
      .poll(() => refreshRequests, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    await expect
      .poll(() => profileRequests, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(3);
    await expect(page).not.toHaveURL(/\/login/);
    await expect
      .poll(() =>
        page.evaluate(() => ({
          user: JSON.parse(localStorage.getItem('user') || '{}').username,
          token: localStorage.getItem('wallet_token'),
        })),
      )
      .toEqual({ user: USER.username, token: refreshedToken });
    await expect(page.getByText(/Network Error|无法连接到服务器|服务器不可用/i)).toHaveCount(0);

    await recorder.step(page, '钱包刷新网络失败后后台重试并恢复原会话');
  },
);

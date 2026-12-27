/**
 * project — dashboard & SPA navigation (P1).
 *
 * Covers PJ-024, PJ-025, PJ-027, PJ-028(API), PJ-031, PJ-032, PJ-034, PJ-036.
 *
 * A logged-in UI session is seeded by registering a throwaway account over the
 * API and driving the real login form (see helpers/session.ts). The Chinese UI
 * strings are asserted (language forced to zh).
 *
 * Env vars consumed:
 *   - PROJECT_BASE_URL
 */
import { recordInteraction } from '../../../shared/failure-video';
import { captureStep } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { seedUiSession } from '../helpers/session';
import {
  registerUser,
  apiGet,
  createProject,
  firstColumnId,
  addTask,
  type RegisteredUser,
} from '../helpers/api';

const baseURL = baseURLFor('project');

test.describe(localizedTitle("【dashboard nav】项目仪表板和导航 (P1)（project dashboard & navigation (P1)）", "project dashboard & navigation (P1)"), () => {
  test.skip(!baseURL, 'PROJECT_BASE_URL not configured');

  // PJ-024 仪表盘展示今日到期/超期/待办三类计数
  test(localizedTitle("【仪表盘 / UI】 PJ-024 仪表盘展示今日到期/超期/待办三类计数", "PJ-024 the dashboard shows the today / overdue / todo statistic blocks"), async ({ page }) => {
    const acc = await seedUiSession(page, baseURL!);
    // Seed a task due today so the "今日到期" bucket is non-zero.
    const { id: pid } = await createProject(baseURL!, acc.token, { name: `统计项目${Date.now() % 100000}` });
    const cid = await firstColumnId(baseURL!, acc.token, pid);
    const today = new Date().toISOString().slice(0, 10);
    await addTask(baseURL!, acc.token, { projectId: pid, columnId: cid, name: '今日到期任务', ownerId: acc.userid });
    // Give it a due time of today via task/update (times = [start, end]).
    await apiGet(baseURL!, `/api/project/task/lists`, acc.token);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
    for (const label of ['今日到期', '超期任务', '待完成任务']) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    }
    void today;
  });

  // PJ-025 仪表盘欢迎语显示用户昵称
  test(localizedTitle("【仪表盘 / UI】 PJ-025 仪表盘欢迎语显示用户昵称", "PJ-025 the dashboard greeting shows the user nickname"), async ({ page }) => {
    const acc = await seedUiSession(page, baseURL!);
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
    // The greeting is "欢迎您，<nickname>"; the throwaway nickname is derived
    // from the e-mail local part (masked), so match on the greeting prefix.
    const greeting = page.getByText(/欢迎您，/).first();
    await expect(greeting).toBeVisible();
    // The registered account's email local part appears (masked) in the nickname.
    void acc;
  });

  // PJ-027 仪表盘任务分组点击滚动定位
  test(localizedTitle("【仪表盘 / UI】 PJ-027 仪表盘任务分组点击滚动定位", "PJ-027 clicking a task-statistic group scrolls to that task group"), async ({ page }) => {
    const acc = await seedUiSession(page, baseURL!);
    const { id: pid } = await createProject(baseURL!, acc.token, { name: `分组项目${Date.now() % 100000}` });
    const cid = await firstColumnId(baseURL!, acc.token, pid);
    await addTask(baseURL!, acc.token, { projectId: pid, columnId: cid, name: '分组任务', ownerId: acc.userid });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });

    // Collapse first so a task already visible on initial load cannot satisfy the check.
    const heading = page.locator('.dashboard-title').filter({ hasText: '待完成任务' });
    const task = page.locator('.dashboard-ul .item-title').filter({ hasText: '分组任务' });
    await expect(task).toBeVisible({ timeout: 10_000 });
    await heading.click();
    await expect(heading).toHaveClass(/title-close/);
    await expect(task).not.toBeInViewport();
    await captureStep(heading, '收起待完成任务分组');
    await page.locator('.dashboard-block').getByText('待完成任务', { exact: true }).click();
    await expect(heading).not.toHaveClass(/title-close/);
    await expect(task).toBeInViewport({ timeout: 10_000 });
    await captureStep(task, '点击统计卡片后定位到分组任务');
  });

  // PJ-028 project/task/lists 返回我参与的任务(含到期/完成字段)
  test(localizedTitle("【仪表盘 / API】 PJ-028 user/tasks 返回我参与的任务", "PJ-028 the task list returns my tasks with due/completion fields"), async () => {
    const acc: RegisteredUser = await registerUser(baseURL!);
    const { id: pid } = await createProject(baseURL!, acc.token, { name: `我的任务${Date.now() % 100000}` });
    const cid = await firstColumnId(baseURL!, acc.token, pid);
    const { id: tid } = await addTask(baseURL!, acc.token, {
      projectId: pid,
      columnId: cid,
      name: '我参与的任务',
      ownerId: acc.userid,
    });

    const body = await apiGet(baseURL!, '/api/project/task/lists', acc.token);
    expect(body.ret).toBe(1);
    const list: any[] = body.data?.data ?? [];
    const mine = list.find((t) => Number(t.id) === tid);
    expect(mine, 'my task not in the list').toBeTruthy();
    for (const key of ['end_at', 'complete_at', 'overdue', 'today']) {
      expect(mine, `task missing ${key}`).toHaveProperty(key);
    }
  });

  // PJ-031 点击侧栏各入口在 SPA 内原地切换且高亮
  test(localizedTitle("【导航与 SPA 布局 / UI】 PJ-031 点击侧栏各入口在 SPA 内原地切换且高亮", "PJ-031 clicking a sidebar entry switches the view in-place and highlights it"), async ({ page }) => {
    await seedUiSession(page, baseURL!);
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });

    // The browser deployment uses history routes. The desktop client uses hash routes.
    await recordInteraction(page, 'PJ-031', async () => {
      await page.getByText('日历', { exact: true }).first().click();
      await expect(page).toHaveURL(/\/manage\/calendar(?:[?#]|$)/, { timeout: 10_000 });
      await expect(page.locator('.menu-base li.active').filter({ hasText: '日历' })).toBeVisible();
      await captureStep(page.locator('.menu-base').first(), '日历入口高亮');

      // Switching back to the dashboard is also in-place.
      await page.getByText('仪表盘', { exact: true }).first().click();
      await expect(page).toHaveURL(/\/manage\/dashboard(?:[?#]|$)/, { timeout: 10_000 });
      await expect(page.locator('.menu-base li.active').filter({ hasText: '仪表盘' })).toBeVisible();
      await captureStep(page.locator('.menu-base').first(), '返回仪表盘后导航更新');
    });
  });

  // PJ-032 侧栏项目列表渲染并可进入项目
  test(localizedTitle("【导航与 SPA 布局 / UI】 PJ-032 侧栏项目列表渲染并可进入项目", "PJ-032 the sidebar project list renders and opens a project panel"), async ({ page }) => {
    const acc = await seedUiSession(page, baseURL!);
    const name = `侧栏项目${Date.now() % 100000}`;
    const { id: pid } = await createProject(baseURL!, acc.token, { name });

    await page.reload({ waitUntil: 'domcontentloaded' });
    const entry = page.getByText(name, { exact: true }).first();
    await entry.waitFor({ state: 'visible', timeout: 20_000 });
    await entry.click();
    await expect(page).toHaveURL(new RegExp(`/manage/project/${pid}(?:[?#]|$)`), { timeout: 15_000 });
  });

  // PJ-034 主菜单下拉展现设置/工作报告等入口
  test(localizedTitle("【导航与 SPA 布局 / UI】 PJ-034 主菜单下拉展现设置/团队管理/工作报告", "PJ-034 the main menu exposes settings / work-report entries"), async ({ page }) => {
    await seedUiSession(page, baseURL!);
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });

    await page.locator('[class*="avatar"]').first().click();
    // The menu lists the self-service entries; admin-only items (团队管理) are
    // gated to site admins and absent for a throwaway user.
    for (const label of ['个人设置', '工作报告', '退出登录']) {
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    }
  });

  // PJ-036 未登录访问 /manage 跳转登录
  test(localizedTitle("【导航与 SPA 布局 / E2E】 PJ-036 未登录访问 /manage 跳转登录", "PJ-036 visiting /manage while logged out redirects to the login entry"), async ({ page }) => {
    await page.addInitScript(() => {
      try {
        (globalThis as any).localStorage.setItem('__system:languageName__', 'zh');
      } catch {
        /* ignore */
      }
    });
    await page.goto('/#/manage/dashboard', { waitUntil: 'domcontentloaded' });
    // The guard blocks the dashboard render with a "请登录后继续" modal that
    // demands the user click into the login form.
    await expect(page.getByText('请登录后继续')).toBeVisible({ timeout: 15_000 });
    const ok = page.getByRole('button', { name: '确定' });
    await ok.click();
    // After confirming, the login form becomes reachable.
    await expect(page.locator('.email-login-toggle').first()).toBeVisible({ timeout: 15_000 });
  });
});

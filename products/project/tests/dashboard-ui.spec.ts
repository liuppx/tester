/**
 * project — dashboard & SPA navigation (UI).
 *
 * Covers PJ-023, PJ-030.
 *
 * A logged-in UI session is seeded by registering a throwaway account over the
 * API and injecting its token through the SPA's URL-param bootstrap
 * (`?userid=&token=`). See helpers/session.ts.
 *
 * Env vars consumed:
 *   - PROJECT_BASE_URL
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { seedUiSession } from '../helpers/session';

const baseURL = baseURLFor('project');

test.describe(localizedTitle("【dashboard ui】项目仪表板和导航 (UI)（project dashboard & navigation (UI)）", "project dashboard & navigation (UI)"), () => {
  test.skip(!baseURL, 'PROJECT_BASE_URL not configured');

  // PJ-023 登录后进入仪表盘并显示任务统计
  test(localizedTitle("【仪表盘 / E2E】 PJ-023 登录后进入仪表盘并显示任务统计", "PJ-023 dashboard shows the title and the task-statistics section"), async ({ page }) => {
    await seedUiSession(page, baseURL!);
    // Wait for the SPA to boot into the dashboard view.
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
    // The dashboard PageTitle renders "仪表盘".
    await expect(page.getByText('仪表盘', { exact: true }).first()).toBeVisible();
  });

  // PJ-302-004 有自动化任务时工作台紧跟个人任务统计
  test(localizedTitle("【仪表盘 / E2E】 PJ-302-004 Agent 工作台紧跟任务统计并聚焦有事项的分类", "PJ-302-004 the Agent workbench follows personal statistics and opens a populated category"), async ({ page }) => {
    await page.route('**/api/project/execution/workbench*', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ret: 1,
        msg: 'success',
        data: {
          items: [{
            task: { id: 30204, name: 'Dashboard workbench test task' },
            automation: { revision: 1, paused: false, waiting_reason: null },
            run: { status: 'running', identity: { client: 'Tester', model: 'test-model' } },
            reviews: [],
            expired: false,
          }],
          versions: [],
          total: 1,
          page: 1,
          last_page: 1,
        },
      }),
    }));
    await seedUiSession(page, baseURL!);

    const workbench = page.locator('.agent-workbench');
    await expect(workbench.getByRole('heading', { name: 'Agent 工作台' })).toBeVisible();
    await expect(workbench.getByText('查看自动化任务、待审核事项和待处理异常。')).toBeVisible();
    await expect(workbench.getByText('Dashboard workbench test task')).toBeVisible();
    await expect(workbench.locator('.ivu-radio-group-button .ivu-radio-wrapper-checked')).toContainText('Agent 执行中');

    await workbench.getByText('需要我审核', { exact: true }).click();
    await expect(workbench.getByText('当前分类暂无事项')).toBeVisible();
    await workbench.getByText('查看全部', { exact: true }).click();
    await expect(workbench.getByText('Dashboard workbench test task')).toBeVisible();

    const followsStatistics = await workbench.evaluate(element => {
      const statistics = document.querySelector('.dashboard-block');
      return Boolean(statistics && (statistics.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    expect(followsStatistics).toBe(true);
    const statisticsBox = await page.locator('.dashboard-block').boundingBox();
    const workbenchBox = await workbench.boundingBox();
    expect(statisticsBox).not.toBeNull();
    expect(workbenchBox).not.toBeNull();
    expect(workbenchBox!.width).toBeLessThanOrEqual(statisticsBox!.width + 1);
  });

  // PJ-302-005 没有自动化待办时隐藏工作台
  test(localizedTitle("【仪表盘 / E2E】 PJ-302-005 没有自动化事项时隐藏 Agent 工作台", "PJ-302-005 the empty Agent workbench is hidden"), async ({ page }) => {
    await page.route('**/api/project/execution/workbench*', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ret: 1, msg: 'success', data: { items: [], versions: [], total: 0, page: 1, last_page: 1 } }),
    }));
    await seedUiSession(page, baseURL!);
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.agent-workbench')).toHaveCount(0);
  });

  // PJ-302-006 a filter selected during an in-flight request is loaded after that request settles
  test(localizedTitle("【仪表盘 / E2E】 PJ-302-006 请求进行中切换工作台分类仍显示最新结果", "PJ-302-006 the latest workbench category is loaded after an earlier request settles"), async ({ page }) => {
    let releaseReviewRequest!: () => void;
    let markReviewRequestStarted!: () => void;
    const reviewRequestGate = new Promise<void>(resolve => { releaseReviewRequest = resolve; });
    const reviewRequestStarted = new Promise<void>(resolve => { markReviewRequestStarted = resolve; });
    const response = (itemName: string | null, selectedFilter: string, runStatus: string) => ({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ret: 1,
        msg: 'success',
        data: {
          items: itemName ? [{
            task: { id: 30206, name: itemName },
            automation: { revision: 1, paused: false, waiting_reason: null },
            run: { status: runStatus, identity: { client: 'Tester', model: 'test-model' } },
            reviews: [],
            expired: false,
          }] : [],
          versions: [],
          total: itemName ? 1 : 0,
          page: 1,
          last_page: 1,
          filter: selectedFilter,
        },
      }),
    });

    await page.route('**/api/project/execution/workbench*', async route => {
      const filter = new URL(route.request().url()).searchParams.get('filter');
      if (filter === 'review') {
        markReviewRequestStarted();
        await reviewRequestGate;
        await route.fulfill(response(null, 'review', 'waiting'));
        return;
      }
      await route.fulfill(response(
        filter === 'waiting' ? 'Latest waiting category item' : 'Initial running category item',
        filter === 'auto' ? 'running' : filter || 'all',
        filter === 'waiting' ? 'waiting' : 'running',
      ));
    });
    await seedUiSession(page, baseURL!);

    const workbench = page.locator('.agent-workbench');
    await expect(workbench.getByText('Initial running category item')).toBeVisible();
    try {
      await workbench.getByText('需要我审核', { exact: true }).click();
      await reviewRequestStarted;
      await workbench.getByText('等待与异常', { exact: true }).click();
    } finally {
      releaseReviewRequest();
    }

    await expect(workbench.locator('.ivu-radio-group-button .ivu-radio-wrapper-checked')).toContainText('等待与异常');
    await expect(workbench.getByText('Latest waiting category item')).toBeVisible();
    await expect(workbench.getByText('当前分类暂无事项')).toHaveCount(0);
  });

  // PJ-302-007 the inbox names each human decision before opening a task
  test(localizedTitle("【仪表盘 / E2E】 PJ-302-007 工作台标明待审核关卡类型", "PJ-302-007 the workbench names pending review gate types"), async ({ page }) => {
    await page.route('**/api/project/execution/workbench*', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ret: 1,
        msg: 'success',
        data: {
          items: [{
            task: { id: 30207, name: 'Review gate workbench test task' },
            automation: { revision: 1, paused: false, waiting_reason: null },
            run: { status: 'waiting', identity: { client: 'Tester', model: 'test-model' } },
            reviews: ['solution', 'deployment', 'acceptance'],
            expired: false,
          }],
          versions: [],
          total: 1,
          page: 1,
          last_page: 1,
          filter: 'review',
        },
      }),
    }));
    await seedUiSession(page, baseURL!);

    const workbench = page.locator('.agent-workbench');
    await expect(workbench.getByText('Review gate workbench test task')).toBeVisible();
    await expect(workbench.getByText('方案评审', { exact: true })).toBeVisible();
    await expect(workbench.getByText('部署确认', { exact: true })).toBeVisible();
    await expect(workbench.getByText('最终验收', { exact: true })).toBeVisible();
  });

  // PJ-030 侧栏渲染五个主入口
  test(localizedTitle("【导航与 SPA 布局 / UI】 PJ-030 侧栏渲染五个主入口", "PJ-030 sidebar renders the five primary entries"), async ({ page }) => {
    await seedUiSession(page, baseURL!);
    await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
    for (const label of ['仪表盘', '日历', '消息', '文件', '应用']) {
      await expect(page.locator('.menu-title', { hasText: label }).first()).toBeVisible();
    }
  });
});

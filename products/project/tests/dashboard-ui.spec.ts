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
import { apiGet, apiPost, firstColumnId, registerUser } from '../helpers/api';
import { seedUiSession, uiLogin } from '../helpers/session';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { request as playwrightRequest } from '@playwright/test';

const baseURL = baseURLFor('project');

const automationConfiguration = () => ({
  name: `工作台验证${Date.now() % 1000000}`,
  goal: '验证 Agent 工作台展示实际运行任务',
  description: '共享 Tester 创建的隔离项目',
  repository: 'yeying-community/project',
  mode: 'continuous',
  columns: ['研发'],
  milestones: ['首轮交付'],
  acceptance: ['任务出现在负责人工作台'],
});

async function removeProject(token: string, projectId: number | undefined): Promise<void> {
  if (!projectId) return;
  const removed = await apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, token);
  expect(removed.ret, removed.msg).toBe(1);
}

async function signedAgentClaim(
  payload: Record<string, unknown>,
  accessKey: string,
  secretKey: string,
): Promise<{ ret: number; msg: string; data: { run: { status: string } } }> {
  const path = '/api/project/execution/claim';
  const body = JSON.stringify(payload);
  const timestamp = new Date().toISOString();
  const nonce = randomBytes(16).toString('hex');
  const canonical = [
    'POST',
    path,
    '',
    createHash('sha256').update(body).digest('hex'),
    timestamp,
    nonce,
  ].join('\n');
  const signingKey = createHash('sha256').update(secretKey).digest('hex');
  const context = await playwrightRequest.newContext({ baseURL: baseURL! });
  try {
    const response = await context.post(path, {
      data: body,
      headers: {
        'Content-Type': 'application/json',
        'X-YY-AK': accessKey,
        'X-YY-Timestamp': timestamp,
        'X-YY-Nonce': nonce,
        'X-YY-Signature': createHmac('sha256', signingKey).update(canonical).digest('hex'),
      },
    });
    return await response.json();
  } finally {
    await context.dispose();
  }
}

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
  test(
    localizedTitle(
      '【仪表盘 / E2E】 PJ-302-004 Agent 工作台紧跟任务统计并聚焦有事项的分类',
      'PJ-302-004 the Agent workbench follows personal statistics and opens a populated category',
    ),
    async ({ page }) => {
      if (!baseURL) throw new Error('PROJECT_BASE_URL is required');
      test.setTimeout(120_000);
      const owner = await registerUser(baseURL);
      const taskName = `Dashboard workbench task ${Date.now() % 100000}`;
      let projectId: number | undefined;
      let agentTokenId: number | undefined;
      try {
        const created = await apiPost(
          baseURL,
          '/api/project/automation/create',
          {
            configuration: automationConfiguration(),
          },
          owner.token,
        );
        expect(created.ret, created.msg).toBe(1);
        projectId = Number(created.data.id);

        const columnId = await firstColumnId(baseURL, owner.token, projectId);
        const task = await apiPost(
          baseURL,
          '/api/project/task/add',
          {
            project_id: projectId,
            column_id: columnId,
            name: taskName,
            owner: [owner.userid],
          },
          owner.token,
        );
        expect(task.ret, task.msg).toBe(1);

        const context = await apiGet(
          baseURL,
          `/api/project/execution/one?task_id=${task.data.id}`,
          owner.token,
        );
        expect(context.ret, context.msg).toBe(1);
        const requested = await apiPost(
          baseURL,
          '/api/project/execution/request',
          {
            task_id: task.data.id,
            revision: Number(context.data.automation.revision),
          },
          owner.token,
        );
        expect(requested.ret, requested.msg).toBe(1);

        const token = await apiPost(
          baseURL,
          '/api/token/create',
          {
            name: `agent-workbench-${Date.now() % 100000}`,
            project_ids: [projectId],
            scopes: ['agent_execution'],
          },
          owner.token,
        );
        expect(token.ret, token.msg).toBe(1);
        agentTokenId = Number(token.data.id);

        const claim = await signedAgentClaim(
          {
            task_id: task.data.id,
            run_id: requested.data.id,
            claim_id: `tester-workbench-${randomBytes(12).toString('hex')}`,
            identity: {
              client: 'tester-e2e',
              model: 'test-model',
              session_id: `session-${randomBytes(12).toString('hex')}`,
            },
          },
          token.data.access_key,
          token.data.secret_key,
        );
        expect(claim.ret, claim.msg).toBe(1);
        expect(claim.data.run.status).toBe('running');

        const initialWorkbench = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname.endsWith('/api/project/execution/workbench') &&
            url.searchParams.get('filter') === 'auto'
          );
        });
        await uiLogin(page, owner.email, owner.password);
        const response = await initialWorkbench;
        const workbenchData = await response.json();
        expect(workbenchData.ret, workbenchData.msg).toBe(1);
        expect(workbenchData.data.filter).toBe('running');
        expect(
          workbenchData.data.items.map((item: { task: { id: number } }) => Number(item.task.id)),
        ).toContain(Number(task.data.id));

        const workbench = page.locator('.agent-workbench');
        await expect(workbench.getByRole('heading', { name: 'Agent 工作台' })).toBeVisible();
        await expect(
          workbench.getByText('查看自动化任务、待审核事项和待处理异常。'),
        ).toBeVisible();
        await expect(workbench.getByText(taskName)).toBeVisible();
        await expect(
          workbench.locator('.ivu-radio-group-button .ivu-radio-wrapper-checked'),
        ).toContainText('Agent 执行中');

        await workbench.getByText('需要我审核', { exact: true }).click();
        await expect(workbench.getByText('当前分类暂无事项')).toBeVisible();
        await workbench.getByText('查看全部', { exact: true }).click();
        await expect(workbench.getByText(taskName)).toBeVisible();

        const followsStatistics = await workbench.evaluate((element) => {
          const statistics = document.querySelector('.dashboard-block');
          return Boolean(
            statistics &&
            statistics.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
          );
        });
        expect(followsStatistics).toBe(true);
        const statisticsBox = await page.locator('.dashboard-block').boundingBox();
        const workbenchBox = await workbench.boundingBox();
        expect(statisticsBox).not.toBeNull();
        expect(workbenchBox).not.toBeNull();
        expect(workbenchBox!.width).toBeLessThanOrEqual(statisticsBox!.width + 1);
      } finally {
        try {
          if (agentTokenId) {
            const removedToken = await apiPost(
              baseURL,
              '/api/token/delete',
              { id: agentTokenId },
              owner.token,
            );
            if (removedToken.ret !== 1)
              throw new Error(`failed to remove test token: ${removedToken.msg}`);
          }
        } finally {
          await removeProject(owner.token, projectId);
        }
      }
    },
  );

  // PJ-302-005 没有自动化待办时隐藏工作台
  test(
    localizedTitle(
      '【仪表盘 / E2E】 PJ-302-005 没有自动化事项时隐藏 Agent 工作台',
      'PJ-302-005 the empty Agent workbench is hidden',
    ),
    async ({ page }) => {
      await seedUiSession(page, baseURL!);
      await expect(page.getByText('以下是你当前的任务统计数据')).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('.agent-workbench')).toHaveCount(0);
    },
  );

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

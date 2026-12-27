/**
 * project — create project / task through the UI.
 *
 * Covers PJ-050, PJ-074, PJ-AUTO-010.
 *
 * A logged-in UI session is seeded through the real login form (see
 * helpers/session.ts). These specs drive the SPA, so run them with
 * `--workers=1` for stability.
 *
 * Env vars consumed:
 *   - PROJECT_BASE_URL
 */
import { captureStep } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { seedUiSession } from '../helpers/session';
import { apiGet, createProject, firstColumnId, projectApi } from '../helpers/api';
import { summarizeProjectAIFailure } from '../helpers/ai-failure';

const baseURL = baseURLFor('project');

test.describe(localizedTitle("【project ui】项目 — 通过 UI 创建（project — create via UI）", "project — create via UI"), () => {
  test.skip(!baseURL, 'PROJECT_BASE_URL not configured');

  // PJ-AUTO-010 新建项目向导显示个人 AI 失败记录入口
  test(
    localizedTitle(
      '【项目管理 / E2E】 PJ-AUTO-010 新建项目向导显示个人 AI 失败记录入口',
      'PJ-AUTO-010 new-project wizard shows the personal AI failure audit entry',
    ),
    async ({ page }) => {
      await seedUiSession(page, baseURL!);
      let generationRequests = 0;
      await page.route(/\/api\/project\/automation\/(?:create|propose)(?:\?|$)/, async (route) => {
        if (route.request().method() === 'POST') {
          generationRequests++;
          await route.abort('blockedbyclient');
          return;
        }
        await route.continue();
      });
      const failuresResponse = page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname.endsWith('/api/project/automation/failures') &&
          new URL(response.url()).searchParams.get('project_id') === '0',
        { timeout: 15_000 },
      );

      await page.keyboard.press('Control+b');
      const modal = page.locator('.ivu-modal-wrap', { hasText: '新建项目' }).last();
      await expect(modal).toBeVisible();

      const response = await failuresResponse;
      const result = await response.json();
      expect(result.ret, result.msg).toBe(1);
      expect(result.data.items).toEqual([]);
      expect(result.data.retention_days).toBe(90);
      await expect(modal.locator('.ai-failures h3')).toHaveText('AI 生成失败记录');
      await expect(modal.locator('.ai-failures .empty')).toHaveText('暂无失败记录');

      // Unexpected generation requests are blocked to keep this read-only case free of model calls.
      expect(generationRequests).toBe(0);
    },
  );

  // PJ-050 UI 新建项目走完创建向导
  test(
    localizedTitle(
      '【项目管理 / E2E】 PJ-050 UI 新建项目走完创建向导',
      'PJ-050 new-project wizard creates a project and opens its panel',
    ),
    async ({ page }) => {
      test.setTimeout(210_000);
      const account = await seedUiSession(page, baseURL!);
      let projectId: number | undefined;
      try {
        const goal = `通过 Project UI 创建并打开一个独立测试项目。运行标记 ${Date.now()}`;
        // Ctrl/Cmd+B opens the "新建项目" wizard modal (same handler as the
        // "新建项目" dropdown item, onAddMenu('project')).
        await page.keyboard.press('Control+b');

        const modal = page.locator('.ivu-modal-wrap', { hasText: '新建项目' }).last();
        await modal.locator('textarea').fill(goal);
        await captureStep(modal.locator('textarea'), '在创建向导中填写项目目标');

        const createResponse = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith('/api/project/automation/create'),
          { timeout: 170_000 },
        );
        await modal.getByRole('button', { name: '添加' }).click();
        const response = await createResponse;
        const result = await response.json();
        let failureSummary = '';
        if (result.ret !== 1) {
          failureSummary = await summarizeProjectAIFailure(result, async () => {
            const context = await projectApi(baseURL!, account.token);
            try {
              const failures = await context.get('/api/project/automation/failures?project_id=0', {
                timeout: 5_000,
              });
              return await failures.json();
            } finally {
              await context.dispose();
            }
          });
        }
        expect(result.ret, `${result.msg} ${failureSummary}`).toBe(1);
        projectId = Number(result.data.id);
        const projectName = String(result.data.name);
        expect(projectId).toBeGreaterThan(0);
        expect(projectName).not.toBe('');
        const stored = await apiGet(
          baseURL!,
          `/api/project/automation/one?project_id=${projectId}`,
          account.token,
        );
        expect(stored.ret, stored.msg).toBe(1);
        const version = stored.data.active_configuration;
        expect(version.configuration.goal).toBe(goal);
        expect(version.configuration.name).toBe(projectName);
        expect(version.provenance.source).toBe('project-ai');
        expect(version.provenance.model).toBeTruthy();
        expect(version.provenance.model_provider).toBeTruthy();
        expect(version.provenance.model_source).toBe('request_configuration');
        expect(version.provenance.model_missing_reason).toBeNull();
        expect(version.provenance.model_calls.length).toBe(version.provenance.attempts);
        expect(version.provenance.model_calls.length).toBeGreaterThan(0);
        for (const call of version.provenance.model_calls) {
          expect(call.request_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
          expect(call.model_source).toBe('request_configuration');
          expect(call.model_provider).toBeTruthy();
          expect(['response_body', 'not_returned', 'unrecognized']).toContain(call.usage_source);
          expect(call.response_usage !== null).toBe(call.usage_source === 'response_body');
          expect(call.response_model_source).toBe(call.response_model ? 'response_body' : null);
        }
        expect(version.configuration.acceptance.length).toBeGreaterThan(0);

        // The app forwards to the created project panel …
        await page.waitForURL(new RegExp(`/manage/project/${projectId}(?:$|[/?#])`), {
          timeout: 20_000,
        });
        // … and the project name shows up in the left sidebar project list.
        await expect(page.getByText(projectName, { exact: true }).first()).toBeVisible({
          timeout: 15_000,
        });
        await captureStep(page.getByText(projectName, { exact: true }).first(), '项目创建完成并打开面板');
      } finally {
        if (projectId) {
          const removed = await apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, account.token);
          if (removed.ret !== 1) throw new Error(`failed to remove test project: ${removed.msg}`);
        }
      }
    },
  );

  // PJ-074 UI 新建任务出现在看板列
  test(localizedTitle("【任务管理 / E2E】 PJ-074 UI 新建任务出现在看板列", "PJ-074 adding a task on the board shows the card in its column"), async ({ page }) => {
    const account = await seedUiSession(page, baseURL!);

    // Prepare a project with a default column via the API, then open its board.
    const { id: pid } = await createProject(baseURL!, account.token, { name: `看板${Date.now() % 100000}` });
    await firstColumnId(baseURL!, account.token, pid); // ensure a column exists
    await page.goto(`/manage/project/${pid}`, { waitUntil: 'domcontentloaded' });

    // Open the inline "添加任务" composer in the first column.
    const addBtn = page.locator('.task-add-row .add-btn').first();
    await addBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await addBtn.click();

    const taskName = `看板任务${Date.now() % 100000}`;
    const composer = page.locator('.task-add-row textarea').first();
    await composer.waitFor({ state: 'visible', timeout: 10_000 });
    await composer.fill(taskName);
    await captureStep(page.locator('.task-add-row').first(), '看板内填写新任务');
    await composer.press('Enter');

    // The new task card appears in the board.
    await expect(page.getByText(taskName).first()).toBeVisible({ timeout: 15_000 });
    await captureStep(page.getByText(taskName).first(), '新任务出现在看板列中');
  });
});

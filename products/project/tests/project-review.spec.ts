/** Requires an isolated Project with the 2027-01-01 migrations. No model or deployment. */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { request as playwrightRequest, type Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import {
  apiGet,
  apiPost,
  firstColumnId,
  registerUser,
  withDeadlockRetry,
  type RegisteredUser,
} from '../helpers/api';
import { uiLogin } from '../helpers/session';

const baseURL = baseURLFor('project');
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

type Fixture = {
  owner: RegisteredUser;
  member: RegisteredUser;
  projectId: number;
  taskId: number;
  name: string;
};

async function withTask(
  run: (fixture: Fixture) => Promise<void>,
  memberGoal?: string,
): Promise<void> {
  if (!baseURL) throw new Error('Select the isolated Project service with PROJECT_BASE_URL');
  const owner = await registerUser(baseURL);
  const member = await registerUser(baseURL);
  let projectId: number | undefined;
  try {
    const id = randomBytes(4).toString('hex');
    const created = await apiPost(
      baseURL,
      '/api/project/automation/create',
      {
        configuration: {
          name: `审核验证${id}`,
          goal: '核对负责人的审核与阻塞跟进流程',
          description: '隔离验证',
          repository: 'yeying-community/project',
          mode: 'continuous',
          columns: ['研发'],
          milestones: ['首轮交付'],
          acceptance: ['能够核验当前版本的测试结果'],
        },
      },
      owner.token,
    );
    expect(created.ret, created.msg).toBe(1);
    projectId = Number(created.data.id);
    const members = await apiPost(
      baseURL,
      '/api/project/user',
      {
        project_id: projectId,
        userid: [owner.userid, member.userid],
      },
      owner.token,
    );
    expect(members.ret, members.msg).toBe(1);
    const name = memberGoal ? `确认登录页灰度发布范围 ${id}` : `审核本轮交付 ${id}`;
    const task = await apiPost(
      baseURL,
      '/api/project/task/add',
      {
        project_id: projectId,
        column_id: await firstColumnId(baseURL, owner.token, projectId),
        name,
        owner: [memberGoal ? member.userid : owner.userid],
        ...(memberGoal ? { content: memberGoal } : {}),
      },
      owner.token,
    );
    expect(task.ret, task.msg).toBe(1);
    await run({ owner, member, projectId, taskId: Number(task.data.id), name });
  } finally {
    if (projectId) {
      const removed = await withDeadlockRetry(() =>
        apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, owner.token),
      );
      expect(removed.ret, removed.msg).toBe(1);
    }
  }
}

async function summary(f: Fixture, who = f.owner) {
  const response = await apiGet(
    baseURL!,
    `/api/project/execution/one?task_id=${f.taskId}&view=review`,
    who.token,
  );
  expect(response.ret, response.msg).toBe(1);
  expect(Object.keys(response.data).sort()).toEqual(['budget', 'review', 'server_time']);
  return response.data;
}

async function inbox(f: Fixture, who: RegisteredUser, filter: string) {
  const response = await apiGet(
    baseURL!,
    `/api/project/execution/workbench?project_id=${f.projectId}&filter=${filter}`,
    who.token,
  );
  expect(response.ret, response.msg).toBe(1);
  return response.data;
}

async function setHighRisk(f: Fixture) {
  const plan = await apiPost(
    baseURL!,
    '/api/project/execution/plan',
    {
      task_id: f.taskId,
      revision: 1,
      proposal: { risk_level: 'high', reason: '评审回滚条件' },
    },
    f.owner.token,
  );
  expect(plan.ret, plan.msg).toBe(1);
}

// New accounts have indistinguishable masked email labels until they set a nickname.
async function nameReviewers(f: Fixture) {
  const setName = async (user: RegisteredUser, nickname: string) => {
    const result = await apiPost(baseURL!, '/api/users/editdata', { nickname }, user.token);
    expect(result.ret, result.msg).toBe(1);
    expect(result.data.nickname).toBe(nickname);
  };
  await setName(f.owner, '林舟');
  await setName(f.member, '陈悦');
}

async function publishSolution(f: Fixture, title: string) {
  const dialog = await apiGet(
    baseURL!,
    `/api/project/task/dialog?task_id=${f.taskId}`,
    f.owner.token,
  );
  expect(dialog.ret, dialog.msg).toBe(1);
  const body = `**推荐方案** ${title}\n\n**验收标准**\n- 能够核对评审依据`;
  const lifecycleVersion = createHash('sha256').update(body).digest('hex').slice(0, 16);
  const content = `${body}\n\n[lifecycle:${f.taskId}:solution:${lifecycleVersion}]`;
  const sent = await apiPost(
    baseURL!,
    '/api/dialog/msg/sendtext',
    { dialog_id: Number(dialog.data.dialog_id), text: content, text_type: 'md' },
    f.owner.token,
  );
  expect(sent.ret, sent.msg).toBe(1);
  const sha256 = createHash('sha256').update(`${f.name}\n${content}`).digest('hex');
  return {
    source: 'lifecycle_message',
    source_message_id: Number(sent.data.id),
    content,
    lifecycle_version: lifecycleVersion,
    sha256,
    proposal_version: sha256.slice(0, 16),
  };
}

async function previewSolution(f: Fixture) {
  const result = await apiGet(
    baseURL!,
    `/api/project/gates/preview?task_id=${f.taskId}`,
    f.owner.token,
  );
  expect(result.ret, result.msg).toBe(1);
  expect(result.data.preview_id).toMatch(/^[0-9a-f]{64}$/);
  return result.data;
}

async function submitSolution(f: Fixture, preview: { revision: number; preview_id: string }) {
  return apiPost(
    baseURL!,
    '/api/project/gates/save',
    {
      task_id: f.taskId,
      kind: 'solution',
      reviewer_id: f.member.userid,
      revision: preview.revision,
      preview_id: preview.preview_id,
    },
    f.owner.token,
  );
}

const proposalForReview = (task: Fixture) => `分批验证「${task.name}」`;

async function assignedReviews(f: Fixture): Promise<[Fixture, Fixture, Fixture]> {
  await nameReviewers(f);
  const tasks = [f];
  const column = await firstColumnId(baseURL!, f.owner.token, f.projectId);
  for (const name of ['核对支付灰度范围', '检查异常回退流程']) {
    const task = await apiPost(
      baseURL!,
      '/api/project/task/add',
      {
        project_id: f.projectId,
        column_id: column,
        name,
        owner: [f.owner.userid],
      },
      f.owner.token,
    );
    expect(task.ret, task.msg).toBe(1);
    tasks.push({ ...f, name, taskId: Number(task.data.id) });
  }
  for (const task of tasks) {
    await setHighRisk(task);
    await publishSolution(task, proposalForReview(task));
    const submitted = await submitSolution(task, await previewSolution(task));
    expect(submitted.ret, submitted.msg).toBe(1);
  }
  const list = await inbox(f, f.member, 'review');
  expect(list.review_queue_available).toBe(true);
  const ids: number[] = list.items.map((item: { task: { id: number } }) => item.task.id);
  expect([...ids].sort()).toEqual(tasks.map((task) => task.taskId).sort());
  // Several assignments may share a timestamp. Follow Project's current order.
  const at = (index: number) => tasks.find((task) => task.taskId === ids[index])!;
  return [at(0), at(1), at(2)];
}

function queueRequest(url: URL) {
  return (
    url.pathname.endsWith('/execution/workbench') && url.searchParams.get('view') === 'review_queue'
  );
}

async function taskPanel(page: Page, f: Fixture) {
  await page.goto(`/manage/project/${f.projectId}`, { waitUntil: 'domcontentloaded' });
  const row = page
    .locator('.task-item')
    .filter({ hasText: `#${f.taskId} ${f.name}` })
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.locator('.item-title, .task-head').first().click();
  const panel = page.locator('.common-task-modal:visible .task-agent-execution');
  await expect(panel.getByText('自动化已启用')).toBeVisible({ timeout: 15_000 });
  return panel;
}

const followUp = (owner: number) => ({
  action: 'set',
  owner_id: owner,
  reason: '缺少回归环境',
  next_action: '恢复回归环境',
  resume_when: '健康检查通过',
  review_at: new Date(Date.now() + 3600000).toISOString(),
});

function signedAgentHeaders(
  method: string,
  path: string,
  body: string,
  accessKey: string,
  secretKey: string,
) {
  const timestamp = new Date().toISOString();
  const nonce = randomBytes(16).toString('hex');
  const canonical = [
    method.toUpperCase(),
    path,
    '',
    createHash('sha256').update(body).digest('hex'),
    timestamp,
    nonce,
  ].join('\n');
  const signingKey = createHash('sha256').update(secretKey).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-YY-AK': accessKey,
    'X-YY-Timestamp': timestamp,
    'X-YY-Nonce': nonce,
    'X-YY-Signature': createHmac('sha256', signingKey).update(canonical).digest('hex'),
  };
}

async function signedAgentPost<T>(
  path: string,
  payload: Record<string, unknown>,
  accessKey: string,
  secretKey: string,
  extraHeaders: Record<string, string> = {},
) {
  const body = JSON.stringify(payload);
  const context = await playwrightRequest.newContext({ baseURL: baseURL! });
  try {
    const response = await context.post(path, {
      data: body,
      headers: { ...signedAgentHeaders('POST', path, body, accessKey, secretKey), ...extraHeaders },
    });
    return (await response.json()) as { ret: number; msg: string; data: T };
  } finally {
    await context.dispose();
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}

async function structuredSolution(f: Fixture, caseId = 'PJ-AUTO-021') {
  const { review } = await summary(f, f.member);
  const content = await apiGet(
    baseURL!,
    `/api/project/task/content?task_id=${f.taskId}`,
    f.member.token,
  );
  expect(content.ret, content.msg).toBe(1);
  const { id, created_at, content: html } = content.data;
  expect(html).toContain('上线风险');
  return {
    schema_version: 2,
    task_binding: {
      project_id: f.projectId,
      task_id: f.taskId,
      owners: [f.member.userid],
      revision: review.revision,
      repository: review.repository,
      content_sha256: createHash('sha256')
        .update(canonical([f.name, id, created_at, html]))
        .digest('hex'),
    },
    agent: { source_tool: 'tester', models: [] },
    background: '降低新版本的上线风险',
    recommendation: '小流量灰度',
    decision_points: ['是否先向内部成员开放？'] as const,
    options: ['全部上线', '小流量灰度'],
    comparison: '灰度可以减少影响',
    change_scope: ['登录页面'],
    flow: ['小流量灰度', '观察错误率', '逐步放量'],
    estimated_time: '2 小时',
    estimated_cost: '约 3 美元',
    risks: ['旧客户端不兼容'],
    rollback: '人工回退',
    acceptance_criteria: [{ id: 'AC-1', description: '旧客户端可以登录' }],
    test_plan: [
      {
        id: 'TEST-1',
        kind: 'e2e',
        acceptance_criteria: ['AC-1'],
        expected: '进入首页',
        repository: 'yeying-community/tester',
        case_id: caseId,
      },
    ],
    design_scope: [
      {
        repository: review.repository,
        document_paths: ['docs/rollout.md'],
        required_checks: ['upstream/github-actions/test'],
        review_required: true,
      },
    ],
  };
}

function signedProposalSubmitter(f: Fixture, ak: string, sk: string) {
  return (doc: Awaited<ReturnType<typeof structuredSolution>>, rev: number) => {
    const document = canonical(doc);
    return signedAgentPost<{
      created: boolean;
      gate: {
        revision: number;
        proposal_id: number;
        proposal_sha256: string;
        reviewer_id: number;
        status: string;
      };
    }>(
      '/api/project/gates/submit',
      {
        task_id: f.taskId,
        revision: rev,
        document,
        sha256: createHash('sha256').update(document).digest('hex'),
      },
      ak,
      sk,
    );
  };
}

async function proposalMessages(who: RegisteredUser) {
  const dialogs = await apiGet(baseURL!, '/api/dialog/lists', who.token);
  expect(dialogs.ret, dialogs.msg).toBe(1);
  const alerts = dialogs.data.data.find(
    (item: { type: string; name: string }) => item.type === 'user' && item.name === '任务提醒',
  );
  if (!alerts) return [];
  const response = await apiGet(baseURL!, `/api/dialog/msg/list?dialog_id=${alerts.id}`, who.token);
  expect(response.ret, response.msg).toBe(1);
  return response.data.list.filter(
    (item: { type: string; msg: { type: string } }) =>
      item.type === 'template' && item.msg.type === 'proposal_review',
  );
}

async function openProposalChat(client: Page, who: RegisteredUser) {
  await expect.poll(async () => (await proposalMessages(who)).length).toBe(1);
  const [message] = await proposalMessages(who);
  expect(Object.keys(message.msg).sort()).toEqual(['source', 'title', 'type']);
  await uiLogin(client, who.email, who.password);
  await client.goto('/manage/messenger', { waitUntil: 'domcontentloaded' });
  const row = client.locator(`.messenger-list li[data-id="${message.dialog_id}"]`);
  await expect(row).toContainText('任务提醒', { timeout: 15_000 });
  await row.click();
  return message.id;
}

async function reportSuccessfulRun(
  f: Fixture,
  accessKey: string,
  secretKey: string,
  summaryText: string,
): Promise<number> {
  const context = await apiGet(
    baseURL!,
    `/api/project/execution/one?task_id=${f.taskId}`,
    f.owner.token,
  );
  expect(context.ret, context.msg).toBe(1);
  const requested = await apiPost(
    baseURL!,
    '/api/project/execution/request',
    { task_id: f.taskId, revision: Number(context.data.automation.revision) },
    f.owner.token,
  );
  expect(requested.ret, requested.msg).toBe(1);
  const runId = Number(requested.data.id);
  const claimed = await signedAgentPost<{ run: { status: string }; run_secret: string }>(
    '/api/project/execution/claim',
    {
      task_id: f.taskId,
      run_id: runId,
      claim_id: `tester-${randomBytes(12).toString('hex')}`,
      identity: {
        client: 'tester-e2e',
        model: 'test-model',
        session_id: `session-${randomBytes(12).toString('hex')}`,
      },
    },
    accessKey,
    secretKey,
  );
  expect(claimed.ret, claimed.msg).toBe(1);
  expect(claimed.data.run.status).toBe('running');
  const reported = await signedAgentPost<{ status: string }>(
    '/api/project/execution/report',
    {
      task_id: f.taskId,
      run_id: runId,
      status: 'succeeded',
      summary: summaryText,
      event_key: `tester-report-${randomBytes(12).toString('hex')}`,
    },
    accessKey,
    secretKey,
    { 'X-YY-Run-Secret': claimed.data.run_secret },
  );
  expect(reported.ret, reported.msg).toBe(1);
  expect(reported.data.status).toBe('succeeded');
  return runId;
}

test.describe(
  localizedTitle('任务审核与跟进 API 集成', 'Task review and follow-up API integration'),
  () => {
    test(
      localizedTitle(
        'PJ-AUTO-014 非参与审核人收件、退回、重发与权限回收',
        'PJ-AUTO-014 assigned reviewer inbox, return, reopen and revoked membership',
      ),
      async () => {
        await withTask(async (f) => {
          await setHighRisk(f);
          const initial = await summary(f);
          expect(initial.review.risk).toMatchObject({
            previous: 'medium',
            level: 'high',
            reason: '评审回滚条件',
          });
          expect(initial.review.gates.acceptance).toMatchObject({
            can_approve: false,
            blocker: 'evidence',
          });
          expect(initial.review.next_step).toMatchObject({
            action: 'submit_solution',
            owner_ids: [f.owner.userid],
          });
          expect((await inbox(f, f.owner, 'auto')).items[0]).toMatchObject({
            needs_proposal: true,
            reviews: [],
          });
          expect((await inbox(f, f.owner, 'review')).total).toBe(0);
          expect((await inbox(f, f.member, 'all')).total).toBe(0);
          const save = (who: RegisteredUser, revision: number) =>
            apiPost(
              baseURL!,
              '/api/project/gates/save',
              {
                task_id: f.taskId,
                kind: 'solution',
                reviewer_id: f.member.userid,
                revision,
              },
              who.token,
            );
          const assigned = await save(f.owner, initial.review.gates.solution.revision);
          expect(assigned.ret, assigned.msg).toBe(1);
          const workbench = await inbox(f, f.member, 'auto');
          expect(workbench).toMatchObject({ filter: 'review', total: 1 });
          expect(workbench.items[0]).toMatchObject({
            task: { id: f.taskId },
            reviews: ['solution'],
          });
          const review = (await summary(f, f.member)).review;
          expect(review.permissions).toMatchObject({ configure_gates: false, manage: false });
          expect(review.gates.solution.can_approve).toBe(true);
          const decide = () =>
            apiPost(
              baseURL!,
              '/api/project/gates/decide',
              {
                task_id: f.taskId,
                kind: 'solution',
                revision: review.gates.solution.revision,
                status: 'rejected',
                evidence: '请补回滚步骤',
              },
              f.member.token,
            );
          const returned = await decide();
          expect(returned.ret, returned.msg).toBe(1);
          expect((await decide()).ret).toBe(0);
          expect((await inbox(f, f.member, 'review')).total).toBe(0);
          expect((await inbox(f, f.owner, 'waiting')).items[0].rejected).toEqual(['solution']);
          const revision = (await summary(f)).review.gates.solution.revision;
          expect((await save(f.member, revision)).ret).toBe(0);
          const reopened = await save(f.owner, revision);
          expect(reopened.ret, reopened.msg).toBe(1);
          expect((await inbox(f, f.owner, 'waiting')).total).toBe(0);
          expect((await inbox(f, f.member, 'review')).total).toBe(1);
          const removed = await apiPost(
            baseURL!,
            '/api/project/user',
            { project_id: f.projectId, userid: [f.owner.userid] },
            f.owner.token,
          );
          expect(removed.ret, removed.msg).toBe(1);
          const after = await apiGet(
            baseURL!,
            '/api/project/execution/workbench?filter=review',
            f.member.token,
          );
          expect(after.ret, after.msg).toBe(1);
          expect(after.data.total).toBe(0);
          const hidden = await apiGet(
            baseURL!,
            `/api/project/execution/one?task_id=${f.taskId}&view=review`,
            f.member.token,
          );
          expect(hidden.ret).not.toBe(1);
          const reassignment = (await summary(f)).review;
          expect(reassignment.gates.solution.needs_reassignment).toBe(true);
          expect(reassignment.next_step).toMatchObject({
            action: 'reassign_reviewer',
            owner_ids: [f.owner.userid],
          });
          expect((await inbox(f, f.owner, 'waiting')).items[0].reviewer_left).toBe(true);
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-015 跟进并发写入、版本复核和暂停保护',
        'PJ-AUTO-015 follow-up compare and swap, revision changes and pause protection',
      ),
      async () => {
        await withTask(async (f) => {
          const write = (
            change: Record<string, unknown>,
            version = 0,
            revision = 1,
            who = f.owner,
          ) =>
            apiPost(
              baseURL!,
              '/api/project/execution/followup',
              {
                task_id: f.taskId,
                revision,
                follow_up_version: version,
                change,
              },
              who.token,
            );
          const change = followUp(f.member.userid);
          expect((await write({ ...change, review_at: 'tomorrow' })).ret).toBe(0);
          expect((await write(change, 0, 1, f.member)).ret).toBe(0);
          const saved = await Promise.all([
            write(change),
            write({ ...change, reason: '测试依赖恢复中' }),
          ]);
          expect(saved.map((item) => item.ret).sort()).toEqual([0, 1]);
          expect(saved.find((item) => item.ret === 0)?.msg).toContain('跟进已更新');
          const current = (await summary(f, f.member)).review;
          expect(current).toMatchObject({
            revision: 1,
            follow_up_version: 1,
            permissions: { set_follow_up: false, resolve_follow_up: true },
          });
          expect(current.follow_up).toMatchObject({
            stale: false,
            overdue: false,
            owner_id: f.member.userid,
            next_action: change.next_action,
          });
          expect(
            Math.abs(Date.parse(current.follow_up.review_at) - Date.parse(change.review_at)),
          ).toBeLessThan(1000);
          expect((await inbox(f, f.member, 'waiting')).total).toBe(1);
          const pause = await apiPost(
            baseURL!,
            '/api/project/execution/pause',
            {
              task_id: f.taskId,
              revision: 1,
              paused: true,
              reason: '人工核对',
            },
            f.owner.token,
          );
          expect(pause.ret, pause.msg).toBe(1);
          expect((await summary(f)).review.follow_up.stale).toBe(true);
          const resolve = { action: 'resolve', result: '回归环境已恢复' };
          expect((await write(resolve, 1, 1, f.member)).ret).toBe(0);
          const done = await write(resolve, 1, 2, f.member);
          expect(done.ret, done.msg).toBe(1);
          expect((await summary(f)).review).toMatchObject({
            paused: true,
            follow_up: null,
            follow_up_version: 2,
          });
          expect((await inbox(f, f.member, 'waiting')).total).toBe(0);
          const read = await apiGet(
            baseURL!,
            `/api/project/execution/one?task_id=${f.taskId}`,
            f.owner.token,
          );
          expect(read.ret, read.msg).toBe(1);
          expect(read.data.runs).toEqual([]);
          expect(
            read.data.events.filter((e: { kind: string }) => e.kind === 'followup.set'),
          ).toHaveLength(1);
          expect(read.data.events[0]).toMatchObject({
            kind: 'followup.resolved',
            actor_id: f.member.userid,
            payload: { result: resolve.result },
          });
        });
      },
    );
  },
);

test.describe(
  localizedTitle('任务审核与跟进浏览器验收', 'Review and follow-up browser acceptance'),
  () => {
    test(
      localizedTitle(
        'PJ-AUTO-016 预算编辑、微美元精度、清空上限与旧版本保护',
        'PJ-AUTO-016 budget editing, exact microdollars, clearing limits and stale versions',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await uiLogin(page, f.owner.email, f.owner.password);
          const panel = await taskPanel(page, f);
          const edit = panel.getByRole('button', { name: '调整执行预算', exact: true });
          const modal = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('form.budget-form') });
          const save = modal.getByRole('button', { name: '保存', exact: true });
          const amount = modal.getByLabel('费用上限（美元）');
          const reason = modal.getByLabel('操作理由');
          await edit.click();
          await expect(save).toBeDisabled();
          await reason.fill('核对微美元精度');
          await amount.fill('0.0000001');
          await expect(save).toBeDisabled();
          await amount.fill('0.000001');
          await modal.getByLabel('运行请求次数上限').fill('2');
          await expect(save).toBeEnabled();
          await modal.screenshot({ path: testInfo.outputPath('pj-auto-016-amount.png') });
          await save.click();
          await expect(modal).toHaveCount(0);
          expect((await summary(f)).budget.limits).toMatchObject({
            max_cost_microusd: 1,
            max_runs: 2,
          });
          await edit.click();
          await expect(amount).toHaveValue('0.000001');
          await amount.clear();
          await reason.fill('过期窗口不能解除上限');
          // Let a concurrent edit commit after the browser submits its revision, before
          // Project receives it. Both writes reach the real API regardless of push timing.
          const plan = /\/api\/project\/execution\/plan(?:\?|$)/;
          await page.route(
            plan,
            async (route) => {
              const updated = await apiPost(
                baseURL!,
                '/api/project/execution/plan',
                {
                  task_id: f.taskId,
                  revision: 2,
                  proposal: { budget: { max_runs: 3 }, reason: '其他窗口调整运行次数' },
                },
                f.owner.token,
              );
              expect(updated.ret, updated.msg).toBe(1);
              await route.continue();
            },
            { times: 1 },
          );
          const [rejected] = await Promise.all([page.waitForResponse(plan), save.click()]);
          expect(await rejected.json()).toMatchObject({
            ret: 0,
            msg: '任务版本已更新，请刷新后重试',
          });
          await expect(modal.getByText('任务版本已更新，请刷新后重试')).toBeVisible();
          await expect(save).toBeDisabled();
          expect((await summary(f)).budget.limits).toMatchObject({
            max_cost_microusd: 1,
            max_runs: 3,
          });
          await page.reload({ waitUntil: 'domcontentloaded' });
          const refreshed = await taskPanel(page, f);
          await refreshed.getByRole('button', { name: '调整执行预算', exact: true }).click();
          await amount.clear();
          await reason.fill('负责人确认清空费用上限');
          await save.click();
          await expect(modal).toHaveCount(0);
          expect((await summary(f)).budget.limits).toMatchObject({
            max_cost_microusd: null,
            max_runs: 3,
          });
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-017 从工作台退回方案并完成跟进',
        'PJ-AUTO-017 reject a solution and close a follow-up from the workbench',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          await uiLogin(page, f.owner.email, f.owner.password);
          const workbench = page.locator('.agent-workbench');
          const row = workbench.locator('li').filter({ hasText: f.name });
          await expect(row.getByText('待发起方案评审', { exact: true })).toBeVisible();
          const open = row.getByRole('button', { name: '查看摘要', exact: true });
          await open.focus();
          await page.keyboard.press('Enter');
          const summaryPanel = page.locator('.task-review-summary:visible');
          await expect(summaryPanel.getByText('能够核验当前版本的测试结果')).toBeVisible();
          await expect(summaryPanel.getByText('待当前版本的必需证据全部通过')).toBeVisible();
          await expect(summaryPanel.getByRole('button', { name: '记录关卡结论' })).toHaveCount(0);
          await summaryPanel.getByRole('button', { name: '发起方案评审', exact: true }).click();
          const configuration = page
            .locator('.ivu-modal-content:visible')
            .filter({ hasText: '后续讨论不会改变已提交的方案' });
          await expect(configuration.getByText('任务标题与摘要', { exact: true })).toBeVisible();
          await configuration.getByRole('button', { name: '确认发起' }).click();
          await expect(row.getByText('方案评审', { exact: true })).toBeVisible();
          await summaryPanel.getByRole('button', { name: '记录关卡结论', exact: true }).click();
          const decision = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('.decision-target') });
          await expect(decision.getByRole('button', { name: '提交结论' })).toBeDisabled();
          await decision.getByText('退回', { exact: true }).click();
          const reject = decision.getByRole('button', { name: '确认退回' });
          await expect(reject).toBeDisabled();
          await decision.getByLabel('结论与证据').fill('请说明失败时的回滚步骤');
          await reject.click();
          await expect(summaryPanel.getByText('请说明失败时的回滚步骤')).toBeVisible();
          expect((await summary(f)).review.gates.solution.status).toBe('rejected');
          await expect(row.getByText('方案评审已退回')).toBeVisible();
          await summaryPanel.getByRole('button', { name: '安排跟进' }).click();
          const follow = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('form.follow-form') });
          const save = follow.getByRole('button', { name: '保存跟进' });
          await expect(save).toBeDisabled();
          await follow.getByLabel('跟进原因').fill('需要补充回滚依据');
          await follow.getByLabel('下一步').fill('补充回滚演练记录');
          await follow.getByLabel('恢复条件').fill('演练通过并重新审核');
          await save.click();
          await expect(summaryPanel.getByText('补充回滚演练记录')).toBeVisible();
          await expect(summaryPanel.getByText('演练通过并重新审核')).toBeVisible();
          await expect(summaryPanel.locator('.suggestion')).toHaveCount(0);
          await expect(follow).toHaveCount(0);
          await summaryPanel.screenshot({ path: testInfo.outputPath('pj-auto-017-follow-up.png') });
          expect((await summary(f)).review.follow_up.owner_id).toBe(f.owner.userid);
          await summaryPanel.getByRole('button', { name: '记录处理结果' }).click();
          await follow.getByLabel('处理结果').fill('已补演练记录，等待复审');
          await follow.getByRole('button', { name: '结束跟进' }).click();
          await expect(summaryPanel.getByText('补充回滚演练记录')).toHaveCount(0);
          const current = (await summary(f)).review;
          expect(current.follow_up).toBeNull();
          expect(current.gates.solution.status).toBe('rejected');
          await summaryPanel.getByRole('button', { name: '重新发起方案评审' }).click();
          await expect(configuration.getByText('与上一轮相比，标题和正文没有变化。')).toBeVisible();
          await configuration.getByRole('button', { name: '确认发起' }).click();
          await summaryPanel.getByRole('button', { name: '记录关卡结论' }).click();
          await decision.getByText('通过', { exact: true }).click();
          const approve = decision.getByRole('button', { name: '确认通过' });
          await expect(approve).toBeDisabled();
          await decision.getByLabel('结论与证据').fill('回滚演练记录已核实');
          await approve.click();
          await expect(summaryPanel.getByText('回滚演练记录已核实')).toBeVisible();
          const reviewed = (await summary(f)).review;
          expect(reviewed.gates.solution.status).toBe('approved');
          expect(reviewed.gates.acceptance.status).toBe('pending');
          expect(reviewed.revision).toBe(current.revision);
          expect((await inbox(f, f.owner, 'review')).total).toBe(0);
          expect((await inbox(f, f.owner, 'waiting')).total).toBe(0);
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-018 窄屏普通成员只读查看审核摘要',
        'PJ-AUTO-018 a member sees a read-only review summary on a narrow screen',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          await uiLogin(page, f.member.email, f.member.password);
          const panel = await taskPanel(page, f);
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(panel.getByText('能够核验当前版本的测试结果')).toBeVisible();
          await expect(
            panel.getByRole('button', {
              name: /记录关卡结论|退回|重新发起|更换确认人|调整执行预算|暂停自动化|安排跟进|请求 Agent 执行/,
            }),
          ).toHaveCount(0);
          const section = panel.locator('.task-review-summary');
          expect(
            await section.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
          ).toBe(true);
          await section.screenshot({ path: testInfo.outputPath('pj-auto-018-read-only.png') });
          const read = await summary(f, f.member);
          expect(read.review.permissions).toMatchObject({
            manage: false,
            configure_gates: false,
            set_follow_up: false,
          });
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-019 从工作台关联最新成功报告的 PR',
        'PJ-AUTO-019 link a PR from the latest successful report in the workbench',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          const token = await apiPost(
            baseURL!,
            '/api/token/create',
            {
              name: `pj-auto-019-${randomBytes(6).toString('hex')}`,
              project_ids: [f.projectId],
              scopes: ['agent_execution'],
            },
            f.owner.token,
          );
          expect(token.ret, token.msg).toBe(1);
          const agentTokenId = Number(token.data.id);
          try {
            const firstRun = await reportSuccessfulRun(
              f,
              token.data.access_key,
              token.data.secret_key,
              '首轮成功报告，等待负责人核对 PR',
            );
            await uiLogin(page, f.owner.email, f.owner.password);
            const workbench = page.locator('.agent-workbench');
            const row = workbench.locator('li').filter({ hasText: f.name });
            await expect(row).toBeVisible({ timeout: 15_000 });
            await expect(row.getByRole('button', { name: '查看摘要', exact: true })).toBeVisible();
            await page.setViewportSize({ width: 390, height: 844 });
            await row.getByRole('button', { name: '查看摘要', exact: true }).click();

            const summaryPanel = page.locator('.task-review-summary:visible');
            await expect(summaryPanel.locator('.run strong')).toContainText(`#${firstRun}`);
            await expect(summaryPanel.locator('.run strong')).toContainText('执行成功');
            await summaryPanel.getByRole('button', { name: '关联 PR', exact: true }).click();
            const form = summaryPanel.locator('.delivery-target form');
            const pull = form.getByLabel('PR 编号或当前仓库的 PR 链接');
            const sha = form.getByLabel('PR 最新提交的完整 SHA');
            const confirm = form.getByRole('button', { name: '确认关联', exact: true });
            await expect(form.locator('strong')).toContainText(`运行 #${firstRun}`);
            await expect(
              form.getByText('关联会生成新的任务修订，原关卡需重新确认。系统将核验 PR 和 CI。'),
            ).toBeVisible();

            await pull.fill('https://github.com/yeying-community/warehouse/pull/80');
            await expect(form.getByText('请核对 PR 编号和仓库地址')).toBeVisible();
            await expect(confirm).toBeDisabled();
            await pull.fill('https://github.com/yeying-community/project/pull/80');
            await sha.fill('a'.repeat(39));
            await expect(form.getByText('请填写 40 或 64 位十六进制提交编号')).toBeVisible();
            await expect(confirm).toBeDisabled();
            await sha.fill('a'.repeat(40));
            await expect(confirm).toBeEnabled();

            const latestRun = await reportSuccessfulRun(
              f,
              token.data.access_key,
              token.data.secret_key,
              '同一修订的新成功报告，旧表单需要刷新',
            );
            expect(latestRun).not.toBe(firstRun);
            await confirm.click();
            await expect(form.getByText('交付信息已变化，请刷新后重新核对执行报告')).toBeVisible();
            expect((await summary(f)).review).toMatchObject({
              revision: 1,
              head_sha: null,
              report: { run_id: latestRun, status: 'succeeded' },
            });
            await form.getByRole('button', { name: '重新读取', exact: true }).click();
            await expect(summaryPanel.locator('.run strong')).toContainText(`#${latestRun}`);
            await expect(
              summaryPanel.getByRole('button', { name: '关联 PR', exact: true }),
            ).toBeVisible();

            await summaryPanel.getByRole('button', { name: '关联 PR', exact: true }).click();
            const currentForm = summaryPanel.locator('.delivery-target form');
            await expect(currentForm.locator('strong')).toContainText(`运行 #${latestRun}`);
            await currentForm.getByLabel('PR 编号或当前仓库的 PR 链接').fill('80');
            await currentForm.getByLabel('PR 最新提交的完整 SHA').fill('b'.repeat(40));
            await currentForm.getByRole('button', { name: '确认关联', exact: true }).click();

            await expect(summaryPanel.locator('.target a')).toHaveAttribute(
              'href',
              'https://github.com/yeying-community/project/pull/80',
            );
            await expect(summaryPanel.locator('.target code')).toHaveText('b'.repeat(40));
            await expect(
              summaryPanel.getByRole('button', { name: '关联 PR', exact: true }),
            ).toHaveCount(0);
            await expect(summaryPanel.locator('.run')).toHaveCount(0);
            const linked = (await summary(f)).review;
            expect(linked).toMatchObject({
              revision: 2,
              head_sha: 'b'.repeat(40),
              pull_number: 80,
              report: null,
              gates: { acceptance: { status: 'pending', can_approve: false } },
            });
            expect(linked.next_step?.action).not.toBe('link_target');
            expect(
              await summaryPanel.evaluate(
                (element) => element.scrollWidth <= element.clientWidth + 1,
              ),
            ).toBe(true);
            await summaryPanel.screenshot({
              path: testInfo.outputPath('pj-auto-019-linked-pr-mobile.png'),
            });
          } finally {
            const removed = await apiPost(
              baseURL!,
              '/api/token/delete',
              { id: agentTokenId },
              f.owner.token,
            );
            expect(removed.ret, removed.msg).toBe(1);
          }
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-021 结构化方案退回、修订并按原文确认',
        'PJ-AUTO-021 review immutable structured proposals and reject stale decisions',
      ),
      async ({ page, browser }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          const initial = await summary(f);
          const revision = initial.review.gates.solution.revision;
          const first = await structuredSolution(f);
          const credential = await apiPost(
            baseURL!,
            '/api/token/create',
            {
              name: `pj-auto-021-${randomBytes(6).toString('hex')}`,
              project_ids: [f.projectId],
            },
            f.member.token,
          );
          expect(credential.ret, credential.msg).toBe(1);
          const { access_key: ak, secret_key: sk, id } = credential.data;
          try {
            const submit = signedProposalSubmitter(f, ak, sk);
            const result = await submit(first, revision);
            expect(result.ret, result.msg).toBe(1);
            expect(result.data.created).toBe(true);
            const one = result.data.gate;
            expect(one).toMatchObject({
              status: 'pending',
              reviewer_id: f.owner.userid,
              revision: revision + 1,
            });
            const replay = await submit(first, revision);
            expect(replay.ret, replay.msg).toBe(1);
            expect(replay.data).toMatchObject({ created: false, gate: one });
            const decision = {
              task_id: f.taskId,
              kind: 'solution',
              revision: one.revision,
              proposal_id: one.proposal_id,
              proposal_sha256: one.proposal_sha256,
              status: 'approved',
              evidence: '已核对',
            };
            const denied = await signedAgentPost('/api/project/gates/decide', decision, ak, sk);
            expect(denied.ret).toBe(0);
            expect(denied.msg).toContain('实际审核人');
            const pending = (await inbox(f, f.owner, 'review')).items[0];
            expect(pending.solution_review).toMatchObject({
              action: 'review',
              owner_ids: [f.owner.userid],
              proposal_id: one.proposal_id,
              summary: first.recommendation,
              decision_point: first.decision_points[0],
              waiting_since: pending.waiting_since,
            });
            expect(pending.task).not.toHaveProperty('delivery_gates');
            expect(pending.solution_review).not.toHaveProperty('document');
            await uiLogin(page, f.owner.email, f.owner.password);
            const row = page.locator('.agent-workbench li').filter({ hasText: f.name });
            const card = row.locator('.solution-inbox');
            await expect(card).toContainText('等你审核方案');
            await expect(card).toContainText(first.decision_points[0]);
            await expect(card.locator('time')).toHaveAttribute('datetime', pending.waiting_since);
            await row.screenshot({ path: testInfo.outputPath('pj-auto-021-inbox.png') });
            const open = row.getByRole('button', { name: '查看摘要', exact: true });
            const panel = page.locator('.task-review-summary:visible');
            const overview = panel.locator('.proposal-overview');
            const form = page
              .locator('.ivu-modal-content:visible')
              .filter({ has: page.locator('.decision-target') });
            const entries = panel.locator(
              '.gate-row:has(.proposal-overview) .gate-timeline .timeline-item',
            );
            await open.click();
            await expect(overview.locator('.solution-flow li span:last-child')).toHaveText(
              first.flow,
            );
            await expect(overview.locator('.estimate')).toContainText(first.estimated_cost);
            await expect(overview.locator('.impact')).toContainText('AC-1 · 旧客户端可以登录');
            await panel.getByRole('button', { name: '记录关卡结论' }).click();
            await form.getByText('退回', { exact: true }).click();
            const reason = '请明确停止条件';
            await form.getByLabel('结论与证据').fill(reason);
            await form.getByRole('button', { name: '确认退回' }).click();
            await expect(entries.first().locator('.timeline-evidence')).toHaveText(reason);
            const rejected = (await summary(f, f.member)).review.gates.solution;
            expect((await inbox(f, f.member, 'waiting')).items[0].solution_review).toMatchObject({
              action: 'revise',
              owner_ids: [f.member.userid],
              return_reason: reason,
              proposal_id: one.proposal_id,
            });
            expect(rejected).toMatchObject({
              status: 'rejected',
              evidence: reason,
              proposal_id: one.proposal_id,
            });
            const author = await browser.newPage({ baseURL });
            try {
              await uiLogin(author, f.member.email, f.member.password);
              const returned = author.locator('.agent-workbench li').filter({ hasText: f.name });
              await expect(returned.locator('.solution-inbox')).toContainText('请按意见修订方案');
              await expect(returned.locator('.solution-inbox')).toContainText(reason);
              await returned.screenshot({ path: testInfo.outputPath('pj-auto-021-returned.png') });
            } finally {
              await author.close();
            }
            const second = {
              ...first,
              rollback: '错误率超过 1% 立即回滚',
              revision_note: '补充了回滚阈值',
            };
            expect((await submit(second, one.revision)).ret).toBe(0);
            const revised = await submit(second, rejected.revision);
            expect(revised.ret, revised.msg).toBe(1);
            const two = revised.data.gate;
            expect(two.proposal_id).not.toBe(one.proposal_id);
            expect(two.proposal_sha256).toBe(
              createHash('sha256').update(canonical(second)).digest('hex'),
            );
            const stale = await apiPost(
              baseURL!,
              '/api/project/gates/decide',
              { ...decision, revision: two.revision },
              f.owner.token,
            );
            expect(stale.ret).toBe(0);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(card).toContainText(second.revision_note);
            await expect(card).not.toContainText(reason);
            await row.screenshot({ path: testInfo.outputPath('pj-auto-021-revised.png') });
            await open.click();
            await expect(overview.locator('.feedback.response')).toContainText(
              second.revision_note,
            );
            await expect(overview.locator('.feedback').first()).toContainText(reason);
            await overview.locator('.changes summary').focus();
            await page.keyboard.press('Enter');
            await expect(overview.locator('.change .field')).toHaveText('回滚方案');
            await expect(overview.locator('.added')).toContainText(second.rollback);
            await page.setViewportSize({ width: 390, height: 844 });
            await expect(overview.locator('.solution-flow')).toHaveCSS('flex-direction', 'column');
            expect(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
              true,
            );
            // Keep the narrow layout and fit the entire scrollable card in the evidence image.
            const height = await overview.evaluate((el) => el.scrollHeight + 380);
            await page.setViewportSize({ width: 390, height });
            await overview.screenshot({ path: testInfo.outputPath('pj-auto-021-structured.png') });
            await page.setViewportSize({ width: 390, height: 844 });
            await entries.nth(1).getByRole('button', { name: '查看该版本方案' }).click();
            const detail = page
              .locator('.ivu-modal-content:visible')
              .filter({ has: page.locator('.snapshot-detail') });
            await expect(detail.locator('.impact')).toContainText(first.rollback);
            await detail.locator('.snapshot-source summary').click();
            expect(JSON.parse(await detail.locator('pre').innerText())).toEqual(first);
            await detail.locator('.ivu-modal-close').click();
            await expect(detail).toHaveCount(0);
            await panel.getByRole('button', { name: '记录关卡结论' }).click();
            await form.getByText('通过', { exact: true }).click();
            await form.getByLabel('结论与证据').fill(decision.evidence);
            await form.getByRole('button', { name: '确认通过' }).click();
            await expect(entries.locator('.timeline-heading strong')).toHaveText([
              '评审通过',
              '已提交评审',
              '评审退回',
              '已提交评审',
            ]);
            const read = async (proposalId: number) => {
              const response = await apiGet(
                baseURL!,
                `/api/project/gates/proposal?task_id=${f.taskId}&proposal_id=${proposalId}`,
                f.member.token,
              );
              expect(response.ret, response.msg).toBe(1);
              return response.data;
            };
            expect(await read(one.proposal_id)).toMatchObject({
              document: first,
              current_gate: null,
            });
            expect(await read(two.proposal_id)).toMatchObject({
              document: second,
              current_gate: {
                status: 'approved',
                decided_by: f.owner.userid,
                evidence: decision.evidence,
                proposal_id: two.proposal_id,
                proposal_sha256: two.proposal_sha256,
              },
            });
            expect((await submit(first, two.revision + 1)).ret).toBe(0);
            expect((await inbox(f, f.member, 'all')).items[0].solution_review).toBeNull();
          } finally {
            const removed = await apiPost(baseURL!, '/api/token/delete', { id }, f.member.token);
            expect(removed.ret, removed.msg).toBe(1);
          }
        }, '<p>需要控制上线风险</p>');
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-022 站内方案提醒按版本流转并在撤权后隐藏',
        'PJ-AUTO-022 open the correct proposal from chat, revise, approve and revoke access',
      ),
      async ({ page, browser }, testInfo) => {
        testInfo.setTimeout(60_000);
        await withTask(async (f) => {
          await setHighRisk(f);
          const first = await structuredSolution(f);
          const submit = async (doc: typeof first, revision: number) => {
            const document = canonical(doc);
            const result = await apiPost(
              baseURL!,
              '/api/project/gates/submit',
              {
                task_id: f.taskId,
                revision,
                document,
                sha256: createHash('sha256').update(document).digest('hex'),
              },
              f.member.token,
            );
            expect(result.ret, result.msg).toBe(1);
            return result.data;
          };
          const revision = (await summary(f)).review.gates.solution.revision;
          const one = (await submit(first, revision)).gate;
          expect((await submit(first, revision)).created).toBe(false);
          const message = await openProposalChat(page, f.owner);
          const other = await apiGet(
            baseURL!,
            `/api/project/gates/alerts?message_ids=${message}&open=1`,
            f.member.token,
          );
          expect(other.ret, other.msg).toBe(1);
          expect(other.data).toEqual([]);
          const cards = page.locator('.proposal-alert:visible');
          const prompt = page.locator('.proposal-alert[data-state="review"]:visible');
          const form = page.locator('.ivu-modal-content:visible:has(.decision-target)');
          await expect(cards).toHaveCount(1);
          await expect(prompt).toContainText(first.decision_points[0]);
          await prompt.screenshot({ path: testInfo.outputPath('pj-auto-022-review.png') });
          await prompt.getByRole('button', { name: '查看并评审' }).click();
          await expect(form.locator('.solution-flow li span:last-child')).toHaveText(first.flow);
          const reason = '请说明灰度失败时的回滚阈值';
          await form.getByText('退回', { exact: true }).click();
          await form.getByLabel('结论与证据').fill(reason);
          await form.getByRole('button', { name: '确认退回' }).click();
          await expect(cards).toHaveAttribute('data-state', 'rejected');
          const author = await browser.newPage({ baseURL });
          try {
            const returned = await openProposalChat(author, f.member);
            const feedback = author.locator('.proposal-alert:visible');
            await expect(feedback).toContainText(reason);
            await feedback.screenshot({ path: testInfo.outputPath('pj-auto-022-return.png') });
            await feedback.getByRole('button', { name: '查看退回详情' }).click();
            const original = author.locator('.ivu-modal-content:visible:has(.snapshot-detail)');
            await expect(original).toContainText(first.rollback);
            await expect(original).toContainText(reason);
            await original.locator('.ivu-modal-close').click();
            const rejected = (await summary(f, f.member)).review.gates.solution;
            const second = {
              ...first,
              revision_note: '补充了停止灰度的错误率阈值',
              rollback: '错误率超过 1% 立即回滚',
            };
            const two = (await submit(second, rejected.revision)).gate;
            await expect.poll(async () => (await proposalMessages(f.owner)).length).toBe(2);
            await page.goto('/manage/messenger', { waitUntil: 'domcontentloaded' });
            await page.locator('.messenger-list li').filter({ hasText: '任务提醒' }).click();
            await expect(cards).toHaveCount(2);
            await expect(prompt).toContainText(second.revision_note);
            await prompt.screenshot({ path: testInfo.outputPath('pj-auto-022-revision.png') });
            const past = page.locator('.proposal-alert[data-state="superseded"]:visible');
            await past.getByRole('button', { name: '查看该版本方案' }).click();
            const detail = page.locator('.ivu-modal-content:visible:has(.snapshot-detail)');
            await expect(detail).toContainText(first.rollback);
            await expect(detail).not.toContainText(second.rollback);
            await expect(form).toHaveCount(0);
            await detail.locator('.ivu-modal-close').click();
            await prompt.getByRole('button', { name: '查看并评审' }).click();
            await expect(form.locator('.feedback').first()).toContainText(reason);
            await expect(form.locator('.feedback.response')).toContainText(second.revision_note);
            await expect(form.locator('.impact')).toContainText(second.rollback);
            await form.getByText('通过', { exact: true }).click();
            await form.getByLabel('结论与证据').fill('已核验回滚阈值');
            await form.getByRole('button', { name: '确认通过' }).click();
            await expect(
              page.locator('.proposal-alert[data-state="approved"]:visible'),
            ).toHaveCount(1);
            expect((await summary(f)).review.gates.solution).toMatchObject({
              status: 'approved',
              proposal_id: two.proposal_id,
              proposal_sha256: two.proposal_sha256,
              decided_by: f.owner.userid,
            });
            expect(two.proposal_id).not.toBe(one.proposal_id);
            const removed = await apiPost(
              baseURL!,
              '/api/project/user',
              { project_id: f.projectId, userid: [f.owner.userid] },
              f.owner.token,
            );
            expect(removed.ret, removed.msg).toBe(1);
            await feedback.getByRole('button').first().click();
            await expect(feedback).toContainText('方案已不可用或你已无权查看');
            await expect(feedback).not.toContainText(reason);
            const hidden = await apiGet(
              baseURL!,
              `/api/project/gates/alerts?message_ids=${returned}&open=1`,
              f.member.token,
            );
            expect(hidden.ret, hidden.msg).toBe(1);
            expect(hidden.data).toEqual([]);
          } finally {
            await author.close();
          }
        }, '<p>需要控制上线风险</p>');
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-023 已打开的方案在改派后禁止原确认人提交',
        'PJ-AUTO-023 reassignment prevents a stale review from chat even for the same version',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          const published = await publishSolution(f, '先向内部用户开放');
          const saved = await submitSolution(f, await previewSolution(f));
          expect(saved.ret, saved.msg).toBe(1);
          const repeated = await submitSolution(f, await previewSolution(f));
          expect(repeated.ret, repeated.msg).toBe(1);
          expect(repeated.data.solution).toEqual(saved.data.solution);
          await page.setViewportSize({ width: 390, height: 844 });
          await openProposalChat(page, f.member);
          const card = page.locator('.proposal-alert:visible');
          await expect(card).toContainText('先向内部用户开放');
          await expect(card).not.toContainText('[lifecycle:');
          // Wait for the messenger's slide-in transition before measuring the visible card.
          await expect
            .poll(() =>
              card.evaluate((el) => {
                const bounds = el.getBoundingClientRect();
                return {
                  overflow: Math.max(0, el.scrollWidth - el.clientWidth - 1),
                  clipped: Math.max(0, bounds.right - window.innerWidth - 1, -bounds.left - 1),
                };
              }),
            )
            .toEqual({ overflow: 0, clipped: 0 });
          await card.screenshot({ path: testInfo.outputPath('pj-auto-023-mobile.png') });
          await card.getByRole('button', { name: '查看并评审' }).click();
          const form = page.locator('.ivu-modal-content:visible:has(.decision-target)');
          await form.getByText('通过', { exact: true }).click();
          await form.getByLabel('结论与证据').fill('已核验');
          const preview = await previewSolution(f);
          const moved = await apiPost(
            baseURL!,
            '/api/project/gates/save',
            {
              task_id: f.taskId,
              kind: 'solution',
              reviewer_id: f.owner.userid,
              revision: preview.revision,
              preview_id: preview.preview_id,
            },
            f.owner.token,
          );
          expect(moved.ret, moved.msg).toBe(1);
          await form.getByRole('button', { name: '确认通过' }).click();
          await expect(form).toContainText('关卡已更新');
          await form.getByRole('button', { name: '重新读取' }).click();
          await expect(card).toHaveAttribute('data-state', 'reassigned');
          await expect(card.getByRole('button', { name: '查看并评审' })).toHaveCount(0);
          await expect.poll(async () => (await proposalMessages(f.owner)).length).toBe(1);
          const [message] = await proposalMessages(f.owner);
          const current = await apiGet(
            baseURL!,
            `/api/project/gates/alerts?message_ids=${message.id}&open=1`,
            f.owner.token,
          );
          expect(current.ret, current.msg).toBe(1);
          expect(current.data).toMatchObject([
            { state: 'review', event: 'reassigned', snapshot: { sha256: published.sha256 } },
          ]);
          expect((await summary(f)).review.gates.solution).toMatchObject({
            status: 'pending',
            reviewer_id: f.owner.userid,
            proposal_sha256: published.sha256,
            decided_by: null,
          });
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-024 方案待办按当前处理人分流并在通过后清空',
        'PJ-AUTO-024 route proposal queues by current handler and clear them after approval',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          await nameReviewers(f);
          const bench = page.locator('.agent-workbench');
          const queues = bench.getByRole('group', { name: '方案待办' });
          const mine = queues.getByRole('button', { name: /等我处理/ });
          const others = queues.getByRole('button', { name: /等他人处理/ });
          const row = bench.locator('li').filter({ hasText: f.name });
          const refresh = () => bench.getByRole('button', { name: '刷新', exact: true }).click();
          const checkQueue = async (
            who: RegisteredUser,
            queue: 'mine' | 'others',
            actor: number,
          ) => {
            const result = await inbox(f, who, 'solution_' + queue);
            expect(result).toMatchObject({
              solution_counts: {
                mine: Number(queue === 'mine'),
                others: Number(queue === 'others'),
              },
              total: 1,
              last_page: 1,
              page: 1,
            });
            const card = result.items[0].solution_review;
            expect(card).toMatchObject({ queue, owner_ids: [actor] });
            expect(card.waiting_seconds).toBe(
              Math.floor((Date.parse(result.server_time) - Date.parse(card.waiting_since)) / 1000),
            );
            expect(card).not.toHaveProperty('document');
            return card;
          };
          const decide = async (
            who: RegisteredUser,
            revision: number,
            status: 'approved' | 'rejected',
          ) => {
            const result = await apiPost(
              baseURL!,
              '/api/project/gates/decide',
              {
                task_id: f.taskId,
                kind: 'solution',
                revision,
                status,
                evidence: status === 'approved' ? '已核对回退条件' : '请补充回退条件',
              },
              who.token,
            );
            expect(result.ret, result.msg).toBe(1);
          };
          expect((await checkQueue(f.owner, 'mine', f.owner.userid)).action).toBe(
            'submit_solution',
          );
          await uiLogin(page, f.owner.email, f.owner.password);
          await expect(mine).toContainText('1');
          await mine.click();
          await expect(mine).toHaveAttribute('aria-pressed', 'true');
          await expect(row).toContainText('请提交评审方案');
          await publishSolution(f, '先向内部成员开放');
          const first = await submitSolution(f, await previewSolution(f));
          expect(first.ret, first.msg).toBe(1);
          const assigned = await checkQueue(f.owner, 'others', f.member.userid);
          expect(assigned.action).toBe('review');
          expect(await checkQueue(f.member, 'mine', f.member.userid)).toMatchObject({
            revision: assigned.revision,
            waiting_since: assigned.waiting_since,
          });
          await refresh();
          await expect(mine).toContainText('0');
          await expect(bench).toContainText('当前分类暂无事项');
          await expect(row).toHaveCount(0);
          await others.click();
          await expect(others).toHaveAttribute('aria-pressed', 'true');
          await expect(row).toContainText('等待审核方案');
          await expect(row.locator('.solution-step time')).toHaveAttribute(
            'datetime',
            assigned.waiting_since,
          );
          await expect(row).toContainText('先向内部成员开放');
          await bench.screenshot({ path: testInfo.outputPath('pj-auto-024-others.png') });

          await decide(f.member, assigned.revision, 'rejected');
          const returned = await checkQueue(f.owner, 'mine', f.owner.userid);
          expect(returned).toMatchObject({ action: 'revise', return_reason: '请补充回退条件' });
          expect((await inbox(f, f.member, 'solution_mine')).total).toBe(0);
          await refresh();
          await expect(others).toContainText('0');
          await expect(bench).toContainText('当前分类暂无事项');
          await page.setViewportSize({ width: 390, height: 844 });
          await mine.click();
          await expect(row).toContainText('请按意见修订方案');
          await expect(row).toContainText('请补充回退条件');
          await expect(row.locator('.solution-step time')).toHaveAttribute(
            'datetime',
            returned.waiting_since,
          );
          expect(
            await queues.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
          await bench.screenshot({ path: testInfo.outputPath('pj-auto-024-mine-mobile.png') });

          await publishSolution(f, '错误率超过 1% 时回退');
          const revised = await submitSolution(f, await previewSolution(f));
          expect(revised.ret, revised.msg).toBe(1);
          const review = await checkQueue(f.member, 'mine', f.member.userid);
          expect(review.revision).toBeGreaterThan(returned.revision);
          await decide(f.owner, review.revision, 'approved');
          const done = await inbox(f, f.owner, 'solution_mine');
          expect(done).toMatchObject({
            solution_counts: { mine: 0, others: 0 },
            total: 0,
            items: [],
          });
          await refresh();
          await expect(mine).toContainText('0');
          await expect(bench).toContainText('当前分类暂无事项');
          await bench.getByRole('button', { name: '查看全部' }).click();
          await expect(row).toBeVisible();
          await expect(queues).toHaveCount(0);
          await expect(row.locator('.solution-inbox')).toHaveCount(0);
          await row.getByRole('button', { name: '查看摘要', exact: true }).click();
          const timeline = page.locator(
            '.task-review-summary:visible .gate-row:has(.proposal-overview) .gate-timeline',
          );
          const approval = timeline.locator('.timeline-item').first();
          await expect(approval.locator('.timeline-heading strong')).toHaveText('评审通过');
          await expect(approval.locator('.timeline-people > span')).toContainText([
            /确认人\s*陈悦/,
            /决定人\s*林舟/,
          ]);
          await expect(approval.locator('.timeline-evidence')).toHaveText('已核对回退条件');
          expect((await summary(f)).review.gates.solution).toMatchObject({
            reviewer_id: f.member.userid,
            decided_by: f.owner.userid,
          });
          expect(
            await timeline.evaluate((el) => el.scrollWidth - el.clientWidth),
          ).toBeLessThanOrEqual(1);
          await timeline.screenshot({
            path: testInfo.outputPath('pj-auto-024-delegated-mobile.png'),
            animations: 'disabled',
          });
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-025 按需查看最长等待并核对审核和修订用时',
        'PJ-AUTO-025 load proposal waits on demand and verify review and revision intervals',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          await nameReviewers(f);
          const path = '/api/project/execution/workbench?view=solution_waits';
          const scoped = `${path}&project_id=${f.projectId}`;
          const waits = async (user: RegisteredUser) => {
            const response = await apiGet(baseURL!, scoped, user.token);
            expect(response.ret, response.msg).toBe(1);
            expect(response.data).toMatchObject({
              view: 'solution_waits',
              project_id: f.projectId,
            });
            expect(JSON.stringify(response.data)).not.toMatch(
              /proposal_snapshot|evidence|return_reason|审批依据|回退条件|lifecycle:|session_id/,
            );
            return response.data;
          };
          let requests = 0;
          page.on('request', (request) => {
            const url = new URL(request.url());
            if (
              url.pathname.endsWith('/execution/workbench') &&
              url.searchParams.get('view') === 'solution_waits'
            )
              requests++;
          });
          await publishSolution(f, '先向内部成员开放');
          const first = await submitSolution(f, await previewSolution(f));
          expect(first.ret, first.msg).toBe(1);
          const assigned = (await waits(f.owner)).queues.others.oldest;
          expect(assigned).toMatchObject({
            task_id: f.taskId,
            action: 'review',
            owner_ids: [f.member.userid],
          });
          expect((await waits(f.member)).queues.mine.oldest).toMatchObject({
            task_id: f.taskId,
            action: 'review',
            owner_ids: [f.member.userid],
            waiting_since: assigned.waiting_since,
          });
          await uiLogin(page, f.owner.email, f.owner.password);
          const bench = page.locator('.agent-workbench');
          const toggle = bench.getByRole('button', { name: '评审用时' });
          const panel = bench.getByRole('region', { name: '评审用时' });
          const mine = panel.locator('[data-queue="mine"]');
          const others = panel.locator('[data-queue="others"]');
          const review = panel.locator('[data-phase="review"] td');
          const revision = panel.locator('[data-phase="revision"] td');
          await expect(toggle).toHaveAttribute('aria-expanded', 'false');
          await expect(panel).toHaveCount(0);
          expect(requests).toBe(0);
          await toggle.focus();
          await page.keyboard.press('Enter');
          await expect(others.locator('time')).toHaveAttribute('datetime', assigned.waiting_since);
          await expect(others).toContainText('陈悦');
          await expect(panel).toContainText('暂无完整的审核或修订记录');
          expect(requests).toBe(1);
          await others.getByRole('button', { name: new RegExp(f.name) }).click();
          const detail = page.locator('.task-review-summary:visible');
          const next = detail.locator('.suggestion');
          await expect(next).toContainText('陈悦');
          await expect(next).toContainText('核对本轮方案和待确认事项');
          expect(await next.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(
            await detail
              .locator('.proposal-overview')
              .first()
              .evaluate((el) => el.getBoundingClientRect().top),
          );
          await detail.screenshot({
            path: testInfo.outputPath('pj-auto-025-next.png'),
            animations: 'disabled',
          });
          await detail.getByRole('button', { name: '记录关卡结论' }).click();
          const decision = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('.decision-target') });
          await decision.getByText('退回', { exact: true }).click();
          await decision.getByLabel('结论与证据').fill('请补充回退条件');
          await decision.getByRole('button', { name: '确认退回' }).click();
          await expect(next).toContainText('林舟');
          await expect(next).toContainText('按退回意见修订方案');
          await expect(mine).toContainText('请按意见修订方案');
          await expect(revision).toHaveText(['0', '—', '—']);
          await page
            .locator('.ivu-modal-content:visible')
            .filter({ has: detail })
            .locator('.ivu-modal-close')
            .first()
            .click();
          await expect(detail).toHaveCount(0);
          await publishSolution(f, '异常时切回旧版');
          const second = await submitSolution(f, await previewSolution(f));
          expect(second.ret, second.msg).toBe(1);
          const refresh = bench.getByRole('button', { name: '刷新', exact: true });
          await refresh.click();
          await expect(others).toContainText('等待审核方案');
          await expect(revision.first()).toHaveText('1');
          await expect(review.first()).toHaveText('1');
          await bench.screenshot({
            path: testInfo.outputPath('pj-auto-025-waits.png'),
            animations: 'disabled',
          });
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(others).toContainText('陈悦');
          expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
            1,
          );
          await panel.screenshot({
            path: testInfo.outputPath('pj-auto-025-waits-mobile.png'),
            animations: 'disabled',
          });
          const approved = await apiPost(
            baseURL!,
            '/api/project/gates/decide',
            {
              task_id: f.taskId,
              kind: 'solution',
              revision: second.data.solution.revision,
              status: 'approved',
              evidence: '审批依据已经核对',
            },
            f.member.token,
          );
          expect(approved.ret, approved.msg).toBe(1);
          await refresh.click();
          await expect(review.first()).toHaveText('2');
          await expect(panel.locator('.open-wait')).toHaveCount(0);
          const logs = await apiGet<{ kind: string; created_at: string }[]>(
            baseURL!,
            `/api/project/gates/history?task_id=${f.taskId}`,
            f.owner.token,
          );
          expect(logs.ret, logs.msg).toBe(1);
          const times = logs.data
            .filter((item) => item.kind === 'solution')
            .map((item) => Date.parse(item.created_at) / 1000);
          expect(times).toHaveLength(4);
          const a = times[2]! - times[3]!;
          const b = times[0]! - times[1]!;
          const gap = times[1]! - times[2]!;
          const result = await waits(f.owner);
          expect(result.history).toMatchObject({
            events: 4,
            tasks: 1,
            unpaired_decisions: 0,
            truncated: false,
            review: { count: 2, median_seconds: (a + b) / 2, max_seconds: Math.max(a, b) },
            revision: { count: 1, median_seconds: gap, max_seconds: gap },
          });
          await expect(review.nth(1)).toHaveAttribute('title', `${(a + b) / 2} 秒`);
          await expect(revision.nth(2)).toHaveAttribute('title', `${gap} 秒`);
          await toggle.click();
          await expect(panel).toHaveCount(0);
          const before = requests;
          await Promise.all([page.waitForResponse(/\/execution\/workbench/), refresh.click()]);
          expect(requests).toBe(before);
          // A rolling upgrade can route the next request to a server that ignores
          // the view. Exercise the actual ordinary endpoint, then retry the view.
          await page.route(
            (url) =>
              url.pathname.endsWith('/execution/workbench') &&
              url.searchParams.get('view') === 'solution_waits',
            async (route) => {
              const url = new URL(route.request().url());
              url.searchParams.delete('view');
              await route.continue({ url: url.toString() });
            },
            { times: 1 },
          );
          await toggle.click();
          await expect(panel.getByRole('alert')).toContainText('请核对服务版本');
          await expect(panel.getByRole('table')).toHaveCount(0);
          await panel.getByRole('button', { name: '重新读取' }).click();
          await expect(review.first()).toHaveText('2');
          await expect(panel.getByRole('alert')).toHaveCount(0);
          const removed = await apiPost(
            baseURL!,
            '/api/project/user',
            {
              project_id: f.projectId,
              userid: [f.owner.userid],
            },
            f.owner.token,
          );
          expect(removed.ret, removed.msg).toBe(1);
          expect((await apiGet(baseURL!, scoped, f.member.token)).ret).toBe(-4001);
          const personal = await apiGet(baseURL!, path, f.member.token);
          expect(personal.ret, personal.msg).toBe(1);
          expect(personal.data.history.events).toBe(0);
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-026 连续审核重新选取待审任务并隔离每次决定',
        'PJ-AUTO-026 reselect the next assigned review and keep decisions independent',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          const [first, moved, last] = await assignedReviews(f);
          const daily = async () => {
            const result = await apiGet(
              baseURL!,
              `/api/project/execution/workbench?view=daily&project_id=${f.projectId}`,
              f.member.token,
            );
            expect(result.ret, result.msg).toBe(1);
            expect(result.data).toMatchObject({
              project_id: f.projectId,
              view: 'daily',
              limit: 5,
              follow_ups: { total: 0, items: [] },
              blocked: { total: 0, items: [] },
            });
            expect(JSON.stringify(result.data)).not.toMatch(
              /proposal_snapshot|evidence|session_id|分批验证|lifecycle:/,
            );
            return result.data.reviews;
          };
          expect(await daily()).toMatchObject({
            total: 3,
            items: [first, moved, last].map(({ taskId }) => ({
              task_id: taskId,
              reviews: ['solution'],
            })),
          });
          const reads: string[] = [];
          let writes = 0;
          page.on('request', (request) => {
            const url = new URL(request.url());
            if (queueRequest(url)) reads.push(url.searchParams.get('open')!);
            if (url.pathname.endsWith('/gates/decide')) writes++;
          });
          await uiLogin(page, f.member.email, f.member.password);
          const bench = page.locator('.agent-workbench');
          await expect(bench.locator('.review-order')).toContainText('复查逾期');
          const row = bench.locator('li').filter({ hasText: first.name });
          await row.getByRole('button', { name: '查看摘要' }).click();
          const detail = page.locator('.task-review-summary:visible');
          const modal = page.locator('.ivu-modal-content:visible').filter({ has: detail });
          const receipt = modal.locator('.review-continuation');
          const next = receipt.getByRole('button', { name: '审核下一项' });
          const form = page.locator('.ivu-modal-content:visible:has(.decision-target)');
          const reason = '请补充本轮的回退指标';
          const approval = '已核对本次灰度和回退条件';
          await expect(detail).toContainText(proposalForReview(first));
          await expect(receipt).toHaveCount(0);
          await detail.getByRole('button', { name: '记录关卡结论' }).click();
          await form.getByText('退回', { exact: true }).click();
          await form.getByLabel('结论与证据').fill(reason);
          // Simulate an older backend ignoring the view once. Recovery must only reread.
          await page.route(
            queueRequest,
            async (route) => {
              const url = new URL(route.request().url());
              url.searchParams.delete('view');
              await route.continue({ url: url.toString() });
            },
            { times: 1 },
          );
          await form.getByRole('button', { name: '确认退回' }).click();
          await expect(receipt).toContainText('已退回 · 方案评审');
          await expect(receipt.getByRole('alert')).toContainText('无法核对待审队列');
          await expect(next).toHaveCount(0);
          await expect(form).toHaveCount(0);
          expect(await page.getByText('保存成功', { exact: true }).count()).toBe(0);
          await expect(receipt).toBeInViewport({ ratio: 1 });
          await receipt.getByRole('button', { name: '重新读取' }).click();
          await expect(receipt).toContainText('另有 2 个任务待你审核');
          await expect(detail).toContainText(reason);
          await expect(next).toBeEnabled();
          expect(reads).toEqual(['0', '0']);
          expect(writes).toBe(1);
          const captureResult = async (name: string) => {
            await expect(form).toHaveCount(0);
            expect(await page.getByText('保存成功', { exact: true }).count()).toBe(0);
            await expect(receipt).toBeInViewport({ ratio: 1 });
            await expect(detail.locator('h3').first()).toBeInViewport();
            // Capture the visible result and the start of the task without scrolling
            // the tall modal or including unrelated content from the dashboard.
            await expect(detail.locator('.proposal-overview').first()).toBeVisible();
            const clip = await receipt.evaluate((el) => {
              const { x, y, width } = el.getBoundingClientRect();
              const end = el.parentElement!.querySelector(
                innerWidth < 540 ? '.proposal-overview' : '.timeline-item',
              )!;
              return {
                x: x - 12,
                y: y - 10,
                width: width + 24,
                height: Math.min(end.getBoundingClientRect().bottom - y + 17, innerHeight - y - 8),
              };
            });
            await page.screenshot({
              path: testInfo.outputPath(name),
              clip,
              animations: 'disabled',
            });
          };
          await captureResult('pj-auto-026-return.png');

          const preview = await previewSolution(moved);
          const reassigned = await apiPost(
            baseURL!,
            '/api/project/gates/save',
            {
              task_id: moved.taskId,
              kind: 'solution',
              reviewer_id: f.owner.userid,
              revision: preview.revision,
              preview_id: preview.preview_id,
            },
            f.owner.token,
          );
          expect(reassigned.ret, reassigned.msg).toBe(1);
          expect(await daily()).toMatchObject({ total: 1, items: [{ task_id: last.taskId }] });
          await next.focus();
          await page.keyboard.press('Enter');
          const title = detail.locator('h3').first();
          await expect(title).toContainText(last.name);
          await expect(title).toBeFocused();
          await expect(detail).toContainText(proposalForReview(last));
          await expect(detail).not.toContainText(reason);
          await expect(receipt).toHaveCount(0);
          expect((await summary(last)).review.gates.solution.status).toBe('pending');
          expect(writes).toBe(1);
          await detail.getByRole('button', { name: '记录关卡结论' }).click();
          await expect(form.getByLabel('结论与证据')).toHaveValue('');
          await expect(form.getByRole('button', { name: '提交结论' })).toBeDisabled();
          await form.getByText('通过', { exact: true }).click();
          await form.getByLabel('结论与证据').fill(approval);
          await form.getByRole('button', { name: '确认通过' }).click();
          await expect(receipt).toContainText('已通过 · 方案评审');
          await expect(receipt).toContainText('当前没有其他待审任务');
          await expect(next).toHaveCount(0);
          await page.setViewportSize({ width: 390, height: 844 });
          await expect
            .poll(() =>
              receipt.evaluate((el) => {
                const bounds = el.getBoundingClientRect();
                return Math.max(
                  el.scrollWidth - el.clientWidth,
                  bounds.right - innerWidth,
                  -bounds.left,
                );
              }),
            )
            .toBeLessThanOrEqual(1);
          await captureResult('pj-auto-026-done-mobile.png');
          await receipt.getByRole('button', { name: '返回工作台' }).click();
          await expect(detail).toHaveCount(0);
          expect(reads).toEqual(['0', '0', '1', '0']);
          expect(writes).toBe(2);
          expect(await daily()).toEqual({ total: 0, items: [] });
          expect((await summary(first)).review.gates.solution).toMatchObject({
            status: 'rejected',
            evidence: reason,
          });
          expect((await summary(moved)).review.gates.solution).toMatchObject({
            status: 'pending',
            reviewer_id: f.owner.userid,
          });
          const approved = (await summary(last)).review.gates.solution;
          expect(approved.status).toBe('approved');
          expect(approved.evidence).toContain(approval);
          expect(approved.evidence).not.toContain(reason);
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-027 关闭后忽略迟到的审核摘要并识别队列清空',
        'PJ-AUTO-027 ignore a late review after closing and handle an emptied queue',
      ),
      async ({ page }) => {
        await withTask(async (f) => {
          const [first, second, third] = await assignedReviews(f);
          await uiLogin(page, f.member.email, f.member.password);
          const bench = page.locator('.agent-workbench');
          const detail = page.locator('.task-review-summary:visible');
          const modal = page.locator('.ivu-modal-content:visible').filter({ has: detail });
          const receipt = modal.locator('.review-continuation');
          const next = receipt.getByRole('button', { name: '审核下一项' });
          const form = page.locator('.ivu-modal-content:visible:has(.decision-target)');
          const open = async (task: Fixture) => {
            await bench
              .locator('li')
              .filter({ hasText: task.name })
              .getByRole('button', { name: '查看摘要' })
              .click();
            await expect(detail.locator('h3').first()).toContainText(task.name);
            await expect(receipt).toHaveCount(0);
          };
          const reject = async (task: Fixture, remaining: number) => {
            await detail.getByRole('button', { name: '记录关卡结论' }).click();
            await form.getByText('退回', { exact: true }).click();
            await form.getByLabel('结论与证据').fill(`请复核「${task.name}」的验收条件`);
            await form.getByRole('button', { name: '确认退回' }).click();
            await expect(form).toHaveCount(0);
            await expect(receipt).toContainText(`另有 ${remaining} 个任务待你审核`);
          };
          await open(first);
          await reject(first, 2);
          // Delay the actual server response until the user has opened a different task.
          let release!: () => void;
          const resume = new Promise<void>((resolve) => {
            release = resolve;
          });
          let selected = 0;
          const picking = (url: URL) => queueRequest(url) && url.searchParams.get('open') === '1';
          await page.route(
            picking,
            async (route) => {
              const response = await route.fetch();
              selected = (await response.json()).data.next.review.task_id;
              await resume;
              await route.fulfill({ response });
            },
            { times: 1 },
          );
          let lateResponse;
          try {
            await next.click();
            await expect.poll(() => selected).toBe(second.taskId);
            await expect(next).toBeDisabled();
            await modal.locator('.ivu-modal-close').first().click();
            await expect(detail).toHaveCount(0);
            await open(third);
            lateResponse = page.waitForResponse((response) => picking(new URL(response.url())));
          } finally {
            release();
          }
          const late = await lateResponse;
          expect((await late.json()).data.next.review.task_id).toBe(second.taskId);
          await expect(detail).toContainText(proposalForReview(third));
          await reject(third, 1);
          const gate = (await summary(second)).review.gates.solution;
          expect(gate.status).toBe('pending');
          const handled = await apiPost(
            baseURL!,
            '/api/project/gates/decide',
            {
              task_id: second.taskId,
              kind: 'solution',
              revision: gate.revision,
              status: 'approved',
              evidence: '项目负责人已核对发布安排',
            },
            f.owner.token,
          );
          expect(handled.ret, handled.msg).toBe(1);
          await next.click();
          await expect(receipt).toContainText('当前没有其他待审任务');
          await expect(receipt).toContainText('已退回 · 方案评审');
          await expect(next).toHaveCount(0);
          await expect(detail.locator('h3').first()).toContainText(third.name);
          expect((await summary(second)).review.gates.solution).toMatchObject({
            status: 'approved',
            decided_by: f.owner.userid,
          });
          expect((await inbox(f, f.member, 'review')).total).toBe(0);
        });
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-028 退回意见逐项回应与人工对照复审',
        'PJ-AUTO-028 require exact responses to human feedback and review each immutable version',
      ),
      async ({ page }, testInfo) => {
        testInfo.setTimeout(60_000);
        await withTask(async (f) => {
          await setHighRisk(f);
          await nameReviewers(f);
          const first = await structuredSolution(f, 'PJ-AUTO-028');
          const credential = await apiPost(
            baseURL!,
            '/api/token/create',
            { name: `pj-auto-028-${randomBytes(6).toString('hex')}`, project_ids: [f.projectId] },
            f.member.token,
          );
          expect(credential.ret, credential.msg).toBe(1);
          const { access_key: ak, secret_key: sk, id } = credential.data;
          try {
            const submit = signedProposalSubmitter(f, ak, sk);
            const gate = async () => (await summary(f, f.member)).review.gates.solution;
            const initial = await submit(first, (await gate()).revision);
            expect(initial.ret, initial.msg).toBe(1);
            const one = initial.data.gate;
            await uiLogin(page, f.owner.email, f.owner.password);
            const row = page.locator('.agent-workbench li').filter({ hasText: f.name });
            const open = row.getByRole('button', { name: '查看摘要', exact: true });
            const panel = page.locator('.task-review-summary:visible');
            const overview = panel.locator('.proposal-overview');
            const entries = panel.locator(
              '.gate-row:has(.proposal-overview) .gate-timeline .timeline-item',
            );
            const decide = panel.getByRole('button', { name: '记录关卡结论' });
            const form = page
              .locator('.ivu-modal-content:visible')
              .filter({ has: page.locator('.decision-target') });
            const reason = form.getByLabel('结论与证据');
            const check = form.locator('.itemized-feedback input[type=checkbox]');
            const toggle = form.getByText('要求逐项回应', { exact: true });
            const reject = form.getByRole('button', { name: '确认退回' });
            const requests = ['请补充停止放量的条件', '是否需要扩大验收范围？'] as const;
            await open.click();
            await expect(overview.locator('.impact')).toContainText(first.rollback);
            await decide.click();
            await expect(check).toHaveCount(0);
            await form.getByText('退回', { exact: true }).click();
            await toggle.click();
            await expect(check).toBeChecked();
            await expect(reject).toBeDisabled();
            await reason.fill(requests[0] + '\n　\n  ' + requests[0]);
            await expect(form.locator('.feedback-error')).toContainText('第 2 条意见重复');
            await expect(reject).toBeDisabled();
            await reason.fill('字'.repeat(501));
            await expect(form.locator('.feedback-error')).toContainText('第 1 条意见超过 500 字');
            await expect(reject).toBeDisabled();
            await form.getByText('通过', { exact: true }).click();
            await expect(check).toHaveCount(0);
            await form.getByText('退回', { exact: true }).click();
            await expect(check).not.toBeChecked();
            await toggle.click();
            await form.getByRole('button', { name: '取消' }).click();
            await expect(form).toHaveCount(0);
            await decide.click();
            await form.getByText('退回', { exact: true }).click();
            await expect(check).not.toBeChecked();
            await expect(reason).toHaveValue('');
            await toggle.click();
            await reason.fill(requests.join('\n'));
            await expect(check).toBeChecked();
            await expect(form.locator('.itemized-feedback')).toContainText('2 / 12');
            await expect(reject).toBeEnabled();
            await form
              .locator('form')
              .last()
              .screenshot({
                animations: 'disabled',
                path: testInfo.outputPath('pj-auto-028-return.png'),
              });
            await reject.click();
            await expect(entries.first().locator('.timeline-evidence')).toHaveText(
              requests.join('\n'),
            );
            const rejected = await gate();
            const reference = { proposal_id: one.proposal_id, decision_revision: one.revision + 1 };
            expect(rejected).toMatchObject({
              status: 'rejected',
              evidence: requests.join('\n'),
              revision_request: { ...reference, count: 2 },
            });
            const revised = {
              ...first,
              rollback: '错误率超过 1% 时停止放量并回滚',
              revision_note: '明确回滚阈值，保留旧客户端验收范围',
            };
            const items = [
              {
                request: requests[0],
                outcome: 'changed',
                response: '增加 1% 的错误率阈值。',
                evidence: '回滚方案第一段',
              },
              {
                request: requests[1],
                outcome: 'retained',
                response: '本轮只调整登录页灰度，仍按旧客户端登录结果验收。',
                evidence: '验收标准 AC-1 和测试计划 TEST-1',
              },
            ] as const;
            const second = { ...revised, revision_response: { ...reference, items } };
            const missing = await submit(revised, rejected.revision);
            expect(missing.ret).toBe(0);
            expect(missing.msg).toContain('逐项回应');
            const changed = {
              ...second,
              revision_response: {
                ...reference,
                items: [items[0], { ...items[1], request: '替换原意见' }],
              },
            };
            const mismatch = await submit(changed, rejected.revision);
            expect(mismatch.ret).toBe(0);
            expect(mismatch.msg).toContain('按原顺序');
            expect(await gate()).toMatchObject({
              status: 'rejected',
              revision: rejected.revision,
              proposal_id: one.proposal_id,
            });
            const result = await submit(second, rejected.revision);
            expect(result.ret, result.msg).toBe(1);
            const two = result.data.gate;
            expect(two.status).toBe('pending');
            expect(two.proposal_id).not.toBe(one.proposal_id);
            expect(JSON.stringify((await inbox(f, f.owner, 'review')).items)).not.toContain(
              items[1].response,
            );
            await page.reload({ waitUntil: 'domcontentloaded' });
            await expect(row.locator('.solution-inbox')).toContainText(revised.revision_note);
            await open.click();
            const responses = overview.locator('.proposal-responses');
            await expect(responses.locator('header')).toContainText('已修改 1 条');
            await expect(responses.locator('header')).toContainText('保留原方案 1 条');
            await expect(responses.locator('.request span')).toHaveText(['已修改', '保留原方案']);
            await expect(overview.locator('.feedback:not(.response)')).toHaveCount(0);
            for (const [index, item] of items.entries()) {
              const line = responses.locator('li').nth(index);
              await expect(line.locator('.request')).toContainText(item.request);
              await expect(line).toContainText(item.response);
              await expect(line.locator('.basis')).toContainText(item.evidence);
            }
            await expect(overview.locator('.changes summary')).toBeVisible();
            await responses.screenshot({ path: testInfo.outputPath('pj-auto-028-desktop.png') });
            await page.setViewportSize({ width: 390, height: 844 });
            await expect(overview.locator('.solution-flow')).toHaveCSS('flex-direction', 'column');
            for (const block of [responses, overview]) {
              expect(await block.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
            }
            await responses.screenshot({ path: testInfo.outputPath('pj-auto-028-mobile.png') });
            const detail = page.locator('.snapshot-detail:visible');
            await entries.nth(1).getByRole('button', { name: '查看该版本方案' }).click();
            await expect(detail.locator('.impact')).toContainText(first.rollback);
            await expect(detail.locator('.proposal-responses')).toHaveCount(0);
            await page
              .locator('.ivu-modal-content:visible')
              .filter({ has: detail })
              .locator('.ivu-modal-close')
              .click();
            await expect(detail).toHaveCount(0);
            await decide.click();
            await expect(form.locator('.proposal-responses .request span')).toHaveText([
              '已修改',
              '保留原方案',
            ]);
            await expect(reason).toHaveValue('');
            await form.getByText('通过', { exact: true }).click();
            await reason.fill('已核对回滚阈值，同意保留验收范围');
            await form.getByRole('button', { name: '确认通过' }).click();
            await expect(entries.first().locator('.timeline-heading strong')).toHaveText(
              '评审通过',
            );
            await expect(entries).toHaveCount(4);
            const approved = await gate();
            expect(approved).toMatchObject({
              status: 'approved',
              decided_by: f.owner.userid,
              proposal_id: two.proposal_id,
            });
            expect(approved).not.toHaveProperty('revision_request');
            await entries.nth(1).getByRole('button', { name: '查看该版本方案' }).click();
            await expect(detail.locator('.proposal-responses .retained').last()).toHaveText(
              '保留原方案',
            );
            await detail.locator('.snapshot-source summary').click();
            expect(JSON.parse(await detail.locator('pre').innerText())).toEqual(second);
          } finally {
            const removed = await apiPost(baseURL!, '/api/token/delete', { id }, f.member.token);
            expect(removed.ret, removed.msg).toBe(1);
          }
        }, '<p>需要控制上线风险</p>');
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-029 退回跟进拒绝旧表单并在重提后保留原始出处',
        'PJ-AUTO-029 reject stale follow-ups and recheck the original proposal after resubmission',
      ),
      async ({ page }, testInfo) => {
        testInfo.setTimeout(60_000);
        await withTask(async (f) => {
          await setHighRisk(f);
          await nameReviewers(f);
          const first = await structuredSolution(f, 'PJ-AUTO-029');
          const review = async () => (await summary(f)).review;
          const submit = async (doc: typeof first, revision: number) => {
            const document = canonical(doc);
            const res = await apiPost(
              baseURL!,
              '/api/project/gates/submit',
              {
                task_id: f.taskId,
                revision,
                document,
                sha256: createHash('sha256').update(document).digest('hex'),
              },
              f.member.token,
            );
            expect(res.ret, res.msg).toBe(1);
            return res.data.gate;
          };
          const reject = async (evidence: string, itemized = false) => {
            const current = (await review()).gates.solution;
            const res = await apiPost(
              baseURL!,
              '/api/project/gates/decide',
              {
                task_id: f.taskId,
                kind: 'solution',
                status: 'rejected',
                revision: current.revision,
                proposal_id: current.proposal_id,
                proposal_sha256: current.proposal_sha256,
                evidence,
                ...(itemized ? { feedback_mode: 'lines' } : {}),
              },
              f.owner.token,
            );
            expect(res.ret, res.msg).toBe(1);
            return res.data.solution;
          };
          await submit(first, (await review()).gates.solution.revision);
          const longReason =
            '先核对以下发布条件。' + '分批核对。'.repeat(102) + '仍需补充回滚演练记录。';
          const before = await reject(longReason);
          // A returned proposal is in the task owner's queue, even when the project owner reviewed it.
          await uiLogin(page, f.member.email, f.member.password);
          const row = page.locator('.agent-workbench li').filter({ hasText: f.name });
          const open = row.getByRole('button', { name: '查看摘要', exact: true });
          const panel = page.locator('.task-review-summary:visible');
          const assign = panel.getByRole('button', { name: '跟进退回意见' });
          const form = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('form.follow-form') });
          const save = form.getByRole('button', { name: '保存跟进' });
          const cause = form.getByLabel('跟进原因');
          await open.click();
          await assign.click();
          await expect(cause).toHaveValue('');
          await expect(save).toBeDisabled();
          await form.locator('.return-preview summary').click();
          await expect(form.locator('.return-preview p')).toHaveText(longReason);
          await cause.fill('补充回滚演练记录');
          const second = {
            ...first,
            revision_note: '补充演练记录',
            rollback: '按演练记录切回旧版',
          };
          await submit(second, before.revision);
          await save.click();
          await expect(form).toContainText('退回的方案或跟进已变化');
          await expect(cause).toHaveValue('补充回滚演练记录');
          expect((await review()).follow_up).toBeNull();
          await form.getByRole('button', { name: '重新读取' }).click();
          await expect(assign).toHaveCount(0);
          const feedback = '补充错误率阈值\n核对旧客户端范围';
          const returned = await reject(feedback, true);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await open.click();
          await assign.click();
          await expect(form.locator('.return-preview')).toContainText(
            returned.proposal_version.slice(0, 12),
          );
          await expect(cause).toHaveValue(feedback);
          await expect(form.getByLabel('下一步')).toHaveValue(
            '逐项回应 2 条退回意见，说明处理结果和依据',
          );
          await expect(form.getByLabel('恢复条件')).toHaveValue('修订方案已提交复审');
          await expect(form.locator('.follow-actions')).toContainText('陈悦');
          await form.getByLabel('下一步').fill('核对灰度停止条件和旧客户端覆盖范围');
          await form.locator('form').screenshot({
            animations: 'disabled',
            path: testInfo.outputPath('pj-auto-029-assign.png'),
          });
          await save.click();
          await expect(form).toHaveCount(0);
          await expect(panel.locator('.return-source')).toContainText(
            returned.proposal_version.slice(0, 12),
          );
          await expect(assign).toHaveCount(0);
          const saved = await review();
          const source = {
            gate_revision: returned.revision,
            proposal_id: returned.proposal_id,
            proposal_version: returned.proposal_version,
          };
          expect(saved.follow_up).toMatchObject({
            owner_id: f.member.userid,
            returned_proposal: source,
            proposal_changed: false,
            reason: feedback,
          });
          expect(saved.gates.solution.status).toBe('rejected');
          const third = {
            ...second,
            revision_note: '增加停止条件，保持验收范围',
            rollback: '错误率超过 1% 即回滚',
            revision_response: {
              proposal_id: returned.proposal_id,
              decision_revision: returned.revision,
              items: [
                {
                  request: '补充错误率阈值',
                  outcome: 'changed',
                  response: '超过 1% 回滚',
                  evidence: '回滚方案',
                },
                {
                  request: '核对旧客户端范围',
                  outcome: 'retained',
                  response: '保留登录覆盖范围',
                  evidence: 'AC-1',
                },
              ],
            },
          };
          const pending = await submit(third, returned.revision);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await expect(row.locator('.follow-note')).toContainText('需复核');
          await open.click();
          const current = panel.locator('.follow-current');
          await expect(current).toContainText('方案已更新，请核对原跟进是否仍需处理。');
          await expect(current.locator('.return-source')).toContainText(
            returned.proposal_version.slice(0, 12),
          );
          await page.setViewportSize({ width: 390, height: 844 });
          expect(await current.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
          await current.screenshot({
            animations: 'disabled',
            path: testInfo.outputPath('pj-auto-029-recheck.png'),
          });
          const changed = await review();
          expect(changed.next_step.action).toBe('recheck_follow_up');
          expect(changed.follow_up).toMatchObject({
            returned_proposal: source,
            proposal_changed: true,
            stale: false,
          });
          await panel.getByRole('button', { name: '记录处理结果' }).click();
          await form.getByLabel('处理结果').fill('已确认两项均有回应，留给审核人决定');
          await form.getByRole('button', { name: '结束跟进' }).click();
          await expect(current).toHaveCount(0);
          const final = await review();
          expect(final.follow_up).toBeNull();
          expect(final.gates.solution).toMatchObject({
            proposal_id: pending.proposal_id,
            status: 'pending',
          });
          expect(final.next_step).toMatchObject({ action: 'review', owner_ids: [f.owner.userid] });
        }, '<p>需要控制上线风险</p>');
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-020 多轮方案评审查看对应版本快照',
        'PJ-AUTO-020 review each solution version from the multi-round timeline',
      ),
      async ({ page }, testInfo) => {
        await withTask(async (f) => {
          await setHighRisk(f);
          await nameReviewers(f);
          const previewBefore = await previewSolution(f);
          const first = await publishSolution(f, '先发布到全部实例');
          const stale = await submitSolution(f, previewBefore);
          expect(stale.ret).toBe(0);
          expect(stale.msg).toContain('重新预览');
          const preview = await previewSolution(f);
          expect(preview.revision).toBe(previewBefore.revision);
          expect(preview.proposal).toMatchObject(first);
          const submitted = await submitSolution(f, preview);
          expect(submitted.ret, submitted.msg).toBe(1);
          expect(
            (await summary(f, f.member)).review.gates.solution.proposal_snapshot,
          ).toMatchObject(first);

          await uiLogin(page, f.member.email, f.member.password);
          const row = page.locator('.agent-workbench li').filter({ hasText: f.name });
          const open = row.getByRole('button', { name: '查看摘要', exact: true });
          const panel = page.locator('.task-review-summary:visible');
          const timeline = panel.locator('.gate-row:has(.proposal-overview) .gate-timeline');
          const entries = timeline.locator('.timeline-item');
          const decision = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('.decision-target') });
          const detail = page
            .locator('.ivu-modal-content:visible')
            .filter({ has: page.locator('.snapshot-detail') });
          const inspect = async (proposal: typeof first) => {
            await expect(detail.locator('.snapshot-meta')).toContainText(
              proposal.proposal_version.slice(0, 12),
            );
            await expect(detail.locator('.dialog-markdown')).toContainText('能够核对评审依据');
            await expect(detail.locator('.dialog-markdown')).not.toContainText('[lifecycle:');
            const source = detail.locator('details');
            await source.locator('summary').click();
            await expect(source.locator('pre')).toHaveText(proposal.content);
            await source.locator('summary').click();
            await detail.locator('.ivu-modal-close').click();
            await expect(detail).toHaveCount(0);
          };

          await open.click();
          await expect(entries).toHaveCount(1);
          await panel.getByRole('button', { name: '查看方案详情' }).click();
          await inspect(first);
          await panel.getByRole('button', { name: '记录关卡结论' }).click();
          await decision.getByText('退回', { exact: true }).click();
          const reason = '请补充回滚步骤';
          await decision.getByLabel('结论与证据').fill(reason);
          await decision.getByRole('button', { name: '确认退回' }).click();
          await expect(entries.first().locator('.timeline-evidence')).toHaveText(reason);
          await expect(entries.first().locator('.timeline-wait')).toContainText('提交至决定');
          expect((await summary(f, f.member)).review.gates.solution.status).toBe('rejected');

          const second = await publishSolution(f, '先灰度验证，异常时回滚至上一版本');
          const next = await previewSolution(f);
          expect(next.proposal).toMatchObject(second);
          const resubmitted = await submitSolution(f, next);
          expect(resubmitted.ret, resubmitted.msg).toBe(1);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await open.click();
          await expect(entries.locator('.timeline-heading strong')).toHaveText([
            '已提交评审',
            '评审退回',
            '已提交评审',
          ]);
          await expect(entries.first().locator('.timeline-wait')).toContainText('退回至重提');
          await expect(entries.nth(1).locator('.timeline-wait')).toContainText('提交至决定');
          const overview = panel.locator('.proposal-overview');
          await expect(overview.locator('.feedback')).toContainText(reason);
          await overview.locator('.changes summary').click();
          await expect(overview.locator('.removed')).toContainText('先发布到全部实例');
          await expect(overview.locator('.added')).toContainText('异常时回滚至上一版本');
          await overview.screenshot({
            path: testInfo.outputPath('pj-auto-020-review-changes.png'),
          });
          await entries.nth(1).getByRole('button', { name: '查看该版本方案' }).click();
          await inspect(first);

          await panel.getByRole('button', { name: '记录关卡结论' }).click();
          await decision.getByRole('button', { name: '查看方案详情' }).click();
          await inspect(second);
          await decision.getByText('通过', { exact: true }).click();
          await expect(decision).toContainText('通过后，系统会自动关联本轮方案。');
          await expect(decision).not.toContainText('solution:');
          const approval = '已核对灰度与回滚条件';
          await decision.getByLabel('结论与证据').fill(approval);
          await decision.getByRole('button', { name: '确认通过' }).click();
          await expect(decision).toHaveCount(0);
          await expect(entries.locator('.timeline-heading strong')).toHaveText([
            '评审通过',
            '已提交评审',
            '评审退回',
            '已提交评审',
          ]);
          await expect(entries.first().locator('.timeline-wait')).toContainText('提交至决定');
          await expect(entries.nth(1).locator('.timeline-wait')).toContainText('退回至重提');
          await expect(entries.nth(2).locator('.timeline-wait')).toContainText('提交至决定');
          await expect(entries.first().locator('.timeline-evidence')).toHaveText(approval);
          await expect(entries.nth(2).locator('.timeline-evidence')).toHaveText(reason);
          for (const item of [entries.first(), entries.nth(2)]) {
            const people = item.locator('.timeline-people');
            await expect(people).toContainText(/决定人\s*陈悦/);
            await expect(people).not.toContainText('确认人');
          }
          await expect(timeline).not.toContainText('solution:');
          await timeline.screenshot({
            path: testInfo.outputPath('pj-auto-020-round-waits.png'),
            animations: 'disabled',
          });
          await entries.first().getByRole('button', { name: '查看该版本方案' }).click();
          await inspect(second);
          const history = await apiGet<{ id: number; kind: string; created_at: string }[]>(
            baseURL!,
            `/api/project/gates/history?task_id=${f.taskId}`,
            f.member.token,
          );
          expect(history.ret, history.msg).toBe(1);
          const rounds = history.data.filter((item) => item.kind === 'solution');
          expect(rounds).toHaveLength(4);
          const elapsed = (end: number, phase: 'review' | 'revision') => {
            const start = rounds[end + 1]!;
            const seconds =
              (Date.parse(rounds[end]!.created_at) - Date.parse(start.created_at)) / 1000;
            expect(seconds).toBeGreaterThanOrEqual(0);
            return { phase, from_id: start.id, seconds };
          };
          expect(rounds[3]).not.toHaveProperty('wait');
          expect(rounds).toMatchObject([
            {
              action: 'decision',
              status: 'approved',
              decided_by: f.member.userid,
              evidence: `${approval}\n\nsolution:${second.lifecycle_version}`,
              proposal_snapshot: second,
              wait: elapsed(0, 'review'),
            },
            {
              action: 'submitted',
              proposal_snapshot: second,
              wait: elapsed(1, 'revision'),
            },
            {
              action: 'decision',
              status: 'rejected',
              decided_by: f.member.userid,
              evidence: reason,
              proposal_snapshot: first,
              wait: elapsed(2, 'review'),
            },
            { action: 'submitted', proposal_snapshot: first },
          ]);
        });
      },
    );
  },
);

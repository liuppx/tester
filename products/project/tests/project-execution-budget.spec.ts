/** API integration against an isolated Project with the 2026-12-25 migration. No model calls. */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { request as playwrightRequest } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { apiGet, apiPost, firstColumnId, registerUser, withDeadlockRetry, type Envelope } from '../helpers/api';

const baseURL = baseURLFor('project');
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

type Credentials = { id: number; access_key: string; secret_key: string };
type Usage = { total_tokens: number | null; cost_microusd: number | null };
type Budget = {
  limits: Record<string, number | null>;
  usage: Usage & { runs: number; runtime_seconds: number | null; reported_total_tokens: number; billing_verified: boolean; usage_source: string };
  remaining: Usage & { runtime_seconds: number | null };
  request_blockers: string[];
};
type Run = {
  id: number; task_id: number; status: string; expires_at: string; observation_sequence: number;
  started_at: string | null; finished_at: string | null; usage_finalized_at: string | null;
  process_exit_reported_at: string | null;
  observation: { stop?: Record<string, unknown>; billing_verified?: boolean; usage_source?: string } | null;
  capabilities: { budget: { run_limits: Usage & { runtime_seconds: number | null }; deadline_source: string } };
};
type Claim = { run: Run; run_secret: string; observation_secret: string; observation_expires_at: string; server_time: string };
type Execution = { automation: { revision: number; paused: boolean }; budget: Budget; runs: Run[]; events: { id: number; kind: string }[] };

async function signedPost<T>(path: string, payload: Record<string, unknown>, token: Credentials, headers: Record<string, string> = {}): Promise<Envelope<T>> {
  const body = JSON.stringify(payload);
  const timestamp = new Date().toISOString();
  const nonce = randomBytes(16).toString('hex');
  const canonical = ['POST', path, '', createHash('sha256').update(body).digest('hex'), timestamp, nonce].join('\n');
  const context = await playwrightRequest.newContext({ baseURL });
  try {
    const response = await context.post(path, {
      data: body,
      headers: {
        'Content-Type': 'application/json', 'X-YY-AK': token.access_key,
        'X-YY-Timestamp': timestamp, 'X-YY-Nonce': nonce,
        'X-YY-Signature': createHmac('sha256', createHash('sha256').update(token.secret_key).digest('hex')).update(canonical).digest('hex'),
        ...headers,
      },
    });
    return await response.json() as Envelope<T>;
  } finally {
    await context.dispose();
  }
}

const control = { version: 1, deadline: true, stop_receipts: true, usage_metrics: ['total_tokens', 'cost_microusd'] };
const stop = (reason = 'process_completed', exited = true) => ({ reason, host_interrupt: 'unavailable', process_group_exited: exited, exit_code: exited ? 0 : null });

async function withBudgetTask(action: (fixture: {
  taskId: number; agent: Credentials; projectToken: Credentials;
  read: () => Promise<Execution>;
  plan: (budget: Record<string, unknown>) => Promise<number>;
  ownerPost: <T>(path: string, payload: Record<string, unknown>) => Promise<Envelope<T>>;
  request: () => Promise<Envelope<Run>>;
  claim: (runId: number, capability?: Record<string, unknown>) => Promise<Envelope<Claim>>;
  observe: (claim: Claim, observation: Record<string, unknown>, token?: Credentials) => Promise<Envelope<Run>>;
  report: (claim: Claim) => Promise<Envelope<Run>>;
}) => Promise<void>): Promise<void> {
  if (!baseURL) throw new Error('PROJECT_BASE_URL must point to the selected isolated Project service');
  const owner = await registerUser(baseURL);
  let projectId: number | undefined;
  const tokens: number[] = [];
  try {
    const created = await apiPost(baseURL, '/api/project/automation/create', { configuration: {
      name: `预算验证${randomBytes(4).toString('hex')}`, goal: '验证任务累计预算和停止回执',
      repository: 'yeying-community/project', description: '共享 Tester 隔离 API 集成',
      mode: 'continuous', columns: ['研发'], milestones: ['首轮交付'], acceptance: ['持久化与权限边界通过'],
    } }, owner.token);
    expect(created.ret, created.msg).toBe(1);
    projectId = Number(created.data.id);
    const columnId = await firstColumnId(baseURL, owner.token, projectId);
    const task = await apiPost(baseURL, '/api/project/task/add', {
      project_id: projectId, column_id: columnId, name: '受限 Agent 执行', owner: [owner.userid],
    }, owner.token);
    expect(task.ret, task.msg).toBe(1);
    const taskId = Number(task.data.id);
    const issue = async (scopes: string[]) => {
      const issued = await apiPost<Credentials>(baseURL!, '/api/token/create', {
        name: `budget-${randomBytes(4).toString('hex')}`, project_ids: [projectId], scopes,
      }, owner.token);
      expect(issued.ret, issued.msg).toBe(1);
      tokens.push(Number(issued.data.id));
      return issued.data;
    };
    const agent = await issue(['agent_execution']);
    const projectToken = await issue([]);
    const read = async () => {
      const result = await apiGet<Execution>(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
      expect(result.ret, result.msg).toBe(1);
      return result.data;
    };
    const ownerPost = <T>(path: string, payload: Record<string, unknown>) => apiPost<T>(baseURL!, path, payload, owner.token);
    await action({
      taskId, agent, projectToken, read, ownerPost,
      plan: async budget => {
        const result = await ownerPost<{ revision: number }>('/api/project/execution/plan', {
          task_id: taskId, revision: (await read()).automation.revision,
          proposal: { budget, reason: '负责人确认隔离验证所需的额度' },
        });
        expect(result.ret, result.msg).toBe(1);
        return result.data.revision;
      },
      request: async () => ownerPost<Run>('/api/project/execution/request', { task_id: taskId, revision: (await read()).automation.revision }),
      claim: (runId, capability = control) => signedPost<Claim>('/api/project/execution/claim', {
        task_id: taskId, run_id: runId, claim_id: `tester-budget-${randomBytes(12).toString('hex')}`,
        identity: { client: 'tester-api', model_missing_reason: '本用例不调用模型' }, control: capability,
      }, agent),
      observe: (claim, observation, token = agent) => signedPost<Run>('/api/project/execution/observe', {
        task_id: taskId, run_id: claim.run.id, observation,
      }, token, { 'X-YY-Observation-Secret': claim.observation_secret }),
      report: claim => signedPost<Run>('/api/project/execution/report', {
        task_id: taskId, run_id: claim.run.id, status: 'succeeded', summary: '隔离 API 集成完成',
        event_key: `tester-budget-${randomBytes(12).toString('hex')}`,
      }, agent, { 'X-YY-Run-Secret': claim.run_secret }),
    });
  } finally {
    try {
      for (const id of tokens) {
        const deleted = await apiPost(baseURL, '/api/token/delete', { id }, owner.token);
        expect(deleted.ret, deleted.msg).toBe(1);
      }
    } finally {
      if (projectId) {
        const removed = await withDeadlockRetry(() => apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, owner.token));
        expect(removed.ret, removed.msg).toBe(1);
      }
    }
  }
}

test.describe(localizedTitle('任务执行预算与停止反馈 API 集成', 'Execution budget and stop observation API integration'), () => {
  test(localizedTitle('PJ-AUTO-011 累计预算、最终用量与人工续额', 'PJ-AUTO-011 cumulative budgets, final usage and human extensions'), async () => {
    await withBudgetTask(async fixture => {
      await fixture.plan({ max_runs: 1, max_total_tokens: 100 });
      const requests = await Promise.all([fixture.request(), fixture.request(), fixture.request()]);
      for (const request of requests) expect(request.ret, request.msg).toBe(1);
      expect(new Set(requests.map(request => request.data.id)).size).toBe(1);
      const queued = requests[0];
      expect((await fixture.read()).budget.usage.runs).toBe(1);
      const unsupported = await fixture.claim(queued.data.id, {});
      expect(unsupported.ret).toBe(0);
      expect(unsupported.msg).toContain('截止时间与停止回执');
      const missingUsage = await fixture.claim(queued.data.id, { ...control, usage_metrics: [] });
      expect(missingUsage.ret).toBe(0);
      expect(missingUsage.msg).toContain('用量读取能力');
      const claimed = await fixture.claim(queued.data.id);
      expect(claimed.ret, claimed.msg).toBe(1);
      expect(claimed.data.run_secret).toMatch(/^[a-f0-9]{64}$/);
      expect(claimed.data.observation_secret).toMatch(/^[a-f0-9]{64}$/);
      expect(claimed.data.run_secret === claimed.data.observation_secret).toBe(false);
      const snapshot = await fixture.observe(claimed.data, { sequence: 1, usage: { total_tokens: 20, cost_microusd: null } });
      expect(snapshot.ret, snapshot.msg).toBe(1);
      const completed = await fixture.report(claimed.data);
      expect(completed.ret, completed.msg).toBe(1);
      const unconfirmed = await fixture.read();
      expect(unconfirmed.budget.usage.total_tokens).toBeNull();
      expect(unconfirmed.budget.usage.reported_total_tokens).toBe(20);
      expect(unconfirmed.budget.request_blockers).toEqual(expect.arrayContaining(['runs_exhausted', 'total_tokens_unknown', 'process_exit_unconfirmed']));
      expect((await fixture.request()).ret).toBe(0);
      const exited = await fixture.observe(claimed.data, { sequence: 2, stop: stop() });
      expect(exited.ret, exited.msg).toBe(1);
      const afterExit = await fixture.read();
      expect(afterExit.budget.usage.total_tokens).toBeNull();
      const finalized = await fixture.observe(claimed.data, { sequence: 3, usage: { total_tokens: 25, cost_microusd: null }, usage_final: true, stop: stop() });
      expect(finalized.ret, finalized.msg).toBe(1);
      const settled = await fixture.read();
      expect(settled.events.map(event => event.id)).toEqual(afterExit.events.map(event => event.id));
      expect(settled.budget.usage).toMatchObject({ total_tokens: 25, cost_microusd: null, runs: 1, usage_source: 'client_reported', billing_verified: false });
      expect(settled.budget.remaining.total_tokens).toBe(75);
      expect(settled.budget.request_blockers).toEqual(['runs_exhausted']);
      expect(settled.runs[0]).not.toHaveProperty('observation_secret_hash');
      expect(settled.runs[0]).not.toHaveProperty('secret_hash');
      const automaticExtension = await signedPost('/api/project/execution/plan', {
        task_id: fixture.taskId, revision: settled.automation.revision,
        proposal: { budget: { max_runs: 2 }, reason: '尝试使用自动化凭据续额' },
      }, fixture.projectToken);
      expect(automaticExtension.ret).toBe(0);
      expect(automaticExtension.msg).toContain('实际审核人');
      await fixture.plan({ max_runs: 2 });
      const stalePlan = await fixture.ownerPost('/api/project/execution/plan', {
        task_id: fixture.taskId, revision: settled.automation.revision,
        proposal: { budget: { max_runs: 1 }, reason: '另一个编辑窗口提交旧预算' },
      });
      expect(stalePlan.ret).toBe(0);
      expect(stalePlan.msg).toContain('任务版本已更新');
      expect((await fixture.read()).budget.limits.max_runs).toBe(2);
      const next = await fixture.request();
      expect(next.ret, next.msg).toBe(1);
      expect(next.data.id).not.toBe(queued.data.id);
      expect((await fixture.read()).budget.usage.runs).toBe(2);
      const second = await fixture.claim(next.data.id);
      expect(second.ret, second.msg).toBe(1);
      expect(second.data.run.capabilities.budget.run_limits.total_tokens).toBe(75);
    });
  });

  test(localizedTitle('PJ-AUTO-012 暂停后受限回执、幂等与凭据隔离', 'PJ-AUTO-012 scoped observations after pause, idempotency and credential isolation'), async () => {
    await withBudgetTask(async fixture => {
      await fixture.plan({ max_runtime_seconds: 30 });
      const requested = await fixture.request();
      expect(requested.ret, requested.msg).toBe(1);
      const claimed = await fixture.claim(requested.data.id);
      expect(claimed.ret, claimed.msg).toBe(1);
      const paused = await fixture.ownerPost('/api/project/execution/pause', {
        task_id: fixture.taskId, revision: (await fixture.read()).automation.revision,
        paused: true, reason: '负责人暂停本机执行',
      });
      expect(paused.ret, paused.msg).toBe(1);
      expect((await fixture.report(claimed.data)).ret).toBe(0);
      const invalidSecret = await fixture.observe({ ...claimed.data, observation_secret: claimed.data.run_secret }, { sequence: 1, stop: stop('project_paused', false) });
      expect(invalidSecret.ret).toBe(0);
      const firstPayload = { sequence: 1, stop: stop('project_paused', false) };
      const first = await fixture.observe(claimed.data, firstPayload);
      expect(first.ret, first.msg).toBe(1);
      const eventIds = (await fixture.read()).events.map(event => event.id);
      const repeated = await fixture.observe(claimed.data, firstPayload);
      expect(repeated.ret, repeated.msg).toBe(1);
      expect(repeated.data.observation_sequence).toBe(1);
      expect((await fixture.read()).events.map(event => event.id)).toEqual(eventIds);
      expect((await fixture.observe(claimed.data, { sequence: 1, stop: stop('project_paused') })).ret).toBe(0);
      expect((await fixture.observe(claimed.data, { sequence: 2, stop: stop('project_paused') }, fixture.projectToken)).ret).toBe(0);
      const exited = await fixture.observe(claimed.data, { sequence: 2, stop: stop('project_paused') });
      expect(exited.ret, exited.msg).toBe(1);
      expect(exited.data.process_exit_reported_at).toBeTruthy();
      expect((await fixture.observe(claimed.data, { sequence: 3, stop: stop('process_completed') })).ret).toBe(0);
      const final = await fixture.observe(claimed.data, { sequence: 3, usage: { total_tokens: null, cost_microusd: null }, usage_final: true });
      expect(final.ret, final.msg).toBe(1);
      const persisted = await fixture.read();
      expect(persisted.automation.paused).toBe(true);
      const cancelled = persisted.runs.find(run => run.id === requested.data.id);
      expect(cancelled).toBeDefined();
      if (!cancelled) throw new Error('已暂停运行未持久化');
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.observation?.stop).toEqual(stop('project_paused'));
      expect(cancelled.usage_finalized_at).toBeTruthy();
      const resumed = await fixture.ownerPost('/api/project/execution/pause', {
        task_id: fixture.taskId, revision: persisted.automation.revision, paused: false, reason: '人工接管结束',
      });
      expect(resumed.ret, resumed.msg).toBe(1);
      const next = await fixture.request();
      expect(next.ret, next.msg).toBe(1);
      expect(next.data.id).not.toBe(requested.data.id);
      expect((await fixture.observe({ ...claimed.data, run: next.data }, { sequence: 1, stop: stop() })).ret).toBe(0);
    });
  });

  test(localizedTitle('PJ-AUTO-013 授权到期后仍累计时间且可补交停止回执', 'PJ-AUTO-013 expiration preserves runtime and permits bounded stop observations'), async () => {
    await withBudgetTask(async fixture => {
      await fixture.plan({ max_runtime_seconds: 2, max_runs: 3 });
      const requested = await fixture.request();
      expect(requested.ret, requested.msg).toBe(1);
      const claimed = await fixture.claim(requested.data.id);
      expect(claimed.ret, claimed.msg).toBe(1);
      expect(claimed.data.run.expires_at).toMatch(/T.*(?:Z|[+-]\d{2}:\d{2})$/);
      expect(claimed.data.run.capabilities.budget.deadline_source).toBe('task_runtime');
      expect(claimed.data.run.capabilities.budget.run_limits.runtime_seconds).toBe(2);
      expect(Date.parse(claimed.data.run.expires_at) - Date.parse(claimed.data.server_time)).toBeLessThanOrEqual(2000);
      await expect.poll(async () => (await fixture.read()).budget.remaining.runtime_seconds, { timeout: 6000, intervals: [100, 250] }).toBe(0);
      expect((await fixture.report(claimed.data)).ret).toBe(0);
      const observed = await fixture.observe(claimed.data, {
        sequence: 1, usage: { total_tokens: null, cost_microusd: null }, usage_final: true, stop: stop('budget_runtime'),
      });
      expect(observed.ret, observed.msg).toBe(1);
      const expired = await fixture.read();
      expect(expired.budget.usage.runtime_seconds).toBe(2);
      expect(expired.budget.request_blockers).toContain('runtime_seconds_exhausted');
      expect((await fixture.request()).ret).toBe(0);
      await fixture.plan({ max_runtime_seconds: 4 });
      expect((await fixture.read()).budget.remaining.runtime_seconds).toBe(2);
      const next = await fixture.request();
      expect(next.ret, next.msg).toBe(1);
      const second = await fixture.claim(next.data.id);
      expect(second.ret, second.msg).toBe(1);
      expect(second.data.run.capabilities.budget.run_limits.runtime_seconds).toBe(2);
    });
  });
});

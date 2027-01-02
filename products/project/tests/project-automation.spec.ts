/** Project automation. Requires an isolated deployment with the 2026-12-17 migration. */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { apiGet, apiPost, firstColumnId, registerUser, withDeadlockRetry } from '../helpers/api';
import { uiLogin } from '../helpers/session';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { request as playwrightRequest } from '@playwright/test';

const baseURL = baseURLFor('project');

// The browser case submits credentials and the API cases carry real test tokens.
test.use({ screenshot: 'off', trace: 'off', video: 'off' });

const configuration = () => ({
  name: `协作验证${Date.now() % 1000000}`,
  goal: '验证 Agent 协作与人工审核的任务交付流程',
  description: '共享 Tester 创建的隔离项目',
  repository: 'yeying-community/project',
  mode: 'continuous',
  columns: ['研发'],
  milestones: ['首轮交付'],
  acceptance: ['通过当前版本的自动化验证与人工验收'],
});

async function removeProject(token: string, projectId: number | undefined): Promise<void> {
  if (!projectId) return;
  const removed = await withDeadlockRetry(() => apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, token));
  expect(removed.ret, removed.msg).toBe(1);
}

function signedAgentHeaders(method: string, path: string, body: string, accessKey: string, secretKey: string, query = '') {
  const timestamp = new Date().toISOString();
  const nonce = randomBytes(16).toString('hex');
  const canonical = [
    method.toUpperCase(),
    path,
    query,
    createHash('sha256').update(body).digest('hex'),
    timestamp,
    nonce,
  ].join('\n');
  const signingKey = createHash('sha256').update(secretKey).digest('hex');
  const signature = createHmac('sha256', signingKey).update(canonical).digest('hex');
  return {
    'Content-Type': 'application/json',
    'X-YY-AK': accessKey,
    'X-YY-Timestamp': timestamp,
    'X-YY-Nonce': nonce,
    'X-YY-Signature': signature,
  };
}

async function signedAgentPost<T>(path: string, payload: Record<string, unknown>, accessKey: string, secretKey: string, extraHeaders: Record<string, string> = {}) {
  const body = JSON.stringify(payload);
  const context = await playwrightRequest.newContext({ baseURL: baseURL! });
  try {
    const response = await context.post(path, {
      data: body,
      headers: { ...signedAgentHeaders('POST', path, body, accessKey, secretKey), ...extraHeaders },
    });
    return await response.json() as { ret: number; msg: string; data: T };
  } finally {
    await context.dispose();
  }
}

async function signedAgentGet<T>(path: string, accessKey: string, secretKey: string) {
  const url = new URL(path, baseURL!);
  const query = [...url.searchParams.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  const requestPath = url.pathname;
  const context = await playwrightRequest.newContext({ baseURL: baseURL! });
  try {
    const response = await context.get(`${requestPath}${url.search}`, {
      headers: signedAgentHeaders('GET', requestPath, '', accessKey, secretKey, query),
    });
    return await response.json() as { ret: number; msg: string; data: T };
  } finally {
    await context.dispose();
  }
}

test.describe(localizedTitle('Agent 协作与配置版本', 'Agent collaboration and configuration versions'), () => {
  test.beforeAll(() => {
    expect(baseURL, 'PROJECT_BASE_URL must be configured for the selected test environment').toBeTruthy();
  });

  test(localizedTitle('PJ-AUTO-001 自动建项持久化与配置审核', 'PJ-AUTO-001 persists generated structure and reviews configuration changes'), async () => {
    const owner = await registerUser(baseURL!);
    const config = configuration();
    let projectId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: config }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const read = () => apiGet(baseURL!, `/api/project/automation/one?project_id=${projectId}`, owner.token);
      const initial = await read();
      expect(initial.ret, initial.msg).toBe(1);
      expect(initial.data.active_configuration.configuration).toEqual(config);
      expect(initial.data.states.map((state: { workflow_key: string }) => state.workflow_key).sort()).toEqual([
        'triage', 'ready', 'running', 'review', 'blocked', 'acceptance', 'completed', 'cancelled',
      ].sort());
      const version = Number(initial.data.active_version);
      const added = { ...config, columns: ['研发', '运维'] };
      const additive = await apiPost(baseURL!, '/api/project/automation/propose', {
        project_id: projectId, base_version: version, configuration: added,
      }, owner.token);
      expect(additive.ret, additive.msg).toBe(1);
      expect(additive.data.status).toBe('applied');
      const changed = { ...added, goal: '改变交付目标，需要负责人审核后应用' };
      const proposal = await apiPost(baseURL!, '/api/project/automation/propose', {
        project_id: projectId, base_version: Number(additive.data.id), configuration: changed,
      }, owner.token);
      expect(proposal.ret, proposal.msg).toBe(1);
      expect(proposal.data.status).toBe('pending');
      expect(Number((await read()).data.active_version)).toBe(Number(additive.data.id));
      const decided = await apiPost(baseURL!, '/api/project/automation/decide', {
        project_id: projectId, version_id: proposal.data.id, decision: 'approved', reason: '负责人确认新的交付目标',
      }, owner.token);
      expect(decided.ret, decided.msg).toBe(1);
      const persisted = await read();
      expect(Number(persisted.data.active_version)).toBe(Number(proposal.data.id));
      expect(persisted.data.active_configuration.configuration.goal).toBe(changed.goal);
      const stale = await apiPost(baseURL!, '/api/project/automation/propose', {
        project_id: projectId, base_version: version, configuration: config,
      }, owner.token);
      expect(stale.ret).toBe(0);
      expect(stale.msg).toContain('配置已更新');

      const sourceColumn = await firstColumnId(baseURL!, owner.token, projectId);
      const task = await apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId, column_id: sourceColumn, name: '分类合并后仍保留的任务', owner: [owner.userid],
      }, owner.token);
      expect(task.ret, task.msg).toBe(1);
      const mergedColumns = await apiPost(baseURL!, '/api/project/automation/propose', {
        project_id: projectId, base_version: Number(proposal.data.id), configuration: { ...changed, columns: ['运维', '产品'] },
      }, owner.token);
      expect(mergedColumns.ret, mergedColumns.msg).toBe(1);
      expect(mergedColumns.data.status).toBe('pending');
      const incompleteMapping = await apiPost(baseURL!, '/api/project/automation/decide', {
        project_id: projectId, version_id: mergedColumns.data.id, decision: 'approved', reason: '尚未指定任务去向',
      }, owner.token);
      expect(incompleteMapping.ret).toBe(0);
      expect(incompleteMapping.msg).toContain('目标分类');
      const migrated = await apiPost(baseURL!, '/api/project/automation/decide', {
        project_id: projectId, version_id: mergedColumns.data.id, decision: 'approved', reason: '确认任务合并至运维分类',
        column_mapping: { [sourceColumn]: '运维' },
      }, owner.token);
      expect(migrated.ret, migrated.msg).toBe(1);
      const columns = (await read()).data.columns as { id: number; name: string }[];
      expect(columns.map(column => column.name)).toEqual(['运维', '产品']);
      const destinationColumn = columns.find(column => column.name === '运维');
      if (!destinationColumn) throw new Error('已审核的目标分类未持久化');
      const persistedTask = await apiGet(baseURL!, `/api/project/task/one?task_id=${task.data.id}`, owner.token);
      expect(persistedTask.ret, persistedTask.msg).toBe(1);
      expect(Number(persistedTask.data.column_id)).toBe(Number(destinationColumn.id));
    } finally {
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('PJ-AUTO-002 执行、证据与暂停门禁', 'PJ-AUTO-002 enforces execution, evidence, and pause boundaries'), async () => {
    const owner = await registerUser(baseURL!);
    let projectId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: configuration() }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      const createdTask = await apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId, column_id: columnId, name: '带证据和人工验收的任务', owner: [owner.userid],
      }, owner.token);
      expect(createdTask.ret, createdTask.msg).toBe(1);
      const taskId = Number(createdTask.data.id);
      const read = () => apiGet(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
      const initial = await read();
      expect(initial.ret, initial.msg).toBe(1);
      expect(initial.data.automation.risk_level).toBe('medium');
      expect(initial.data.missing).toEqual(['pr', 'ci']);
      const gates = await apiGet(baseURL!, `/api/project/gates/lists?task_id=${taskId}`, owner.token);
      expect(gates.ret, gates.msg).toBe(1);
      expect(gates.data.acceptance.status).toBe('pending');
      const revision = Number(initial.data.automation.revision);
      const requested = await apiPost(baseURL!, '/api/project/execution/request', { task_id: taskId, revision }, owner.token);
      expect(requested.ret, requested.msg).toBe(1);
      const queued = await read();
      expect(Number(queued.data.runs[0].id)).toBe(Number(requested.data.id));
      expect(queued.data.runs[0].status).toBe('queued');
      // A browser login cannot impersonate an Agent execution token.
      const claim = await apiPost(baseURL!, '/api/project/execution/claim', {
        task_id: taskId, run_id: requested.data.id, identity: { client: 'codex' },
      }, owner.token);
      expect(claim.ret).toBe(0);
      expect(claim.msg).toContain('项目范围的访问令牌');
      const premature = await apiPost(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'acceptance', revision: gates.data.acceptance.revision,
        status: 'approved', evidence: '尚无可信证据',
      }, owner.token);
      expect(premature.ret).toBe(0);
      expect(premature.msg).toContain('证据齐全');
      const paused = await apiPost(baseURL!, '/api/project/execution/pause', {
        task_id: taskId, revision, paused: true, reason: '人工接管验证',
      }, owner.token);
      expect(paused.ret, paused.msg).toBe(1);
      const persisted = await read();
      expect(persisted.data.automation.paused).toBe(true);
      expect(Number(persisted.data.automation.revision)).toBe(revision + 1);
      expect(persisted.data.runs[0].status).toBe('cancelled');
      const stale = await apiPost(baseURL!, '/api/project/execution/request', { task_id: taskId, revision }, owner.token);
      expect(stale.ret).toBe(0);
      expect(stale.msg).toContain('版本已更新');
    } finally {
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('PJ-AUTO-003 非成员隔离与旧流程写入保护', 'PJ-AUTO-003 isolates nonmembers and protects managed workflows'), async () => {
    const owner = await registerUser(baseURL!);
    const outsider = await registerUser(baseURL!);
    let projectId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: configuration() }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const readPath = `/api/project/automation/one?project_id=${projectId}`;
      const initial = await apiGet(baseURL!, readPath, owner.token);
      expect(initial.ret, initial.msg).toBe(1);
      const forbidden = await apiGet(baseURL!, readPath, outsider.token);
      expect(forbidden).toMatchObject({ ret: -4001, msg: '项目不存在或不在成员列表内' });
      expect(forbidden.data).toEqual({ project_id: projectId });
      const legacyWrite = await apiPost(baseURL!, '/api/project/flow/save', {
        project_id: projectId, flows: [],
      }, owner.token);
      expect(legacyWrite.ret).toBe(0);
      expect(legacyWrite.msg).toContain('工作流由 Agent 维护');
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      for (const [path, payload] of [
        ['/api/project/column/add', { project_id: projectId, name: '绕过配置' }],
        ['/api/project/column/update', { column_id: columnId, name: '绕过配置' }],
        ['/api/project/column/remove', { column_id: columnId }],
        ['/api/project/sort', { project_id: projectId, only_column: 1, sort: [] }],
      ] as const) {
        const rejected = await apiPost(baseURL!, path, payload, owner.token);
        expect(rejected.ret, path).toBe(0);
        expect(rejected.msg, path).toContain('提交配置变更');
      }
      const persisted = await apiGet(baseURL!, readPath, owner.token);
      expect(persisted.ret, persisted.msg).toBe(1);
      expect(persisted.data.states).toHaveLength(8);
      expect(persisted.data.versions).toHaveLength(1);
      expect(persisted.data.active_version).toBe(initial.data.active_version);
      expect(persisted.data.active_configuration).toEqual(initial.data.active_configuration);
      expect(persisted.data.columns).toEqual(initial.data.columns);
      expect(persisted.data.states).toEqual(expect.arrayContaining(initial.data.states));
    } finally {
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('PJ-AUTO-005 过期配置不能挤占工作台待审名额', 'PJ-AUTO-005 stale proposals do not hide actionable workbench reviews'), async () => {
    const owner = await registerUser(baseURL!);
    const config = configuration();
    let projectId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: config }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const initial = await apiGet(baseURL!, `/api/project/automation/one?project_id=${projectId}`, owner.token);
      expect(initial.ret, initial.msg).toBe(1);
      const propose = async (baseVersion: number, change: Partial<typeof config>) => {
        const result = await apiPost(baseURL!, '/api/project/automation/propose', {
          project_id: projectId, base_version: baseVersion, configuration: { ...config, ...change },
        }, owner.token);
        expect(result.ret, result.msg).toBe(1);
        return result.data;
      };
      const base = Number(initial.data.active_version);
      // Fill the original 50-row limit, then invalidate the entire batch in one change.
      for (let i = 0; i < 50; i++) {
        const proposal = await propose(base, { goal: `旧基线提案第${i + 1}项` });
        expect(proposal.status).toBe('pending');
      }
      const columns = ['研发', '运维'];
      const applied = await propose(base, { columns });
      expect(applied.status).toBe('applied');
      const current = await propose(Number(applied.id), { columns, goal: '当前版本需要负责人审核的新目标' });
      expect(current.status).toBe('pending');
      const workbench = await apiGet(baseURL!, `/api/project/execution/workbench?project_id=${projectId}`, owner.token);
      expect(workbench.ret, workbench.msg).toBe(1);
      expect(workbench.data.versions.map((v: { id: number }) => Number(v.id))).toEqual([Number(current.id)]);

      // The first actionable review must also open when it ages out of the latest 30 versions.
      const actionable = [Number(current.id)];
      for (let i = 0; i < 30; i++) {
        const newer = await propose(Number(applied.id), { columns, goal: `当前基线其他提案第${i + 1}项` });
        expect(newer.status).toBe('pending');
        actionable.push(Number(newer.id));
      }
      const queue = await apiGet(baseURL!, '/api/project/execution/workbench', owner.token);
      expect(queue.ret, queue.msg).toBe(1);
      expect(queue.data.versions.map((v: { id: number }) => Number(v.id))).toEqual(actionable);
      const detail = await apiGet(baseURL!, `/api/project/automation/one?project_id=${projectId}`, owner.token);
      expect(detail.ret, detail.msg).toBe(1);
      expect(detail.data.versions.map((v: { id: number }) => Number(v.id))).toEqual([...actionable].reverse());
    } finally {
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('PJ-AUTO-006 Agent 领取可恢复且权限受限', 'PJ-AUTO-006 agent claims recover idempotently and stay within scope'), async () => {
    const owner = await registerUser(baseURL!);
    let projectId: number | undefined;
    let agentTokenId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: configuration() }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      const task = await apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId, column_id: columnId, name: '可恢复的 Agent 执行', owner: [owner.userid],
      }, owner.token);
      expect(task.ret, task.msg).toBe(1);
      const taskId = Number(task.data.id);
      const context = await apiGet(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
      expect(context.ret, context.msg).toBe(1);
      const requested = await apiPost(baseURL!, '/api/project/execution/request', {
        task_id: taskId, revision: Number(context.data.automation.revision),
      }, owner.token);
      expect(requested.ret, requested.msg).toBe(1);

      const token = await apiPost(baseURL!, '/api/token/create', {
        name: `agent-e2e-${Date.now() % 100000}`, project_ids: [projectId], scopes: ['agent_execution'],
      }, owner.token);
      expect(token.ret, token.msg).toBe(1);
      agentTokenId = Number(token.data.id);
      let runId = Number(requested.data.id);
      let claimId = 'tester-' + randomBytes(12).toString('hex');
      const identity = { client: 'tester-e2e', model: 'test-model', session_id: `session-${randomBytes(12).toString('hex')}` };
      const claimPayload = () => ({
        task_id: taskId,
        run_id: runId,
        claim_id: claimId,
        identity,
      });
      const claimed = await signedAgentPost<{ run: { id: number; status: string }; run_secret: string }>(
        '/api/project/execution/claim', claimPayload(), token.data.access_key, token.data.secret_key,
      );
      expect(claimed.ret, claimed.msg).toBe(1);
      expect(claimed.data.run.status).toBe('running');
      expect(claimed.data.run_secret).toMatch(/^[a-f0-9]{64}$/);

      // Reusing the persisted claim ID models a client retry after losing the first response.
      const recovered = await signedAgentPost<{ run: { id: number; status: string }; run_secret: string }>(
        '/api/project/execution/claim', claimPayload(), token.data.access_key, token.data.secret_key,
      );
      expect(recovered.ret, recovered.msg).toBe(1);
      expect(recovered.data.run.id).toBe(claimed.data.run.id);
      expect(recovered.data.run_secret).toBe(claimed.data.run_secret);

      const report = (status: string, summary: string, secret: string) => signedAgentPost<{ status: string }>(
        '/api/project/execution/report',
        { task_id: taskId, run_id: runId, status, summary, event_key: 'tester-report-' + randomBytes(12).toString('hex') },
        token.data.access_key, token.data.secret_key, { 'X-YY-Run-Secret': secret },
      );
      const waiting = await report('waiting', '等待外部依赖', claimed.data.run_secret);
      expect(waiting.ret, waiting.msg).toBe(1);
      let persisted = await apiGet(baseURL!, '/api/project/execution/one?task_id=' + taskId, owner.token);
      expect(persisted.data.automation.waiting_reason).toBe('等待外部依赖');
      expect(persisted.data.automation.next_review_at).toBeTruthy();

      const resumed = await report('running', '外部依赖已就绪', claimed.data.run_secret);
      expect(resumed.ret, resumed.msg).toBe(1);
      persisted = await apiGet(baseURL!, '/api/project/execution/one?task_id=' + taskId, owner.token);
      expect(persisted.data.automation.waiting_reason).toBeNull();
      expect(persisted.data.automation.next_review_at).toBeNull();

      const failed = await report('failed', '本次尝试遇到临时问题', claimed.data.run_secret);
      expect(failed.ret, failed.msg).toBe(1);
      persisted = await apiGet(baseURL!, '/api/project/execution/one?task_id=' + taskId, owner.token);
      expect(persisted.data.automation.waiting_reason).toBe('本次尝试遇到临时问题');
      expect(persisted.data.automation.next_review_at).toBeTruthy();
      const retry = await apiPost(baseURL!, '/api/project/execution/request', {
        task_id: taskId, revision: Number(persisted.data.automation.revision),
      }, owner.token);
      expect(retry.ret, retry.msg).toBe(1);
      runId = Number(retry.data.id);
      claimId = 'tester-retry-' + randomBytes(12).toString('hex');
      persisted = await apiGet(baseURL!, '/api/project/execution/one?task_id=' + taskId, owner.token);
      expect(persisted.data.automation.waiting_reason).toBeNull();
      expect(persisted.data.automation.next_review_at).toBeNull();

      const retried = await signedAgentPost<{ run: { id: number; status: string }; run_secret: string }>(
        '/api/project/execution/claim', claimPayload(), token.data.access_key, token.data.secret_key,
      );
      expect(retried.ret, retried.msg).toBe(1);
      expect(retried.data.run.id).toBe(runId);

      const reportPayload = {
        task_id: taskId, run_id: runId, status: 'succeeded',
        summary: 'Tester 确认 Agent 运行可恢复', event_key: 'tester-report-' + randomBytes(12).toString('hex'),
      };
      const reported = await signedAgentPost<{ status: string }>(
        '/api/project/execution/report', reportPayload, token.data.access_key, token.data.secret_key,
        { 'X-YY-Run-Secret': retried.data.run_secret },
      );
      expect(reported.ret, reported.msg).toBe(1);
      expect(reported.data.status).toBe('succeeded');

      const forbidden = await signedAgentPost('/api/project/task/update', { task_id: taskId, name: '禁止修改' },
        token.data.access_key, token.data.secret_key);
      expect(forbidden.ret).toBe(0);
      expect(forbidden.msg).toContain('访问令牌无权调用此接口');
      persisted = await apiGet(baseURL!, '/api/project/execution/one?task_id=' + taskId, owner.token);
      expect(persisted.ret, persisted.msg).toBe(1);
      expect(persisted.data.runs.find((run: { id: number }) => Number(run.id) === runId).status).toBe('succeeded');

      const inbox = await apiGet(baseURL!, `/api/project/execution/workbench?project_id=${projectId}&filter=auto`, owner.token);
      expect(inbox.ret, inbox.msg).toBe(1);
      expect(inbox.data.filter).toBe('waiting');
      expect(inbox.data.items).toHaveLength(1);
      expect(inbox.data.items[0]).toMatchObject({
        task: { id: taskId }, state: 'running', run: { id: runId, status: 'succeeded' }, expired: false,
        waiting_reason: expect.stringContaining('PR'), review_at: null, reviews: [],
      });
      const reviewPath = `/api/project/execution/one?task_id=${taskId}&view=review`;
      const agentReview = await signedAgentGet<{ review: { revision: number } }>(reviewPath, token.data.access_key, token.data.secret_key);
      expect(agentReview.ret, agentReview.msg).toBe(1);
      expect(agentReview.data.review).toMatchObject({
        next_step: { action: 'link_target', owner_ids: [Number(owner.userid)] },
        gates: { acceptance: { status: 'pending', can_approve: false } },
        permissions: { manage: false }, missing: ['pr', 'ci'],
      });
      const target = {
        task_id: taskId, revision: agentReview.data.review.revision, reported_run_id: runId,
        head_sha: randomBytes(20).toString('hex'), pull_number: 1,
      };
      const endpoint = '/api/project/execution/target';
      const denied = await signedAgentPost(endpoint, target, token.data.access_key, token.data.secret_key);
      expect(denied.ret).toBe(0);
      const invalid = await apiPost(baseURL!, endpoint, { ...target, reported_run_id: null }, owner.token);
      expect(invalid.ret).toBe(0);
      const outdated = await apiPost(baseURL!, endpoint, { ...target, reported_run_id: claimed.data.run.id }, owner.token);
      expect(outdated.ret).toBe(0);
      const unchanged = await apiGet(baseURL!, reviewPath, owner.token);
      expect(unchanged.ret, unchanged.msg).toBe(1);
      expect(unchanged.data.review).toMatchObject({ revision: target.revision, head_sha: null, report: { run_id: runId } });
      const linked = await apiPost(baseURL!, endpoint, target, owner.token);
      expect(linked.ret, linked.msg).toBe(1);
      const after = await apiGet(baseURL!, reviewPath, owner.token);
      expect(after.ret, after.msg).toBe(1);
      expect(after.data.review).toMatchObject({
        revision: target.revision + 1, head_sha: target.head_sha, pull_number: 1, report: null,
        gates: { acceptance: { status: 'pending', can_approve: false } },
      });
      expect(after.data.review.next_step?.action).not.toBe('link_target');
    } finally {
      try {
        const removedToken = agentTokenId
          ? await apiPost(baseURL!, '/api/token/delete', { id: agentTokenId }, owner.token)
          : { ret: 1, msg: '未创建临时令牌' };
        expect(removedToken.ret, removedToken.msg).toBe(1);
      } finally {
        await removeProject(owner.token, projectId);
      }
    }
  });

  test(localizedTitle('PJ-AUTO-007 工作台分类在分页前筛选', 'PJ-AUTO-007 workbench filters before pagination'), async () => {
    // This case creates a full page through the real task API before querying the workbench.
    test.setTimeout(120_000);
    const owner = await registerUser(baseURL!);
    let projectId: number | undefined;
    let agentTokenId: number | undefined;
    try {
      const created = await apiPost(baseURL!, '/api/project/automation/create', { configuration: configuration() }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      const runningTask = await apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId, column_id: columnId, name: '分页外的执行中任务', owner: [owner.userid],
      }, owner.token);
      expect(runningTask.ret, runningTask.msg).toBe(1);
      const taskId = Number(runningTask.data.id);
      const context = await apiGet(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
      const requested = await apiPost(baseURL!, '/api/project/execution/request', {
        task_id: taskId, revision: Number(context.data.automation.revision),
      }, owner.token);
      expect(requested.ret, requested.msg).toBe(1);
      const token = await apiPost(baseURL!, '/api/token/create', {
        name: `agent-page-${Date.now() % 100000}`, project_ids: [projectId], scopes: ['agent_execution'],
      }, owner.token);
      expect(token.ret, token.msg).toBe(1);
      agentTokenId = Number(token.data.id);
      const claim = await signedAgentPost<{ run: { status: string } }>(
        '/api/project/execution/claim', {
          task_id: taskId, run_id: Number(requested.data.id), claim_id: `tester-page-${randomBytes(12).toString('hex')}`,
          identity: { client: 'tester-e2e', model: 'test-model', session_id: `session-${randomBytes(12).toString('hex')}` },
        }, token.data.access_key, token.data.secret_key,
      );
      expect(claim.ret, claim.msg).toBe(1);
      expect(claim.data.run.status).toBe('running');

      // Create enough newer records to push the running task beyond the first unfiltered page.
      for (let index = 0; index < 50; index += 1) {
        const task = await apiPost(baseURL!, '/api/project/task/add', {
          project_id: projectId, column_id: columnId, name: `分页中的普通任务 ${index + 1}`, owner: [owner.userid],
        }, owner.token);
        expect(task.ret, task.msg).toBe(1);
      }
      // Verify the pagination boundary independently so a changed page size or sort
      // cannot turn this into a false positive.
      const taskIds = (items: { task: { id: number } }[]) => items.map(({ task }) => Number(task.id));
      const first = await apiGet(baseURL!, '/api/project/execution/workbench?page=1&filter=all', owner.token);
      expect(first.ret, first.msg).toBe(1);
      expect(first.data.items).toHaveLength(50);
      expect(taskIds(first.data.items)).not.toContain(taskId);
      const second = await apiGet(baseURL!, '/api/project/execution/workbench?page=2&filter=all', owner.token);
      expect(second.ret, second.msg).toBe(1);
      expect(second.data.page).toBe(2);
      expect(taskIds(second.data.items)).toContain(taskId);

      const filtered = await apiGet(baseURL!, `/api/project/execution/workbench?page=1&filter=running`, owner.token);
      expect(filtered.ret, filtered.msg).toBe(1);
      expect(filtered.data.filter).toBe('running');
      expect(filtered.data.total).toBe(1);
      expect(taskIds(filtered.data.items)).toEqual([taskId]);
    } finally {
      try {
        if (agentTokenId) {
          const removedToken = await apiPost(baseURL!, '/api/token/delete', { id: agentTokenId }, owner.token);
          if (removedToken.ret !== 1) throw new Error(removedToken.msg);
        }
      } finally {
        await removeProject(owner.token, projectId);
      }
    }
  });
});

test.describe(localizedTitle('Project 配置人工审核', 'Project configuration review'), () => {
  test(localizedTitle('PJ-AUTO-004 负责人从工作台审核目标变更', 'PJ-AUTO-004 owner reviews a goal change in the workbench'), async ({ page }) => {
    if (!baseURL) throw new Error('PROJECT_BASE_URL is required');
    const owner = await registerUser(baseURL);
    const config = configuration();
    const goal = '负责人审核目标变更后检查配置版本和待办列表';
    const reason = '已核对验收条件和变更范围，同意应用';
    let projectId: number | undefined;
    try {
      const created = await apiPost(baseURL, '/api/project/automation/create', { configuration: config }, owner.token);
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      const columnId = await firstColumnId(baseURL, owner.token, projectId);
      const task = await apiPost(baseURL, '/api/project/task/add', {
        project_id: projectId, column_id: columnId, name: '配置审核期间保留的任务', owner: [owner.userid],
      }, owner.token);
      expect(task.ret, task.msg).toBe(1);
      const read = () => apiGet(baseURL, `/api/project/automation/one?project_id=${projectId}`, owner.token);
      const initial = await read();
      expect(initial.ret, initial.msg).toBe(1);
      const proposal = await apiPost(baseURL, '/api/project/automation/propose', {
        project_id: projectId, base_version: initial.data.active_version, configuration: { ...config, goal },
      }, owner.token);
      expect(proposal.ret, proposal.msg).toBe(1);
      expect(proposal.data.status).toBe('pending');
      const id = Number(proposal.data.id);

      await uiLogin(page, owner.email, owner.password);
      const workbench = page.locator('.agent-workbench');
      const entry = workbench.getByRole('button', { name: `${config.name} · #${id}` });
      await entry.click();
      const panel = page.locator('.project-automation:visible');
      await expect(panel.locator('.multiline')).toHaveText(config.goal);
      const version = panel.locator('.version').filter({ hasText: `#${id} · 待确认` });
      await version.locator('summary').click();
      await expect(version.locator('.difference pre')).toHaveText([config.goal, goal]);
      const approve = version.getByRole('button', { name: '通过并应用' });
      await approve.click();
      await expect(page.getByText('请填写审核理由', { exact: true })).toBeVisible();
      expect((await read()).data.active_version).toBe(initial.data.active_version);

      await version.getByPlaceholder('审核理由').fill(reason);
      await approve.click();
      await expect(panel.locator('.multiline')).toHaveText(goal);
      const applied = await read();
      expect(applied.ret, applied.msg).toBe(1);
      expect(Number(applied.data.active_version)).toBe(id);
      expect(applied.data.active_configuration).toMatchObject({
        status: 'applied', reason, reviewed_by: owner.userid, configuration: { goal },
      });

      // Wait for the approval's own workbench refresh before observing a new page load.
      await expect(workbench.locator('button').filter({ hasText: config.name })).toHaveCount(0);
      const [response] = await Promise.all([
        page.waitForResponse(res => new URL(res.url()).pathname === '/api/project/execution/workbench'),
        page.reload({ waitUntil: 'domcontentloaded' }),
      ]);
      const refreshed = await response.json();
      expect(refreshed.ret, refreshed.msg).toBe(1);
      expect(refreshed.data.versions.map((v: { id: number }) => Number(v.id))).not.toContain(id);
      await expect(workbench).toBeVisible();
      await expect(workbench.getByRole('button', { name: `#${task.data.id} 配置审核期间保留的任务` })).toBeVisible();
      await expect(entry).toHaveCount(0);
    } finally {
      await removeProject(owner.token, projectId);
    }
  });
});

test.describe(
  localizedTitle('Project 自动化暂停与恢复', 'Project automation pause and resume'),
  () => {
    test(
      localizedTitle(
        'PJ-AUTO-008 负责人在任务详情暂停并恢复自动化',
        'PJ-AUTO-008 owner pauses and resumes automation from task details',
      ),
      async ({ page }, testInfo) => {
        if (!baseURL) throw new Error('PROJECT_BASE_URL is required');
        const owner = await registerUser(baseURL);
        let projectId: number | undefined;
        try {
          const created = await apiPost(
            baseURL,
            '/api/project/automation/create',
            { configuration: configuration() },
            owner.token,
          );
          expect(created.ret, created.msg).toBe(1);
          projectId = Number(created.data.id);
          const columnId = await firstColumnId(baseURL, owner.token, projectId);
          const taskName = '可人工暂停的 Agent 任务';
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
          const taskId = Number(task.data.id);
          const readExecution = () =>
            apiGet(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
          const initial = await readExecution();
          expect(initial.ret, initial.msg).toBe(1);
          const initialRevision = Number(initial.data.automation.revision);
          const queued = await apiPost(
            baseURL,
            '/api/project/execution/request',
            {
              task_id: taskId,
              revision: initialRevision,
            },
            owner.token,
          );
          expect(queued.ret, queued.msg).toBe(1);

          await uiLogin(page, owner.email, owner.password);
          await page.goto(`/manage/project/${projectId}`, { waitUntil: 'domcontentloaded' });
          const taskRow = page.locator('.task-item').filter({ hasText: `#${taskId} ${taskName}` }).first();
          await expect(taskRow).toBeVisible({ timeout: 20_000 });
          await taskRow.locator('.item-title, .task-head').first().click();

          const taskModal = page.locator('.common-task-modal:visible');
          const executionPanel = taskModal.locator('.task-agent-execution');
          await expect(executionPanel).toBeVisible({ timeout: 15_000 });
          await expect(executionPanel.getByText('自动化已启用')).toBeVisible();
          await expect(executionPanel.getByText('排队中')).toBeVisible();

          const pauseReason = '人工检查执行范围后暂停';
          await executionPanel.getByRole('button', { name: '暂停自动化', exact: true }).click();
          const pauseDialog = page.locator('.ivu-modal-wrap:visible').last();
          const pauseConfirm = pauseDialog.getByRole('button', { name: '确认', exact: true });
          await expect(pauseConfirm).toBeDisabled();
          await pauseDialog.getByPlaceholder('操作理由').fill(pauseReason);
          await expect(pauseConfirm).toBeEnabled();
          const pauseResponsePromise = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith('/api/project/execution/pause'),
          );
          await pauseConfirm.click();
          const pauseResponse = await pauseResponsePromise;
          const pauseResult = await pauseResponse.json();
          expect(pauseResult.ret, pauseResult.msg).toBe(1);
          await expect(executionPanel.getByText('已暂停')).toBeVisible();
          await expect(
            executionPanel.getByRole('button', { name: '请求 Agent 执行', exact: true }),
          ).toHaveCount(0);
          await expect(
            executionPanel.getByRole('button', { name: '恢复自动化', exact: true }),
          ).toBeVisible();

          const paused = await readExecution();
          expect(paused.ret, paused.msg).toBe(1);
          expect(paused.data.automation.paused).toBe(true);
          expect(Number(paused.data.automation.revision)).toBe(initialRevision + 1);
          expect(
            paused.data.runs.find(
              (run: { id: number }) => Number(run.id) === Number(queued.data.id),
            ).status,
          ).toBe('cancelled');
          expect(paused.data.events).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: 'task.paused',
                payload: expect.objectContaining({ reason: pauseReason }),
              }),
            ]),
          );
          await expect(page.getByPlaceholder('操作理由')).toBeHidden();
          await expect(page.locator('.ivu-message-notice')).toHaveCount(0, { timeout: 5_000 });
          await executionPanel.screenshot({
            path: testInfo.outputPath('pj-auto-008-paused-execution.png'),
          });

          const resumeReason = '人工复核完成，允许继续';
          await executionPanel.getByRole('button', { name: '恢复自动化', exact: true }).click();
          const resumeDialog = page.locator('.ivu-modal-wrap:visible').last();
          const resumeConfirm = resumeDialog.getByRole('button', { name: '确认', exact: true });
          await expect(resumeConfirm).toBeDisabled();
          await resumeDialog.getByPlaceholder('操作理由').fill(resumeReason);
          const resumeResponsePromise = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith('/api/project/execution/pause'),
          );
          await resumeConfirm.click();
          const resumeResponse = await resumeResponsePromise;
          const resumeResult = await resumeResponse.json();
          expect(resumeResult.ret, resumeResult.msg).toBe(1);
          await expect(executionPanel.getByText('自动化已启用')).toBeVisible();
          await expect(
            executionPanel.getByRole('button', { name: '请求 Agent 执行', exact: true }),
          ).toBeVisible();
          await expect(page.getByPlaceholder('操作理由')).toBeHidden();
          await expect(page.locator('.ivu-message-notice')).toHaveCount(0, { timeout: 5_000 });

          const resumed = await readExecution();
          expect(resumed.ret, resumed.msg).toBe(1);
          expect(resumed.data.automation.paused).toBe(false);
          expect(Number(resumed.data.automation.revision)).toBe(initialRevision + 2);
          expect(
            resumed.data.runs.find(
              (run: { id: number }) => Number(run.id) === Number(queued.data.id),
            ).status,
          ).toBe('cancelled');
          expect(resumed.data.events).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: 'task.paused',
                payload: expect.objectContaining({ reason: pauseReason }),
              }),
              expect.objectContaining({
                kind: 'task.resumed',
                payload: expect.objectContaining({ reason: resumeReason }),
              }),
            ]),
          );
          await executionPanel.screenshot({
            path: testInfo.outputPath('pj-auto-008-resumed-execution.png'),
          });
        } finally {
          await removeProject(owner.token, projectId);
        }
      },
    );

    test(
      localizedTitle(
        'PJ-AUTO-009 暂停后已领取的运行不能继续回报',
        'PJ-AUTO-009 a claimed run cannot report after automation is paused',
      ),
      async ({ page }, testInfo) => {
        if (!baseURL) throw new Error('PROJECT_BASE_URL is required');
        const owner = await registerUser(baseURL);
        let projectId: number | undefined;
        let agentTokenId: number | undefined;
        try {
          const created = await apiPost(
            baseURL,
            '/api/project/automation/create',
            { configuration: configuration() },
            owner.token,
          );
          expect(created.ret, created.msg).toBe(1);
          projectId = Number(created.data.id);
          const columnId = await firstColumnId(baseURL, owner.token, projectId);
          const taskName = '人工暂停后旧运行必须失效';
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
          const taskId = Number(task.data.id);
          const initial = await apiGet(baseURL, `/api/project/execution/one?task_id=${taskId}`, owner.token);
          expect(initial.ret, initial.msg).toBe(1);
          const requested = await apiPost(
            baseURL,
            '/api/project/execution/request',
            { task_id: taskId, revision: Number(initial.data.automation.revision) },
            owner.token,
          );
          expect(requested.ret, requested.msg).toBe(1);
          const runId = Number(requested.data.id);

          const token = await apiPost(
            baseURL,
            '/api/token/create',
            {
              name: `agent-pause-${Date.now() % 100000}`,
              project_ids: [projectId],
              scopes: ['agent_execution'],
            },
            owner.token,
          );
          expect(token.ret, token.msg).toBe(1);
          agentTokenId = Number(token.data.id);
          const identity = {
            client: 'tester-e2e',
            model: 'test-model',
            session_id: `session-${randomBytes(12).toString('hex')}`,
          };
          const claim = await signedAgentPost<{ run: { id: number; status: string }; run_secret: string }>(
            '/api/project/execution/claim',
            {
              task_id: taskId,
              run_id: runId,
              claim_id: `tester-pause-${randomBytes(12).toString('hex')}`,
              identity,
            },
            token.data.access_key,
            token.data.secret_key,
          );
          expect(claim.ret, claim.msg).toBe(1);
          expect(claim.data.run.status).toBe('running');

          await uiLogin(page, owner.email, owner.password);
          await page.goto(`/manage/project/${projectId}`, { waitUntil: 'domcontentloaded' });
          const taskRow = page.locator('.task-item').filter({ hasText: `#${taskId} ${taskName}` }).first();
          await expect(taskRow).toBeVisible({ timeout: 20_000 });
          await taskRow.locator('.item-title, .task-head').first().click();

          const taskModal = page.locator('.common-task-modal:visible');
          const executionPanel = taskModal.locator('.task-agent-execution');
          await expect(executionPanel).toBeVisible({ timeout: 15_000 });
          await expect(executionPanel.getByText('自动化已启用')).toBeVisible();
          await expect(executionPanel.locator('.run strong').filter({ hasText: `#${runId} · 执行中` })).toBeVisible();

          const pauseReason = '运行过程中由负责人要求人工接管';
          await executionPanel.getByRole('button', { name: '暂停自动化', exact: true }).click();
          const pauseDialog = page.locator('.ivu-modal-wrap:visible').last();
          const pauseConfirm = pauseDialog.getByRole('button', { name: '确认', exact: true });
          await expect(pauseConfirm).toBeDisabled();
          await pauseDialog.getByPlaceholder('操作理由').fill(pauseReason);
          const pauseResponsePromise = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith('/api/project/execution/pause'),
          );
          await pauseConfirm.click();
          const pauseResult = await (await pauseResponsePromise).json();
          expect(pauseResult.ret, pauseResult.msg).toBe(1);
          await expect(executionPanel.getByText('已暂停')).toBeVisible();

          const readExecution = () => apiGet(baseURL!, `/api/project/execution/one?task_id=${taskId}`, owner.token);
          const paused = await readExecution();
          expect(paused.ret, paused.msg).toBe(1);
          expect(paused.data.automation.paused).toBe(true);
          expect(Number(paused.data.automation.revision)).toBe(Number(initial.data.automation.revision) + 1);
          expect(paused.data.runs.find((run: { id: number }) => Number(run.id) === runId).status).toBe('cancelled');
          const clientPaused = await signedAgentGet<{
            automation: { paused: boolean; revision: number };
            runs: { id: number; status: string }[];
          }>(`/api/project/execution/one?task_id=${taskId}`, token.data.access_key, token.data.secret_key);
          expect(clientPaused.ret, clientPaused.msg).toBe(1);
          expect(clientPaused.data.automation.paused).toBe(true);
          expect(Number(clientPaused.data.automation.revision)).toBe(Number(paused.data.automation.revision));
          expect(clientPaused.data.runs.find((run) => Number(run.id) === runId)?.status).toBe('cancelled');
          expect(paused.data.events).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                kind: 'task.paused',
                payload: expect.objectContaining({ reason: pauseReason }),
              }),
            ]),
          );

          const staleReport = await signedAgentPost(
            '/api/project/execution/report',
            {
              task_id: taskId,
              run_id: runId,
              status: 'running',
              summary: '暂停后尝试继续回报',
              event_key: `tester-stale-${randomBytes(12).toString('hex')}`,
            },
            token.data.access_key,
            token.data.secret_key,
            { 'X-YY-Run-Secret': claim.data.run_secret },
          );
          expect(staleReport.ret).toBe(0);
          expect(staleReport.msg).toContain('执行身份已失效或未获授权');
          const afterRejectedReport = await readExecution();
          expect(
            afterRejectedReport.data.runs.find((run: { id: number }) => Number(run.id) === runId).status,
          ).toBe('cancelled');

          await executionPanel.screenshot({ path: testInfo.outputPath('pj-auto-009-active-run-paused.png') });
          await executionPanel.getByRole('button', { name: '恢复自动化', exact: true }).click();
          const resumeDialog = page.locator('.ivu-modal-wrap:visible').last();
          const resumeConfirm = resumeDialog.getByRole('button', { name: '确认', exact: true });
          await expect(resumeConfirm).toBeDisabled();
          await resumeDialog.getByPlaceholder('操作理由').fill('人工接管完成，允许创建新运行');
          const resumeResponsePromise = page.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              new URL(response.url()).pathname.endsWith('/api/project/execution/pause'),
          );
          await resumeConfirm.click();
          const resumeResult = await (await resumeResponsePromise).json();
          expect(resumeResult.ret, resumeResult.msg).toBe(1);
          await expect(executionPanel.getByText('自动化已启用')).toBeVisible();

          const resumed = await readExecution();
          expect(resumed.ret, resumed.msg).toBe(1);
          expect(resumed.data.automation.paused).toBe(false);
          expect(Number(resumed.data.automation.revision)).toBe(Number(initial.data.automation.revision) + 2);
          expect(
            resumed.data.runs.find((run: { id: number }) => Number(run.id) === runId).status,
          ).toBe('cancelled');
          const next = await apiPost(
            baseURL,
            '/api/project/execution/request',
            { task_id: taskId, revision: Number(resumed.data.automation.revision) },
            owner.token,
          );
          expect(next.ret, next.msg).toBe(1);
          expect(Number(next.data.id)).not.toBe(runId);
          expect(next.data.status).toBe('queued');
        } finally {
          try {
            const removedToken = agentTokenId
              ? await apiPost(baseURL, '/api/token/delete', { id: agentTokenId }, owner.token)
              : { ret: 1, msg: '未创建临时令牌' };
            expect(removedToken.ret, removedToken.msg).toBe(1);
          } finally {
            await removeProject(owner.token, projectId);
          }
        }
      },
    );
  },
);

/**
 * Project AI-team delivery templates and task confirmation gates.
 * Run against an isolated Project deployment that includes the delivery-gate migration.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { apiGet, apiPost, firstColumnId, registerUser, setProjectMembers, withDeadlockRetry } from '../helpers/api';

const baseURL = baseURLFor('project');

interface Gate {
  reviewer_id: number;
  revision: number;
  status: 'pending' | 'approved' | 'rejected';
  evidence: string;
}

interface Gates {
  solution?: Gate;
  deployment?: Gate;
  acceptance?: Gate;
}

async function removeProject(token: string, projectId: number | undefined): Promise<void> {
  if (projectId) {
    await withDeadlockRetry(() => apiGet(baseURL!, `/api/project/remove?project_id=${projectId}`, token));
  }
}

test.describe(localizedTitle('AI 小团队项目交付模板与任务关卡', 'AI team project delivery templates and task gates'), () => {
  test.skip(!baseURL, 'PROJECT_BASE_URL not configured');

  test(localizedTitle('【项目交付 / API】 PJ-157-001 完整模板初始化并持久化', 'PJ-157-001 initializes and persists a complete delivery template'), async () => {
    const owner = await registerUser(baseURL!);
    let projectId: number | undefined;
    try {
      const created = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/add', {
        name: `持续维护${Date.now() % 100000}`,
        template_id: 'continuous',
      }, owner.token));
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);

      const project = await apiGet(baseURL!, `/api/project/one?project_id=${projectId}`, owner.token);
      expect(project.ret).toBe(1);
      expect(project.data.template_config.id).toBe('continuous');
      expect(project.data.template_config.archive_condition).toContain('剩余任务');

      const flow = await apiGet(baseURL!, `/api/project/flow/list?project_id=${projectId}`, owner.token);
      expect(flow.ret).toBe(1);
      const states = flow.data[0].project_flow_item as Array<{ id: number; name: string; turns: number[] }>;
      expect(states.map((item: { name: string }) => item.name)).toEqual([
        '待处理', '进行中', '待验收', '已完成', '已取消', '阻塞',
      ]);
      const pending = states.find((item) => item.name === '待处理');
      expect(pending, 'the delivery workflow contains its initial state').toBeTruthy();
      const destinations = pending!.turns
        .filter((id) => Number(id) !== Number(pending!.id))
        .map((id) => states.find((item) => Number(item.id) === Number(id))?.name);
      expect(destinations.sort()).toEqual(['进行中', '已取消'].sort());

      const templates = await apiGet(baseURL!, `/api/project/task/template_list?project_id=${projectId}`, owner.token);
      expect(templates.ret).toBe(1);
      expect(templates.data).toHaveLength(1);
      expect(templates.data[0].is_default).toBe(1);
      expect(templates.data[0].content).toContain('完成标准');
    } finally {
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('【项目交付 / API】 PJ-157-002 关卡权限、修订与状态门禁', 'PJ-157-002 enforces reviewer permissions, revisions, and delivery gates'), async () => {
    const owner = await registerUser(baseURL!);
    const reviewer = await registerUser(baseURL!);
    const otherMember = await registerUser(baseURL!);
    let projectId: number | undefined;
    let targetProjectId: number | undefined;
    try {
      const created = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/add', {
        name: `关卡交付${Date.now() % 100000}`,
        template_id: 'continuous',
      }, owner.token));
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      await setProjectMembers(baseURL!, owner.token, projectId, [owner.userid, reviewer.userid, otherMember.userid]);
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      const task = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId,
        column_id: columnId,
        name: '具有确认关卡的交付任务',
        owner: [reviewer.userid],
      }, owner.token));
      expect(task.ret, task.msg).toBe(1);
      const taskId = Number(task.data.id);
      const flow = await apiGet(baseURL!, `/api/project/flow/list?project_id=${projectId}`, owner.token);
      expect(flow.ret).toBe(1);
      const states = flow.data[0].project_flow_item as Array<{ id: number; name: string }>;
      const stateId = (name: string) => Number(states.find((state) => state.name === name)?.id);

      const configured = await apiPost<Gates>(baseURL!, '/api/project/gates/save', {
        task_id: taskId, kind: 'solution', reviewer_id: reviewer.userid, revision: 0,
      }, owner.token);
      expect(configured.ret, configured.msg).toBe(1);
      expect(configured.data.solution?.status).toBe('pending');

      const beforeApproval = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('进行中'),
      }, owner.token);
      expect(beforeApproval.ret).toBe(0);
      expect(beforeApproval.msg).toContain('请先通过任务确认关卡');

      const targetProject = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/add', {
        name: `跨项目关卡${Date.now() % 100000}`,
        template_id: 'continuous',
      }, owner.token));
      expect(targetProject.ret, targetProject.msg).toBe(1);
      targetProjectId = Number(targetProject.data.id);
      const targetColumnId = await firstColumnId(baseURL!, owner.token, targetProjectId);
      const targetFlow = await apiGet(baseURL!, `/api/project/flow/list?project_id=${targetProjectId}`, owner.token);
      expect(targetFlow.ret).toBe(1);
      const targetStates = targetFlow.data[0].project_flow_item as Array<{ id: number; name: string }>;
      const targetProgressId = Number(targetStates.find((state) => state.name === '进行中')?.id);
      const crossProjectMove = await apiGet(
        baseURL!,
        `/api/project/task/move?task_id=${taskId}&project_id=${targetProjectId}&column_id=${targetColumnId}&flow_item_id=${targetProgressId}`,
        owner.token,
        { platform: 'web' },
      );
      expect(crossProjectMove.ret).toBe(0);
      expect(crossProjectMove.msg).toContain('请先通过任务确认关卡');

      const forbidden = await apiPost(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'solution', revision: 1, status: 'approved', evidence: '无权确认',
      }, otherMember.token);
      expect(forbidden.ret).toBe(0);
      expect(forbidden.msg).toContain('仅限关卡确认人');

      const approved = await apiPost<Gates>(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'solution', revision: 1, status: 'approved', evidence: '方案文档与依赖已评审',
      }, reviewer.token);
      expect(approved.ret, approved.msg).toBe(1);
      expect(approved.data.solution?.status).toBe('approved');

      const stale = await apiPost(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'solution', revision: 1, status: 'approved', evidence: '过期修订',
      }, owner.token);
      expect(stale.ret).toBe(0);
      expect(stale.msg).toContain('关卡已更新');

      const started = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('进行中'),
      }, reviewer.token);
      expect(started.ret, started.msg).toBe(1);

      const completedDirectly = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId,
        flow_item_id: stateId('已完成'),
        complete_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
      }, reviewer.token);
      expect(completedDirectly.ret).toBe(0);
      expect(completedDirectly.msg).toContain('不可流转到');

      const submitted = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('待验收'),
      }, reviewer.token);
      expect(submitted.ret, submitted.msg).toBe(1);

      for (const kind of ['deployment', 'acceptance'] as const) {
        const gate = await apiPost<Gates>(baseURL!, '/api/project/gates/save', {
          task_id: taskId, kind, reviewer_id: reviewer.userid, revision: 0,
        }, owner.token);
        expect(gate.ret, gate.msg).toBe(1);
      }

      const blockedAtDeployment = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('已完成'),
      }, owner.token);
      expect(blockedAtDeployment.ret).toBe(0);
      expect(blockedAtDeployment.data.gate_kind).toBe('deployment');

      const deployment = await apiPost<Gates>(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'deployment', revision: 1, status: 'approved', evidence: '隔离环境部署验证通过',
      }, reviewer.token);
      expect(deployment.ret, deployment.msg).toBe(1);

      const blockedAtAcceptance = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('已完成'),
      }, owner.token);
      expect(blockedAtAcceptance.ret).toBe(0);
      expect(blockedAtAcceptance.data.gate_kind).toBe('acceptance');

      const acceptance = await apiPost<Gates>(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'acceptance', revision: 1, status: 'approved', evidence: '验收标准逐项通过',
      }, reviewer.token);
      expect(acceptance.ret, acceptance.msg).toBe(1);

      const completed = await apiPost(baseURL!, '/api/project/task/update', {
        task_id: taskId, flow_item_id: stateId('已完成'),
      }, owner.token);
      expect(completed.ret, completed.msg).toBe(1);
      expect(completed.data.complete_at).toBeTruthy();
    } finally {
      await removeProject(owner.token, targetProjectId);
      await removeProject(owner.token, projectId);
    }
  });

  test(localizedTitle('【项目交付 / API】 PJ-157-003 重开任务后需要重新确认', 'PJ-157-003 requires renewed deployment and acceptance approvals after reopening'), async () => {
    const owner = await registerUser(baseURL!);
    const reviewer = await registerUser(baseURL!);
    let projectId: number | undefined;
    try {
      const created = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/add', {
        name: `重开复验${Date.now() % 100000}`,
        template_id: 'continuous',
      }, owner.token));
      expect(created.ret, created.msg).toBe(1);
      projectId = Number(created.data.id);
      await setProjectMembers(baseURL!, owner.token, projectId, [owner.userid, reviewer.userid]);
      const columnId = await firstColumnId(baseURL!, owner.token, projectId);
      const task = await withDeadlockRetry(() => apiPost(baseURL!, '/api/project/task/add', {
        project_id: projectId,
        column_id: columnId,
        name: '重新打开的交付任务',
        owner: [reviewer.userid],
      }, owner.token));
      expect(task.ret, task.msg).toBe(1);
      const taskId = Number(task.data.id);
      const flow = await apiGet(baseURL!, `/api/project/flow/list?project_id=${projectId}`, owner.token);
      expect(flow.ret).toBe(1);
      const states = flow.data[0].project_flow_item as Array<{ id: number; name: string }>;
      const stateId = (name: string) => Number(states.find((state) => state.name === name)?.id);

      const solution = await apiPost<Gates>(baseURL!, '/api/project/gates/save', {
        task_id: taskId, kind: 'solution', reviewer_id: reviewer.userid, revision: 0,
      }, owner.token);
      expect(solution.ret).toBe(1);
      const solutionApproved = await apiPost<Gates>(baseURL!, '/api/project/gates/decide', {
        task_id: taskId, kind: 'solution', revision: 1, status: 'approved', evidence: '方案通过',
      }, reviewer.token);
      expect(solutionApproved.ret).toBe(1);
      const started = await apiPost(baseURL!, '/api/project/task/update', { task_id: taskId, flow_item_id: stateId('进行中') }, reviewer.token);
      expect(started.ret, started.msg).toBe(1);
      const submitted = await apiPost(baseURL!, '/api/project/task/update', { task_id: taskId, flow_item_id: stateId('待验收') }, reviewer.token);
      expect(submitted.ret, submitted.msg).toBe(1);

      for (const kind of ['deployment', 'acceptance'] as const) {
        const configured = await apiPost<Gates>(baseURL!, '/api/project/gates/save', {
          task_id: taskId, kind, reviewer_id: reviewer.userid, revision: 0,
        }, owner.token);
        expect(configured.ret, configured.msg).toBe(1);
        const decided = await apiPost<Gates>(baseURL!, '/api/project/gates/decide', {
          task_id: taskId, kind, revision: 1, status: 'approved', evidence: `${kind} 初次通过`,
        }, reviewer.token);
        expect(decided.ret, decided.msg).toBe(1);
      }

      const completed = await apiPost(baseURL!, '/api/project/task/update', { task_id: taskId, flow_item_id: stateId('已完成') }, owner.token);
      expect(completed.ret, completed.msg).toBe(1);
      const reopened = await apiPost(baseURL!, '/api/project/task/update', { task_id: taskId, complete_at: false }, owner.token);
      expect(reopened.ret, reopened.msg).toBe(1);

      const gates = await apiGet<Gates>(baseURL!, `/api/project/gates/lists?task_id=${taskId}`, owner.token);
      expect(gates.ret).toBe(1);
      expect(gates.data.solution?.status).toBe('approved');
      expect(gates.data.deployment?.status).toBe('pending');
      expect(gates.data.acceptance?.status).toBe('pending');
    } finally {
      await removeProject(owner.token, projectId);
    }
  });
});

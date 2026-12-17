import { randomBytes } from 'node:crypto';
import { request } from '@playwright/test';
import { uiLogin } from '../helpers/session';
import { localizedTitle } from '../../../shared/title';
import { test as base, expect, baseURLFor, envFor } from '../fixtures';
import { apiGet, apiPost, createProject, loginPassword } from '../helpers/api';

const baseURL = baseURLFor('project');
const test = base.extend<{ admin: { url: string; email: string; token: string; userid: number } }>({
  admin: async ({}, use) => {
    const { PROJECT_TEST_MEMBER_EMAIL: email, PROJECT_TEST_MEMBER_PASSWORD: password } = envFor('project');
    base.skip(!baseURL, 'PROJECT_BASE_URL not configured');
    base.skip(process.env.TESTER_LOCAL_SOURCE_MODE !== '1', 'Admin cases require an isolated source-mode Project instance');
    if (!email || !password) throw new Error('Project administrator fixture is missing');
    const user = await loginPassword(baseURL!, email, password);
    expect(user.ret, 'Temporary Project admin can sign in with email and password').toBe(1);
    expect(typeof user.data?.token === 'string', 'Login returns a session token').toBe(true);
    expect(user.data.can_switch_admin).toBe(true);
    expect(user.data.admin_mode).toBe(false);
    const activated = await apiPost(baseURL!, '/api/adminmode/switch', { mode: 'admin' }, user.data.token);
    expect(activated.ret, activated.msg).toBe(1);
    try {
      await use({ url: baseURL!, email, token: user.data.token, userid: Number(user.data.userid) });
    } finally {
      await apiGet(baseURL!, '/api/users/logout', user.data.token);
    }
  },
});

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function member() {
  return {
    email: `pj_${randomBytes(6).toString('hex')}@e2e.local`,
    password: 'Aa1!' + randomBytes(8).toString('hex'),
    nickname: 'Tester member',
  };
}

function listMembers(admin: { url: string; token: string }, email: string) {
  const query = new URLSearchParams({
    'keys[key]': email,
    'keys[identity]': '',
    'keys[disable]': '',
    'keys[email_verity]': '',
    'keys[bot]': '',
  });
  return apiGet<{ data: { email: string; userid: number }[] }>(admin.url, '/api/users/lists?' + query, admin.token);
}

test(localizedTitle('【自动化访问令牌 / API】 PJ-123 令牌审计记录', 'PJ-123 automation token creation records an audit event'), async ({ admin }) => {
  const suffix = randomBytes(4).toString('hex');
  const project = await createProject(admin.url, admin.token, { name: 'Audit ' + suffix });
  const name = 'audit-' + suffix;
  const created = await apiPost(admin.url, '/api/token/create', {
    name, project_ids: [project.id], scopes: ['file_cabinet'],
  }, admin.token);
  expect(created.ret).toBe(1);
  const query = new URLSearchParams({
    action: 'token.create', result: 'success', userid: String(admin.userid),
  });
  const audits = await apiGet(admin.url, '/api/token/admin/audits?' + query, admin.token);
  expect(audits.ret).toBe(1);
  expect(audits.data.data).toEqual(expect.arrayContaining([
    expect.objectContaining({
      action: 'token.create', result: 'success', userid: admin.userid,
      token: expect.objectContaining({ name, id: created.data.id }),
    }),
  ]));
});

test(localizedTitle('【团队/会员管理(管理员) / API】 PJ-126 管理员获取会员列表', 'PJ-126 admin lists members'), async ({ admin }) => {
  const list = await listMembers(admin, admin.email);
  expect(list.ret).toBe(1);
  expect(list.data.data).toEqual(expect.arrayContaining([expect.objectContaining({ email: admin.email })]));
});

test(localizedTitle('【团队/会员管理(管理员) / API】 PJ-127 管理员创建用户', 'PJ-127 admin creates a user'), async ({ admin }) => {
  const account = member();
  const created = await apiPost(admin.url, '/api/users/createuser', account, admin.token);
  expect(created.ret).toBe(1);
  const list = await listMembers(admin, account.email);
  expect(list.ret).toBe(1);
  expect(list.data.data).toEqual([expect.objectContaining({ email: account.email, userid: created.data.userid })]);
});

test(localizedTitle('【团队/会员管理(管理员) / API】 PJ-128 管理员批量导入预览/导入', 'PJ-128 admin previews and imports members'), async ({ admin }) => {
  const account = member();
  const ctx = await request.newContext({ baseURL: admin.url, extraHTTPHeaders: { token: admin.token } });
  try {
    const response = await ctx.post('/api/users/import/preview', {
      multipart: {
        file: {
          name: 'members.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(`email,nickname,password\n${account.email},${account.nickname},${account.password}\n`),
        },
      },
    });
    expect(response.ok()).toBe(true);
    const preview = await response.json();
    expect(preview.ret).toBe(1);
    expect(preview.data.valid).toBe(1);
    expect(preview.data.rows.map(({ email, status }: { email: string; status: string }) => ({ email, status })))
      .toEqual([{ email: account.email, status: 'ok' }]);
    const before = await listMembers(admin, account.email);
    expect(before.ret).toBe(1);
    expect(before.data.data).toEqual([]);

    const imported = await apiPost(admin.url, '/api/users/import', { rows: preview.data.rows }, admin.token);
    expect(imported.ret).toBe(1);
    expect(imported.data).toMatchObject({ total: 1, success: 1, failed: [] });
    const after = await listMembers(admin, account.email);
    expect(after.ret).toBe(1);
    expect(after.data.data).toEqual([expect.objectContaining({ email: account.email })]);
  } finally {
    await ctx.dispose();
  }
});

test(localizedTitle('【团队/会员管理(管理员) / API】 PJ-129 部门列表增删改', 'PJ-129 admin creates, renames and deletes a department'), async ({ admin }) => {
  const suffix = randomBytes(4).toString('hex');
  const name = 'Team ' + suffix;
  const renamed = 'Group ' + suffix;
  const list = async () => {
    const result = await apiGet<{ id: number; name: string }[]>(admin.url, '/api/users/department/list', admin.token);
    expect(result.ret).toBe(1);
    return result.data;
  };
  const params = new URLSearchParams({ name, owner_userid: String(admin.userid) });
  const created = await apiGet(admin.url, '/api/users/department/add?' + params, admin.token);
  expect(created.ret).toBe(1);
  const department = (await list()).find((item) => item.name === name);
  if (!department) throw new Error('Created department did not appear in the list');
  params.set('id', String(department.id));
  params.set('name', renamed);
  const updated = await apiGet(admin.url, '/api/users/department/add?' + params, admin.token);
  expect(updated.ret).toBe(1);
  expect((await list()).find((item) => item.id === department.id)?.name).toBe(renamed);
  const removed = await apiGet(admin.url, '/api/users/department/del?id=' + department.id, admin.token);
  expect(removed.ret).toBe(1);
  expect((await list()).some((item) => item.id === department.id)).toBe(false);
});

type AdminSession = { url: string; token: string };

async function withSystemSettings(
  admin: AdminSession,
  use: (update: (fields: Record<string, string>) => Promise<void>) => Promise<void>,
) {
  const settings = await apiGet(admin.url, '/api/system/setting?type=all', admin.token);
  expect(settings.ret).toBe(1);
  const save = async (fields: Record<string, string>) => {
    const result = await apiPost(admin.url, '/api/system/setting?type=save',
      { ...settings.data, ...fields }, admin.token, { platform: 'web' });
    expect(result.ret, result.msg).toBe(1);
  };
  try {
    await use(save);
  } finally {
    await save({});
  }
}

test(localizedTitle('【鉴权与会话守卫 / API】 PJ-011 注册关闭/需邀请码校验', 'PJ-011 registration close/invite validation'), async ({ admin }) => {
  const { email, password } = member();
  const register = (invite: string) => apiPost(admin.url, '/api/users/login', { type: 'reg', email, password, invite });
  await withSystemSettings(admin, async update => {
    await update({ reg: 'close' });
    expect(await register('')).toMatchObject({ ret: 0, msg: '未开放注册' });
    const invitation = randomBytes(8).toString('hex');
    await update({ reg: 'invite', reg_invite: invitation });
    for (const invalid of ['', 'invalid']) {
      expect(await register(invalid)).toMatchObject({ ret: 0, msg: '请输入正确的邀请码' });
    }
    const accepted = await register(invitation);
    expect(accepted.ret, accepted.msg).toBe(1);
    expect(Number(accepted.data.userid)).toBeGreaterThan(0);
  });
});

test(localizedTitle('【项目成员与权限 / API】 PJ-089 部门只读视角查看项目', 'PJ-089 department read-only project view'), async ({ admin }) => {
  const owner = member();
  const created = await apiPost(admin.url, '/api/users/createuser', { ...owner, changepass: 0 }, admin.token);
  expect(created.ret, created.msg).toBe(1);
  const manager = await loginPassword(admin.url, owner.email, owner.password);
  expect(manager.ret, manager.msg).toBe(1);
  const name = 'Dept ' + randomBytes(4).toString('hex');
  const params = new URLSearchParams({ name, owner_userid: String(created.data.userid) });
  const added = await apiGet(admin.url, '/api/users/department/add?' + params, admin.token);
  expect(added.ret, added.msg).toBe(1);
  const departments = await apiGet<{ id: number; name: string }[]>(admin.url, '/api/users/department/list', admin.token);
  const department = departments.data.find(row => row.name === name);
  if (!department) throw new Error('Department missing from admin list');
  try {
    const account = member();
    const assigned = await apiPost(admin.url, '/api/users/createuser', {
      ...account, changepass: 0, department: [department.id],
    }, admin.token);
    expect(assigned.ret, assigned.msg).toBe(1);
    const staff = await loginPassword(admin.url, account.email, account.password);
    expect(staff.ret, staff.msg).toBe(1);
    const project = await createProject(admin.url, staff.data.token, { name });
    const path = '/api/project/one?project_id=' + project.id + '&department_owner_ids=' + department.id;
    await withSystemSettings(admin, async update => {
      await update({ department_owner_project_view: 'open' });
      const read = await apiGet(admin.url, path, manager.data.token);
      expect(read.ret, read.msg).toBe(1);
      expect(read.data).toMatchObject({ name, department_readonly: true });
      const write = await apiPost(admin.url, '/api/project/update',
        { project_id: project.id, name: name + ' edit' }, manager.data.token);
      expect(write).toMatchObject({ ret: -4001, msg: '项目不存在或不在成员列表内' });
      expect((await apiGet(admin.url, path, staff.data.token)).data.name).toBe(name);
    });
  } finally {
    const removed = await apiGet(admin.url, '/api/users/department/del?id=' + department.id, admin.token);
    expect(removed.ret, removed.msg).toBe(1);
  }
});

test(localizedTitle('PJ-302-001 成员角色和登录会话隔离', 'PJ-302-001 admin role and session isolation'), async ({ admin }) => {
  const account = member();
  const created = await apiPost(admin.url, '/api/users/createuser', { ...account, changepass: 0 }, admin.token);
  expect(created.ret, created.msg).toBe(1);
  const userid = created.data.userid;
  const role = (type: string) => apiPost(admin.url, '/api/users/operation', { userid, type }, admin.token);
  const switchMode = (token: string, mode: string) => apiPost(admin.url, '/api/adminmode/switch', { mode }, token);
  const check = async (token: string, eligible: boolean, active: boolean) => {
    const info = await apiGet(admin.url, '/api/users/info', token);
    expect(info.ret, info.msg).toBe(1);
    expect(info.data.userid).toBe(userid);
    expect(info.data.can_switch_admin).toBe(eligible);
    expect(info.data.admin_mode).toBe(active);
    expect(info.data.identity.includes('admin')).toBe(active);
    const list = await listMembers({ url: admin.url, token }, account.email);
    expect(list.ret, list.msg).toBe(active ? 1 : 0);
  };
  const login = async () => {
    const result = await loginPassword(admin.url, account.email, account.password);
    expect(result.ret, result.msg).toBe(1);
    expect(result.data.admin_mode).toBe(false);
    return result.data.token as string;
  };
  const a = await login();
  await check(a, false, false);
  expect((await switchMode(a, 'admin')).ret).toBe(0);
  expect((await role('setadmin')).ret).toBe(1);
  try {
    const b = await login();
    await check(a, true, false);
    expect((await switchMode(a, 'invalid')).ret).toBe(0);
    expect((await switchMode(a, 'admin')).ret).toBe(1);
    await check(a, true, true);
    await check(b, true, false);
    expect((await switchMode(a, 'user')).ret).toBe(1);
    await check(a, true, false);
    for (const token of [a, b]) expect((await switchMode(token, 'admin')).ret).toBe(1);
    expect((await role('clearadmin')).ret).toBe(1);
    for (const token of [a, b]) await check(token, false, false);
    expect((await role('setadmin')).ret).toBe(1);
    for (const token of [a, b]) await check(token, true, false);
  } finally {
    await role('clearadmin');
  }
});

test(localizedTitle('PJ-302-002 管理员交接保护', 'PJ-302-002 admin handover safeguards'), async ({ admin }) => {
  const operation = (userid: number, type: string) => apiPost(admin.url, '/api/users/operation', { userid, type }, admin.token);
  expect((await operation(admin.userid, 'clearadmin')).ret).toBe(0);
  const memberResult = await apiPost(admin.url, '/api/users/createuser', member(), admin.token);
  expect(memberResult.ret, memberResult.msg).toBe(1);
  const id = memberResult.data.userid;
  expect((await operation(id, 'settemp')).ret).toBe(1);
  expect((await operation(id, 'setadmin')).ret).toBe(0);
  expect((await operation(id, 'cleartemp')).ret).toBe(1);
  expect((await operation(id, 'setadmin')).ret).toBe(1);
  try {
    expect((await operation(id, 'settemp')).ret).toBe(0);
    const result = await apiPost(admin.url, '/api/users/operation', {
      userid: id, type: 'setdisable', disable_time: '2026-12-17 12:00:00',
    }, admin.token);
    expect(result.ret).toBe(0);
    expect(result.msg).toContain('取消该成员的管理员角色');
  } finally {
    await operation(id, 'clearadmin');
  }
});

test(localizedTitle('PJ-302-003 头像菜单切换', 'PJ-302-003 switch modes from the profile menu'), async ({ admin, page }) => {
  await uiLogin(page, admin.email, envFor('project').PROJECT_TEST_MEMBER_PASSWORD!);
  const profile = page.locator('.manage-box-title');
  const badge = profile.locator('.admin-mode-label');
  const settings = page.locator('.main-menu').getByText('系统设置', { exact: true });
  await profile.click();
  await expect(settings).toHaveCount(0);
  await page.getByText('切换到管理员模式', { exact: true }).click();
  await expect(badge).toHaveText('管理员模式');
  await profile.click();
  await expect(settings).toBeVisible();
  await page.getByText('切换到用户模式', { exact: true }).click();
  await expect(badge).toHaveCount(0);
  await profile.click();
  await expect(page.getByText('切换到管理员模式', { exact: true })).toBeVisible();
  await expect(settings).toHaveCount(0);
});

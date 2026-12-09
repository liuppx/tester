import { Wallet } from 'ethers';
import { apiContext } from '../../../shared/api';
import { localizedTitle } from '../../../shared/title';
import { baseURLFor, envFor, expect, test } from '../fixtures';
import { loginWithWallet } from '../helpers/auth';

const group = '/api/v1/public/personal/groups/default';
const connections = '/api/v1/public/personal/channels/connections';
const tokens = '/api/v1/public/token/';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test(localizedTitle(
  'PG-E2E-001 个人默认分组启停、令牌授权与目录恢复',
  'PG-E2E-001 personal group activation, token selection and catalog recovery',
), async ({ context, page }) => {
  const env = envFor('router');
  // eslint-disable-next-line playwright/no-skipped-test -- Creates an account in the disposable Router.
  test.skip(env.ROUTER_GROUP_ROUTE_E2E_ENABLED !== 'true', 'Requires isolated group routing fixture');
  const base = baseURLFor('router')!;
  expect(env.ROUTER_GROUP_ROUTE_E2E_DATABASE_DISPOSABLE).toBe('true');
  expect(base).toBe(env.ROUTER_GROUP_ROUTE_E2E_ALLOWED_ROUTER_URL);
  const user = await loginWithWallet(base, Wallet.createRandom().privateKey);
  const owner = await apiContext(base, { Authorization: `Bearer ${user.token}` });
  const model = 'e2e-private-model';
  let connectionId = '';
  let tokenId = '';
  try {
    const initial = await (await owner.get(group)).json();
    expect(initial.data).toEqual({ id: 'personal_default', enabled: false });
    const created = await (await owner.post(connections, { data: {
      name: 'Private E2E', protocol: 'openai', base_url: '',
      models: [model], api_key: 'fixture-key', status: 1,
    } })).json();
    expect(created.success, created.message).toBe(true);
    connectionId = created.data.id.trim();
    const request = { name: 'e2e-private', models: model, expired_time: -1, unlimited_request_count: true };
    const denied = await (await owner.post(tokens, { data: { ...request, group_route_order: ['personal_default'] } })).json();
    expect(denied.success).toBe(false);

    await context.addInitScript((profile) => {
      localStorage.setItem('user', JSON.stringify(profile));
      localStorage.setItem('i18nextLng', 'zh');
    }, { id: user.userId, username: 'personal-group-e2e', role: 1, token: user.token });
    await page.goto('/workspace/channels?tab=channels');
    const groupSwitch = page.getByRole('switch', { name: '启用个人默认分组' });
    await expect(groupSwitch).not.toBeChecked();
    await groupSwitch.click();
    await expect(groupSwitch).toBeChecked();
    await expect.poll(async () => (await (await owner.get(group)).json()).data.enabled).toBe(true);

    const omitted = await (await owner.post(tokens, { data: request })).json();
    expect(omitted.success).toBe(false);
    await page.goto('/workspace/token/add');
    const selectGroup = page.getByRole('switch', { name: '个人默认分组', exact: true });
    await expect(selectGroup).not.toBeChecked();
    await selectGroup.click();
    await page.getByRole('textbox', { name: '请输入名称' }).fill(request.name);
    const submission = page.waitForResponse((res) =>
      new URL(res.url()).pathname === tokens && res.request().method() === 'POST');
    await page.getByRole('button', { name: /确\s*认/ }).click();
    const issued = await (await submission).json();
    expect(issued.success, issued.message).toBe(true);
    tokenId = issued.data.id.trim();
    expect(issued.data.route_policy).toBe('group_order');
    const readModels = async () => {
      const response = await owner.get('/v1/models', { headers: { Authorization: `Bearer sk-${issued.data.key}` } });
      expect(response.status()).toBe(200);
      return (await response.json()).data.map((row: { id: string }) => row.id);
    };
    expect(await readModels()).toContain(model);
    await page.goto('/workspace/channels?tab=channels');
    await expect(groupSwitch).toBeChecked();
    await groupSwitch.click();
    await expect(groupSwitch).not.toBeChecked();
    expect(await readModels()).not.toContain(model);
    const saved = await (await owner.get(tokens + tokenId)).json();
    expect(saved.data.group_route_order).toEqual(['personal_default']);
    const renamed = await (await owner.put(tokens, { data: {
      id: tokenId, name: 'renamed while disabled', models: saved.data.models,
      expired_time: -1, unlimited_request_count: true,
    } })).json();
    expect(renamed.success, renamed.message).toBe(true);
    expect(renamed.data.group_route_order).toEqual(['personal_default']);
    expect((await (await owner.get(connections + '/' + connectionId)).json()).data.status).toBe(1);
    await groupSwitch.click();
    await expect(groupSwitch).toBeChecked();
    expect(await readModels()).toContain(model);
  } finally {
    if (tokenId) await owner.delete(tokens + tokenId);
    if (connectionId) await owner.delete(connections + '/' + connectionId);
    await owner.put(group, { data: { enabled: false } });
    await owner.dispose();
  }
});

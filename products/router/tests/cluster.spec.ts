import { randomBytes } from 'node:crypto';
import { Wallet } from 'ethers';
import { apiContext } from '../../../shared/api';
import { baseURLFor, expect, test } from '../fixtures';
import { successful } from '../helpers/test-channel';
import { responsesPath, withResponsesFixture } from '../helpers/responses-fixture';

const primary = baseURLFor('router');
const peer = process.env.ROUTER_PEER_BASE_URL;
const challengePath = '/api/v1/public/common/auth/challenge';
const verifyPath = '/api/v1/public/common/auth/verify';

test.beforeEach(() => {
  // eslint-disable-next-line playwright/no-skipped-test -- Artifact runs may provide only one API instance.
  test.skip(!peer, 'The two-instance source fixture is required');
  expect(primary).toBeTruthy();
  for (const url of [primary!, peer!]) {
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(url).hostname);
  }
  expect(new URL(peer!).origin).not.toBe(new URL(primary!).origin);
  expect(process.env.ROUTER_RESPONSES_E2E_DATABASE_DISPOSABLE).toBe('true');
});

test('RT-API-082 跨实例签发和消费钱包挑战', async () => {
  const wallet = Wallet.createRandom();
  const a = await apiContext(primary!);
  const b = await apiContext(peer!);
  try {
    const data = { address: wallet.address };
    const issue = async () => {
      const res = await a.post(challengePath, { data });
      expect(res.status()).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      return { ...data, message: body.data.message, nonce: body.data.nonce,
        signature: await wallet.signMessage(body.data.message) };
    };
    const first = await issue();
    const verified = await b.post(verifyPath, { data: first });
    expect(await verified.json()).toMatchObject({ success: true, data: { token: expect.any(String) } });
    const next = await issue();
    const results = await Promise.all([a, b].map(async (api) => {
      const res = await api.post(verifyPath, { data: next });
      expect(res.status()).toBe(200);
      return res.json();
    }));
    expect(results.filter(body => body.success)).toHaveLength(1);
    expect(results.find(body => !body.success)?.message).toContain('nonce 无效或已过期');
  } finally {
    await Promise.all([a.dispose(), b.dispose()]);
  }
});

test('RT-API-083 两个实例共享同一客户端的限流窗口', async () => {
  const bytes = randomBytes(2);
  const headers = { 'X-Forwarded-For': `198.19.${bytes[0]}.${bytes[1]}` };
  // The admission pair shares an isolated Redis database and a 20-request
  // window. Main instances serve unrelated login traffic during full runs.
  const first = process.env.ROUTER_ADMISSION_BASE_URL;
  const second = process.env.ROUTER_ADMISSION_PEER_BASE_URL;
  if (first || second || process.env.TESTER_LOCAL_SOURCE_MODE === '1') {
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    for (const url of [first!, second!]) {
      expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(url).hostname);
    }
    expect(new URL(first!).origin).not.toBe(new URL(second!).origin);
  }
  const a = await apiContext(first || primary!, headers);
  const b = await apiContext(second || peer!, headers);
  // Empty challenge requests exercise the limiter without creating accounts.
  const issue = (api: typeof a) => api.post(challengePath, { data: {} }).then(r => r.status());
  try {
    const codes = await Promise.all(Array.from({ length: 24 }, (_, i) => issue(i % 2 ? a : b)));
    expect(codes.filter(code => code === 200)).toHaveLength(20);
    expect(codes.filter(code => code === 429)).toHaveLength(4);
    await expect.poll(() => issue(b), { timeout: 6000 }).toBe(200);
  } finally {
    await Promise.all([a.dispose(), b.dispose()]);
  }
});

test('RT-E2E-011 分组优先级跨实例生效，Responses 续聊仍使用原上游', async () => {
  test.setTimeout(120_000);
  await withResponsesFixture(async ({ routerURL, key, model, upstream, preferBackup }) => {
    const headers = { Authorization: `Bearer ${key}` };
    const a = await apiContext(routerURL, headers);
    const b = await apiContext(peer!, headers);
    const body = { model, stream: true, store: false, input: 'Hello' };
    try {
      const first = await a.post(responsesPath, { data: body });
      expect(first.status()).toBe(200);
      const original = upstream.calls.at(-1)!;
      expect(original.channel).toBe('primary');
      const latestChannel = async () => {
        const res = await b.post(responsesPath, { data: body });
        return res.status() === 200 ? upstream.calls.at(-1)?.channel : res.status();
      };
      await expect.poll(latestChannel, { timeout: 6000 }).toBe('primary');
      await preferBackup();
      await expect.poll(latestChannel, { timeout: 6000 }).toBe('backup');
      const followup = await b.post(responsesPath, { data: { ...body, previous_response_id: original.responseID } });
      expect(followup.status()).toBe(200);
      expect(upstream.calls.at(-1)).toMatchObject({ channel: 'primary', body: { previous_response_id: original.responseID } });
      const item = { type: 'message', role: 'assistant', id: original.responseID.replace(/^resp_/, 'msg_'), content: [] };
      const byItem = await b.post(responsesPath, { data: { ...body, input: [item] } });
      expect(byItem.status()).toBe(200);
      expect(upstream.calls.at(-1)).toMatchObject({ channel: 'primary', body: { input: [item] } });
    } finally {
      await Promise.all([a.dispose(), b.dispose()]);
    }
  });
});

test('RT-E2E-012 从另一实例取消运行中的渠道任务', async () => {
  test.setTimeout(90_000);
  await withResponsesFixture(async ({ routerURL, primaryChannelID, adminToken, upstream }) => {
    const headers = { Authorization: `Bearer ${adminToken}` };
    const a = await apiContext(routerURL, headers);
    const b = await apiContext(peer!, headers);
    const probe = (api: typeof a) => api.post(`/api/v1/admin/channel/${primaryChannelID}/tests`, {
      data: { target_configs: [{ model: 'gpt-5.4', endpoint: responsesPath, is_stream: true }] },
    }).then(res => successful<{tasks: Array<{id: string}>}>(res, 'Submit probe'));
    try {
      upstream.setPrimaryBehavior('hold');
      const [first, second] = await Promise.all([probe(a), probe(b)]);
      const id = first.tasks[0]!.id;
      expect(second.tasks).toEqual([expect.objectContaining({ id })]);
      await expect.poll(() => upstream.calls.length).toBe(1);
      const path = `/api/v1/admin/tasks/${id}`;
      expect(await successful(await a.get(path), 'Read active probe')).toMatchObject({ status: 'running' });
      expect(await successful(await b.post(`${path}/cancel`), 'Cancel from peer')).toMatchObject({ cancel_requested: true });
      await expect.poll(async () => (await successful<{status: string}>(await a.get(path), 'Read probe')).status,
        { timeout: 20_000 }).toBe('canceled');
      expect(upstream.calls).toHaveLength(1);
    } finally {
      upstream.setPrimaryBehavior('normal');
      await Promise.all([a.dispose(), b.dispose()]);
    }
  });
});

test('RT-E2E-013 两实例合计五次临时失败后暂停同一端点', async () => {
  test.setTimeout(90_000);
  await withResponsesFixture(async ({ routerURL, primaryChannelID, adminToken, key, model, upstream }) => {
    const admin = await apiContext(routerURL, { Authorization: `Bearer ${adminToken}` });
    const [a, b] = await Promise.all([
      apiContext(routerURL, { Authorization: `Bearer ${key}` }),
      apiContext(peer!, { Authorization: `Bearer ${key}` }),
    ]);
    const input = { model, input: 'Hello', stream: true, store: false };
    const endpoints = async () => (await successful<{items: Array<{enabled: boolean; disabled_by?: string; disabled_reason?: string}>}>(
      await admin.get(`/api/v1/admin/channel/${primaryChannelID}/endpoints`), 'Read endpoint state')).items;
    try {
      await expect.poll(async () => {
        await b.post(responsesPath, { data: input });
        return upstream.calls.at(-1)?.channel;
      }, { timeout: 6000 }).toBe('primary');
      upstream.setPrimaryBehavior('unavailable');
      upstream.calls.length = 0;
      for (const api of [a, b, a, b]) await api.post(responsesPath, { data: input });
      expect(upstream.calls.filter(call => call.channel === 'primary')).toHaveLength(4);
      expect((await endpoints()).some(row => row.disabled_by === 'runtime')).toBe(false);
      await a.post(responsesPath, { data: input });
      await expect.poll(endpoints).toContainEqual(expect.objectContaining({
        enabled: false, disabled_by: 'runtime', disabled_reason: expect.stringContaining('失败 5 次'),
      }));
    } finally {
      await Promise.all([a.dispose(), b.dispose(), admin.dispose()]);
    }
  });
});

test('RT-E2E-014 跨实例汇总渠道成功率并从半开恢复', async () => {
  test.setTimeout(90_000);
  await withResponsesFixture(async ({ routerURL, primaryChannelID, backupChannelID, groupID, adminToken, key, model, upstream }) => {
    const admin = await apiContext(routerURL, { Authorization: `Bearer ${adminToken}` });
    const [a, b] = await Promise.all([
      apiContext(routerURL, { Authorization: `Bearer ${key}` }),
      apiContext(peer!, { Authorization: `Bearer ${key}` }),
    ]);
    const data = { model, input: 'Hello', stream: true, store: false };
    const status = async () => (await successful<{status: number}>(
      await admin.get(`/api/v1/admin/channel/${primaryChannelID}`), 'Read channel status')).status;
    try {
      await successful(await admin.put(`/api/v1/admin/group/${groupID}/channels`, {
        data: { channels: [{ id: primaryChannelID, bound: true, priority: 200 }, { id: backupChannelID, bound: false }] },
      }), 'Keep one eligible channel for half-open recovery');
      // The peer refreshes its route cache asynchronously. Its first successful
      // request is the first sample in the ten-request window.
      await expect.poll(async () => (await b.post(responsesPath, { data })).status(), { timeout: 6000 }).toBe(200);
      for (let i = 1; i < 10; i++) {
        const success = i % 2 === 0;
        upstream.setPrimaryBehavior(success ? 'normal' : 'unavailable');
        const res = await (success ? b : a).post(responsesPath, { data });
        expect(res.status()).toBe(success ? 200 : 503);
      }
      // Router may issue an automatic health probe while the metric window is
      // being updated. It is observable at the fixture, but it is not one of
      // the ten business requests in this scenario.
      expect(upstream.relayCalls.filter(call => call.channel === 'primary')).toHaveLength(10);
      await expect.poll(status).toBe(3);
      await expect.poll(status, { timeout: 9000 }).toBe(5);
      upstream.setPrimaryBehavior('normal');
      await expect.poll(async () => {
        const res = await b.post(responsesPath, { data });
        return res.status() === 200 ? status() : res.status();
      }, { timeout: 6000 }).toBe(1);
    } finally {
      await Promise.all([a.dispose(), b.dispose(), admin.dispose()]);
    }
  });
});

test('RT-E2E-015 删除渠道后跨实例取消探测并清理运行配置', async () => {
  test.setTimeout(90_000);
  await withResponsesFixture(
    async ({
      routerURL,
      primaryChannelID,
      backupChannelID,
      adminToken,
      upstream,
      channelRuntimeCounts,
    }) => {
      const headers = { Authorization: `Bearer ${adminToken}` };
      const a = await apiContext(routerURL, headers);
      const b = await apiContext(peer!, headers);
      const channelPath = `/api/v1/admin/channel/${primaryChannelID}`;
      const submit = async () =>
        successful<{ tasks: Array<{ id: string }> }>(
          await a.post(`${channelPath}/tests`, {
            data: {
              target_configs: [{ model: 'gpt-5.4', endpoint: responsesPath, is_stream: true }],
            },
          }),
          'Submit lifecycle probe',
        );
      const read = async (id: string) =>
        successful<{ status: string; result?: string }>(
          await a.get(`/api/v1/admin/tasks/${id}`),
          'Read lifecycle task',
        );
      try {
        const completed = (await submit()).tasks[0]!.id;
        await expect
          .poll(async () => (await read(completed)).status, { timeout: 20_000 })
          .toBe('succeeded');
        const history = await read(completed);
        const before = channelRuntimeCounts(primaryChannelID);
        expect(before['channel_model_endpoints']).toBeGreaterThan(0);
        expect(before['group_channels']).toBeGreaterThan(0);
        expect(before['group_model_channels']).toBeGreaterThan(0);
        expect(before['channel_model_availability']).toBe(1);
        const backup = channelRuntimeCounts(backupChannelID);
        expect(backup['channel_model_availability']).toBe(1);
        expect(backup['group_model_channels']).toBeGreaterThan(0);
        upstream.calls.length = 0;
        upstream.setPrimaryBehavior('hold');
        const running = (await submit()).tasks[0]!.id;
        await expect.poll(() => upstream.calls.length).toBe(1);
        expect((await read(running)).status).toBe('running');
        await successful(await b.delete(channelPath), 'Delete channel from peer');
        await expect
          .poll(async () => (await read(running)).status, { timeout: 20_000 })
          .toBe('canceled');
        expect(await read(completed)).toMatchObject({
          status: 'succeeded',
          result: history.result,
        });
        expect(Object.values(channelRuntimeCounts(primaryChannelID))).toEqual(Array(7).fill(0));
        expect(channelRuntimeCounts(backupChannelID)).toEqual(backup);
        await successful(await b.delete(channelPath), 'Repeat channel deletion');
        expect(upstream.calls).toHaveLength(1);
      } finally {
        upstream.setPrimaryBehavior('normal');
        await Promise.all([a.dispose(), b.dispose()]);
      }
    },
    { manualProbesOnly: true },
  );
});

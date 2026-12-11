import { randomBytes } from 'node:crypto';
import { Wallet } from 'ethers';
import { apiContext } from '../../../shared/api';
import { baseURLFor, expect, test } from '../fixtures';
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
  const a = await apiContext(primary!, headers);
  const b = await apiContext(peer!, headers);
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

/** Real Chat provider proxy requests and access-code checks. */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';

test.use({ trace: 'off' });

function skipNoService() {
  test.skip(!baseURLFor('chat'), 'CHAT_BASE_URL not configured');
}

type PublicConfig = {
  needCode?: boolean;
  hideUserApiKey?: boolean;
  [k: string]: unknown;
};

async function publicConfig(request: any): Promise<PublicConfig> {
  const res = await request.get('/api/config');
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as PublicConfig;
}

// CH-053 — unknown provider returns 404 with a precise error body.
test(localizedTitle("【Provider 代理 API / API】 CH-053 未知 provider 返回 404", "CH-053 unknown provider returns 404"), async ({ request }) => {
  skipNoService();
  const res = await request.post('/api/unknownvendor/v1/chat', {
    data: { hello: 'world' },
    headers: { 'Content-Type': 'application/json' },
  });
  expect(res.status()).toBe(404);
  const body = await res.json();
  expect(body).toEqual({ error: 'Unknown provider: unknownvendor' });
});

// CH-051 — the configured upstream returns an actual assistant message.
test(localizedTitle("【Provider 代理 API / API】 CH-051 OpenAI 兼容对话代理转发", "CH-051 OpenAI chat-completions returns a live reply"), async ({
  request,
}) => {
  skipNoService();
  test.skip(!process.env.OPENAI_API_KEY?.trim(), 'OPENAI_API_KEY required for live OpenAI proxy forwarding');
  const res = await request.post('/api/openai/v1/chat/completions', {
    data: { model: process.env.CHAT_OPENAI_MODEL || 'gpt-4o-mini', messages: [{ role: 'user', content: 'Reply with the word green.' }] },
    headers: { 'Content-Type': 'application/json' },
    failOnStatusCode: false,
  });
  expect(res.status(), 'Chat forwards to the configured OpenAI-compatible upstream').toBe(200);
  const body = await res.json();
  expect(body.choices?.[0]?.message?.role).toBe('assistant');
  expect(body.choices?.[0]?.message?.content).toMatch(/\bgreen\b/i);
});

// CH-052 — Anthropic messages proxy forwards the request and reports upstream auth failures.
test(localizedTitle("【Provider 代理 API / API】 CH-052 Anthropic 对话代理转发", "CH-052 Anthropic messages endpoint is a recognized provider route"), async ({
  request,
}) => {
  skipNoService();
  const hasKey = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  const res = await request.post('/api/anthropic/v1/messages', {
    data: {
      model: process.env.CHAT_ANTHROPIC_MODEL || 'claude-3-haiku',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with the word ready.' }],
    },
    headers: { 'Content-Type': 'application/json' },
    failOnStatusCode: false,
  });
  if (hasKey) {
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/event-stream');
    expect(await res.text()).toContain('ready');
    return;
  }
  expect(res.status()).toBe(401);
  expect(await res.text()).not.toContain('Unknown provider');
});

test.describe('access-code policy', () => {
  test.use({
    baseURL: process.env.CHAT_ACCESS_CODE_BASE_URL || baseURLFor('chat'),
  });

  test.beforeEach(async ({ request }) => {
    skipNoService();
    const cfg = await publicConfig(request);
    if (process.env.TESTER_LOCAL_SOURCE_MODE === '1') {
      expect(cfg.needCode, 'Source-mode Chat must provide an access-code instance').toBe(true);
    } else {
      test.skip(!cfg.needCode, 'Chat access-code policy is disabled');
    }
  });

  test(localizedTitle("【Provider 代理 API / API】 CH-054 需要访问码时缺码被拒", "CH-054 missing access code is rejected when CODE is configured"), async ({ request }) => {
    const res = await request.post('/api/openai/v1/chat/completions', {
      data: { model: process.env.CHAT_OPENAI_MODEL || 'gpt-4o-mini', messages: [] },
    });
    expect(res.status()).toBe(401);
    expect(await res.json()).toMatchObject({ error: true, msg: 'empty access code' });
  });

  test(localizedTitle("【Provider 代理 API / API】 CH-055 携带正确访问码放行", "CH-055 correct access code passes the auth gate"), async ({ request }) => {
    const code = process.env.CHAT_ACCESS_CODE?.trim();
    if (!code) throw new Error('CHAT_ACCESS_CODE is required for the configured Chat instance');
    const res = await request.post('/api/openai/v1/chat/completions', {
      data: { model: process.env.CHAT_OPENAI_MODEL || 'gpt-4o-mini', messages: [{ role: 'user', content: 'Reply with exactly the word blue.' }] },
      headers: { Authorization: `Bearer nk-${code}` },
    });
    expect(res.status()).toBe(200);
    const message = (await res.json()).choices?.[0]?.message;
    expect(message?.role).toBe('assistant');
    expect(message?.content?.trim()).toMatch(/^blue[.!]?$/i);
  });
});

// CH-056 — HIDE_USER_API_KEY rejects a user-supplied key.
test(localizedTitle("【Provider 代理 API / API】 CH-056 HIDE_USER_API_KEY 时拒绝自带 Key", "CH-056 user-supplied key rejected when HIDE_USER_API_KEY is on"), async ({ request }) => {
  skipNoService();
  const cfg = await publicConfig(request);
  test.skip(
    !cfg.hideUserApiKey,
    'HIDE_USER_API_KEY not enabled (hideUserApiKey=false) — cannot assert own-key rejection',
  );
  const res = await request.post('/api/openai/v1/chat/completions', {
    data: { model: 'gpt-4o-mini', messages: [] },
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer sk-user-own-key' },
    failOnStatusCode: false,
  });
  const body = await res.text();
  expect(res.status()).toBe(401);
  expect(body).toContain('not allowed to access with your own api key');
});

// CH-057 — no system key configured: request degrades to an upstream auth error
// rather than a local success. Without a key we can only assert the route is
// recognized (not unknown provider) and does not fabricate a success.
test(localizedTitle("【Provider 代理 API / API】 CH-057 未配置系统 Key 时的降级", "CH-057 no system key does not yield a fabricated success"), async ({ request }) => {
  skipNoService();
  const res = await request.post('/api/openai/v1/chat/completions', {
    data: { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'ping' }] },
    headers: { 'Content-Type': 'application/json' },
    failOnStatusCode: false,
  });
  // Recognized provider, and with no key it is never a 200 success.
  expect(res.status()).not.toBe(404);
  expect(res.ok()).toBeFalsy();
});

// CH-058 — GET /api/openai/v1/models proxies the upstream model list.
test(localizedTitle("【Provider 代理 API / API】 CH-058 GET /api/openai/v1/models 列出模型", "CH-058 GET models returns the live upstream catalog"), async ({ request }) => {
  skipNoService();
  test.skip(!process.env.OPENAI_API_KEY?.trim(), 'OPENAI_API_KEY required for live OpenAI model discovery');
  const res = await request.get('/api/openai/v1/models', { failOnStatusCode: false });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.data).toContainEqual(expect.objectContaining({ id: expect.any(String) }));
});

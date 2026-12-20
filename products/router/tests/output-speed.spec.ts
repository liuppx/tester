/* eslint-disable playwright/no-skipped-test -- Limited Router instances exist only in the isolated source fixture. */
import { localizedTitle } from '../../../shared/title';
import { expect, test } from '../fixtures';
import {
  responsesPath,
  withResponsesFixture,
  type StreamFixtureEndpoint,
} from '../helpers/responses-fixture';

const admissionA = process.env.ROUTER_ADMISSION_BASE_URL;
const admissionB = process.env.ROUTER_ADMISSION_PEER_BASE_URL;
type RequestEndpoint = StreamFixtureEndpoint | '/v1/completions';

interface ToolDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface ChoiceDelta {
  index?: number;
  text?: string;
  finish_reason?: string | null;
  logprobs?: unknown;
  delta?: {
    role?: string;
    content?: string;
    tool_calls?: ToolDelta[];
    function_call?: { name?: string; arguments?: string };
  };
}

interface StreamPayload {
  type?: string;
  sequence_number?: number;
  index?: number;
  delta?:
    | string
    | {
        type?: string;
        text?: string;
        thinking?: string;
        partial_json?: string;
        signature?: string;
      };
  choices?: ChoiceDelta[];
  usage?: unknown;
}

test.beforeEach(() => {
  test.skip(
    process.env.ROUTER_RESPONSES_E2E_ENABLED !== 'true' || !admissionA || !admissionB,
    'The isolated limited Router pair is required',
  );
  for (const url of [admissionA!, admissionB!]) {
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(url).hostname);
    expect(new URL(url).protocol).toBe('http:');
  }
  expect(new URL(admissionA!).origin).not.toBe(new URL(admissionB!).origin);
  test.setTimeout(90_000);
});

function requestBody(endpoint: RequestEndpoint, model: string, stream = true) {
  if (endpoint === responsesPath) return { model, input: 'output-speed-e2e', stream, store: false };
  if (endpoint === '/v1/completions')
    return { model, prompt: 'output-speed-e2e', stream, max_tokens: 1024 };
  return {
    model,
    messages: [{ role: 'user', content: 'output-speed-e2e' }],
    stream,
    max_tokens: 1024,
  };
}

async function postModel(
  baseURL: string,
  key: string,
  model: string,
  endpoint: RequestEndpoint = responsesPath,
  options: { stream?: boolean; signal?: AbortSignal } = {},
) {
  return fetch(new URL(endpoint, baseURL), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      ...(endpoint === '/v1/messages' ? { 'anthropic-version': '2023-06-01' } : {}),
    },
    body: JSON.stringify(requestBody(endpoint, model, options.stream ?? true)),
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(45_000)])
      : AbortSignal.timeout(45_000),
  });
}

async function readStream(
  baseURL: string,
  key: string,
  model: string,
  endpoint: StreamFixtureEndpoint = responsesPath,
) {
  const startedAt = Date.now();
  const response = await postModel(baseURL, key, model, endpoint);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('x-accel-buffering')).toBe('no');
  if (!response.body) throw new Error('Expected an SSE response body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: Array<{ eventName?: string; payload: StreamPayload; at: number }> = [];
  let doneEvent = false;
  let buffer = '';
  const parseEvents = () => {
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      const eventName = lines
        .find((line) => line.startsWith('event:'))
        ?.slice(6)
        .trim();
      const data = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      if (data === '[DONE]') {
        doneEvent = true;
        continue;
      }
      events.push({ eventName, payload: JSON.parse(data) as StreamPayload, at: Date.now() });
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      parseEvents();
    }
    buffer += decoder.decode();
    parseEvents();
    expect(buffer.trim()).toBe('');
    return { events, doneEvent, elapsedMs: Date.now() - startedAt };
  } finally {
    reader.releaseLock();
  }
}

const longText = (prefix: string, length = 32) =>
  Array.from({ length }, (_, index) => `${prefix}${index}`).join(' ');

test(
  localizedTitle(
    'RT-E2E-020 无 event 字段的 Responses 文本流仍然限速',
    'RT-E2E-020 data-only Responses streams remain speed limited',
  ),
  async () => {
    await withResponsesFixture(async ({ model, createToken, readConsumption, upstream }) => {
      const token = await createToken({ output_tps_limit: 16 });
      const text = longText('data');
      upstream.setPrimaryReply(text);
      upstream.setDataOnly(true);
      upstream.setMultilineData(true);
      const result = await readStream(admissionA!, token.key, model);
      const deltas = result.events.filter(
        ({ payload }) => payload.type === 'response.output_text.delta',
      );
      expect(deltas.length).toBeGreaterThan(1);
      expect(deltas.map(({ payload }) => payload.delta).join('')).toBe(text);
      expect(result.events.every(({ eventName }) => !eventName)).toBe(true);
      const sequences = result.events.map(({ payload }) => payload.sequence_number);
      expect(sequences).toEqual(sequences.map((_, index) => index));
      expect(result.events.at(-1)?.payload.type).toBe('response.completed');
      expect(result.doneEvent).toBe(true);
      expect(result.elapsedMs).toBeGreaterThan(1_500);
      expect(upstream.relayCalls).toHaveLength(1);
      await expect.poll(readConsumption).toEqual([
        expect.objectContaining({
          prompt_tokens: 4,
          completion_tokens: 2,
          billing_settlement_mode: 'usage_final',
          is_stream: true,
        }),
      ]);
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-021 Chat 工具调用限速后元数据与参数保持完整',
    'RT-E2E-021 throttled Chat tool calls preserve identities and arguments',
  ),
  async () => {
    await withResponsesFixture(
      async ({ endpoint, model, upstreamModel, createToken, readConsumption, upstream }) => {
        const token = await createToken({ output_tps_limit: 16 });
        const argument = JSON.stringify({ query: longText('tool') });
        const text = 'Tool lookup follows. ';
        upstream.setMultilineData(true);
        upstream.setPrimaryEvents([
          {
            id: 'chatcmpl-output-speed',
            object: 'chat.completion.chunk',
            created: 1,
            model: upstreamModel,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: text,
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_lookup',
                      type: 'function',
                      function: { name: 'lookup', arguments: argument },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
            usage: { prompt_tokens: 4, completion_tokens: 70, total_tokens: 74 },
          },
        ]);
        const result = await readStream(admissionA!, token.key, model, endpoint);
        let content = '';
        let toolID = '';
        let name = '';
        let argumentsText = '';
        let roleCount = 0;
        let typeCount = 0;
        let finishCount = 0;
        let usageCount = 0;
        const usageIndexes: number[] = [];
        const finishes: Array<{ index: number; reason: string }> = [];
        for (const [eventIndex, { payload }] of result.events.entries()) {
          if (payload.usage) {
            usageCount++;
            usageIndexes.push(eventIndex);
          }
          for (const choice of payload.choices ?? []) {
            content += choice.delta?.content ?? '';
            if (choice.delta?.role) roleCount++;
            if (choice.finish_reason) {
              finishCount++;
              finishes.push({ index: eventIndex, reason: choice.finish_reason });
            }
            for (const tool of choice.delta?.tool_calls ?? []) {
              expect(tool.index).toBe(0);
              toolID += tool.id ?? '';
              name += tool.function?.name ?? '';
              argumentsText += tool.function?.arguments ?? '';
              if (tool.type) typeCount++;
            }
          }
        }
        expect({ content, toolID, name, argumentsText }).toEqual({
          content: text,
          toolID: 'call_lookup',
          name: 'lookup',
          argumentsText: argument,
        });
        expect({ roleCount, typeCount, finishCount, usageCount }).toEqual({
          roleCount: 1,
          typeCount: 1,
          finishCount: 1,
          usageCount: 1,
        });
        expect(JSON.parse(argumentsText)).toEqual({ query: longText('tool') });
        expect(usageIndexes).toEqual([result.events.length - 1]);
        expect(finishes).toEqual([{ index: result.events.length - 1, reason: 'tool_calls' }]);
        expect(result.doneEvent).toBe(true);
        expect(result.elapsedMs).toBeGreaterThan(1_500);
        expect(upstream.relayCalls).toHaveLength(1);
        await expect.poll(readConsumption).toEqual([
          expect.objectContaining({
            prompt_tokens: 4,
            completion_tokens: 70,
            billing_settlement_mode: 'usage_final',
          }),
        ]);
      },
      { endpoint: '/v1/chat/completions' },
    );
  },
);

test(
  localizedTitle(
    'RT-E2E-022 旧 Completions 入口不误转发到 Chat',
    'RT-E2E-022 legacy Completions requests never fall back to Chat',
  ),
  async () => {
    await withResponsesFixture(
      async ({ model, createToken, upstream }) => {
        const token = await createToken({ output_tps_limit: 16 });
        for (const path of ['/v1/completions', '/api/v1/public/completions']) {
          const response = await fetch(new URL(path, admissionA!), {
            method: 'POST',
            headers: { authorization: `Bearer ${token.key}`, 'content-type': 'application/json' },
            body: JSON.stringify(requestBody('/v1/completions', model)),
          });
          expect(response.status).toBe(501);
          expect(await response.json()).toMatchObject({ error: { code: 'api_not_implemented' } });
        }
        expect(upstream.relayCalls).toHaveLength(0);
        const response = await postModel(admissionA!, token.key, model, '/v1/chat/completions');
        expect(response.status).toBe(200);
        await response.text();
        expect(upstream.relayCalls).toHaveLength(1);
      },
      { endpoint: '/v1/chat/completions' },
    );
  },
);

for (const dataOnly of [false, true]) {
  test(
    localizedTitle(
      `RT-E2E-023 Messages 推理与工具参数流受限且签名保留 · ${dataOnly ? 'data-only' : 'event'}`,
      `RT-E2E-023 Messages thinking and tool arguments are limited with signatures intact · ${dataOnly ? 'data-only' : 'event'}`,
    ),
    async () => {
      await withResponsesFixture(
        async ({ endpoint, model, upstreamModel, createToken, readConsumption, upstream }) => {
          const token = await createToken({ output_tps_limit: 16 });
          const thinking = longText('think', 24);
          const argument = JSON.stringify({ query: longText('input', 24) });
          upstream.setDataOnly(dataOnly);
          upstream.setMultilineData(true);
          upstream.setPrimaryEvents([
            {
              type: 'message_start',
              message: {
                id: 'msg-output-speed',
                type: 'message',
                role: 'assistant',
                model: upstreamModel,
                content: [],
                usage: { input_tokens: 4, output_tokens: 0 },
              },
            },
            {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'thinking', thinking: '' },
            },
            { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'signature_delta', signature: 'opaque-test-signature' },
            },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'content_block_start',
              index: 1,
              content_block: { type: 'tool_use', id: 'tool_lookup', name: 'lookup', input: {} },
            },
            {
              type: 'content_block_delta',
              index: 1,
              delta: { type: 'input_json_delta', partial_json: argument },
            },
            { type: 'content_block_stop', index: 1 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use' },
              usage: { output_tokens: 100 },
            },
            { type: 'message_stop' },
          ]);
          const result = await readStream(admissionA!, token.key, model, endpoint);
          const deltas = result.events.filter(
            ({ payload }) => payload.type === 'content_block_delta',
          );
          const thinkingDeltas = deltas.filter(
            ({ payload }) =>
              typeof payload.delta === 'object' && payload.delta.type === 'thinking_delta',
          );
          const toolDeltas = deltas.filter(
            ({ payload }) =>
              typeof payload.delta === 'object' && payload.delta.type === 'input_json_delta',
          );
          expect(thinkingDeltas.length).toBeGreaterThan(1);
          expect(toolDeltas.length).toBeGreaterThan(1);
          expect(
            thinkingDeltas
              .map(({ payload }) =>
                typeof payload.delta === 'object' ? payload.delta.thinking : '',
              )
              .join(''),
          ).toBe(thinking);
          expect(
            toolDeltas
              .map(({ payload }) =>
                typeof payload.delta === 'object' ? payload.delta.partial_json : '',
              )
              .join(''),
          ).toBe(argument);
          expect(thinkingDeltas.every(({ payload }) => payload.index === 0)).toBe(true);
          expect(toolDeltas.every(({ payload }) => payload.index === 1)).toBe(true);
          const signatures = deltas.filter(
            ({ payload }) =>
              typeof payload.delta === 'object' && payload.delta.type === 'signature_delta',
          );
          expect(signatures).toHaveLength(1);
          expect(signatures[0]?.payload.delta).toEqual({
            type: 'signature_delta',
            signature: 'opaque-test-signature',
          });
          expect(result.events.at(-1)?.payload.type).toBe('message_stop');
          expect(
            result.events.every(({ eventName }) => (dataOnly ? !eventName : Boolean(eventName))),
          ).toBe(true);
          expect(result.elapsedMs).toBeGreaterThan(2_500);
          expect(upstream.relayCalls).toHaveLength(1);
          await expect.poll(readConsumption).toEqual([
            expect.objectContaining({
              prompt_tokens: 4,
              completion_tokens: 100,
              billing_settlement_mode: 'usage_final',
            }),
          ]);
        },
        { endpoint: '/v1/messages' },
      );
    },
  );
}

test(
  localizedTitle(
    'RT-E2E-024 同一 Token 的并发输出跨实例共享速度',
    'RT-E2E-024 concurrent streams share one Token output budget across instances',
  ),
  async () => {
    await withResponsesFixture(async ({ model, createToken, upstream }) => {
      const token = await createToken({ output_tps_limit: 8 });
      const text = longText('shared', 24);
      upstream.setPrimaryReply(text);
      const started = Date.now();
      const results = await Promise.all([
        readStream(admissionA!, token.key, model),
        readStream(admissionB!, token.key, model),
      ]);
      for (const result of results) {
        expect(
          result.events
            .filter(({ payload }) => payload.type === 'response.output_text.delta')
            .map(({ payload }) => payload.delta)
            .join(''),
        ).toBe(text);
        expect(result.doneEvent).toBe(true);
      }
      // Each fixture text is at least 48 estimated output tokens. Independent
      // eight-TPS buckets would each finish near five seconds. The shared bucket
      // must account for both streams after its one-second initial burst.
      expect(Date.now() - started).toBeGreaterThan(9_000);
      expect(upstream.relayCalls).toHaveLength(2);
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-025 限速等待中断连立即释放并发槽位',
    'RT-E2E-025 disconnecting during throttling releases the concurrency slot',
  ),
  async () => {
    await withResponsesFixture(async ({ model, createToken, upstream }) => {
      const token = await createToken({ output_tps_limit: 4, concurrency_limit: 1 });
      upstream.setPrimaryReply(longText('disconnect', 64));
      const controller = new AbortController();
      const response = await postModel(admissionA!, token.key, model, responsesPath, {
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      if (!response.body) throw new Error('Expected an SSE response body');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let received = '';
      try {
        while (!received.includes('response.output_text.delta')) {
          const { done, value } = await reader.read();
          if (done) throw new Error('Stream ended before its first text delta');
          received += decoder.decode(value, { stream: true });
        }
      } finally {
        controller.abort();
        await reader.cancel().catch(() => undefined);
      }
      upstream.setPrimaryReply('ok');
      await expect
        .poll(
          async () => {
            const retried = await postModel(admissionB!, token.key, model);
            const status = retried.status;
            await retried.text();
            return status;
          },
          { timeout: 3_000, intervals: [50, 100, 200] },
        )
        .toBe(200);
      expect(upstream.relayCalls).toHaveLength(2);
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-026 极低 TPS 保留 Unicode 完整估算且不延迟非流式响应',
    'RT-E2E-026 tiny TPS accounts for Unicode and leaves non-streaming responses unchanged',
  ),
  async () => {
    await withResponsesFixture(async ({ model, createToken, upstream }) => {
      const token = await createToken({ output_tps_limit: 1 });
      upstream.setPrimaryReply('🌏');
      const result = await readStream(admissionA!, token.key, model);
      expect(
        result.events
          .filter(({ payload }) => payload.type === 'response.output_text.delta')
          .map(({ payload }) => payload.delta)
          .join(''),
      ).toBe('🌏');
      expect(result.doneEvent).toBe(true);
      expect(result.elapsedMs).toBeGreaterThan(800);

      const text = longText('nonstream', 128);
      upstream.setPrimaryReply(text);
      const started = Date.now();
      const nonstream = await postModel(admissionB!, token.key, model, responsesPath, {
        stream: false,
      });
      expect(nonstream.status).toBe(200);
      expect(nonstream.headers.get('content-type')).toContain('application/json');
      expect(await nonstream.json()).toMatchObject({
        status: 'completed',
        output: [{ content: [{ text }] }],
      });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(upstream.relayCalls).toHaveLength(2);
    });
  },
);

/* eslint-disable playwright/no-skipped-test -- The limited Router pair exists only in the isolated source fixture. */
import { apiContext } from '../../../shared/api';
import { localizedTitle } from '../../../shared/title';
import { expect, test } from '../fixtures';
import { responsesPath, withResponsesFixture } from '../helpers/responses-fixture';
import type { APIResponse } from '@playwright/test';

const admissionA = process.env.ROUTER_ADMISSION_BASE_URL;
const admissionB = process.env.ROUTER_ADMISSION_PEER_BASE_URL;

test.beforeEach(() => {
  test.skip(
    process.env.ROUTER_RESPONSES_E2E_ENABLED !== 'true' || !admissionA || !admissionB,
    'The isolated limited Router pair is required',
  );
  for (const url of [admissionA!, admissionB!]) {
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(url).hostname);
    expect(new URL(url).protocol).toBe('http:');
  }
  expect(new URL(admissionB!).origin).not.toBe(new URL(admissionA!).origin);
});

async function expectRateLimited(response: APIResponse) {
  expect(response.status()).toBe(429);
  expect(Number(response.headers()['retry-after'])).toBeGreaterThan(0);
  expect(await response.json()).toMatchObject({
    error: { type: 'rate_limit_error', code: 'rate_limit_exceeded' },
  });
}

function requestData(model: string, input: string) {
  return { model, input, stream: true, store: false };
}

test(
  localizedTitle(
    'RT-API-084 用户 RPM 跨 Token 和 Router 实例共享',
    'RT-API-084 user RPM is shared across tokens and Router instances',
  ),
  async () => {
    await withResponsesFixture(async ({ key, model, createToken, upstream }) => {
      const secondToken = await createToken();
      const thirdToken = await createToken();
      const fourthToken = await createToken();
      const firstKeyA = await apiContext(admissionA!, { Authorization: `Bearer ${key}` });
      const firstKeyB = await apiContext(admissionB!, { Authorization: `Bearer ${key}` });
      const secondKeyB = await apiContext(admissionB!, {
        Authorization: `Bearer ${secondToken.key}`,
      });
      const secondKeyA = await apiContext(admissionA!, {
        Authorization: `Bearer ${secondToken.key}`,
      });
      const thirdKeyA = await apiContext(admissionA!, {
        Authorization: `Bearer ${thirdToken.key}`,
      });
      const thirdKeyB = await apiContext(admissionB!, {
        Authorization: `Bearer ${thirdToken.key}`,
      });
      const fourthKeyA = await apiContext(admissionA!, {
        Authorization: `Bearer ${fourthToken.key}`,
      });
      try {
        const accepted = [
          await firstKeyA.post(responsesPath, { data: requestData(model, 'RT-API-084-a') }),
          await secondKeyB.post(responsesPath, { data: requestData(model, 'RT-API-084-b') }),
          await thirdKeyA.post(responsesPath, { data: requestData(model, 'RT-API-084-c') }),
          await firstKeyB.post(responsesPath, { data: requestData(model, 'RT-API-084-d') }),
          await secondKeyA.post(responsesPath, { data: requestData(model, 'RT-API-084-e') }),
          await thirdKeyB.post(responsesPath, { data: requestData(model, 'RT-API-084-f') }),
        ];
        expect(accepted.map((response) => response.status())).toEqual([
          200, 200, 200, 200, 200, 200,
        ]);
        await expect.poll(() => upstream.relayCalls.length).toBe(6);

        const upstreamCallsBeforeLimit = upstream.relayCalls.length;
        const limited = await fourthKeyA.post(responsesPath, {
          data: requestData(model, 'RT-API-084-over-limit'),
        });
        await expectRateLimited(limited);
        expect(upstream.relayCalls).toHaveLength(upstreamCallsBeforeLimit);
      } finally {
        await Promise.all([
          firstKeyA.dispose(),
          firstKeyB.dispose(),
          secondKeyA.dispose(),
          secondKeyB.dispose(),
          thirdKeyA.dispose(),
          thirdKeyB.dispose(),
          fourthKeyA.dispose(),
        ]);
      }
    });
  },
);

test(
  localizedTitle(
    'RT-API-085 Token RPM 可收紧并持久化',
    'RT-API-085 Token RPM can be tightened and persists',
  ),
  async () => {
    await withResponsesFixture(async ({ model, createToken, readToken, upstream }) => {
      const limitedToken = await createToken({ rpm_limit: 1 });
      const inheritedToken = await createToken();
      const raisedToken = await createToken({ rpm_limit: 10 });
      expect(await readToken(limitedToken.id)).toMatchObject({
        rpm_limit: 1,
        concurrency_limit: 0,
      });
      expect(await readToken(inheritedToken.id)).toMatchObject({
        rpm_limit: 0,
        concurrency_limit: 0,
      });
      expect(await readToken(raisedToken.id)).toMatchObject({
        rpm_limit: 10,
        concurrency_limit: 0,
      });

      const limitedAPI = await apiContext(admissionA!, {
        Authorization: `Bearer ${limitedToken.key}`,
      });
      const inheritedAPI = await apiContext(admissionB!, {
        Authorization: `Bearer ${inheritedToken.key}`,
      });
      const raisedAPI = await apiContext(admissionA!, {
        Authorization: `Bearer ${raisedToken.key}`,
      });
      try {
        const unsupported = await limitedAPI.get('/v1/files');
        expect(unsupported.status()).toBe(501);

        expect(
          (
            await limitedAPI.post(responsesPath, {
              data: requestData(model, 'RT-API-085-limited-first'),
            })
          ).status(),
        ).toBe(200);
        await expect.poll(() => upstream.relayCalls.length).toBe(1);
        const upstreamCallsBeforeLimit = upstream.relayCalls.length;
        await expectRateLimited(
          await limitedAPI.post(responsesPath, {
            data: requestData(model, 'RT-API-085-limited-second'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(upstreamCallsBeforeLimit);

        // Zero inherits the server ceiling of two requests per minute.
        expect(
          (
            await inheritedAPI.post(responsesPath, {
              data: requestData(model, 'RT-API-085-inherited-first'),
            })
          ).status(),
        ).toBe(200);
        await expect.poll(() => upstream.relayCalls.length).toBe(2);
        expect(
          (
            await inheritedAPI.post(responsesPath, {
              data: requestData(model, 'RT-API-085-inherited-second'),
            })
          ).status(),
        ).toBe(200);
        await expect.poll(() => upstream.relayCalls.length).toBe(3);
        const inheritedCallsBeforeLimit = upstream.relayCalls.length;
        await expectRateLimited(
          await inheritedAPI.post(responsesPath, {
            data: requestData(model, 'RT-API-085-inherited-third'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(inheritedCallsBeforeLimit);

        expect(
          (
            await raisedAPI.post(responsesPath, {
              data: requestData(model, 'RT-API-085-raised-first'),
            })
          ).status(),
        ).toBe(200);
        expect(
          (
            await raisedAPI.post(responsesPath, {
              data: requestData(model, 'RT-API-085-raised-second'),
            })
          ).status(),
        ).toBe(200);
        await expect.poll(() => upstream.relayCalls.length).toBe(5);
        const raisedCallsBeforeLimit = upstream.relayCalls.length;
        await expectRateLimited(
          await raisedAPI.post(responsesPath, {
            data: requestData(model, 'RT-API-085-raised-third'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(raisedCallsBeforeLimit);
      } finally {
        await Promise.all([limitedAPI.dispose(), inheritedAPI.dispose(), raisedAPI.dispose()]);
      }
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-016 Token 并发限制隔离且请求结束后释放',
    'RT-E2E-016 Token concurrency is isolated and released after completion',
  ),
  async () => {
    test.setTimeout(90_000);
    await withResponsesFixture(async ({ key, model, createToken, upstream }) => {
      const limitedToken = await createToken({ concurrency_limit: 1 });
      const limitedAPI = await apiContext(admissionB!, {
        Authorization: `Bearer ${limitedToken.key}`,
      });
      const independentAPI = await apiContext(admissionA!, { Authorization: `Bearer ${key}` });
      const pending: Array<Promise<APIResponse>> = [];
      try {
        upstream.holdRelayRequests();
        const first = limitedAPI.post(responsesPath, {
          data: requestData(model, 'RT-E2E-016-held'),
        });
        pending.push(first);
        await expect.poll(() => upstream.relayCalls.length).toBe(1);

        const countBeforeDenial = upstream.relayCalls.length;
        await expectRateLimited(
          await limitedAPI.post(responsesPath, {
            data: requestData(model, 'RT-E2E-016-same-token-denied'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(countBeforeDenial);

        const independent = independentAPI.post(responsesPath, {
          data: requestData(model, 'RT-E2E-016-other-token'),
        });
        pending.push(independent);
        await expect.poll(() => upstream.relayCalls.length).toBe(2);

        upstream.releaseHeldResponses();
        expect((await Promise.all(pending)).map((response) => response.status())).toEqual([
          200, 200,
        ]);
        upstream.setPrimaryBehavior('normal');
        expect(
          (
            await limitedAPI.post(responsesPath, {
              data: requestData(model, 'RT-E2E-016-slot-reused'),
            })
          ).status(),
        ).toBe(200);
        expect(upstream.relayCalls).toHaveLength(3);
      } finally {
        upstream.releaseHeldResponses();
        upstream.setPrimaryBehavior('normal');
        await Promise.allSettled(pending);
        await Promise.all([limitedAPI.dispose(), independentAPI.dispose()]);
      }
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-017 用户并发跨实例共享并为长请求续租',
    'RT-E2E-017 user concurrency is shared across instances and renewed for long requests',
  ),
  async () => {
    test.setTimeout(90_000);
    await withResponsesFixture(async ({ key, model, createToken, upstream }) => {
      const secondToken = await createToken();
      const firstAPI = await apiContext(admissionA!, { Authorization: `Bearer ${key}` });
      const secondAPI = await apiContext(admissionB!, {
        Authorization: `Bearer ${secondToken.key}`,
      });
      const pending: Array<Promise<APIResponse>> = [];
      try {
        upstream.holdRelayRequests();
        pending.push(
          firstAPI.post(responsesPath, { data: requestData(model, 'RT-E2E-017-held-a') }),
        );
        await expect.poll(() => upstream.relayCalls.length).toBe(1);
        pending.push(
          secondAPI.post(responsesPath, { data: requestData(model, 'RT-E2E-017-held-b') }),
        );
        await expect.poll(() => upstream.relayCalls.length).toBe(2);

        await expectRateLimited(
          await firstAPI.post(responsesPath, {
            data: requestData(model, 'RT-E2E-017-concurrency-denied'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(2);

        // The isolated instances use a six-second lease. Staying above the
        // limit beyond that TTL proves active requests renew their slots.
        await new Promise((resolve) => setTimeout(resolve, 8_000));
        await expectRateLimited(
          await secondAPI.post(responsesPath, {
            data: requestData(model, 'RT-E2E-017-renewal-denied'),
          }),
        );
        expect(upstream.relayCalls).toHaveLength(2);

        upstream.releaseHeldResponses();
        expect((await Promise.all(pending)).map((response) => response.status())).toEqual([
          200, 200,
        ]);
        upstream.setPrimaryBehavior('normal');
        expect(
          (
            await secondAPI.post(responsesPath, {
              data: requestData(model, 'RT-E2E-017-slot-reused'),
            })
          ).status(),
        ).toBe(200);
        expect(upstream.relayCalls).toHaveLength(3);
      } finally {
        upstream.releaseHeldResponses();
        upstream.setPrimaryBehavior('normal');
        await Promise.allSettled(pending);
        await Promise.all([firstAPI.dispose(), secondAPI.dispose()]);
      }
    });
  },
);

async function consumeResponsesStream(baseURL: string, key: string, model: string, prompt: string) {
  const startedAt = Date.now();
  const response = await fetch(new URL(responsesPath, baseURL), {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: prompt, stream: true, store: false }),
  });
  expect(response.status).toBe(200);
  if (!response.body) throw new Error('Expected a streaming response body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let output = '';
  const deltaTimes: number[] = [];
  const sequenceNumbers: number[] = [];
  const parseEvents = () => {
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? '';
    for (const event of events) {
      const eventName = event.match(/^event:\s*(.+)$/m)?.[1]?.trim();
      const dataLine = event.split(/\r?\n/).find((line) => line.startsWith('data: '));
      if (!dataLine) continue;
      const data = dataLine.slice('data: '.length);
      if (data === '[DONE]') continue;
      const payload = JSON.parse(data) as { delta?: string };
      const sequenceNumber = (payload as { sequence_number?: unknown }).sequence_number;
      if (typeof sequenceNumber === 'number') sequenceNumbers.push(sequenceNumber);
      if (eventName === 'response.output_text.delta') {
        output += payload.delta ?? '';
        deltaTimes.push(Date.now());
      }
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    parseEvents();
  }
  buffer += decoder.decode();
  parseEvents();
  return { elapsedMs: Date.now() - startedAt, output, deltaTimes, sequenceNumbers };
}

test(
  localizedTitle(
    'RT-E2E-018 Token 流式输出速度受限且大增量保持完整',
    'RT-E2E-018 Token streaming output speed is limited and large deltas remain complete',
  ),
  async () => {
    test.setTimeout(90_000);
    await withResponsesFixture(async ({ model, createToken, readToken, upstream }) => {
      const token = await createToken({ output_tps_limit: 16 });
      expect(await readToken(token.id)).toMatchObject({ output_tps_limit: 16 });
      const text = Array.from({ length: 32 }, (_, index) => `item${index}`).join(' ');
      upstream.setPrimaryReply(text);
      const result = await consumeResponsesStream(admissionA!, token.key, model, 'RT-E2E-018');
      expect(result.output).toBe(text);
      expect(result.deltaTimes.length).toBeGreaterThan(1);
      expect(result.sequenceNumbers.length).toBeGreaterThan(5);
      const firstSequenceNumber = result.sequenceNumbers[0] ?? 0;
      expect(result.sequenceNumbers).toEqual(
        result.sequenceNumbers.map((_, index) => firstSequenceNumber + index),
      );
      expect(result.elapsedMs).toBeGreaterThan(1_500);
      expect(upstream.relayCalls).toHaveLength(1);
    });
  },
);

test(
  localizedTitle(
    'RT-E2E-019 用户输出速度跨 Token 和 Router 实例共享',
    'RT-E2E-019 user output speed is shared across Tokens and Router instances',
  ),
  async () => {
    test.setTimeout(90_000);
    await withResponsesFixture(async ({ key, model, createToken, upstream }) => {
      const secondToken = await createToken();
      const text = Array.from({ length: 48 }, (_, index) => `shared${index}`).join(' ');
      upstream.setPrimaryReply(text);
      const startedAt = Date.now();
      const [first, second] = await Promise.all([
        consumeResponsesStream(admissionA!, key, model, 'RT-E2E-019-A'),
        consumeResponsesStream(admissionB!, secondToken.key, model, 'RT-E2E-019-B'),
      ]);
      const elapsedMs = Date.now() - startedAt;
      expect(first.output).toBe(text);
      expect(second.output).toBe(text);
      expect(first.deltaTimes.length + second.deltaTimes.length).toBeGreaterThan(4);
      // The two streams share one 24 TPS user bucket. Independent per-request
      // buckets would finish materially sooner for this controlled fixture.
      expect(elapsedMs).toBeGreaterThan(3_500);
      expect(upstream.relayCalls).toHaveLength(2);
    });
  },
);

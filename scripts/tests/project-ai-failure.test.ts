import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeProjectAIFailure } from '../../products/project/helpers/ai-failure';

const diagnostic = {
  id: 42,
  attempt: 1,
  failure_stage: 'transport',
  failure_code: 'request_failed',
  request_id: 'request-42',
  model_provider: 'openai',
  model: 'configured-model',
  http_status: null,
};

function payload(value: unknown) {
  return { ret: 0, data: { failure_diagnostics: value } };
}

function parse(summary: string) {
  return JSON.parse(summary.slice('Project AI diagnostics '.length));
}

test('correlates only current-response audit IDs without exporting audit bodies', async () => {
  const summary = await summarizeProjectAIFailure(payload([diagnostic]), async () => ({
    ret: 1,
    data: {
      items: [
        { id: 42, prompt: 'private audit prompt' },
        { id: 99, request_id: 'other request', api_key: 'private credential' },
      ],
    },
  }));
  assert.deepEqual(parse(summary), {
    diagnostics: [diagnostic],
    auditLookup: 'matched',
    auditRecordIds: [42],
  });
  assert.doesNotMatch(summary, /private|other request|api_key|prompt/);
});

test('bounds diagnostic fields and discards raw upstream payload and unknown values', async () => {
  const summary = await summarizeProjectAIFailure(
    payload([
      {
        ...diagnostic,
        failure_stage: 'private unknown stage',
        failure_code: 'private unknown code',
        request_id: 'r'.repeat(90),
        model_provider: 'p'.repeat(90),
        model: 'm'.repeat(300),
        http_status: '429',
        raw_response: 'private response',
        api_key: 'private key',
        response_usage: { total_tokens: 1000 },
      },
    ]),
    async () => ({ ret: 1, data: { items: [] } }),
  );
  const result = parse(summary);
  assert.equal(result.auditLookup, 'records_missing');
  assert.deepEqual(result.diagnostics, [
    {
      id: 42,
      attempt: 1,
      failure_stage: 'unknown',
      failure_code: 'unknown',
      request_id: 'r'.repeat(64),
      model_provider: 'p'.repeat(32),
      model: 'm'.repeat(191),
      http_status: null,
    },
  ]);
  assert.doesNotMatch(summary, /private|raw_response|api_key|response_usage|total_tokens/);
});

test('retains the original diagnostic when the authenticated lookup throws', async () => {
  const summary = await summarizeProjectAIFailure(payload([diagnostic]), async () => {
    throw new Error('private token and backend error');
  });
  assert.equal(parse(summary).auditLookup, 'unavailable');
  assert.deepEqual(parse(summary).diagnostics, [diagnostic]);
  assert.doesNotMatch(summary, /private token|backend error/);
});

test('supports preflight failures with no upstream request ID', async () => {
  const preflight = {
    ...diagnostic,
    request_id: null,
    model: null,
    model_provider: null,
    failure_stage: 'preflight',
    failure_code: 'provider_not_configured',
  };
  const summary = await summarizeProjectAIFailure(payload([preflight]), async () => ({
    ret: 1,
    data: { items: [{ id: 42 }] },
  }));
  assert.deepEqual(parse(summary).diagnostics, [preflight]);
  assert.equal(parse(summary).auditLookup, 'matched');
});

test('treats denied or malformed audit responses as unavailable without exporting their messages', async () => {
  for (const response of [
    { ret: 0, msg: 'private permission detail', data: { items: [{ id: 42 }] } },
    { ret: 1, data: { items: 'private malformed response' } },
    null,
  ]) {
    const summary = await summarizeProjectAIFailure(payload([diagnostic]), async () => response);
    assert.equal(parse(summary).auditLookup, 'unavailable');
    assert.deepEqual(parse(summary).auditRecordIds, []);
    assert.doesNotMatch(summary, /private|permission detail|malformed response/);
  }
});

test('accepts only HTTP status integers and normalizes optional metadata fields', async () => {
  const summary = await summarizeProjectAIFailure(
    payload([
      {
        ...diagnostic,
        request_id: '   ',
        model_provider: ['private model service'],
        model: ' configured-model ',
        http_status: 429,
      },
    ]),
    async () => ({ ret: 1, data: { items: [{ id: 42 }] } }),
  );
  assert.deepEqual(parse(summary).diagnostics, [
    {
      ...diagnostic,
      request_id: null,
      model_provider: null,
      http_status: 429,
    },
  ]);
});

test('ignores absent or malformed diagnostic data without reading unrelated audit records', async () => {
  let calls = 0;
  for (const value of [
    null,
    {},
    'private payload',
    [null, 'private payload'],
    [{ ...diagnostic, id: 0 }],
    [{ ...diagnostic, id: '42' }],
    [{ ...diagnostic, attempt: 4 }],
    [{ ...diagnostic, id: Number.MAX_SAFE_INTEGER + 1 }],
  ]) {
    const summary = await summarizeProjectAIFailure(payload(value), async () => {
      calls++;
    });
    assert.deepEqual(parse(summary), {
      diagnostics: [],
      auditLookup: 'diagnostics_missing',
      auditRecordIds: [],
    });
  }
  assert.equal(calls, 0);
});

test('limits a generation to three attempts and preserves strict audit ID matching', async () => {
  const summary = await summarizeProjectAIFailure(
    payload(
      [1, 2, 3, 4].map((attempt) => ({
        ...diagnostic,
        id: attempt,
        attempt,
      })),
    ),
    async () => ({
      ret: 1,
      data: { items: [{ id: 1 }, { id: 1 }, { id: '2' }, { id: 3 }, { id: 4 }] },
    }),
  );
  assert.equal(parse(summary).diagnostics.length, 3);
  assert.deepEqual(parse(summary).auditRecordIds, [1, 3]);
  assert.equal(parse(summary).auditLookup, 'records_missing');
});

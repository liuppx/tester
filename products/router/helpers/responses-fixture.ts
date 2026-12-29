import { execFileSync } from 'node:child_process';
import { isChannelVerification, publishTestChannel, successful } from './test-channel';
import { randomUUID } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { Wallet } from 'ethers';
import { apiContext } from '../../../shared/api';
import { activeTestEnv, baseURLFor, requireEnv } from '../../../shared/env';
import { loginWithWallet } from './auth';

export const responsesPath = '/v1/responses';
export type StreamFixtureEndpoint = typeof responsesPath | '/v1/chat/completions' | '/v1/messages';
type UpstreamChannel = 'primary' | 'backup';
const upstreamKeys: Record<UpstreamChannel, string> = {
  primary: 'sk-tester-responses-primary',
  backup: 'sk-tester-responses-backup',
};
export const firstReply = 'TESTER_RESPONSES_FIRST_REPLY';
export const backupReply = 'TESTER_RESPONSES_BACKUP_REPLY';

interface ResponsesFixtureRows {
  userID: string;
  packageID: string;
  groupID: string;
  channelIDs: string[];
}

interface ResponsesBody {
  model?: string;
  input?: unknown;
  previous_response_id?: string | null;
  stream?: boolean;
}

export async function listenLocal(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

function writeResponse(
  response: ServerResponse,
  model: string,
  id: string,
  text: string,
  options: {
    endpoint: StreamFixtureEndpoint;
    stream?: boolean;
    dataOnly?: boolean;
    multilineData?: boolean;
    events?: ReadonlyArray<Record<string, unknown>>;
  } = { endpoint: responsesPath },
) {
  const item = {
    type: 'message',
    id: `msg_${id}`,
    status: 'completed',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const result = {
    id: `resp_${id}`,
    object: 'response',
    created_at: 1,
    status: 'completed',
    model,
    output: [item],
    usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
  };
  const responseEvents: Array<Record<string, unknown>> = [
    {
      type: 'response.created',
      sequence_number: 0,
      response: { ...result, status: 'in_progress', output: [] },
    },
    {
      type: 'response.output_item.added',
      sequence_number: 1,
      output_index: 0,
      item: { ...item, content: [] },
    },
    {
      type: 'response.output_text.delta',
      sequence_number: 2,
      output_index: 0,
      content_index: 0,
      delta: text,
    },
    { type: 'response.output_item.done', sequence_number: 3, output_index: 0, item },
    { type: 'response.completed', sequence_number: 4, response: result },
  ];
  const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
  let completed: Record<string, unknown> = result;
  let events = responseEvents;
  if (options.endpoint === '/v1/chat/completions') {
    completed = {
      id: `chatcmpl_${id}`,
      object: 'chat.completion',
      created: 1,
      model,
      usage,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    };
    events = [
      {
        id: `chatcmpl_${id}`,
        object: 'chat.completion.chunk',
        created: 1,
        model,
        usage,
        choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      },
    ];
  } else if (options.endpoint === '/v1/messages') {
    completed = {
      id: `msg_${id}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 4, output_tokens: 2 },
    };
    events = [
      { type: 'message_start', message: { ...completed, content: [], stop_reason: null } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ];
  }
  if (options.stream === false) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(completed));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of options.events ?? events) {
    const eventField =
      typeof event.type === 'string' && !options.dataOnly ? `event: ${event.type}\n` : '';
    const data = JSON.stringify(event, null, options.multilineData ? 2 : undefined)
      .split('\n')
      .map((line) => `data:${options.multilineData ? '' : ' '}${line}`)
      .join('\n');
    response.write(`${eventField}${data}\n\n`);
  }
  response.end(options.endpoint === '/v1/messages' ? '' : 'data: [DONE]\n\n');
}

async function startUpstream(endpoint: StreamFixtureEndpoint, upstreamModel: string) {
  const calls: Array<{
    channel: UpstreamChannel;
    body: ResponsesBody;
    responseID: string;
    probe: boolean;
    endpoint: StreamFixtureEndpoint;
  }> = [];
  const heldResponses: Array<{
    response: ServerResponse;
    id: string;
    stream?: boolean;
    endpoint: StreamFixtureEndpoint;
  }> = [];
  let primaryExhausted = false;
  let primaryReply = firstReply;
  let primaryBehavior: 'normal' | 'hold' | 'hold-relay' | 'unavailable' = 'normal';
  let rejectedBackupItem: string | undefined;
  let primaryEvents: ReadonlyArray<Record<string, unknown>> | undefined;
  let dataOnly = false;
  let multilineData = false;
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          object: 'list',
          data: [{ id: upstreamModel }],
        }),
      );
      return;
    }
    if (request.method !== 'POST' || request.url !== endpoint) {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    let body: ResponsesBody;
    try {
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString()) as ResponsesBody;
    } catch {
      response.writeHead(400).end();
      return;
    }
    const auth = request.headers.authorization ?? `Bearer ${request.headers['x-api-key'] ?? ''}`;
    const channel =
      auth === `Bearer ${upstreamKeys.primary}`
        ? 'primary'
        : auth === `Bearer ${upstreamKeys.backup}`
          ? 'backup'
          : undefined;
    if (!channel || body.model !== upstreamModel) {
      response.writeHead(400).end('Unexpected upstream channel or model');
      return;
    }

    const id = randomUUID().replaceAll('-', '');
    const probe = isChannelVerification(request.headers['user-agent']);
    const requestedEndpoint = request.url as StreamFixtureEndpoint;
    calls.push({ channel, body, responseID: `resp_${id}`, probe, endpoint: requestedEndpoint });
    if (
      channel === 'primary' &&
      (primaryBehavior === 'hold' || (primaryBehavior === 'hold-relay' && !probe))
    ) {
      const pending = { response, id, stream: body.stream, endpoint: requestedEndpoint };
      heldResponses.push(pending);
      response.once('close', () => {
        const index = heldResponses.indexOf(pending);
        if (index >= 0) heldResponses.splice(index, 1);
      });
      return;
    }
    if (channel === 'primary' && primaryBehavior === 'unavailable') {
      response.writeHead(503, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: { type: 'server_error', message: 'Temporary upstream failure' },
        }),
      );
      return;
    }
    if (channel === 'primary' && primaryExhausted) {
      response.writeHead(429, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: {
            type: 'insufficient_quota',
            code: 'insufficient_quota',
            message: 'Test upstream quota exhausted',
          },
        }),
      );
      return;
    }
    if (
      channel === 'backup' &&
      rejectedBackupItem &&
      Array.isArray(body.input) &&
      body.input.some((item) => item?.id === rejectedBackupItem)
    ) {
      response.writeHead(400, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: {
            type: 'invalid_request_error',
            message: `Invalid 'input .id': '${rejectedBackupItem}'. Expected an ID that begins with 'ctc'.`,
          },
        }),
      );
      return;
    }
    writeResponse(response, upstreamModel, id, channel === 'primary' ? primaryReply : backupReply, {
      endpoint: requestedEndpoint,
      stream: body.stream,
      dataOnly: !probe && dataOnly,
      multilineData: !probe && multilineData,
      events: channel === 'primary' && !probe ? primaryEvents : undefined,
    });
  });
  const listener = await listenLocal(server);
  return {
    ...listener,
    calls,
    get relayCalls() {
      return calls.filter((call) => !call.probe);
    },
    setPrimaryBehavior: (value: typeof primaryBehavior) => {
      primaryBehavior = value;
    },
    setPrimaryReply: (value: string) => {
      primaryReply = value;
      primaryEvents = undefined;
    },
    setPrimaryEvents: (events: ReadonlyArray<Record<string, unknown>>) => {
      primaryEvents = events;
    },
    setDataOnly: (value: boolean) => {
      dataOnly = value;
    },
    setMultilineData: (value: boolean) => {
      multilineData = value;
    },
    holdRelayRequests: () => {
      primaryBehavior = 'hold-relay';
    },
    releaseHeldResponses: () => {
      const pending = heldResponses.splice(0);
      for (const { response, id, stream, endpoint } of pending) {
        if (!response.destroyed && !response.writableEnded)
          writeResponse(response, upstreamModel, id, firstReply, { endpoint, stream });
      }
    },
    rejectBackupItem: (id: string) => {
      rejectedBackupItem = id;
    },
    exhaustPrimary: () => {
      primaryExhausted = true;
    },
  };
}

export async function withResponsesFixture(
  run: (fixture: {
    routerURL: string;
    endpoint: StreamFixtureEndpoint;
    upstreamModel: string;
    model: string;
    key: string;
    preferBackup: () => Promise<void>;
    primaryChannelID: string;
    backupChannelID: string;
    groupID: string;
    adminToken: string;
    createToken: (limits?: {
      rpm_limit?: number;
      concurrency_limit?: number;
      output_tps_limit?: number;
    }) => Promise<{ id: string; key: string }>;
    readToken: (id: string) => Promise<{
      rpm_limit?: number;
      concurrency_limit?: number;
      output_tps_limit?: number;
    }>;
    readConsumption: () => Promise<
      Array<{
        prompt_tokens: number;
        completion_tokens: number;
        billing_settlement_mode: string;
        is_stream: boolean;
      }>
    >;
    channelRuntimeCounts: (channelID: string) => Record<string, number>;
    upstream: Awaited<ReturnType<typeof startUpstream>>;
  }) => Promise<void>,
  options: {
    manualProbesOnly?: boolean;
    endpoint?: StreamFixtureEndpoint;
    channelProtocol?: 'openai' | 'anthropic';
  } = {},
) {
  const routerURL = baseURLFor('router');
  if (!routerURL || (activeTestEnv !== 'test' && activeTestEnv !== 'local')) {
    throw new Error('Responses E2E requires TEST_ENV=test or local, and ROUTER_BASE_URL');
  }
  const env = process.env;
  const allowedURL = env['ROUTER_RESPONSES_E2E_ALLOWED_ROUTER_URL'] ?? '';
  const databaseEngine = env['ROUTER_RESPONSES_E2E_DB_ENGINE'];
  const databaseHost = env['ROUTER_RESPONSES_E2E_DB_HOST'];
  const databasePort = env['ROUTER_RESPONSES_E2E_DB_PORT'];
  const databaseName = env['ROUTER_RESPONSES_E2E_DB_NAME'] ?? '';
  const databaseUser = env['ROUTER_RESPONSES_E2E_DB_USER'];
  const databasePassword = env['ROUTER_RESPONSES_E2E_DB_PASSWORD'];
  if (
    env['ROUTER_RESPONSES_E2E_ENABLED'] !== 'true' ||
    env['ROUTER_RESPONSES_E2E_DATABASE_DISPOSABLE'] !== 'true' ||
    routerURL.replace(/\/+$/, '') !== allowedURL.replace(/\/+$/, '') ||
    !['mysql', 'postgres'].includes(databaseEngine ?? '') ||
    !['127.0.0.1', 'localhost', '::1'].includes(databaseHost ?? '') ||
    !(
      /^tester_router_responses_[a-f0-9]{8}$/.test(databaseName) ||
      (activeTestEnv === 'local' && /^tester_router_e2e_[a-f0-9]{8}$/.test(databaseName))
    ) ||
    !/^\d+$/.test(databasePort ?? '') ||
    !databaseUser ||
    !databasePassword
  ) {
    throw new Error(
      'Responses E2E requires explicit enablement and its exact disposable Router URL',
    );
  }
  const target = new URL(routerURL);
  if (
    !['127.0.0.1', 'localhost'].includes(target.hostname) ||
    target.protocol !== 'http:' ||
    target.pathname !== '/' ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    throw new Error('Responses E2E requires the HTTP origin of a local test Router');
  }

  function runFixtureSQL(...commands: string[]) {
    if (databaseEngine !== 'postgres') throw new Error('Runtime inspection requires PostgreSQL');
    return execFileSync(
      'psql',
      [
        '-X',
        '-qAt',
        '-F',
        '|',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        databaseHost!,
        '-p',
        databasePort!,
        '-U',
        databaseUser!,
        '-d',
        databaseName,
        ...commands.flatMap((command) => ['-c', command]),
      ],
      { env: disposablePostgresEnv(env), encoding: 'utf8', stdio: 'pipe' },
    );
  }

  const adminWallet = await loginWithWallet(routerURL, requireEnv('ROUTER_ADMIN_PRIVATE_KEY'));
  const userWallet = await loginWithWallet(routerURL, Wallet.createRandom().privateKey);
  const admin = await apiContext(routerURL, { Authorization: `Bearer ${adminWallet.token}` });
  const user = await apiContext(routerURL, { Authorization: `Bearer ${userWallet.token}` });
  const endpoint = options.endpoint ?? responsesPath;
  const provider = endpoint === '/v1/messages' ? 'anthropic' : 'openai';
  const upstreamModel = provider === 'anthropic' ? 'claude-sonnet-4-6' : 'gpt-5.4';
  const upstream = await startUpstream(endpoint, upstreamModel);
  const name = `tester-responses-${randomUUID().slice(0, 8)}`;
  const model = `${upstreamModel}-${name}`;
  const tokenIDs: string[] = [];
  const fixtureRows: ResponsesFixtureRows = {
    userID: userWallet.userId,
    packageID: '',
    groupID: '',
    channelIDs: [],
  };
  const cleanupErrors: string[] = [];
  const attemptCleanup = async (label: string, action: () => unknown | Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      cleanupErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  try {
    const bindings = [];
    for (const [channelName, priority] of [
      ['primary', 200],
      ['backup', 100],
    ] as const) {
      const channel = await successful<{ id: string }>(
        await admin.post('/api/v1/admin/channel/', {
          data: {
            name: `${name}-${channelName}`,
            key: upstreamKeys[channelName],
            base_url: upstream.url,
            protocol:
              options.channelProtocol ?? (endpoint === '/v1/messages' ? 'anthropic' : 'openai'),
            status: 1,
            priority,
          },
        }),
        'Create Responses channel',
      );
      fixtureRows.channelIDs.push(channel.id);
      await publishTestChannel(admin, channel.id, upstreamModel, model, endpoint, true, provider);
      if (options.manualProbesOnly) {
        // Seed the observation normally created by the periodic health scan.
        if (!/^[a-zA-Z0-9-]+$/.test(channel.id))
          throw new Error('Invalid disposable channel identity');
        runFixtureSQL(`INSERT INTO channel_model_availability
          (channel_id, model, upstream_model, state, checked_at, missing_since)
          SELECT channel_id, model, upstream_model, 'present', EXTRACT(EPOCH FROM now())::bigint, 0
          FROM channel_models WHERE channel_id = '${channel.id}' AND selected AND publish_enabled`);
      }
      bindings.push({
        model,
        channel_id: channel.id,
        upstream_model: upstreamModel,
        enabled: true,
        priority,
      });
    }

    const group = await successful<{ id: string }>(
      await admin.post('/api/v1/admin/group/', {
        data: {
          name,
          channel_ids: bindings.map((binding) => binding.channel_id),
          models: bindings,
        },
      }),
      'Create Responses group',
    );
    fixtureRows.groupID = group.id;
    await successful(
      await admin.put(
        `/api/v1/admin/group/${encodeURIComponent(group.id)}/models/${encodeURIComponent(model)}/pricing`,
        {
          data: {
            input_price: 1_000_000,
            output_price: 1_000_000,
            price_unit: 'per_1m_tokens',
            price_components: [],
          },
        },
      ),
      'Configure Responses group model price',
    );
    const servicePackage = await successful<{ id: string }>(
      await admin.post('/api/v1/admin/package/', {
        data: {
          name,
          group_id: group.id,
          package_type: 'yyc_quota',
          quota_metric: 'yyc',
          period_type: 'package_total',
          period_limit: 1000000000,
          daily_quota_limit: 1000000000,
          duration_days: 1,
          sale_price: 0,
          enabled: true,
          source: 'manual',
        },
      }),
      'Create Responses package',
    );
    fixtureRows.packageID = servicePackage.id;
    await successful(
      await admin.post(`/api/v1/admin/package/${servicePackage.id}/assign`, {
        data: { user_id: userWallet.userId, start_at: 0 },
      }),
      'Assign Responses package',
    );

    let tokenSequence = 0;
    const createToken = async (
      limits: {
        rpm_limit?: number;
        concurrency_limit?: number;
        output_tps_limit?: number;
      } = {},
    ) => {
      const created = await successful<{ id: string; key: string }>(
        await user.post('/api/v1/public/token/', {
          data: {
            name: `${name.slice(0, 22)}-${++tokenSequence}`,
            models: model,
            unlimited_quota: true,
            unlimited_request_count: true,
            expired_time: -1,
            ...limits,
          },
        }),
        'Create Responses API key',
      );
      tokenIDs.push(created.id);
      return created;
    };
    const readToken = async (id: string) =>
      successful<{ rpm_limit?: number; concurrency_limit?: number; output_tps_limit?: number }>(
        await user.get(`/api/v1/public/token/${id}`),
        'Read persisted Responses API key limits',
      );
    const token = await createToken();
    if (options.manualProbesOnly) {
      // Token creation requires an enabled model. Keep its bindings but exclude
      // this fixture from periodic Worker scans before taking runtime snapshots.
      await successful(
        await admin.put(`/api/v1/admin/group/${group.id}/models`, {
          data: { models: bindings.map((binding) => ({ ...binding, enabled: false })) },
        }),
        'Isolate manual channel probes',
      );
    }
    upstream.calls.length = 0;
    const preferBackup = async () => {
      await successful(
        await admin.put(`/api/v1/admin/group/${group.id}/channels`, {
          data: {
            channels: fixtureRows.channelIDs.map((id, i) => ({
              id,
              bound: true,
              priority: i === 0 ? 100 : 300,
            })),
          },
        }),
        'Change group channel priority',
      );
    };
    await run({
      routerURL,
      endpoint,
      upstreamModel,
      key: token.key,
      model,
      upstream,
      preferBackup,
      createToken,
      readToken,
      readConsumption: async () =>
        successful(
          await user.get(`/api/v1/public/log?type=2&model_name=${encodeURIComponent(model)}`),
          'Read stream consumption logs',
        ),
      primaryChannelID: fixtureRows.channelIDs[0]!,
      backupChannelID: fixtureRows.channelIDs[1]!,
      groupID: group.id,
      adminToken: adminWallet.token,
      channelRuntimeCounts: (channelID) => {
        if (!fixtureRows.channelIDs.includes(channelID))
          throw new Error('Unknown disposable channel');
        const tables = [
          'channel_models',
          'channel_model_price_components',
          'channel_model_endpoints',
          'channel_model_endpoint_policies',
          'channel_model_availability',
          'group_channels',
          'group_model_channels',
        ];
        const queries = tables
          .map(
            (table) =>
              `SELECT '${table}', count(*) FROM ${table} WHERE channel_id = '${channelID}'`,
          )
          .join(' UNION ALL ');
        if (!/^[a-zA-Z0-9-]+$/.test(channelID))
          throw new Error('Invalid disposable channel identity');
        // psql 14 only prints the last result of a multi-statement -c.
        const output = runFixtureSQL('BEGIN READ ONLY', queries, 'COMMIT');
        const counts: Record<string, number> = {};
        const missing = new Set(tables);
        for (const line of output.trimEnd().split(/\r?\n/)) {
          if (!line) continue;
          const [table, rawCount, extra] = line.split('|');
          if (!table || !missing.delete(table))
            throw new Error('Unexpected or duplicate table in Router runtime counts');
          const count = Number(rawCount);
          if (extra !== undefined || !/^\d+$/.test(rawCount ?? '') || !Number.isSafeInteger(count))
            throw new Error(`Invalid Router runtime count for ${table}`);
          counts[table] = count;
        }
        if (missing.size)
          throw new Error(`Missing Router runtime counts from psql for ${[...missing].join(', ')}`);
        return counts;
      },
    });
  } finally {
    for (const tokenID of tokenIDs) {
      await attemptCleanup(`delete Token ${tokenID}`, async () => {
        await successful(
          await user.delete(`/api/v1/public/token/${tokenID}/`),
          'Delete Responses API key',
        );
      });
    }
    await attemptCleanup('remove Responses subscription fixture', () =>
      cleanupResponsesSubscription(
        fixtureRows.userID,
        fixtureRows.packageID,
        fixtureRows.groupID,
        env,
      ),
    );
    if (fixtureRows.packageID) {
      await attemptCleanup(`delete package ${fixtureRows.packageID}`, async () => {
        await successful(
          await admin.delete(`/api/v1/admin/package/${fixtureRows.packageID}`),
          'Delete Responses package',
        );
      });
    }
    if (fixtureRows.groupID) {
      await attemptCleanup(`delete group ${fixtureRows.groupID}`, async () => {
        await successful(
          await admin.delete(`/api/v1/admin/group/${fixtureRows.groupID}`),
          'Delete Responses group',
        );
      });
    }
    for (const channelID of fixtureRows.channelIDs) {
      await attemptCleanup(`delete channel ${channelID}`, async () => {
        await successful(
          await admin.delete(`/api/v1/admin/channel/${channelID}`),
          'Delete Responses channel',
        );
      });
    }
    await Promise.all([
      attemptCleanup('dispose admin API context', () => admin.dispose()),
      attemptCleanup('dispose user API context', () => user.dispose()),
      attemptCleanup('close controlled upstream', () => upstream.close()),
    ]);
    if (cleanupErrors.length > 0) {
      throw new Error(`Responses fixture cleanup failed: ${cleanupErrors.join(' | ')}`);
    }
  }
}

function disposablePostgresEnv(env: NodeJS.ProcessEnv) {
  return {
    ...env,
    PGPASSWORD: env['ROUTER_RESPONSES_E2E_DB_PASSWORD'],
    PGGSSENCMODE: env['PGGSSENCMODE'] ?? 'disable',
  };
}

function cleanupResponsesSubscription(
  userID: string,
  packageID: string,
  groupID: string,
  env: NodeJS.ProcessEnv,
) {
  if (!packageID) return;
  const engine = env['ROUTER_RESPONSES_E2E_DB_ENGINE'];
  const host = env['ROUTER_RESPONSES_E2E_DB_HOST']!;
  const port = env['ROUTER_RESPONSES_E2E_DB_PORT']!;
  const database = env['ROUTER_RESPONSES_E2E_DB_NAME']!;
  const username = env['ROUTER_RESPONSES_E2E_DB_USER']!;
  const password = env['ROUTER_RESPONSES_E2E_DB_PASSWORD']!;
  if (!/^[a-zA-Z0-9-]+$/.test(userID) || !/^[a-zA-Z0-9-]+$/.test(packageID)) {
    throw new Error('Invalid disposable Responses subscription identity');
  }
  if (!/^[a-zA-Z0-9-]+$/.test(groupID)) {
    throw new Error('Invalid disposable Responses group identity');
  }
  if (engine === 'postgres') {
    const queries = [
      `UPDATE users SET "group" = '' WHERE id = '${userID}' AND "group" = '${groupID}'`,
      `UPDATE user_package_subscriptions SET status = 4 WHERE user_id = '${userID}' AND package_id = '${packageID}' AND status = 1`,
    ].join('; ');
    execFileSync(
      'psql',
      ['-X', '-q', '-h', host, '-p', port, '-U', username, '-d', database, '-c', queries],
      {
        env: disposablePostgresEnv(env),
        stdio: 'pipe',
      },
    );
    return;
  }
  const queries = [
    `UPDATE users SET \`group\` = '' WHERE id = '${userID}' AND \`group\` = '${groupID}'`,
    `UPDATE user_package_subscriptions SET status = 4 WHERE user_id = '${userID}' AND package_id = '${packageID}' AND status = 1`,
  ].join('; ');
  execFileSync(
    'mysql',
    [
      '--batch',
      '--skip-column-names',
      '-h',
      host,
      '-P',
      port,
      '-u',
      username,
      database,
      '-e',
      queries,
    ],
    {
      env: { ...process.env, MYSQL_PWD: password },
      stdio: 'pipe',
    },
  );
}

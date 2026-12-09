import type { APIRequestContext } from '@playwright/test';
import { envFor } from '../../../shared/env';
import { apiContext } from '../../../shared/api';
import { Wallet } from 'ethers';
import { loginWithWallet } from './auth';

export const PERSONAL_GROUP = '/api/v1/public/personal/groups/default';

export async function enableTestPersonalGroup(ctx: APIRequestContext) {
  const current = await (await ctx.get(PERSONAL_GROUP)).json();
  if (!current.success || typeof current.data?.enabled !== 'boolean') throw new Error('Could not read personal group');
  if (current.data.enabled) return false;
  const saved = await (await ctx.put(PERSONAL_GROUP, { data: { enabled: true } })).json();
  if (!saved.success || saved.data?.enabled !== true) throw new Error('Could not enable personal group');
  return true;
}

const USER_TOKEN = '/api/v1/public/token';
const PERSONAL_CONNECTIONS = '/api/v1/public/personal/channels/connections';

interface TokenEnvelope {
  success?: boolean;
  message?: string;
  data?: { id?: string | number; key?: string };
}

interface ConnectionEnvelope {
  success?: boolean;
  message?: string;
  data?: { id?: string };
}

export interface TestToken {
  id: string;
  key: string;
  name: string;
  ctx: APIRequestContext;
  cleanup: () => Promise<void>;
}

interface TestUpstream {
  baseURL: string;
  apiKey: string;
  model: string;
  additionalModels?: string[];
}

/**
 * Create an isolated token for E2E assertions. Live callers provide the BYOK
 * upstream. Token lifecycle callers can obtain an entitlement without inference.
 */
export async function createTestToken(baseURL: string, name: string, upstream?: TestUpstream, ownerAuthorization?: string): Promise<TestToken> {
  const authorization = ownerAuthorization ?? `Bearer ${(await loginWithWallet(baseURL, Wallet.createRandom().privateKey)).token}`;
  const ctx = await apiContext(baseURL, { Authorization: authorization });
  const models = upstream ? [upstream.model, ...(upstream.additionalModels ?? [])] : [];
  const tokenBody = {
    name,
    unlimited_quota: true,
    unlimited_request_count: true,
    expired_time: upstream ? Math.floor(Date.now() / 1000) + 3600 : -1,
    ...(upstream ? { route_policy: 'personal_only' } : {}),
    models: models.join(','),
  };
  let activatedGroup = false;
  let tokenId = '';
  let connectionId = '';

  try {
    const createToken = async (personal = false) => (await (
      await ctx.post(`${USER_TOKEN}/`, { data: personal ? { ...tokenBody, route_policy: 'personal_only' } : tokenBody })
    ).json()) as TokenEnvelope;
    let create = upstream ? undefined : await createToken();

    if (!create?.success || create.data?.id == null) {
      if (!upstream && create && !/暂无可用模型/.test(create.message ?? '')) {
        throw new Error(`could not create E2E token: ${create.message ?? 'unknown error'}`);
      }

      const fallbackModel = envFor('router')['ROUTER_PERSONAL_UPSTREAM_MODEL'] ?? 'gpt-4o-mini';
      const connection = (await (
        await ctx.post(PERSONAL_CONNECTIONS, {
          data: {
            name: `e2e-token-entitlement-${Date.now().toString(36)}`,
            protocol: 'openai',
            base_url: upstream?.baseURL ?? '',
            api_key: upstream?.apiKey ?? 'sk-e2e-test-only',
            models: upstream ? models : [fallbackModel],
            status: 1,
          },
        })
      ).json()) as ConnectionEnvelope;
      if (!connection.success || !connection.data?.id) {
        throw new Error(
          upstream ? 'Could not create the live BYOK connection' :
            `could not create temporary BYOK entitlement: ${connection.message ?? 'unknown error'}`,
        );
      }
      connectionId = connection.data.id.trim();

      activatedGroup = await enableTestPersonalGroup(ctx);
      create = await createToken(true);
    }

    if (create.data?.id != null) tokenId = String(create.data.id).trim();
    if (!create.success || !tokenId || !create.data?.key) {
      throw new Error(
        upstream ? 'Could not create a live Router token for the BYOK model' :
          `could not create E2E token after entitlement setup: ${create.message ?? 'missing token data'}`,
      );
    }
    const key = create.data.key;

    return {
      id: tokenId,
      key,
      name,
      ctx,
      cleanup: async () => {
        await ctx.delete(`${USER_TOKEN}/${tokenId}/`).catch(() => {});
        if (connectionId) {
          await ctx.delete(`${PERSONAL_CONNECTIONS}/${connectionId}`).catch(() => {});
        }
        if (activatedGroup) await ctx.put(PERSONAL_GROUP, { data: { enabled: false } });
        await ctx.dispose();
      },
    };
  } catch (error) {
    if (tokenId) await ctx.delete(`${USER_TOKEN}/${tokenId}/`).catch(() => {});
    if (connectionId) await ctx.delete(`${PERSONAL_CONNECTIONS}/${connectionId}`).catch(() => {});
    if (activatedGroup) await ctx.put(PERSONAL_GROUP, { data: { enabled: false } });
    await ctx.dispose();
    throw error;
  }
}

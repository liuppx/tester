/**
 * Project wallet-identity login through the real Wallet extension.
 *
 * This is deliberately gated to Tester local-source mode. The test creates a
 * disposable identity, links its real EVM account in the local Node issuer,
 * verifies an email through local SMTP/Mailpit, and then sends the resulting
 * signed Presentation to Project. It catches the regression where a valid
 * first identity login was rejected because Project required an existing
 * address binding.
 */
import { request } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { localizedTitle } from '../../../shared/title';
import { envFor, expect, test, baseURLFor } from '../fixtures';
import { apiGet, apiPost } from '../helpers/api';
import { loadWalletContext, teardownWalletContext } from '../../wallet/helpers/extension';
import { stubPublicEndpoints } from '../../wallet/helpers/network';
import {
  authorizeIdentityLogin,
  openIdentityLoginDapp,
  requestIdentityPresentation,
  serveIdentityLoginDapp,
} from '../../wallet/helpers/identity-login';
import { createAndUnlockWallet, sendSw } from '../../wallet/helpers/popup';
import { readMailpitCode } from '../../node/helpers/emailIdentity';

interface NodeEnvelope<T = unknown> {
  code: number;
  message?: string;
  data: T;
}

interface WalletAccount {
  address: string;
  chainKey?: string;
}

interface IdentityRecord {
  document?: {
    id?: string;
    walletIdentityId?: string;
    [key: string]: unknown;
  };
}

interface CredentialItem {
  type: string;
  credential: string;
  credentialId?: string;
}

function isLoopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname.toLowerCase());
}

async function nodePost<T>(
  context: Awaited<ReturnType<typeof request.newContext>>,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const response = await context.post(path, { data });
  const body = (await response.json()) as NodeEnvelope<T>;
  expect(response.ok(), `Node ${path} returned HTTP ${response.status()}`).toBe(true);
  expect(body.code, `Node ${path} failed: ${body.message || 'unknown error'}`).toBe(0);
  return body.data;
}

test.describe(
  localizedTitle(
    '【鉴权与会话守卫 / E2E local】钱包身份首次登录自动建号并可重复登录',
    'Project Wallet Identity first login provisions an account and remains idempotent',
  ),
  () => {
    test(
      localizedTitle(
        'PJ-142 首次 Wallet Identity 登录创建 Project 账号并在重复登录时复用',
        'PJ-142 first Wallet Identity login provisions Project and repeated login reuses it',
      ),
      async () => {
        test.setTimeout(180_000);
        test.skip(
          process.env.TESTER_LOCAL_SOURCE_MODE !== '1',
          'Requires Tester local-source mode with isolated Project and Node services',
        );
        test.skip(process.env.TEST_ENV !== 'local', 'Requires TEST_ENV=local');

        const projectURL = baseURLFor('project');
        const nodeEnv = envFor('node');
        const nodeURL = nodeEnv.NODE_API_URL ?? nodeEnv.baseURL;
        test.skip(!projectURL, 'PROJECT_BASE_URL is not configured');
        test.skip(!nodeURL, 'NODE_API_URL or NODE_BASE_URL is not configured');
        test.skip(
          !isLoopback(new URL(projectURL!).hostname) || !isLoopback(new URL(nodeURL!).hostname),
          'Project and Node must both use loopback URLs in this local E2E case',
        );

        const mailpitURL = (nodeEnv.MAILPIT_URL?.trim() || 'http://127.0.0.1:8025').replace(
          /\/+$/,
          '',
        );
        test.skip(
          !isLoopback(new URL(mailpitURL).hostname),
          'The local E2E case requires a loopback Mailpit URL',
        );

        const node = await request.newContext({ baseURL: nodeURL });
        let walletContext: Awaited<ReturnType<typeof loadWalletContext>> | undefined;
        try {
          const nodeHealth = await node.get('/api/v1/public/health').catch(() => null);
          test.skip(!nodeHealth?.ok(), 'Local Node API is unavailable');
          const mailpitHealth = await node.get(`${mailpitURL}/api/v1/info`).catch(() => null);
          test.skip(!mailpitHealth?.ok(), 'Local Mailpit is unavailable');

          walletContext = await loadWalletContext();
          await stubPublicEndpoints(walletContext.context);
          const password = `Project-e2e-${randomBytes(10).toString('hex')}`;
          const popup = await createAndUnlockWallet(
            walletContext.context,
            walletContext.extensionId,
            { password },
          );

          const current = await sendSw<{ account?: WalletAccount }>(popup, 'GET_CURRENT_ACCOUNT');
          const address = String(current.account?.address || '').toLowerCase();
          expect(address).toMatch(/^0x[\da-f]{40}$/);
          const account = {
            chainKey: current.account?.chainKey || 'eip155:1',
            address,
          };

          const identity = await sendSw<IdentityRecord>(popup, 'IDENTITY_CREATE', { password });
          const did = String(identity.document?.id || '');
          const identityId = String(identity.document?.walletIdentityId || '');
          expect(did).toMatch(/^did:yeying:wid_[A-Za-z0-9_-]{22,}$/);
          expect(identityId).toMatch(/^wid_[A-Za-z0-9_-]{22,}$/);
          expect(identity.document).toBeTruthy();

          const accountChallenge = await nodePost<{
            message: string;
            nonce: string;
            issuedAt: string;
            expiresAt: string;
          }>(node, '/api/v1/public/identity/account-links/challenge', {
            identity: did,
            account,
          });
          const signature = await sendSw<{
            success: boolean;
            signature?: string;
            error?: string;
          }>(popup, 'SIGN_MESSAGE', { message: accountChallenge.message, password });
          expect(signature.success, signature.error || 'Wallet account signing failed').toBe(true);
          expect(signature.signature).toBeTruthy();

          const linked = await nodePost<{ credential: CredentialItem }>(
            node,
            '/api/v1/public/identity/account-links/verify',
            {
              identityDocument: identity.document,
              identity: did,
              account,
              nonce: accountChallenge.nonce,
              issuedAt: accountChallenge.issuedAt,
              expiresAt: accountChallenge.expiresAt,
              accountSignature: signature.signature,
            },
          );
          expect(linked.credential.type).toBe('WalletAccountCredential');

          const email = `project-wallet-${randomBytes(8).toString('hex')}@example.test`;
          const username = `project_${randomBytes(5).toString('hex')}`;
          const verificationRequestedAt = Date.now();
          const verification = await nodePost<{
            verificationId: string;
          }>(node, '/api/v1/public/identity/verifications/request', {
            types: ['email', 'username', 'avatar'],
            identity: did,
            account,
            email,
            username,
            avatarUri: 'https://example.test/project-wallet-avatar.png',
          });
          const code = await readMailpitCode(node, mailpitURL, email, verificationRequestedAt);
          const confirmed = await nodePost<{ credentials: CredentialItem[] }>(
            node,
            '/api/v1/public/identity/verifications/confirm',
            {
              types: ['email', 'username', 'avatar'],
              verificationId: verification.verificationId,
              code,
            },
          );
          expect(confirmed.credentials.length).toBe(3);
          await sendSw(popup, 'IDENTITY_SAVE_CREDENTIALS', {
            identityId,
            credentials: [linked.credential, ...confirmed.credentials],
          });

          await serveIdentityLoginDapp(walletContext.context);
          const dapp = await openIdentityLoginDapp(walletContext.context);

          const loginOnce = async () => {
            const session = await apiPost(
              projectURL!,
              '/api/public/auth/identity/login/session',
              {},
            );
            expect(session.ret, `Project session failed: ${session.msg}`).toBe(1);
            const authorization = await authorizeIdentityLogin(
              walletContext!.context,
              walletContext!.extensionId,
              dapp,
              { scopes: session.data.scopes },
            );
            expect(
              authorization.result.success,
              authorization.result.error || 'Wallet identity permission request failed',
            ).toBe(true);
            const presentation = await requestIdentityPresentation(
              walletContext!.context,
              walletContext!.extensionId,
              dapp,
              {
                audience: session.data.audience,
                nonce: session.data.nonce,
                scopes: session.data.scopes,
              },
              { approve: false },
            );
            expect(
              presentation.result.success,
              presentation.result.error || 'Wallet identity Presentation failed',
            ).toBe(true);
            return apiPost(projectURL!, '/api/public/auth/identity/login/verify', {
              session_id: session.data.session_id,
              address,
              presentation: presentation.result.presentation,
            });
          };

          const first = await loginOnce();
          expect(first.ret, `first identity login failed: ${first.msg}`).toBe(1);
          expect(first.data.did).toBe(did);
          expect(first.data.walletAddress).toBe(address);
          expect(typeof first.data.token).toBe('string');
          const firstUser = await apiGet(projectURL!, '/api/users/info', first.data.token);
          expect(firstUser.ret).toBe(1);
          const firstWallet = await apiGet(projectURL!, '/api/public/auth/info', first.data.token);
          expect(firstWallet.ret).toBe(1);
          expect(firstWallet.data.address).toBe(address);

          const second = await loginOnce();
          expect(second.ret, `repeated identity login failed: ${second.msg}`).toBe(1);
          expect(second.data.did).toBe(did);
          expect(Number(second.data.userid)).toBe(Number(first.data.userid));
        } finally {
          if (walletContext) await teardownWalletContext(walletContext);
          await node.dispose();
        }
      },
    );
  },
);

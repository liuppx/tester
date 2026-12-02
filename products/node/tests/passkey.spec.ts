/**
 * node — identity Passkey registration request + confirm (ND-API-031).
 *
 * The passkey register/confirm loop is a real WebAuthn ceremony: register/request
 * authorizes the action with a self-asserted wallet-identity (same
 * `/identity/actions/challenge` → sign pattern as TOTP) and returns
 * `PublicKeyCredentialCreationOptions`; confirm runs the attestation through
 * `@simplewebauthn/server` `verifyRegistrationResponse`, which requires a
 * genuine authenticator response (origin `http://localhost:8100`, rpId
 * `localhost`, user-verified).
 *
 * We can't use physical hardware, but Chromium's CDP virtual authenticator
 * (`WebAuthn.addVirtualAuthenticator`) produces a real, verifiable `none`
 * attestation — exactly what a platform passkey emits. So we drive the full
 * loop: request (Node) → create credential (browser, virtual authenticator) →
 * confirm (Node) → list shows it → revoke (Node, authorized) tears it down.
 *
 * Contracts mirror node `src/routes/publicIdentityAuthorization.ts` +
 * `src/domain/service/identityAuthorization.ts`.
 */
import { localizedTitle } from '../../../shared/title';
import { withRegisteredPasskey } from '../helpers/passkey';

import { test, expect, baseURLFor, envFor } from '../fixtures';
import { apiContext } from '../../../shared/api';
import { makeSelfAssertedIdentity } from '../helpers/identity';

function skipIfNoService() {
  test.skip(!baseURLFor('node'), 'NODE_BASE_URL not configured');
}

test(localizedTitle("【身份能力(TOTP/Passkey/授权码) / API】 ND-API-031 Passkey 注册请求与确认", "ND-API-031 passkey register request → confirm → list → revoke"), async ({ page }) => {
  skipIfNoService();
  const env = envFor('node');
  const api = env['NODE_API_URL'] ?? env['baseURL']!;
  const baseURL = env['baseURL']!;
  const audience = new URL(api).origin;
  const id = makeSelfAssertedIdentity();

  // The browser page must live at the configured passkey origin so the
  // clientDataJSON origin matches the server's expectation.
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });

  const ctx = await apiContext(api);
  try {
    await withRegisteredPasskey(page, ctx, audience, id, async (credentialId, deviceName) => {
      const listRes = await ctx.post('/api/v1/public/identity/passkeys/list', {
        data: { identity: id.did },
      });
      expect(listRes.status()).toBe(200);
      const list = (await listRes.json()) as {
        data: { credentials: Array<{ credentialId: string; deviceName: string; revokedAt: string }> };
      };
      const hit = list.data.credentials.find((c) => c.credentialId === credentialId);
      expect(hit, 'registered credential appears in the list').toBeTruthy();
      expect(hit!.deviceName).toBe(deviceName);
      expect(hit!.revokedAt || '').toBe('');
    });
  } finally {
    await ctx.dispose();
  }
});

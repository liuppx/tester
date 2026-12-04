/// <reference lib="dom" />
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { SelfAssertedIdentity } from './identity';

/** Register a resident passkey and keep its Chromium authenticator available during use. */
export async function withRegisteredPasskey(
  page: Page, request: APIRequestContext, audience: string, identity: SelfAssertedIdentity,
  use: (credentialId: string, deviceName: string) => Promise<void>,
) {
  const client = await page.context().newCDPSession(page);
  const deviceName = 'e2e-passkey-' + Date.now();
  const identityFields = { identity: identity.did, identityDocument: identity.buildDocument(), audience };
  async function authorize(action: string, payload: Record<string, string>) {
    const result = await request.post('/api/v1/public/identity/actions/challenge', {
      data: { identity: identity.did, action, payload, audience },
    });
    expect(result.status()).toBe(200);
    const { challengeId, signingPayload } = (await result.json()).data;
    return { challengeId, signature: identity.sign(signingPayload) };
  }
  try {
    await client.send('WebAuthn.enable');
    await client.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      },
    });
    const register = await request.post('/api/v1/public/identity/passkeys/register/request', {
      data: { ...identityFields, deviceName, authorization: await authorize('identity.passkey.register', { deviceName }) },
    });
    expect(register.status()).toBe(200);
    const { passkeyRequest } = (await register.json()).data;
    const credential = await page.evaluate(async (options: PublicKeyCredentialCreationOptionsJSON) => {
      const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
      const result = await navigator.credentials.create({ publicKey });
      if (!(result instanceof PublicKeyCredential)) throw new Error('Browser did not create a passkey');
      return result.toJSON();
    }, passkeyRequest);
    const confirm = await request.post('/api/v1/public/identity/passkeys/register/confirm', {
      data: { identity: identity.did, deviceName, credential, requestId: passkeyRequest.requestId },
    });
    expect(confirm.status()).toBe(200);
    const { data } = await confirm.json();
    const credentialId: string = data.credentialId;
    try {
      expect(credentialId).toBeTruthy();
      expect(data.deviceName).toBe(deviceName);
      await use(credentialId, deviceName);
    } finally {
      const revoke = await request.post('/api/v1/public/identity/passkeys/revoke', {
        data: { ...identityFields, credentialId, authorization: await authorize('identity.passkey.revoke', { credentialId }) },
      });
      expect(revoke.status()).toBe(200);
      expect((await revoke.json()).data.revokedAt).toBeTruthy();
    }
  } finally {
    await client.detach();
  }
}

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { CDPSession, Page } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { loadWalletContext, teardownWalletContext } from '../helpers/extension';
import { stubPublicEndpoints } from '../helpers/network';
import { byId, createAndUnlockWallet, sendSw } from '../helpers/popup';

const ENDPOINT = 'https://node.yeying.pub';
const PASSWORD = 'Passkey-E2E-2026';
interface StoredPasskey {
  credentialId: string;
  deviceName: string;
  authenticatorAttachment?: string;
  transports: string[];
  createdAt: string;
  revokedAt?: string;
}
interface IdentityResult { document: { id: string } }
interface RegistrationRequest {
  identity: string;
  deviceName: string;
  authenticatorAttachment?: string;
  authorization: { challengeId: string; signature: string };
}
interface RegistrationConfirm {
  identity: string;
  requestId: string;
  deviceName: string;
  authenticatorAttachment?: string;
  credential: {
    id: string;
    response: { clientDataJSON: string; attestationObject: string; transports: string[] };
  };
}

async function addVirtualAuthenticator(cdp: CDPSession, transport: 'internal' | 'usb') {
  const result = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport,
      hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  return result.authenticatorId;
}

async function addPasskey(popup: Page, name: string) {
  await popup.locator('#addWalletIdentityPasskeyBtn').click();
  await popup.locator('#walletIdentityPasskeyDeviceNameInput').fill(name);
  await popup.locator('#registerWalletIdentityPasskeyBtn').click();
  await byId(popup, 'passwordPromptInput').fill(PASSWORD);
  await byId(popup, 'passwordPromptConfirm').click();
  await expect(popup.locator('#walletIdentityPasskeyPage')).toBeVisible();
  await expect(popup.locator('.identity-passkey-name', { hasText: name })).toBeVisible();
}

test(
  localizedTitle(
    '【钱包身份 / UI】 WL-ID-003 本机与外部通行密钥可同时登记并独立撤销',
    'WL-ID-003: register local and external passkeys and revoke them independently',
  ),
  async () => {
    const ctx = await loadWalletContext();
    const stored: StoredPasskey[] = [];
    const registerRequests: RegistrationRequest[] = [];
    const confirmations: RegistrationConfirm[] = [];
    const challenges = new Map<string, string>();
    let identityDid = '';
    try {
      await stubPublicEndpoints(ctx.context);
      // This fixture checks the client protocol. It does not replace Node's
      // production WebAuthn attestation and action-authorization verification.
      await ctx.context.route(`${ENDPOINT}/api/v1/public/identity/**`, async route => {
        const path = new URL(route.request().url()).pathname;
        const body = route.request().postDataJSON();
        let data: unknown;
        if (path.endsWith('/actions/challenge')) {
          assert.equal(body.identity, identityDid);
          data = { signingPayload: {
            challengeId: randomBytes(16).toString('hex'), identity: identityDid,
            action: body.action, audience: ENDPOINT, payload: body.payload,
          } };
        } else if (path.endsWith('/passkeys/register/request')) {
          const request = body as RegistrationRequest;
          assert.equal(request.identity, identityDid);
          assert.match(request.authorization.signature, /^[A-Za-z0-9_-]{86}$/);
          assert.equal(Object.hasOwn(request, 'authenticatorAttachment'), false);
          registerRequests.push(request);
          const requestId = randomBytes(16).toString('hex');
          const challenge = randomBytes(32).toString('base64url');
          challenges.set(requestId, challenge);
          data = { passkeyRequest: {
            requestId, challenge,
            rp: { id: 'node.yeying.pub', name: 'Wallet isolated passkey test' },
            user: { id: Buffer.from(identityDid).toString('base64url'), name: identityDid, displayName: 'Isolated Wallet identity' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            timeout: 15_000, attestation: 'none',
            authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
            excludeCredentials: stored.filter(item => !item.revokedAt).map(item => ({
              id: item.credentialId, type: 'public-key', transports: item.transports,
            })),
          } };
        } else if (path.endsWith('/passkeys/register/confirm')) {
          const confirm = body as RegistrationConfirm;
          assert.equal(confirm.identity, identityDid);
          const clientData = JSON.parse(Buffer.from(confirm.credential.response.clientDataJSON, 'base64url').toString());
          assert.equal(clientData.type, 'webauthn.create');
          assert.equal(clientData.challenge, challenges.get(confirm.requestId));
          assert.equal(clientData.origin, `chrome-extension://${ctx.extensionId}`);
          assert.ok(Buffer.from(confirm.credential.response.attestationObject, 'base64url').length > 100);
          assert.equal(stored.some(item => item.credentialId === confirm.credential.id), false);
          confirmations.push(confirm);
          const row = {
            credentialId: confirm.credential.id,
            deviceName: confirm.deviceName,
            authenticatorAttachment: confirm.authenticatorAttachment,
            transports: confirm.credential.response.transports,
            createdAt: new Date().toISOString(),
          };
          stored.push(row);
          challenges.delete(confirm.requestId);
          data = row;
        } else if (path.endsWith('/passkeys/list')) {
          assert.equal(body.identity, identityDid);
          data = { credentials: stored };
        } else if (path.endsWith('/passkeys/revoke')) {
          assert.equal(body.identity, identityDid);
          assert.match(body.authorization.signature, /^[A-Za-z0-9_-]{86}$/);
          const row = stored.find(item => item.credentialId === body.credentialId);
          assert.ok(row);
          row.revokedAt = new Date().toISOString();
          data = {};
        } else if (path.endsWith('/totp/get')) {
          data = {};
        } else {
          throw new Error(`Unexpected identity request ${path}`);
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });
      });
      const popup = await createAndUnlockWallet(ctx.context, ctx.extensionId, { password: PASSWORD });
      const identity = await sendSw<IdentityResult>(popup, 'IDENTITY_CREATE', { password: PASSWORD });
      expect(identity.document.id).toMatch(/^did:/);
      identityDid = identity.document.id;
      // Enter this isolated management flow without exercising email verification.
      await popup.locator('#manageWalletIdentityPasskeysBtn').dispatchEvent('click');
      await expect(popup.locator('#walletIdentityPasskeyPage')).toBeVisible();

      const cdp = await ctx.context.newCDPSession(popup);
      await cdp.send('WebAuthn.enable');
      const localId = await addVirtualAuthenticator(cdp, 'internal');
      await addPasskey(popup, 'Local test passkey');
      expect(confirmations[0]?.authenticatorAttachment).toBe('platform');
      expect(stored[0]?.transports).toContain('internal');
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: localId });

      const externalId = await addVirtualAuthenticator(cdp, 'usb');
      await addPasskey(popup, 'External backup');
      expect(confirmations[1]?.authenticatorAttachment).toBe('cross-platform');
      expect(stored[1]?.transports).toContain('usb');
      expect(registerRequests).toHaveLength(2);
      expect(stored).toHaveLength(2);
      expect(stored[0]?.credentialId).not.toBe(stored[1]?.credentialId);
      await expect(popup.locator('.identity-passkey-item')).toHaveCount(2);
      await popup.locator('#refreshWalletIdentityPasskeysBtn').click();
      await expect(popup.locator('.identity-passkey-name')).toHaveText(['Local test passkey', 'External backup']);

      // Revoke one record through the UI and independently re-read the list.
      const revokeDialog = popup.waitForEvent('dialog');
      popup.once('dialog', dialog => dialog.accept());
      await popup.locator('.identity-passkey-item').first().locator('[data-passkey-revoke]').click();
      expect((await revokeDialog).message()).toContain('该凭证及其同步副本都将无法用于登录');
      await byId(popup, 'passwordPromptInput').fill(PASSWORD);
      await byId(popup, 'passwordPromptConfirm').click();
      await expect(popup.locator('.identity-passkey-item').first()).toContainText('撤销时间');
      await popup.locator('#refreshWalletIdentityPasskeysBtn').click();
      await expect(popup.locator('[data-passkey-revoke]')).toHaveCount(1);
      expect(stored[0]?.revokedAt).toBeTruthy();
      expect(stored[1]?.revokedAt).toBeUndefined();
      const external = await cdp.send('WebAuthn.getCredentials', { authenticatorId: externalId });
      expect(external.credentials).toHaveLength(1);
      await cdp.detach();
    } finally {
      await teardownWalletContext(ctx);
    }
  },
);

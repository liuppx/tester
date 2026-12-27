import { randomUUID } from 'node:crypto';
import { Wallet } from 'ethers';
import { test as base, expect, envFor } from '../fixtures';
import { authedRequest, loginWithWallet } from './auth';
import { seedAuthenticatedSession } from './session';
import {
  createDirectedShare,
  createPublicShare,
  revokeDirectedShare,
  revokePublicShare,
} from './share';

type User = { token: string; address: string };

// Each test has a distinct root. Use the same relative path under both accounts
// for collision tests, with different files to identify the tree on screen.
function shareSetup(api: string) {
  const name = 'package-' + randomUUID();
  const root = '/personal/' + name;
  const directory = root + '/router';
  const file = 'release.txt';
  const cleanup: Array<() => Promise<unknown>> = [];
  const prefix = (envFor('warehouse')['WAREHOUSE_WEBDAV_PREFIX'] ?? '/dav').replace(/\/$/, '');

  async function tree(user: User, marker = file, subfolder?: string) {
    const ctx = await authedRequest(api, user.token);
    cleanup.push(() => ctx.dispose());
    const folders = [root, directory];
    if (subfolder) folders.push(directory + '/' + encodeURIComponent(subfolder));
    for (const folder of folders) {
      expect((await ctx.fetch(prefix + folder, { method: 'MKCOL' })).status()).toBe(201);
      if (folder === root) {
        cleanup.push(async () => {
          const removed = await ctx.delete(prefix + root);
          expect(removed.ok()).toBe(true);
        });
      }
    }
    const upload = await ctx.put(prefix + folders.at(-1) + '/' + marker, { data: marker });
    expect(upload.status()).toBe(201);
  }

  async function publish(user: User, path: string) {
    const share = await createPublicShare(api, user.token, path);
    cleanup.push(() => revokePublicShare(api, user.token, share.token));
    return '/share/' + share.token;
  }

  async function direct(owner: User, recipient: User, path: string) {
    const share = await createDirectedShare(api, owner.token, {
      path,
      targetAddresses: [recipient.address],
      permissions: ['read'],
    });
    let active = true;
    const revoke = async () => {
      if (!active) return;
      await revokeDirectedShare(api, owner.token, share.id);
      active = false;
    };
    cleanup.push(revoke);
    return revoke;
  }

  async function reshare(owner: User, recipient: User) {
    await tree(owner);
    const revoke = await direct(owner, recipient, root);
    const ctx = await authedRequest(api, recipient.token);
    try {
      const received = await ctx.get('/api/v1/public/share/user/received');
      expect(received.status()).toBe(200);
      const { items } = (await received.json()) as {
        items: Array<{ name: string; resourceId: string }>;
      };
      const resource = items.find((item) => item.name === name);
      expect(resource?.resourceId).toBeTruthy();
      const created = await ctx.post('/api/v1/public/share/create-from-resource', {
        data: {
          resourceId: resource!.resourceId,
          relativePath: 'router/' + file,
          mode: 'download',
          expiresValue: 1,
          expiresUnit: 'day',
        },
      });
      expect(created.status()).toBe(200);
      const { token } = await created.json();
      expect(token).toBeTruthy();
      cleanup.push(() => revokePublicShare(api, recipient.token, token));
      return revoke;
    } finally {
      await ctx.dispose();
    }
  }

  async function dispose() {
    // Revoke links before deleting their files, and close each request context last.
    const errors: unknown[] = [];
    for (const action of cleanup.reverse()) {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'Share fixture cleanup failed');
  }
  return { name, root, directory, file, tree, publish, direct, reshare, dispose };
}

export const test = base.extend<{
  api: string;
  assets: ReturnType<typeof shareSetup>;
  viewer: User;
  other: User;
}>({
  api: async ({ skipIfMissing }, use) => {
    skipIfMissing('WAREHOUSE_BASE_URL');
    skipIfMissing('WAREHOUSE_WEBDAV_URL');
    await use(envFor('warehouse')['WAREHOUSE_WEBDAV_URL']!);
  },
  assets: async ({ api }, use) => {
    const assets = shareSetup(api);
    try {
      await use(assets);
    } finally {
      await assets.dispose();
    }
  },
  viewer: async ({ page, requireBaseURL }, use) => {
    await page.goto('/');
    await use(
      await seedAuthenticatedSession(
        page,
        requireBaseURL(),
        Wallet.createRandom().privateKey,
        true,
      ),
    );
  },
  other: async ({ api }, use) => {
    await use(await loginWithWallet(api, Wallet.createRandom().privateKey));
  },
});

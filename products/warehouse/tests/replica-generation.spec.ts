/**
 * warehouse — dual-node generation replication (WH-CLUSTER-001).
 *
 * This test is enabled only in an explicitly provisioned, isolated two-node
 * cluster. It checks the replica node's private on-disk manifest so a read
 * routed back to the owner cannot create a false-positive replication result.
 *
 * Required variables are documented in docs/test-cases/warehouse.md. The
 * replica directory and owner must belong to a disposable test fixture.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { request, type APIRequestContext } from '@playwright/test';
import { localizedTitle } from '../../../shared/title';
import { test, expect, envFor } from '../fixtures';

interface ManifestEntry {
  path: string;
  type: 'dir' | 'file';
  size: number;
  sha256?: string;
  storage: 'dir' | 'base' | 'blob';
}

interface ReplicaManifest {
  version: string;
  parent_version?: string;
  base_archive_version: string;
  sequence: number;
  node_id: string;
  replica_node_id: string;
  entries: ManifestEntry[];
}

const environment = envFor('warehouse');
const required = [
  'WAREHOUSE_CLUSTER_SOURCE_URL',
  'WAREHOUSE_CLUSTER_TARGET_URL',
  'WAREHOUSE_CLUSTER_SOURCE_NODE_ID',
  'WAREHOUSE_CLUSTER_TARGET_NODE_ID',
  'WAREHOUSE_CLUSTER_OWNER_ID',
  'WAREHOUSE_CLUSTER_OWNER_TOKEN',
  'WAREHOUSE_CLUSTER_REPLICA_DIRECTORY',
] as const;

function replicaOwnerDirectory(): string {
  const ownerHash = createHash('sha256').update(environment['WAREHOUSE_CLUSTER_OWNER_ID']!).digest('hex');
  return path.join(environment['WAREHOUSE_CLUSTER_REPLICA_DIRECTORY']!, ownerHash);
}

async function readCurrentManifest(): Promise<ReplicaManifest | undefined> {
  try {
    const directory = replicaOwnerDirectory();
    const version = (await readFile(path.join(directory, 'current.v2'), 'utf8')).trim();
    if (!/^[0-9a-f]{64}$/.test(version)) return undefined;
    return JSON.parse(await readFile(path.join(directory, `${version}.manifest.json`), 'utf8')) as ReplicaManifest;
  } catch {
    return undefined;
  }
}

function manifestEntry(manifest: ReplicaManifest, name: string): ManifestEntry | undefined {
  return manifest.entries.find((entry) => entry.path === name);
}

async function waitForManifest(afterVersion: string, predicate: (manifest: ReplicaManifest) => boolean): Promise<ReplicaManifest> {
  await expect.poll(async () => {
    const manifest = await readCurrentManifest();
    return Boolean(manifest && manifest.version !== afterVersion && predicate(manifest));
  }, { timeout: 120_000, intervals: [500, 1000, 2000, 5000] }).toBe(true);
  const manifest = await readCurrentManifest();
  if (!manifest) throw new Error('replica current manifest disappeared after synchronization');
  return manifest;
}

async function waitForCurrentManifest(): Promise<ReplicaManifest> {
  await expect.poll(async () => Boolean(await readCurrentManifest()), {
    timeout: 120_000,
    intervals: [500, 1000, 2000, 5000],
  }).toBe(true);
  const manifest = await readCurrentManifest();
  if (!manifest) throw new Error('replica current manifest disappeared after initial sync');
  return manifest;
}

async function removeRecycleItems(context: APIRequestContext, names: string[]): Promise<void> {
  const response = await context.get('/api/v1/public/webdav/recycle/list?page=1&page_size=200');
  if (!response.ok()) return;
  const body = await response.json() as { items?: Array<{ hash: string; name: string }> };
  for (const item of body.items ?? []) {
    if (!names.includes(item.name)) continue;
    await context.fetch('/api/v1/public/webdav/recycle/permanent', {
      method: 'DELETE',
      data: { hash: item.hash },
    }).catch(() => undefined);
  }
}

test.describe(localizedTitle('【集群副本】双节点 generation 增量复制', 'dual-node generation replication'), () => {
  test(localizedTitle('【集群副本 / E2E】 WH-CLUSTER-001 文件修改、移动和回收站状态到达本地副本', 'WH-CLUSTER-001 file changes, moves, and recycle state reach the local replica'), async () => {
    test.setTimeout(240_000);
    const configured = environment['WAREHOUSE_CLUSTER_E2E'] === '1' && required.every((key) => Boolean(environment[key]));
    test.skip(!configured, 'requires an explicitly configured disposable dual-node cluster');
    test.skip(!['local', 'ci', 'test'].includes(environment['TEST_ENV'] ?? ''), 'refuses to mutate staging or production');

    const sourceURL = environment['WAREHOUSE_CLUSTER_SOURCE_URL']!;
    const targetURL = environment['WAREHOUSE_CLUSTER_TARGET_URL']!;
    const ownerToken = environment['WAREHOUSE_CLUSTER_OWNER_TOKEN']!;
    const ownerNodeID = environment['WAREHOUSE_CLUSTER_SOURCE_NODE_ID']!;
    const replicaNodeID = environment['WAREHOUSE_CLUSTER_TARGET_NODE_ID']!;
    const prefix = (environment['WAREHOUSE_WEBDAV_PREFIX'] ?? '/dav').replace(/\/+$/, '');
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stableName = `e2e-replica-stable-${stamp}.bin`;
    const changedName = `e2e-replica-small-${stamp}.txt`;
    const movedName = `e2e-replica-renamed-${stamp}.txt`;
    const changedContent = `replica-delta-${stamp}`;
    const changedHash = createHash('sha256').update(changedContent).digest('hex');
    const stableContent = Buffer.alloc(512 * 1024, 0x73);
    const source = await request.newContext({
      baseURL: sourceURL,
      extraHTTPHeaders: { Authorization: `Bearer ${ownerToken}` },
    });
    const target = await request.newContext({ baseURL: targetURL });
    const createdNames = [stableName, changedName, movedName];

    try {
      const sourceHealth = await source.get('/api/v1/public/health/readiness');
      const targetHealth = await target.get('/api/v1/public/health/readiness');
      expect(sourceHealth.status()).toBe(200);
      expect(targetHealth.status()).toBe(200);

      const baseline = await waitForCurrentManifest();
      expect(baseline.node_id).toBe(ownerNodeID);
      expect(baseline.replica_node_id).toBe(replicaNodeID);
      expect(baseline.base_archive_version).toBeTruthy();
      const baselineArchive = await stat(path.join(replicaOwnerDirectory(), `${baseline.base_archive_version}.tar`));
      expect(baselineArchive.isFile()).toBe(true);
      expect(baselineArchive.size).toBeGreaterThan(0);

      const stablePut = await source.fetch(`${prefix}/${stableName}`, { method: 'PUT', data: stableContent });
      expect([200, 201, 204]).toContain(stablePut.status());
      const stableManifest = await waitForManifest(baseline.version, (manifest) => Boolean(manifestEntry(manifest, `assets/${stableName}`)));
      const stableEntry = manifestEntry(stableManifest, `assets/${stableName}`);
      expect(stableEntry?.sha256).toBe(createHash('sha256').update(stableContent).digest('hex'));

      const smallPut = await source.fetch(`${prefix}/${changedName}`, { method: 'PUT', data: changedContent });
      expect([200, 201, 204]).toContain(smallPut.status());
      const changedManifest = await waitForManifest(stableManifest.version, (manifest) => Boolean(manifestEntry(manifest, `assets/${changedName}`)));
      const changedEntry = manifestEntry(changedManifest, `assets/${changedName}`);
      expect(changedManifest.parent_version).toBe(stableManifest.version);
      expect(changedManifest.base_archive_version).toBe(stableManifest.base_archive_version);
      expect(changedManifest.sequence).toBeGreaterThan(stableManifest.sequence);
      expect(changedEntry?.storage).toBe('blob');
      expect(changedEntry?.sha256).toBe(changedHash);
      expect(manifestEntry(changedManifest, `assets/${stableName}`)).toMatchObject({
        sha256: stableEntry?.sha256,
        size: stableEntry?.size,
        storage: stableEntry?.storage,
      });
      expect(await readFile(path.join(replicaOwnerDirectory(), 'blobs', changedHash), 'utf8')).toBe(changedContent);

      const move = await source.fetch(`${prefix}/${changedName}`, {
        method: 'MOVE',
        headers: { Destination: `${sourceURL}${prefix}/${movedName}`, Overwrite: 'F' },
      });
      expect([201, 204]).toContain(move.status());
      const movedManifest = await waitForManifest(changedManifest.version, (manifest) => Boolean(manifestEntry(manifest, `assets/${movedName}`)));
      expect(manifestEntry(movedManifest, `assets/${changedName}`)).toBeUndefined();
      expect(manifestEntry(movedManifest, `assets/${movedName}`)?.sha256).toBe(changedHash);
      expect(movedManifest.base_archive_version).toBe(stableManifest.base_archive_version);

      const deleted = await source.fetch(`${prefix}/${movedName}`, { method: 'DELETE' });
      expect([200, 204]).toContain(deleted.status());
      const recycledManifest = await waitForManifest(movedManifest.version, (manifest) =>
        !manifestEntry(manifest, `assets/${movedName}`) && manifest.entries.some((entry) => entry.path.startsWith('recycle/') && entry.sha256 === changedHash));
      expect(recycledManifest.base_archive_version).toBe(stableManifest.base_archive_version);
      expect(recycledManifest.entries.some((entry) => entry.path.startsWith('recycle/') && entry.sha256 === changedHash)).toBe(true);
    } finally {
      for (const name of createdNames) {
        await source.fetch(`${prefix}/${name}`, { method: 'DELETE' }).catch(() => undefined);
      }
      await removeRecycleItems(source, createdNames);
      await source.dispose();
      await target.dispose();
    }
  });
});

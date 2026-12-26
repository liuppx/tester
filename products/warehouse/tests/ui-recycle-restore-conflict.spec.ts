/**
 * warehouse — recycle restore conflict through the real UI (WH-UI-015).
 *
 * The test creates and deletes a file, recreates the original path with a
 * different body, then uses the recycle view to restore the deleted item.
 * The UI must surface the 409 conflict, ask for a new name, and keep both
 * files intact after the restore.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { Wallet } from 'ethers';
import type { Page } from '@playwright/test';

import { seedAuthenticatedSession } from '../helpers/session';
import { frontendReachable } from '../helpers/ui';

function rowByName(page: Page, name: string) {
  return page.locator('.el-table__row', { hasText: name });
}

async function gate() {
  test.skip(!baseURLFor('warehouse'), 'WAREHOUSE_BASE_URL not configured');
  test.skip(
    !(await frontendReachable(baseURLFor('warehouse'))),
    'warehouse frontend (5173) not reachable',
  );
}

async function cleanup(page: Page, names: string[]) {
  await page
    .evaluate(async (files: string[]) => {
      const g = globalThis as any;
      const token = g.localStorage.getItem('authToken') || '';
      const headers = { Authorization: `Bearer ${token}` };
      const base = `${g.location.origin}/dav/personal`;
      for (const file of files) {
        await g
          .fetch(`${base}/${encodeURIComponent(file)}`, { method: 'DELETE', headers })
          .catch(() => undefined);
      }

      const listed = await g.fetch(
        `${g.location.origin}/api/v1/public/webdav/recycle/list?page=1&page_size=200`,
        { headers },
      );
      if (!listed.ok) return;
      const body = await listed.json();
      for (const item of body.items ?? []) {
        if (!files.includes(item.name)) continue;
        await g
          .fetch(`${g.location.origin}/api/v1/public/webdav/recycle/permanent`, {
            method: 'DELETE',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ hash: item.hash }),
          })
          .catch(() => undefined);
      }
    }, names)
    .catch(() => undefined);
}

test(
  localizedTitle(
    '【回收站 / UI】 WH-UI-015 原路径冲突后输入新名称恢复',
    'WH-UI-015 recover with a new name after a recycle path conflict',
  ),
  async ({ page, baseURL, recorder }) => {
    await gate();

    const ts = Date.now();
    const name = `e2e-ui-recycle-conflict-${ts}.txt`;
    const restoredName = `${name}.restored`;
    const originalBody = `deleted-${ts}`;
    const existingBody = `existing-${ts}`;

    await page.goto(baseURL!, { waitUntil: 'domcontentloaded' });
    await seedAuthenticatedSession(page, baseURL!, Wallet.createRandom().privateKey, true);
    await expect(page.locator('.action-cluster').first()).toBeVisible({ timeout: 15_000 });

    try {
      const fileInput = page.locator('input[type=file]:not([webkitdirectory])').first();
      await fileInput.setInputFiles({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(originalBody),
      });
      await expect(rowByName(page, name).locator('.file-name .name')).toBeVisible({
        timeout: 20_000,
      });

      const fileRow = rowByName(page, name);
      await fileRow.locator('.actions .el-button').last().click();
      await page.locator('.el-dropdown-menu__item', { hasText: '删除' }).last().click();
      const deleteConfirm = page.locator('.el-message-box');
      await deleteConfirm.getByRole('button', { name: '确定' }).click();
      await expect(rowByName(page, name)).toHaveCount(0, { timeout: 15_000 });

      await page.evaluate(
        async ({ file, body }) => {
          const g = globalThis as any;
          const token = g.localStorage.getItem('authToken') || '';
          const response = await g.fetch(
            `${g.location.origin}/dav/personal/${encodeURIComponent(file)}`,
            {
              method: 'PUT',
              headers: { Authorization: `Bearer ${token}` },
              body,
            },
          );
          if (!response.ok) throw new Error(`replacement upload failed: ${response.status}`);
        },
        { file: name, body: existingBody },
      );

      await page.locator('aside.side-panel').getByRole('button', { name: '回收站' }).click();
      const recycleRow = page.locator('.recycle-table .el-table__row', { hasText: name });
      await expect(recycleRow).toBeVisible({ timeout: 15_000 });
      await recycleRow.locator('.recycle-action-button').first().click();

      const firstConfirm = page.locator('.el-message-box');
      await firstConfirm.getByRole('button', { name: '确定' }).click();

      const renamePrompt = page
        .locator('.el-message-box')
        .filter({ hasText: '原路径已存在同名项目' });
      await expect(renamePrompt).toBeVisible({ timeout: 10_000 });
      await renamePrompt.locator('input.el-input__inner').fill(restoredName);
      await renamePrompt.getByRole('button', { name: '重命名并恢复' }).click();

      await expect(page.locator('.recycle-table .el-table__row', { hasText: name })).toHaveCount(
        0,
        { timeout: 15_000 },
      );
      const values = await page.evaluate(
        async ({ original, restored }) => {
          const g = globalThis as any;
          const token = g.localStorage.getItem('authToken') || '';
          const headers = { Authorization: `Bearer ${token}` };
          const read = async (file: string) => {
            const response = await g.fetch(
              `${g.location.origin}/dav/personal/${encodeURIComponent(file)}`,
              { headers },
            );
            return { status: response.status, body: await response.text() };
          };
          return { original: await read(original), restored: await read(restored) };
        },
        { original: name, restored: restoredName },
      );
      expect(values.original.status).toBe(200);
      expect(values.original.body.trim()).toBe(existingBody);
      expect(values.restored.status).toBe(200);
      expect(values.restored.body.trim()).toBe(originalBody);
      await recorder.step(page, '原路径冲突后输入新名称恢复');
    } finally {
      await cleanup(page, [name, restoredName]);
    }
  },
);

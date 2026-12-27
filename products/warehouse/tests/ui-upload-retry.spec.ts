import { recordInteraction } from '../../../shared/failure-video';
import { captureStep } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { expect } from '../fixtures';
import { test, readFile, row, upload, personal } from '../helpers/workspace';

test(
  localizedTitle(
    '【传输 / UI】WH-UI-035 上传断网失败后从任务面板重试',
    'WH-UI-035 retry an offline upload and verify the stored bytes',
  ),
  async ({ page, account }) => {
    const file = account.name + '.txt';
    const panel = page.locator('.task-panel');
    const task = panel.locator('.task-item').filter({ hasText: file });
    // Interrupt only the initial PUT so the directory refresh and retry reach Warehouse.
    await page.route(
      '**' + personal + '/' + file,
      async (route) => {
        expect(route.request().method()).toBe('PUT');
        await route.abort('internetdisconnected');
      },
      { times: 1 },
    );
    await recordInteraction(page, 'WH-UI-035', async () => {
      await upload(page, file);
      await page.locator('.task-button').click();
      await expect(task.locator('.task-error')).toHaveText(/.+/);
      await expect(panel.locator('.task-panel-summary')).toContainText('失败：1');
      expect((await account.client.get(personal + '/' + file)).status()).toBe(404);
      await captureStep(panel.locator('.task-panel-summary'), '断网后上传任务失败');
      await task.locator('.task-actions button:not(.el-button--primary)').click();
      await expect(panel.locator('.task-panel-summary')).toContainText('已完成：1');
      await expect(panel.locator('.task-panel-summary')).toContainText('失败：0');
      await expect(task.locator('.task-error')).toHaveCount(0);
      await expect(row(page, file)).toBeVisible();
      expect(await readFile(account.client, file)).toBe('content-' + file);
      await captureStep(panel.locator('.task-panel-summary'), '重试完成且文件内容一致');
    });
  },
);

test(
  localizedTitle(
    '【传输 / UI】WH-UI-036 两个标签页并发上传后覆盖同名文件',
    'WH-UI-036 upload from two tabs then overwrite only the selected file',
  ),
  async ({ page, account }) => {
    const first = account.name + '-first.txt';
    const second = account.name + '-second.txt';
    const other = await page.context().newPage();
    // The empty table appears before the first PROPFIND resolves. Hold the real
    // request to verify that no action can write into the initial "/" path.
    let resume!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const listing = (url: URL) => url.pathname.replace(/\/$/, '') === personal;
    await other.route(
      listing,
      async (route) => {
        await pending;
        await route.continue();
      },
      { times: 1 },
    );
    const buttons = other.locator('.action-cluster .el-button--primary');
    try {
      const [request] = await Promise.all([
        other.waitForRequest((r) => listing(new URL(r.url()))),
        other.goto('/', { waitUntil: 'domcontentloaded' }),
      ]);
      expect(request.method()).toBe('PROPFIND');
      await expect(buttons).toHaveCount(3);
      for (const button of await buttons.all()) await expect(button).toBeDisabled();
    } finally {
      resume();
    }
    await expect(buttons.nth(1)).toBeEnabled();
    await expect(other.getByText('当前目录暂无资产', { exact: true })).toBeVisible();
    await Promise.all([upload(page, first), upload(other, second)]);
    await expect(row(page, first)).toBeVisible();
    await expect(row(other, second)).toBeVisible();
    expect(await readFile(account.client, first)).toBe('content-' + first);
    expect(await readFile(account.client, second)).toBe('content-' + second);
    await captureStep(row(other, second), '第二个标签页上传成功');
    const [put] = await Promise.all([
      other.waitForResponse(
        (r) =>
          r.request().method() === 'PUT' && new URL(r.url()).pathname === personal + '/' + first,
      ),
      other
        .locator('input[type=file]:not([webkitdirectory])')
        .first()
        .setInputFiles({ name: first, mimeType: 'text/plain', buffer: Buffer.from('replacement') }),
    ]);
    expect(put.ok()).toBe(true);
    await page.reload();
    await expect(row(page, second)).toBeVisible();
    await expect(row(page, first)).toHaveCount(1);
    expect(await readFile(account.client, first)).toBe('replacement');
    expect(await readFile(account.client, second)).toBe('content-' + second);
    await captureStep(page.locator('.el-table').first(), '覆盖后刷新仍保留两个文件');
  },
);

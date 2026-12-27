/** Offline UI regression for the built report center. No service or credentials required. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from '@playwright/test';
import { cpuBrowserLaunchOptions } from '../../shared/browser';

test('report center keeps filters and distinguishes historical, missing and restricted screenshots', async () => {
  assert.ok(existsSync('web/dist/report.html'), 'Build the Tester web project first');
  assert.equal(process.env.TESTER_CPU_BROWSER, '1', 'Run with scripts/browser-runtime.sh');
  const browser = await chromium.launch(cpuBrowserLaunchOptions());
  const fixture = mkdtempSync(join(tmpdir(), 'tester-replay-'));
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const run = '2026-10-13_03-00-01+0800';
    const counts = { total: 0, shared: 0, cases: 0, missed: 0 };
    const clip = join(fixture, 'replay.webm');
    await page.setContent('<main>Project</main>');
    await page.screencast.start({ path: clip, size: { width: 640, height: 360 } });
    await page.locator('main').evaluate(async element => {
      for (const label of ['Dashboard', 'Calendar', 'Dashboard']) {
        element.textContent = label;
        await new Promise(requestAnimationFrame);
      }
    });
    await page.screencast.stop();
    const videos = [0, 1].map(retry => ({
      case_id: 'PJ-031', label: 'Project · 日历与仪表盘切换', retry,
      url: '/api/reports/videos/projects/project/runs/' + run + '/PJ-031-' + retry + '.webm',
    }));
    let requests = 0;
    const reports = [
      { project: 'project', videos, screenshots: { total: 35, shared: 33, cases: 14, missed: 0 } },
      { project: 'wallet', screenshots: counts },
      { project: 'warehouse' },
      { project: 'router', screenshots: { ...counts, missed: 1 } },
    ].map((item) => ({
      ...item,
      run,
      report: `/report/projects/${item.project}/runs/${run}/index.html`,
      status: 'failed',
      passed: 140,
      failed: 12,
      skipped: 3,
    }));
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/report/') return route.fulfill({ path: 'web/dist/report.html' });
      if (path.startsWith('/assets/')) return route.fulfill({ path: 'web/dist' + path });
      if (path === '/api/auth/status') return route.fulfill({ json: { authenticated: true } });
      if (path === videos[0]!.url) {
        requests++;
        return route.fulfill({ path: clip, contentType: 'video/webm' });
      }
      if (path === videos[1]!.url) return route.fulfill({ status: 404 });
      if (path === '/api/reports') return route.fulfill({ json: { reports } });
      return route.abort();
    });
    await page.goto('https://report.invalid/report/');
    const badges = page.locator('.report-shots');
    await badges.first().waitFor({ timeout: 5_000 });
    assert.deepEqual(await badges.allTextContents(), [
      '截图 35 · 受限 2',
      '未采集',
      '历史报告',
      '采集失败',
    ]);
    assert.equal(await page.locator('.report-video').count(), 1);
    assert.equal(requests, 0);
    await page.locator('.report-video').click();
    const dialog = page.locator('#replay');
    const player = dialog.locator('video');
    await player.evaluate(async v => { await (v as HTMLVideoElement).play(); });
    assert.equal(await player.evaluate(v => (v as HTMLVideoElement).videoWidth), 640);
    await dialog.getByText('0.5×', { exact: true }).click();
    assert.equal(await player.evaluate(v => (v as HTMLVideoElement).playbackRate), 0.5);
    await dialog.getByText('回看最后 2 秒').click();
    for (const width of [320, 390, 768, 930, 931, 1024, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    await dialog.getByText('PJ-031 · 重试 1').click();
    await dialog.locator('#replay-error').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#replay-video:not([src])').waitFor({ state: 'attached' });
    await page.locator('#search').fill('Project');
    assert.equal(await badges.count(), 1);
    const shots = new URL(await badges.evaluate((link) => (link as HTMLAnchorElement).href));
    assert.equal(shots.pathname, reports[0]!.report);
    assert.equal(shots.hash, '#screenshots');
    assert.equal(shots.searchParams.get('from'), '/report/?search=Project');
    await page.locator('#reset-filters').click();
    const reset = new URL(
      await badges.first().evaluate((link) => (link as HTMLAnchorElement).href),
    );
    assert.equal(reset.searchParams.get('from'), '/report/');
  } finally {
    await browser.close();
    rmSync(fixture, { recursive: true, force: true });
  }
});

import { rename, rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { test, type Page } from '@playwright/test';
import pilots from './failure-videos.json' with { type: 'json' };

// Only call around the reviewed interaction, never around fixtures, sign-in,
// a credential form or an entire context. Screenshot masks do not apply here.
export async function recordInteraction(
  page: Page,
  caseId: keyof typeof pilots,
  action: () => Promise<void>,
): Promise<void> {
  const info = test.info();
  const directory = process.env.TESTER_FAILURE_VIDEO_DIR;
  const spec = relative(info.config.rootDir, info.file).split(sep).join('/');
  const start = URL.parse(page.url());
  if (!start) return action();
  const local = ['http:', 'https:'].includes(start.protocol) &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(start.hostname);
  const allowedOrigin = caseId === 'WL-UI-152' ? start.protocol === 'chrome-extension:' : local;
  if (
    !directory || process.env.TESTER_LOCAL_SOURCE_MODE !== '1' || process.env.TEST_ENV !== 'local' ||
    !allowedOrigin || pilots[caseId].spec !== spec || !info.title.includes(caseId) ||
    info.project.name !== spec.split('/')[1] || !/^[\w-]+$/.test(info.testId) ||
    info.tags.includes('@private-screenshot') ||
    info.annotations.some(a => a.type === 'private-screenshot')
  ) return action();

  const base = join(directory, info.testId + '-' + info.retry);
  const temporary = base + '.partial.webm';
  const missed = () => info.annotations.push({ type: 'video-capture-failed' });
  let valid = true;
  const checkPage = () => {
    const current = URL.parse(page.url());
    if (!current || current.protocol !== start.protocol || current.host !== start.host) valid = false;
  };
  page.on('framenavigated', checkPage);
  try {
    await page.screencast.start({ path: temporary, size: { width: 960, height: 540 } });
  } catch {
    page.off('framenavigated', checkPage);
    await rm(temporary, { force: true }).catch(() => {});
    missed();
    return action();
  }
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= page.screencast.stop().catch(() => { valid = false; });
  // A capped clip would show an unrelated moment instead of the failure.
  const timer = setTimeout(() => { valid = false; void stop(); }, 45_000);
  let completed = false;
  try {
    await action();
    completed = true;
  } finally {
    clearTimeout(timer);
    await stop();
    page.off('framenavigated', checkPage);
    // Never attach raw video to Playwright HTML or manual exports. The runner
    // independently checks the final attempt status before private archival.
    try {
      if (!completed && valid && !page.isClosed()) await rename(temporary, base + '.webm');
      else await rm(temporary, { force: true });
      if (!valid) missed();
    } catch {
      missed();
    }
  }
}

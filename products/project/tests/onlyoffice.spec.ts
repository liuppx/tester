/** Local E2E with a disposable Project, Warehouse S3, ONLYOFFICE Docs and Python 3. */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { BrowserContext, Page } from '@playwright/test';
import { screenshotStyle } from '../../../shared/screenshots';
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { apiGet, apiPost, withDeadlockRetry } from '../helpers/api';
import { seedUiSession, uiLogin } from '../helpers/session';

const baseURL = baseURLFor('project');
const viewport = { width: 1480, height: 945 };
const formats = [
  { id: 'PJ-OFFICE-001', type: 'word', name: 'Word', part: 'word/document.xml' },
  { id: 'PJ-OFFICE-002', type: 'excel', name: 'Excel', part: 'xl/worksheets/sheet1.xml' },
  { id: 'PJ-OFFICE-003', type: 'ppt', name: 'PowerPoint', part: 'ppt/slides/slide1.xml' },
  { id: 'PJ-OFFICE-004', type: 'word', name: 'Word', part: 'word/document.xml' },
] as const;
type Format = (typeof formats)[number];
test.use({
  actionTimeout: 25_000,
  viewport,
  serviceWorkers: 'block',
  screenshot: 'off',
  trace: 'off',
  video: 'off',
});

async function localOnly(context: BrowserContext) {
  await context.route(
    (url) =>
      !['127.0.0.1', 'localhost'].includes(url.hostname) &&
      !['blob:', 'data:'].includes(url.protocol),
    (route) => route.abort(),
  );
}

// Keep failures local to these four cases. A shared setup failure would prevent
// unrelated products from running in a full batch.
const officeEnabled = process.env.PROJECT_ONLYOFFICE_E2E === '1';
const managedSourceRun =
  process.env.TESTER_SCHEDULED_FULL === '1' && process.env.TESTER_LOCAL_SOURCE_MODE === '1';

async function checkOffice(context: BrowserContext) {
  if (!officeEnabled) {
    throw new Error(
      '[ONLYOFFICE environment] Set PROJECT_ONLYOFFICE_E2E=1 for managed Project runs',
    );
  }
  const url = process.env.PROJECT_ONLYOFFICE_URL || 'http://127.0.0.1:18088';
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/.test(url)) {
    throw new Error('[ONLYOFFICE environment] PROJECT_ONLYOFFICE_URL must be a local origin');
  }
  const options = { maxRedirects: 0, timeout: 5000 };
  const health = await context.request
    .get(new URL('/healthcheck', url).href, options)
    .catch(() => null);
  if (!health?.ok() || (await health.text()).trim() !== 'true') {
    throw new Error('[ONLYOFFICE environment] Document Server healthcheck failed');
  }
  const api = await context.request
    .get(new URL('/web-apps/apps/api/documents/api.js', url).href, options)
    .catch(() => null);
  if (!api?.ok() || !(await api.text()).includes('window.DocsAPI')) {
    throw new Error('[ONLYOFFICE environment] Editor API is unavailable');
  }
}

async function checkWarehouse(context: BrowserContext) {
  const endpoint = process.env.WAREHOUSE_ADMIN_URL;
  if (!endpoint || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(endpoint)) {
    throw new Error('WAREHOUSE_ADMIN_URL must point to the local Warehouse S3 listener');
  }
  // The backend holds the credential. Browser tests never receive the S3 keys.
  const health = await context.request.get(new URL('/healthz', endpoint).href, {
    maxRedirects: 0,
    timeout: 5_000,
  });
  expect(health.status()).toBe(200);
  expect((await health.text()).trim()).toBe('ok');
}

async function openEditor(page: Page, path: string) {
  const events = new Set<string>();
  let phase = 'waiting for the editor script';
  page.on('response', (response) => {
    // Keep signed URLs and IDs out of failure messages.
    const path = new URL(response.url()).pathname;
    if (path.endsWith('/documents/api.js'))
      phase = 'waiting after editor script HTTP ' + response.status();
    if (path.endsWith('/file/office/token'))
      phase = 'waiting after editor token HTTP ' + response.status();
  });
  page.on('pageerror', (error) => {
    if (error.stack?.includes('ColorPaletteExt')) events.add('ColorPaletteExt');
  });
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname.includes('/doc/'))
      phase = 'waiting for document after socket opened';
  });
  let errorCode: number | undefined;
  await page.exposeFunction('observeOfficeEvent', (event: string, code?: number) => {
    if (event === 'modified') events.delete('synced');
    if (event === 'onError' && Number.isInteger(code)) errorCode = code;
    events.add(event);
  });
  await page.addInitScript(() => {
    const observer = window as unknown as {
      observeOfficeEvent(event: string, code?: number): Promise<void>;
    };
    window.addEventListener('message', (event) => {
      const iframe = document.querySelector<HTMLIFrameElement>('iframe[name="frameEditor"]');
      if (!iframe || event.source !== iframe.contentWindow) return;
      try {
        const message = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (message.event === 'onDocumentReady' || message.event === 'onError') {
          // Never expose the error text, which may contain a signed document URL.
          const code = message.data?.errorCode;
          void observer.observeOfficeEvent(
            message.event,
            Number.isInteger(code) ? code : undefined,
          );
        }
        if (message.event === 'onDocumentStateChange') {
          void observer.observeOfficeEvent(message.data ? 'modified' : 'synced');
        }
      } catch {
        // Other embedded components can post plain text messages.
      }
    });
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  const editorStatus = () => {
    if (events.has('ColorPaletteExt')) return 'ColorPaletteExt initialization failed';
    if (events.has('onError')) return 'editor error ' + (errorCode ?? 'unknown');
    if (events.has('onDocumentReady')) return 'ready';
    return phase;
  };
  await expect.poll(editorStatus, { timeout: 45_000 }).not.toMatch(/^waiting/);
  expect(editorStatus()).toBe('ready');
  return events;
}

async function edit(page: Page, state: Set<string>, type: Format['type'], marker: string) {
  expect(state.has('onError')).toBe(false);
  state.clear();
  const frame = page.frameLocator('iframe[name="frameEditor"]');
  const canvas = frame.locator(type === 'excel' ? '#ws-canvas' : '#id_viewer_overlay');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('The editor canvas is hidden');
  if (type === 'excel') {
    await page.mouse.click(box.x + 60, box.y + 32);
    await page.keyboard.press('Control+Home');
  } else if (type === 'ppt') {
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height * 0.36);
  } else {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
    await page.keyboard.press('Control+End');
  }
  await page.keyboard.type(marker, { delay: 50 });
  if (type === 'excel') await page.keyboard.press('Enter');
  await expect.poll(() => state.has('modified'), { timeout: 10_000 }).toBe(true);
  await expect.poll(() => state.has('synced'), { timeout: 15_000 }).toBe(true);
  expect(state.has('onError')).toBe(false);
}

async function shareWithPeer(context: BrowserContext, url: string, id: number, ownerToken: string) {
  await localOnly(context);
  const participant = await context.newPage();
  const peer = await seedUiSession(participant, url);
  const share = await withDeadlockRetry(() =>
    apiPost(
      url,
      '/api/file/share/update',
      { id, userids: [peer.userid], permission: 1 },
      ownerToken,
    ),
  );
  expect(share.ret, share.msg).toBe(1);
  return participant;
}

type History = Array<{ id: number; size: number }>;

async function finishCoedit(
  page: Page,
  state: Set<string>,
  history: () => Promise<History>,
  before: History,
) {
  const marker = 'Coedit' + randomBytes(6).toString('hex');
  await edit(page, state, 'word', marker);
  expect(await history()).toEqual(before);
  await page.close();
  return marker;
}

// Read the independently downloaded OOXML, including shared cell strings and split text runs.
function containsEdit(bytes: Buffer, format: Format, marker: string) {
  const result = execFileSync(
    'python3',
    [
      '-c',
      `
import io, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.testzip() is None
    assert '[Content_Types].xml' in archive.namelist()
    parts = [sys.argv[1]]
    if parts[0].startswith('xl/') and 'xl/sharedStrings.xml' in archive.namelist():
        parts.append('xl/sharedStrings.xml')
    print(any(sys.argv[2] in ''.join(ET.fromstring(archive.read(name)).itertext()) for name in parts))
`,
      format.part,
      marker,
    ],
    { input: bytes, timeout: 10_000 },
  );
  return result.toString().trim() === 'True';
}

test.describe('Project ONLYOFFICE', () => {
  // Developers can opt out locally. Managed source batches require real Office evidence.
  // eslint-disable-next-line playwright/no-skipped-test
  test.skip(!officeEnabled && !managedSourceRun, 'Requires a dedicated local Office environment');
  for (const format of formats) {
    const collaborative = format.id === 'PJ-OFFICE-004';
    test(
      localizedTitle(
        `【文件管理(文件柜) / E2E local】 ${format.id} ${format.name} ${collaborative ? '双人协作和最后关闭回写' : '编辑、回写和重开'}`,
        `${format.id} ${format.name} ${collaborative ? 'co-edits persist when the last editor closes' : 'edits persist after closing and reopening'}`,
      ),
      async ({ browser, page, context }, info) => {
        test.setTimeout(150_000);
        if (!baseURL || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(baseURL)) {
          throw new Error('Set PROJECT_BASE_URL to a disposable loopback Project');
        }
        await localOnly(context);
        await checkOffice(context);
        await checkWarehouse(context);
        const user = await seedUiSession(page, baseURL);
        const marker = 'Office' + randomBytes(6).toString('hex');
        const created = await withDeadlockRetry(() =>
          apiPost(
            baseURL,
            '/api/file/add',
            { pid: 0, type: format.type, name: '协作验收' + marker },
            user.token,
          ),
        );
        expect(created.ret, created.msg).toBe(1);
        const id = Number(created.data.id);
        const path = `/single/file/${id}`;
        const history = async () => {
          const res = await apiGet(baseURL, `/api/file/content/history?id=${id}`, user.token);
          expect(res.ret, res.msg).toBe(1);
          return res.data.data as History;
        };
        let passed = false;
        let peerContext: BrowserContext | undefined;
        const markers = [marker];
        try {
          const before = await history();
          let peerPage: Page | undefined;
          if (collaborative) {
            peerContext = await browser.newContext({ baseURL, viewport, serviceWorkers: 'block' });
            peerPage = await shareWithPeer(peerContext, baseURL, id, user.token);
          }
          // Keep the signed-in dashboard open while closing the document tab,
          // as in the file cabinet. Only closing the last editor triggers a save.
          const editor = await context.newPage();
          const state = await openEditor(editor, path);
          const peerState = peerPage && (await openEditor(peerPage, path));
          await edit(editor, state, format.type, marker);
          await editor.close();
          if (peerPage && peerState) {
            markers.push(await finishCoedit(peerPage, peerState, history, before));
          }
          expect(markers).toHaveLength(collaborative ? 2 : 1);
          await expect
            .poll(async () => (await history()).length, { timeout: 40_000 })
            .toBe(before.length + 1);
          const [saved] = await history();
          if (!saved) throw new Error('Office callback did not create a file version');
          const download = await context.request.get(`/api/file/content?id=${id}&down=yes`, {
            headers: { token: user.token },
          });
          expect(download.status()).toBe(200);
          const bytes = await download.body();
          expect(bytes.length).toBe(Number(saved.size));
          for (const expected of markers) expect(containsEdit(bytes, format, expected)).toBe(true);
          const reopened = await context.newPage();
          await openEditor(reopened, path);
          await expect(reopened.locator('iframe[name="frameEditor"]')).toBeVisible();
          await reopened.screenshot({
            path: info.outputPath(format.id + '.png'),
            style: screenshotStyle,
          });
          await reopened.close();
          // A new context exercises first-load dependencies without reusing editor assets.
          const cold = await browser.newContext({ baseURL, viewport, serviceWorkers: 'block' });
          try {
            await localOnly(cold);
            const login = await cold.newPage();
            await uiLogin(login, user.email, user.password);
            await login.close();
            const preview = await cold.newPage();
            await openEditor(preview, `${path}?history_id=${saved.id}`);
            await expect(preview.locator('.file-preview iframe[name="frameEditor"]')).toBeVisible();
          } finally {
            await cold.close();
          }
          expect((await history()).map((item) => item.id)).toEqual([
            saved.id,
            ...before.map((item) => item.id),
          ]);
          passed = true;
        } finally {
          await peerContext?.close();
          try {
            const removed = await apiPost(baseURL, '/api/file/remove', { ids: [id] }, user.token);
            expect(removed.ret, removed.msg).toBe(1);
          } catch {
            info.annotations.push({ type: 'cleanup', description: 'Test file removal failed' });
            if (passed) throw new Error('Could not remove the disposable Office document');
          }
        }
      },
    );
  }
});

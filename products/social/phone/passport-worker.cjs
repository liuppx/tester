const { execFile, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const { setTimeout: tick } = require('node:timers/promises');
const { promisify } = require('node:util');
const { chromium } = require('@playwright/test');

const adb = process.env.TESTER_PHONE_ADB || 'adb';
const serial = process.env.TESTER_PHONE_SERIAL;
const vaultLabel = process.env.TESTER_PHONE_VAULT_LABEL || 'keepass.kdbx (1)';
const appium = loopbackEndpoint('TESTER_PHONE_APPIUM_URL', 'http://127.0.0.1:14723');
const cdp = loopbackEndpoint('TESTER_PHONE_CDP_URL', 'http://127.0.0.1:14729');
const scannerPort = 14730;
const scannerOrigin = 'http://localhost:' + scannerPort;
const execute = promisify(execFile);
const jsQR = fs.readFileSync(require.resolve('jsqr'));

function loopbackEndpoint(name, fallback) {
  const url = new URL(process.env[name] || fallback);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)
      || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
    throw new Error(name + ' must be a loopback HTTP origin');
  }
  return url.origin;
}

async function device(...args) {
  return execute(adb, ['-s', serial, ...args], { timeout: 8000, windowsHide: true });
}

async function call(route, method = 'GET', payload) {
  const response = await fetch(appium + route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`Appium ${method} failed (${response.status})`);
  return data.value;
}

async function tap(session, xpath) {
  const element = await call(session + '/element', 'POST', { using: 'xpath', value: xpath });
  const id = element['element-6066-11e4-a52e-4f735466cecf'];
  const rect = await call(session + '/element/' + id + '/rect');
  await device('shell', 'input', 'tap', String(Math.round(rect.x + rect.width / 2)), String(Math.round(rect.y + rect.height / 2)));
}

async function typeVaultPassword() {
  const password = process.env.TESTER_PHONE_VAULT_PASSWORD;
  if (!password || !/^[A-Za-z0-9_-]+$/.test(password)) throw new Error('Test vault locked');
  await new Promise((resolve, reject) => {
    const process = spawn(adb, ['-s', serial, 'shell', '-T'], {
      windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], timeout: 8000,
    });
    process.on('error', reject);
    process.stdin.on('error', reject);
    process.on('close', code => code === 0 ? resolve() : reject(new Error('Vault input failed')));
    process.stdin.end('input text ' + password + '\nexit\n');
  });
}

function scannerHTML(target) {
  return `<!doctype html><meta name="viewport" content="width=device-width">
    <button id="scan">Scan current QR</button><p id="status">Ready</p>
    <video playsinline autoplay muted width="320"></video><script src="/jsqr.js"></script>
    <script>
    document.querySelector('#scan').onclick = async () => {
      const status = document.querySelector('#status');
      let stream;
      try {
        const video = document.querySelector('video');
        stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});
        video.srcObject = stream;
        await video.play();
        status.textContent = 'Camera running';
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', {willReadFrequently:true});
        const timer = setInterval(() => {
          if (!video.videoWidth) return;
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(frame.data, frame.width, frame.height);
          if (code?.data !== ${JSON.stringify(target).replaceAll('<', '\\u003c')}) return;
          clearInterval(timer);
          stream.getTracks().forEach(track => track.stop());
          location.assign(code.data);
        }, 350);
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        status.textContent = error.name;
      }
    };
    </script>`;
}

async function main() {
  let stdin = '';
  for await (const chunk of process.stdin) {
    stdin += chunk;
    if (stdin.length > 3_000_000) throw new Error('QR payload too large');
  }
  if (!serial) throw new Error('TESTER_PHONE_SERIAL is required');
  if (!/^[A-Za-z0-9_. ()-]+$/.test(vaultLabel)) throw new Error('Invalid test vault label');
  const { png, verifyURL } = JSON.parse(stdin);
  if (typeof png !== 'string' || typeof verifyURL !== 'string') throw new Error('Invalid QR input');
  const target = new URL(verifyURL);
  const expectedOrigin = process.env.TESTER_PHONE_NODE_ORIGIN;
  const social = new URL(process.env.SOCIAL_WEB_URL);
  const testIdentity = process.env.TESTER_PHONE_IDENTITY_DID;
  if (target.origin !== expectedOrigin || !['http:', 'https:'].includes(target.protocol) ||
      target.username || target.password || target.pathname !== '/identity/authorize') {
    throw new Error('Authorization page is outside the configured test environment');
  }
  if (!/^did:yeying:wid_[A-Za-z0-9_-]+$/.test(testIdentity ?? '')) {
    throw new Error('Expected the isolated Node test identity');
  }
  if (!Buffer.from(png, 'base64').subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    throw new Error('Expected a QR image in PNG format');
  }

  let stage = 'start scanner';
  const slug = '/scan/' + randomUUID();
  const scanner = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/jsqr.js') return res.setHeader('Content-Type', 'text/javascript').end(jsQR);
    if (req.url === slug) return res.setHeader('Content-Type', 'text/html; charset=utf-8').end(scannerHTML(verifyURL));
    res.writeHead(404).end();
  });
  let session;
  let browser;
  let page;
  try {
    await new Promise((resolve, reject) => scanner.once('error', reject).listen(scannerPort, '127.0.0.1', resolve));
    await device('reverse', 'tcp:' + scannerPort, 'tcp:' + scannerPort);
    for (const origin of new Set([social.origin, target.origin])) {
      const url = new URL(origin);
      if (url.hostname === 'localhost' && url.port) {
        await device('reverse', 'tcp:' + url.port, 'tcp:' + url.port);
      }
    }
    session = '/session/' + (await call('/session', 'POST', {
      capabilities: { alwaysMatch: {
        platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:udid': serial,
        'appium:noReset': true, 'appium:newCommandTimeout': 90,
      } },
    })).sessionId;
    await call(session + '/execute/sync', 'POST', {
      script: 'mobile: injectEmulatorCameraImage', args: [{ payload: png }],
    });
    await device('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', scannerOrigin + slug, 'com.brave.browser');
    browser = await chromium.connectOverCDP(cdp, { timeout: 12000 });
    const context = browser.contexts()[0];
    await context.grantPermissions(['camera'], { origin: scannerOrigin });
    for (let i = 0; i < 30 && !page; i++) {
      page = context.pages().find(tab => tab.url() === scannerOrigin + slug);
      if (!page) await tick(350);
    }
    if (!page) throw new Error('Android did not open the scanner');
    stage = 'read QR pixels on Android';
    await page.bringToFront();
    await page.locator('#scan').click({ timeout: 5000 });
    await page.waitForURL(verifyURL, { timeout: 30000 });
    console.log('QR_DECODED');

    stage = 'complete Passkey and verify approval';
    await page.bringToFront();
    const button = page.locator('#approve, .identity-auth-card .confirm-btn');
    let approval;
    const watch = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'POST' && url.origin === target.origin &&
        url.pathname === '/api/v1/public/identity/authorize/approve';
    }, { timeout: 30000 }).then(response => { approval = response; });
    watch.catch(() => {});
    const callback = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.origin === social.origin &&
        url.pathname === '/api/identity/callback';
    }, { timeout: 45_000 });
    callback.catch(() => {});
    await button.click({ timeout: 10000 });
    let sent = false;
    let selected = false;
    for (let i = 0; i < 35 && !approval; i++) {
      const source = await call(session + '/source');
      if (!sent && /User Verification|Touch the fingerprint sensor/i.test(source)) {
        await call(session + '/execute/sync', 'POST', {
          script: 'mobile: fingerprint', args: [{ fingerprintId: 1 }],
        });
        sent = true;
        console.log('FINGERPRINT_SENT');
      } else if (!selected && /choose a saved passkey|selection mode/i.test(source) && source.includes(testIdentity)) {
        await tap(session, `//*[contains(@text,"${testIdentity}")]`);
        selected = true;
        console.log('TEST_PASSKEY_SELECTED');
      } else if (source.includes('Select to unlock') && source.includes('text="Continue"')) {
        await tap(session, '//*[@text="Continue"]');
      } else if (source.includes(`text="${vaultLabel}"`) && source.includes('text="Open existing vault"')) {
        await tap(session, `//*[@text="${vaultLabel}"]`);
      } else if (source.includes('id/password_text_view') && source.includes('text="Unlock"')) {
        await tap(session, '//*[@resource-id="com.kunzisoft.keepass.libre:id/password_text_view"]');
        await typeVaultPassword();
        await device('shell', 'input', 'keyevent', '4');
        await tap(session, '//*[@text="Unlock"]');
      }
      if (!approval) await tick(400);
    }
    await watch;
    const body = await approval.json();
    const verified = body.code === 0;
    if (!verified && /^IDENTITY_[A-Z0-9_]{3,80}$/.test(body.message ?? '')) {
      console.error('NODE_APPROVAL_DENIED ' + body.message);
    }
    if (!approval.ok() || !verified) throw new Error('Server did not accept the Android assertion');
    console.log('PASSKEY_APPROVED');
    stage = 'deliver Social login callback';
    if (!(await callback).ok()) throw new Error('Social rejected the login callback');
    console.log('SOCIAL_CALLBACK_ACCEPTED');
  } catch (error) {
    const detail = /^(Appium [A-Z]+ failed|Test vault locked)/.test(error.message) ? ' (' + error.message + ')' : '';
    throw new Error(stage + detail);
  } finally {
    if (page) await page.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    if (session) await call(session, 'DELETE').catch(() => {});
    scanner.close();
    scanner.closeAllConnections();
  }
}

main().catch(error => {
  console.error('ANDROID_PASSPORT_FAILED: ' + error.message);
  process.exitCode = 1;
});

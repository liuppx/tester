import { test, type Locator, type Page, type TestInfo } from '@playwright/test';

// Applied only while Playwright renders the screenshot. Hide the entire element
// (including QR graphics and descendants) without changing its layout.
export const screenshotStyle = `
  :is(input[type="password"], input[type="email"], [data-tester-private],
      [autocomplete="one-time-code"], [id*="mnemonic" i], [id*="privateKey" i],
      [id*="secret" i], [id*="password" i], [id*="apiKey" i],
      [class*="api-key" i], [class*="qr-code" i], [class*="qrcode" i],
      [id*="qrcode" i], #accountAddress, #accountDetailAddress, #senderAddress) {
    opacity: 0 !important;
  }
`;

// Playwright forwards the screenshot options to page.screenshot, including for
// temporary snapshots taken when an extension's persistent context closes.
export const failureScreenshot = { mode: 'only-on-failure', style: screenshotStyle } as const;

export async function attachMaskedScreenshot(page: Page, info: TestInfo, mask: Locator[]) {
  // A subsequent failure must never share an automatic screenshot without these masks.
  info.annotations.push({ type: 'custom-screenshot-mask' });
  if (!mask.length) throw new Error('A masked screenshot requires at least one locator');
  for (const locator of mask) await locator.first().waitFor({ state: 'visible', timeout: 3000 });
  const body = await page.screenshot({ style: screenshotStyle, mask, maskColor: '#172337' });
  await info.attach('masked-screenshot', { body, contentType: 'image/png' });
}

/**
 * Capture an explicitly selected part of the UI after its business assertion.
 * Use a static label. Never fall back to a full page or include exception text.
 * A missing optional screenshot must be visible without changing the test verdict.
 */
export async function captureStep(region: Locator, label: string, mask: Locator[] = []) {
  const info = test.info();
  if (!['wallet', 'warehouse', 'router', 'project'].includes(info.project.name)) return;
  if (
    info.tags.includes('@private-screenshot') ||
    info.annotations.some((a) => a.type === 'private-screenshot')
  )
    return;
  if (!/^[\p{L}\p{N} ·（）]{1,40}$/u.test(label)) {
    throw new Error('Use a short, static, non-sensitive screenshot label');
  }
  // Automatic failure captures do not inherit locator masks. Record this
  // before waiting for the locators so even a failed capture stays protected.
  if (mask.length) info.annotations.push({ type: 'step-requires-mask' });
  try {
    for (const locator of mask) await locator.first().waitFor({ state: 'visible', timeout: 2_000 });
    const body = await region.screenshot({
      style: screenshotStyle,
      mask,
      maskColor: '#172337',
      timeout: 3_000,
      scale: 'css',
    });
    await info.attach('步骤 · ' + label, { body, contentType: 'image/png' });
    info.annotations.push({ type: 'step-screenshot', description: label });
  } catch {
    info.annotations.push({ type: 'step-capture-failed', description: label });
  }
}

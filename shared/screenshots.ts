import type { Locator, Page, TestInfo } from '@playwright/test';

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

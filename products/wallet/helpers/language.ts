import { expect, type Page } from '@playwright/test';
import { byId } from './popup';

/** Persist the UI language through Settings before opening Chrome's action popup. */
export async function selectWalletLanguage(page: Page, language: 'zh-CN' | 'en-US'): Promise<void> {
  await byId(page, 'walletHeaderMenuBtn').click();
  await byId(page, 'settingsBtn').click();
  await byId(page, 'settingsPage').waitFor({ state: 'visible' });
  const select = page.locator('#languageSelect');
  const control = page.locator('.custom-select').filter({ has: select });

  // Choosing the current browser default does not dispatch a change. Switch
  // once first so this profile stores an explicit preference for every popup.
  const choices = await select.inputValue() === language
    ? [language === 'zh-CN' ? 'en-US' : 'zh-CN', language]
    : [language];
  for (const choice of choices) {
    await control.locator('.custom-select-trigger').click();
    await control.locator(`.custom-select-option[data-value="${choice}"]`).click();
    await expect(select).toHaveValue(choice);
    await expect(page.locator('html')).toHaveAttribute('lang', choice);
    await expect.poll(() => page.evaluate(async () => {
      const api = globalThis as typeof globalThis & {
        chrome: { storage: { local: { get(key: string): Promise<Record<string, unknown>> } } };
      };
      return (await api.chrome.storage.local.get('language')).language;
    })).toBe(choice);
    // The storage write becomes observable before the change handler's
    // finally block re-enables the select and refreshes its custom trigger.
    await expect(select).toBeEnabled();
    await expect(control.locator('.custom-select-trigger')).toBeEnabled();
  }
  await page.locator('#settingsBackBtn').click();
  await byId(page, 'walletPage').waitFor({ state: 'visible' });
}

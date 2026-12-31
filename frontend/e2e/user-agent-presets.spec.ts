import { expect, test, type Page } from '@playwright/test';
import { adminUser, seedAuth } from './helpers';

/** User-Agent presets follow the selected scrape engine (issue #399). */
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15';

const uaSelect = (page: Page) => page.getByRole('combobox', { name: /^User Agent/ });
const engine = (page: Page) => page.getByRole('combobox', { name: 'Scrape Engine' });
const preset = (page: Page, name: string) => uaSelect(page).getByRole('option', { name });

async function mockApi(page: Page, saved: Record<string, unknown>[]) {
  await seedAuth(page, adminUser);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/admin/retailers' && route.request().method() === 'POST') {
      saved.push(route.request().postDataJSON());
    }
    const responses: Record<string, unknown> = {
      '/api/admin/retailers': [
        { id: 1, domain: 'shop.test', name: 'Test Shop', active: true, use_browser_scraper: false, user_agent: SAFARI },
      ],
      '/api/admin/debug/status': { enabled: true },
      '/api/products': [],
      '/api/profile': adminUser,
      '/api/notifications/recent': { notifications: [] },
      '/api/settings/currencies': [],
    };
    await route.fulfill({ json: responses[path] ?? {} });
  });
}

async function openRetailer(page: Page) {
  const saved: Record<string, unknown>[] = [];
  await mockApi(page, saved);
  await page.goto('/admin/retailers');
  await page.getByText('Test Shop').click();
  if (!(await engine(page).isVisible())) await page.getByText('Page acquisition').click();
  await expect(engine(page)).toBeVisible();
  return saved;
}

async function openDebug(page: Page) {
  await mockApi(page, []);
  await page.goto('/admin/debug');
  await page.getByRole('button', { name: 'Fetch Options' }).click();
  await page.getByLabel(/Fetch differently/).check();
  await expect(engine(page)).toBeVisible();
}

for (const [screen, open] of [['retailer settings', openRetailer], ['Scrape Inspector', openDebug]] as const) {
  test(`offers only the presets each engine can use in the ${screen}`, async ({ page }) => {
    await open(page);
    await uaSelect(page).selectOption('');
    for (const name of ['macOS - Safari', 'Windows 11 / 10 - Firefox', 'iPad - Chrome']) {
      await expect(preset(page, name)).toBeEnabled();
    }

    await engine(page).selectOption('impersonated');
    await expect(preset(page, 'macOS - Safari')).toBeDisabled();
    await expect(preset(page, 'Windows 11 / 10 - Firefox')).toBeEnabled();
    await expect(uaSelect(page)).toHaveAccessibleDescription(/no Safari profile/);

    await engine(page).selectOption('browser');
    for (const name of ['macOS - Safari', 'Windows 11 / 10 - Firefox', 'iPad - Chrome']) {
      await expect(preset(page, name)).toBeDisabled();
    }
    await expect(preset(page, 'macOS - Chrome')).toBeEnabled();
    await expect(uaSelect(page)).toHaveAccessibleDescription(/Browser Scraper runs Chromium/);
  });
}

test('keeps a saved User-Agent that no longer fits, with a warning', async ({ page }) => {
  const saved = await openRetailer(page);
  await expect(page.getByRole('status').filter({ hasText: 'Engine mismatch' })).toHaveCount(0);

  await engine(page).selectOption('browser');
  await expect(uaSelect(page)).toHaveValue(SAFARI);
  await expect(preset(page, 'macOS - Safari')).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'specifies safari' })).toBeVisible();

  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toMatchObject({ use_browser_scraper: true, user_agent: SAFARI });
});

test('still accepts custom User-Agent text with the Browser Scraper', async ({ page }) => {
  const saved = await openRetailer(page);
  await engine(page).selectOption('browser');
  await page.getByRole('textbox', { name: 'Custom User-Agent' }).fill('MyBot/1.0');
  await expect(uaSelect(page)).toHaveValue('MyBot/1.0');
  await expect(preset(page, 'Custom User-Agent')).toBeEnabled();

  await page.getByRole('button', { name: /^Save/ }).first().click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toMatchObject({ user_agent: 'MyBot/1.0' });
});

import { expect, test, type Page } from '@playwright/test';
import { adminUser, seedAuth } from './helpers';

/** "Stock from Browser" in the retailer settings (issue #391). */
const setting = (page: Page) => page.getByRole('combobox', { name: 'Stock from Browser' });

async function openRetailer(page: Page, retailer: Record<string, unknown>) {
  const saved: Record<string, unknown>[] = [];
  await seedAuth(page, adminUser);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/admin/retailers' && route.request().method() === 'POST') saved.push(route.request().postDataJSON());
    const responses: Record<string, unknown> = {
      '/api/admin/retailers': [{ id: 1, domain: 'shop.test', name: 'Test Shop', active: true, use_browser_scraper: false, ...retailer }],
      '/api/products': [],
      '/api/profile': adminUser,
      '/api/notifications/recent': { notifications: [] },
      '/api/settings/currencies': [],
    };
    await route.fulfill({ json: responses[path] ?? {} });
  });
  await page.goto('/admin/retailers');
  await page.getByText('Test Shop').click();
  if (!(await setting(page).isVisible())) await page.getByText('Page acquisition').click();
  await expect(setting(page)).toBeVisible();
  return saved;
}

const save = (page: Page) => page.getByRole('button', { name: /^Save/ }).first().click();

test('starts automatic and saves what the admin decides', async ({ page }) => {
  const saved = await openRetailer(page, {});
  await expect(setting(page)).toHaveValue('auto');
  await expect(setting(page).getByRole('option')).toHaveText(['Automatic (off)', 'Always on', 'Never']);
  await setting(page).selectOption('off');
  await save(page);
  await expect.poll(() => saved.at(-1)?.browser_stock_mode).toBe('off');
});

test('shows that it was turned on automatically, and keeps it so when something else is saved', async ({ page }) => {
  const saved = await openRetailer(page, { browser_stock_mode: 'learned' });
  await expect(setting(page)).toHaveValue('learned');
  await page.getByRole('combobox', { name: 'Scrape Engine' }).selectOption('impersonated');
  await save(page);
  await expect.poll(() => saved.at(-1)).toMatchObject({ browser_stock_mode: 'learned', use_impersonated_http: true });
});

test('cannot be set while the browser scraper reads the whole page', async ({ page }) => {
  await openRetailer(page, { use_browser_scraper: true });
  await expect(setting(page)).toBeDisabled();
  await expect(setting(page)).toHaveAccessibleDescription(/already reads the whole page/);
});

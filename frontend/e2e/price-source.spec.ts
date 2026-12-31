import { expect, test } from '@playwright/test';
import { adminUser, seedAuth } from './helpers';

/** The optional price source of a retailer (issue #352). */
test('says what is shared before a price source is saved, and why its last call failed', async ({ page }) => {
  const source = {
    id: 'asin', label: 'Asin', retailer: 'Amazon', website: 'https://www.asin.dev', has_api_key: true,
    data_notice: 'On every check, the ASIN and Amazon store of each tracked product of this retailer are sent to asin.dev.',
    last_error: { message: 'HTTP 402 api_limit', at: '2026-12-31T12:00:00.000Z', paused_until: '2026-12-31T13:00:00.000Z' },
  };
  await seedAuth(page, { ...adminUser, locale: null });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/admin/retailers': [{ id: 1, domain: 'shop.test', name: 'Test Shop', active: true, price_source: null }],
      '/api/admin/price-sources': [source],
      '/api/admin/price-sources/asin': [{ ...source, last_error: null }],
      '/api/admin/debug/status': { enabled: true },
      '/api/products': [],
      '/api/profile': { ...adminUser, locale: null },
      '/api/notifications/recent': { notifications: [] },
      '/api/settings/currencies': [],
    };
    await route.fulfill({ json: responses[path] ?? {} });
  });

  await page.goto('/admin/retailers');
  await page.getByText('Test Shop').click();
  const picker = page.getByRole('combobox', { name: 'Price source' });
  if (!(await picker.isVisible())) await page.getByText('Page acquisition').click();
  await expect(page.getByText(source.data_notice)).toHaveCount(0);

  await picker.selectOption('asin');
  await expect(page.getByText(source.data_notice)).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Last call failed: HTTP 402 api_limit' })).toContainText('Calls are paused until');

  // A new key starts afresh.
  await page.getByPlaceholder(/leave empty to keep existing/).fill('test-key');
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText('Last call failed')).toHaveCount(0);
});

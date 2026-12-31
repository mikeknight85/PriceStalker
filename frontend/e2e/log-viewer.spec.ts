import { expect, test } from '@playwright/test';
import { adminUser, seedAuth } from './helpers';

test('shows a log entry whose trace is a string', async ({ page }) => {
  await seedAuth(page, adminUser);
  const log = {
    id: 1, level: 'WARN', context: 'Scraper', message: 'Scrape failed',
    created_at: '2026-12-31T00:00:00Z', details: { trace: 'first step<br>second step' },
  };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/admin/logs': { logs: [log], total: 1, pages: 1, contexts: ['Scraper'] },
      '/api/admin/retailers': [],
      '/api/products': [],
      '/api/notifications/recent': { notifications: [] },
    };
    await route.fulfill({ json: responses[path] ?? {} });
  });

  await page.goto('/admin/logs');
  await page.getByRole('button', { name: 'View' }).click();
  await expect(page.getByText('first step', { exact: true })).toBeVisible();
  await expect(page.getByText('second step', { exact: true })).toBeVisible();
});

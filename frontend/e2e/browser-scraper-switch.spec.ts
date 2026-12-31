import { expect, test, type Page } from '@playwright/test';
import { adminUser, authenticatedUser, seedAuth, type TestUser } from './helpers';

/** The Browser Scraper's master switch, and what depends on it (issue #306). */
const SHOPS = [
  { id: 1, domain: 'app.test', name: 'App Shop', active: true, use_browser_scraper: true },
  { id: 2, domain: 'plain.test', name: 'Plain Shop', active: true, use_browser_scraper: false },
];

async function open(page: Page, path: string, over: {
  user?: TestUser; settings?: Record<string, unknown>; test?: object; addError?: object;
} = {}) {
  const saved: Record<string, unknown>[] = [];
  const settings: Record<string, unknown> = {
    browser_scraper_enabled: 'true', remote_scraper_url: 'http://scraper:5100/scrape', ...over.settings,
  };
  const user = over.user ?? adminUser;
  await seedAuth(page, user);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === '/api/admin/settings' && request.method() === 'PUT') {
      saved.push(request.postDataJSON());
      Object.assign(settings, request.postDataJSON());
      settings.browser_scraper_enabled = String(settings.browser_scraper_enabled);
    }
    if (pathname === '/api/products' && request.method() === 'POST') {
      return route.fulfill({ status: 400, json: over.addError });
    }
    const responses: Record<string, unknown> = {
      '/api/admin/settings': settings,
      '/api/admin/command': over.test,
      '/api/admin/retailers': SHOPS,
      '/api/products': [],
      '/api/profile': user,
      '/api/notifications/recent': { notifications: [] },
      '/api/settings/currencies': [],
    };
    return route.fulfill({ json: responses[pathname] ?? {} });
  });
  await page.goto(path);
  return saved;
}

const masterSwitch = (page: Page) => page.getByRole('switch', { name: 'Enable Browser Scraper' });
const openNetwork = (page: Page) => page.getByText('Network & Integration').click();

test('switches off without losing the URL', async ({ page }) => {
  const saved = await open(page, '/admin/system');
  await openNetwork(page);
  await expect(masterSwitch(page)).toBeChecked();
  await masterSwitch(page).click();
  await expect(page.getByLabel('Browser Scraper URL')).toBeHidden();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saved.at(-1)).toMatchObject({
    browser_scraper_enabled: false, remote_scraper_url: 'http://scraper:5100/scrape',
  });
  await expect(masterSwitch(page)).not.toBeChecked();
  await masterSwitch(page).click();
  await expect(page.getByLabel('Browser Scraper URL')).toHaveValue('http://scraper:5100/scrape');
});

test('is on for an install that has no such setting', async ({ page }) => {
  await open(page, '/admin/system', { settings: { browser_scraper_enabled: undefined } });
  await openNetwork(page);
  await expect(masterSwitch(page)).toBeChecked();
});

for (const [label, answer] of [
  ['Connected', { success: true, message: 'Connected to the Browser Scraper. 1 of 3 browsers in use.' }],
  ['Unreachable', { success: false, error: 'The Browser Scraper did not answer (connection refused).' }],
] as const) {
  test(`tests the connection: ${label}`, async ({ page }) => {
    await open(page, '/admin/system', { test: answer });
    await openNetwork(page);
    await page.getByRole('button', { name: 'Test Browser Scraper' }).click();
    const status = page.getByRole('status').filter({ hasText: label });
    await expect(status).toContainText('message' in answer ? answer.message : answer.error);
    await page.getByLabel('Browser Scraper URL').fill('http://other:5100');
    await expect(status).toBeHidden();
  });
}

test('shows on a retailer that needs the browser that it is off for the whole system', async ({ page }) => {
  await open(page, '/admin/retailers', { settings: { browser_scraper_enabled: 'false' } });
  const card = (name: string) => page.locator('.settings-card', { hasText: name });
  await expect(card('App Shop').getByText('Browser off system-wide')).toBeVisible();
  await expect(card('Plain Shop').getByText('Standard HTTP')).toBeVisible();
  await expect(card('Plain Shop').getByText('Browser off system-wide')).toHaveCount(0);

  await page.getByText('App Shop').click();
  const note = page.getByRole('note').filter({ hasText: 'switched off for the whole system' });
  if (!(await note.isVisible())) await page.getByText('Page acquisition').click();
  await expect(note).toContainText('keep their last price and stock');
  await page.getByRole('combobox', { name: 'Scrape Engine' }).selectOption('standard');
  await expect(note).toBeHidden();
});

test('does not warn while the browser can be used', async ({ page }) => {
  await open(page, '/admin/retailers');
  await expect(page.getByText('App Shop')).toBeVisible();
  await expect(page.getByText('Browser off system-wide')).toHaveCount(0);
});

const add = async (page: Page) => {
  await page.getByLabel('Product URL').fill('https://app.test/p/1');
  await page.getByRole('button', { name: 'Add Product', exact: true }).click();
};

test('leads an admin from a failed add to the retailer it is about', async ({ page }) => {
  await open(page, '/products/new', {
    addError: { error: 'Set Scrape Engine to Browser Scraper.', adminLink: { section: 'retailers', retailer: 'app.test' } },
  });
  await add(page);
  await page.getByRole('link', { name: 'Open app.test' }).click();
  await expect(page).toHaveURL(/\/admin\/retailers\?retailer=app\.test/);
  await expect(page.getByText('App Shop')).toBeVisible();
  await expect(page.getByText('Plain Shop')).toHaveCount(0);
});

test('shows other users the message without a link', async ({ page }) => {
  await open(page, '/products/new', { user: authenticatedUser, addError: { error: 'Ask your administrator.' } });
  await add(page);
  const alert = page.locator('.alert-error');
  await expect(alert).toContainText('Ask your administrator.');
  await expect(alert.getByRole('link')).toHaveCount(0);
});

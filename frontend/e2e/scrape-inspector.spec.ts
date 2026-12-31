import { expect, test, type Page, type Route } from '@playwright/test';
import { adminUser, seedAuth } from './helpers';

/** The Scrape Inspector at /admin/debug (issue #376). */
const URL_ = 'https://example.com/keyboard';
const entry = (selector: string, status: string, rest: object = {}) => ({
  category: 'price', selector, tier: 'retailer', status, rawMatchCount: 1, denoisedMatchCount: 1, sampleValues: [], ...rest,
});
const storedConfig = { id: 7, domain: 'example.com', name: 'Example', price_selectors: ['.good', '.bad'], name_selectors: ['h1'] };

const inspected = {
  name: 'Test Keyboard',
  retailerName: 'Example Shop',
  price: { price: 99.99, currency: 'USD' },
  imageUrl: null,
  url: URL_,
  stockStatus: 'in_stock',
  aiStatus: null,
  priceCandidates: [{ price: 89.5, currency: 'USD', method: 'member-price', selector: '.club', confidence: 0.8 }],
  needsReview: false,
  selectedMethod: 'custom-css',
  resolvedDomain: 'example.com',
  debugSessionId: 'session-1',
  debugFileUrl: '/debug_files/debug_1.html',
  html: '<div class="good" data-x="1">$99.99</div><div class="bad">Call</div>',
  storedConfig,
  selectorDiagnostics: [
    entry('.good', 'winner', { parsedValues: ['USD 99.99'] }),
    entry('.bad', 'parse_failed', { sampleValues: ['Call'], reason: 'The text could not be read as a price' }),
  ],
  extractionSteps: ['Scraper | Identify | Domain: example.com'],
};

type Body = Record<string, any>;
interface Calls { inspect: Body[]; evaluate: Body[]; save: Body[] }

async function open(page: Page, handlers: Record<string, (route: Route, body: Body) => unknown> = {}): Promise<Calls> {
  const calls: Calls = { inspect: [], evaluate: [], save: [] };
  await seedAuth(page, adminUser);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = route.request().method() === 'POST' ? (route.request().postDataJSON() as Body) : {};
    if (path === '/api/admin/debug/inspect') calls.inspect.push(body);
    if (path === '/api/admin/debug/evaluate') calls.evaluate.push(body);
    if (path === '/api/admin/retailers/selectors') calls.save.push(body);
    if (handlers[path]) return handlers[path](route, body);
    const { html: _html, ...cached } = inspected;
    const responses: Record<string, unknown> = {
      '/api/admin/debug/status': { enabled: true },
      '/api/admin/debug/inspect': inspected,
      '/api/admin/debug/evaluate': { ...cached, fromCache: true, selectorDiagnostics: [inspected.selectorDiagnostics[0]] },
      '/api/admin/retailers/selectors': { ...storedConfig, price_selectors: ['.good'] },
      '/api/profile': adminUser,
      '/api/notifications/recent': { notifications: [] },
    };
    return route.fulfill({ json: responses[path] ?? {} });
  });
  await page.goto('/admin/debug');
  return calls;
}

async function inspect(page: Page, value = URL_) {
  await page.getByLabel('Product URL or ID').fill(value);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Test Keyboard' })).toBeVisible();
}

const removeBad = (page: Page) => page.getByRole('row', { name: /\.bad/ }).getByRole('button', { name: 'Remove' }).click();
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save to Retailer Config' });

test('there is one debug entry in the menu, and it opens the inspector', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: 'Scrape Inspector' })).toBeVisible();
  await page.getByRole('button', { name: /Acceptance User|user menu/i }).first().click();
  await expect(page.getByRole('link', { name: 'Debug' })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Scrape Inspector' })).toHaveCount(0);
});

test('tries a change on the fetched page and saves only the changed list', async ({ page }) => {
  const calls = await open(page);
  await inspect(page);
  await expect(page.getByText('The text could not be read as a price')).toBeVisible();

  await removeBad(page);
  await expect(page.getByText('Cached dry-run', { exact: true })).toBeVisible();
  expect(calls.evaluate[0]).toEqual({ debugSessionId: 'session-1', config: { price_selectors: ['.good'] } });
  // Fetching again would drop the changes.
  await expect(page.getByRole('button', { name: 'Re-fetch' })).toBeDisabled();

  await saveButton(page).click();
  await expect(saveButton(page)).toHaveCount(0);
  expect(calls.save).toEqual([{
    domain: 'example.com', name: 'Example Shop',
    changes: { price_selectors: { from: ['.good', '.bad'], to: ['.good'] } },
  }]);
  expect(calls.inspect).toHaveLength(1);
});

test('moves the changes onto a config that changed in the meantime', async ({ page }) => {
  let isFirst = true;
  const calls = await open(page, {
    '/api/admin/retailers/selectors': (route) => {
      if (!isFirst) return route.fulfill({ json: storedConfig });
      isFirst = false;
      return route.fulfill({ status: 409, json: { error: 'example.com was changed in the meantime. Nothing was saved.' } });
    },
    '/api/admin/retailers/lookup': (route) => route.fulfill({ json: { ...storedConfig, price_selectors: ['.learned', '.good', '.bad'] } }),
  });
  await inspect(page);
  await removeBad(page);
  await saveButton(page).click();
  await expect(page.getByText(/changed in the meantime/)).toBeVisible();

  await saveButton(page).click();
  await expect.poll(() => calls.save.length).toBe(2);
  expect(calls.save[1]!.changes).toEqual({
    price_selectors: { from: ['.learned', '.good', '.bad'], to: ['.good', '.learned'] },
  });
});

test('does not keep a selector the server refused', async ({ page }) => {
  await open(page, {
    '/api/admin/debug/evaluate': (route) => route.fulfill({ status: 400, json: { error: 'The selector takes too long on this page.' } }),
  });
  await inspect(page);
  await page.getByLabel('Selector', { exact: true }).fill('~(a+)+$~');
  await page.getByRole('button', { name: 'Add & Re-test' }).click();
  await expect(page.getByText('takes too long on this page').first()).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
});

test('inspects a tracked product with its option, and fetches it differently on request', async ({ page }) => {
  const calls = await open(page, {
    '/api/products/42': (route) => route.fulfill({ json: { id: 42, url: URL_, variant_id: 'v1', variant_options: ['Red'], variant_label: 'Red' } }),
  });
  await page.getByRole('button', { name: 'Fetch Options' }).click();
  await page.getByLabel(/Fetch differently/).check();
  await page.getByRole('combobox', { name: 'Scrape Engine' }).selectOption('plain');
  await inspect(page, '42');
  expect(calls.inspect[0]).toMatchObject({ url: URL_, productId: 42, variant_id: 'v1', variant_options: ['Red'], fetch: { engine: 'plain' } });
  await expect(page.getByRole('link', { name: 'Product #42' })).toHaveAttribute('href', '/products/42');
});

test('uses a candidate as the kind of price it was found as, and shows matched elements', async ({ page }) => {
  const calls = await open(page);
  await inspect(page);
  await page.getByText(/All Candidates/).click();
  await page.getByRole('row', { name: /\.club/ }).getByRole('button', { name: 'Use' }).click();
  await expect.poll(() => calls.evaluate[0]?.config).toEqual({ member_price_selectors: ['.club'] });

  await page.getByLabel('Selector', { exact: true }).fill('.good');
  await expect(page.getByText('On the page: 1 element(s)')).toBeVisible();
  await page.getByText('Matched elements on the page').click();
  await expect(page.getByText('data-x="1"')).toBeVisible();
});

test('explains a missing price, an open option choice and an unreadable stock', async ({ page }) => {
  await open(page, {
    '/api/admin/debug/inspect': (route) => route.fulfill({
      json: {
        ...inspected, price: null, stockStatus: 'unknown', stockUnknownReason: 'stock_unrecognised', failureReason: 'variant_choice_needed',
        variantChoice: { by: 'open', options: [{ label: '64 GB' }, { label: '128 GB' }] },
      },
    }),
  });
  await inspect(page);
  await expect(page.getByText(/sells several options at different prices/)).toBeVisible();
  await expect(page.getByText(/64 GB, 128 GB/)).toBeVisible();
  await expect(page.getByText(/words no rule recognises/)).toBeVisible();
});

test('survives an empty answer', async ({ page }) => {
  await open(page, { '/api/admin/debug/inspect': (route) => route.fulfill({ json: {} }) });
  await page.getByLabel('Product URL or ID').fill(URL_);
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(page.getByText('No product title extracted')).toBeVisible();
  await expect(page.getByText(/could not be displayed|Something went wrong/i)).toHaveCount(0);
});

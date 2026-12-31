import { expect, test, type Page } from '@playwright/test';
import { adminUser, authenticatedUser, seedAuth, type TestUser } from './helpers';

/** The "Stock unknown" badge and its explanation (issue #391). */
const listing = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  item_id: 1,
  name: `Widget ${id}`,
  url: `https://www.shop${id}.test/widget`,
  retailer_name: `Shop ${id}`,
  category: null,
  current_price: 25,
  converted_price: null,
  currency: 'USD',
  checking_paused: false,
  failure_streak: 0,
  unavailable_reason: null,
  last_checked: '2026-01-01T00:00:00Z',
  next_check_at: null,
  created_at: '2025-12-01T00:00:00Z',
  refresh_interval: 43200,
  stock_status: 'unknown',
  sparkline: [],
  ...over,
});

const listings = [
  listing(1, { unavailable_reason: 'stock_not_found' }),
  listing(2, { unavailable_reason: 'stock_unrecognised' }),
  listing(3, { stock_status: 'out_of_stock' }),
  listing(4, { last_checked: null }),
  listing(5, { checking_paused: true, unavailable_reason: 'stock_not_found' }),
  listing(6, { failure_streak: 2, unavailable_reason: 'site_timeout' }),
];

const item = {
  id: 1,
  name: 'Widget',
  image_url: null,
  category: null,
  listings,
  store_count: listings.length,
  any_in_stock: false,
  best_price: 25,
  best_price_currency: 'USD',
  best_price_listing_ids: [],
  comparable_count: 1,
  excluded_count: 0,
  out_of_stock_count: 1,
  price_spread: null,
  all_tied: false,
  target_price: null,
};

const stockHistory = {
  history: [{ id: 1, product_id: 1, status: 'unknown', changed_at: '2026-01-01T00:00:00Z' }],
  stats: { availability_percent: 0, outage_count: 0, current_status: 'unknown', days_in_current_status: 1 },
};

async function open(page: Page, path: string, user: TestUser = authenticatedUser) {
  await seedAuth(page, user);
  await page.route('**/api/**', async (route) => {
    const apiPath = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/products': listings,
      '/api/products/items': [item],
      '/api/products/items/1': item,
      '/api/products/items/1/stock': {
        item,
        series: listings.map(l => ({
          productId: l.id, retailerName: l.retailer_name, url: l.url, stockStatus: l.stock_status, ...stockHistory,
        })),
      },
      '/api/products/1': listings[0],
      '/api/prices/1/stock-history': stockHistory,
      '/api/profile': user,
      '/api/notifications/recent': { notifications: [] },
      '/api/settings/currencies': [],
      '/api/admin/retailers': [],
    };
    await route.fulfill({ json: responses[apiPath] ?? {} });
  });
  await page.goto(path);
}

const badge = (page: Page, shop: number) => page.getByRole('button', { name: `Stock unknown at Shop ${shop},` });
const NOT_FOUND = /found no stock information/;
const UNRECOGNISED = /not in a form we recognise/;

test('marks only stores that were checked and could not say', async ({ page }) => {
  await open(page, '/products?view=all');
  await expect(badge(page, 1)).toBeVisible();
  await expect(badge(page, 2)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Stock unknown at/ })).toHaveCount(2);
});

test('opens a different explanation for each cause, by keyboard and by click', async ({ page }) => {
  await open(page, '/products?view=all');

  await badge(page, 1).focus();
  await expect(page.getByText(NOT_FOUND)).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(badge(page, 1)).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(NOT_FOUND)).toBeVisible();

  await badge(page, 2).click();
  await expect(page.getByText(UNRECOGNISED)).toBeVisible();
  // Neither press followed the card's own link.
  await expect(page).toHaveURL(/\/products\?/);
});

test('explains it in the grouped view without claiming "Not in stock"', async ({ page }) => {
  await open(page, '/products?view=items');
  await expect(page.locator('.item-card-stock')).toHaveText('Stock unknown');
  await badge(page, 1).click();
  await expect(page.getByText(NOT_FOUND)).toBeVisible();
});

test('explains it on the store list and the stock table of a product', async ({ page }) => {
  await open(page, '/items/1');
  await badge(page, 2).click();
  await expect(page.getByText(UNRECOGNISED)).toBeVisible();

  await page.goto('/items/1/stock');
  await expect(page.getByText('Not Confirmed in Stock')).toBeVisible();
  await badge(page, 1).click();
  await expect(page.getByText(NOT_FOUND)).toBeVisible();
  for (const part of ['.item-stock-matrix-table', '.item-swimlane-stores']) {
    for (const label of ['Not checked yet', 'Paused', 'Check failed']) {
      await expect(page.locator(part).getByText(label, { exact: true })).toBeVisible();
    }
  }
});

for (const path of ['/products/1', '/products/1/stock']) {
  test(`shows the explanation straight away on ${path}`, async ({ page }) => {
    await open(page, path);
    await expect(page.getByText(NOT_FOUND)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open retailer settings' })).toHaveCount(0);
  });
}

test('gives administrators the retailer advice, for the case it applies to', async ({ page }) => {
  await open(page, '/products?view=all', adminUser);
  await badge(page, 2).click();
  await expect(page.getByRole('link', { name: 'Open logs' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open retailer settings' })).toBeHidden();

  await badge(page, 1).click();
  await page.getByRole('link', { name: 'Open retailer settings' }).click();
  await expect(page).toHaveURL(/\/admin\/retailers\?retailer=shop1\.test/);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('opens by touch and does not widen the page', async ({ page }) => {
    // Compared with the page before opening rather than with zero: the header
    // alone can overflow a phone by a few pixels, depending on the fonts.
    const pageWidth = () => page.evaluate(() => document.documentElement.scrollWidth);

    for (const view of ['all', 'items']) {
      await open(page, `/products?view=${view}`);
      await expect(badge(page, 1)).toBeVisible();
      const before = await pageWidth();

      await badge(page, 1).tap();
      const explanation = page.getByText(NOT_FOUND);
      await expect(explanation).toBeVisible();
      expect(await pageWidth()).toBe(before);
      const box = await explanation.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
  });
});

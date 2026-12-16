import { expect, test } from '@playwright/test';

const adminUser = {
  id: 1,
  email: 'admin@example.test',
  name: 'Admin User',
  currency: 'AUD',
  locale: 'en-AU',
  is_admin: true,
  categories: ['Clothing'],
};

const baseRetailer = {
  id: 10,
  domain: 'myer.com.au',
  name: 'Myer',
  status: 'OK',
  use_proxy: false,
  use_browser_scraper: false,
  currency_hint: 'AUD',
  name_selectors: [],
  retailer_name_selectors: [],
  price_selectors: ['.price'],
  deal_price_selectors: [],
  original_price_selectors: [],
  member_price_selectors: [],
  image_selectors: [],
  stock_selectors: [],
  price_regex: [],
  name_regex: [],
  image_regex: [],
  in_stock_phrases: [],
  out_of_stock_phrases: [],
  pre_order_phrases: [],
  pre_order_price_selectors: [],
  exclusion_selectors: [],
  jsonld_image_key: null,
  prefer_jsonld_image: null,
  jsonld_price_key: null,
  jsonld_name_key: null,
  user_agent: null,
  referrer: null,
  custom_selectors: null,
  variant_config: null,
  description: null,
  active: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const baseProduct = {
  id: 1,
  user_id: 1,
  url: 'https://www.myer.com.au/p/shirt',
  name: 'Linen Shirt',
  image_url: null,
  refresh_interval: 43200,
  last_checked: '2026-12-17T00:00:00Z',
  next_check_at: '2026-12-17T12:00:00Z',
  stock_status: 'in_stock',
  price_drop_threshold: null,
  target_price: null,
  notify_back_in_stock: false,
  ai_verification_disabled: false,
  ai_extraction_disabled: false,
  checking_paused: false,
  category: 'Clothing',
  created_at: '2026-01-01T00:00:00Z',
  current_price: 49,
  member_price: null,
  original_price: null,
  currency: 'AUD',
  converted_price: 49,
  converted_currency: 'AUD',
  ai_status: null,
  retailer_name: 'Myer',
  variant_options: ['M', 'Dusty Blue'],
  variant_id: '315818620',
  variant_label: 'M / Dusty Blue',
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'acceptance-token');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('background-particles', 'disabled');
  }, adminUser);
});

test('Admin Retailers: Detect Strategy populates JSON config and saves variant_config', async ({ page }) => {
  let savedPayload: any = null;

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;

    if (path === '/api/profile') return route.fulfill({ json: adminUser });
    if (path === '/api/admin/debug/status') return route.fulfill({ json: { enabled: true } });
    if (path === '/api/settings/currencies') return route.fulfill({ json: [] });
    if (path === '/api/admin/retailers' && req.method() === 'GET') {
      return route.fulfill({ json: [baseRetailer] });
    }
    if (path === '/api/admin/retailers/detect-variant-strategy' && req.method() === 'POST') {
      return route.fulfill({
        json: {
          found: true,
          variant_config: {
            mode: 'json',
            json: {
              sourceType: 'css',
              source: 'script#__NEXT_DATA__',
              variantsPath: 'props.pageProps.variants',
              optionPaths: ['size', 'colour'],
              availabilityPath: 'isBuyable',
              pricePath: 'price',
              idPath: 'id',
            },
          },
          variants: [
            { id: '1', label: 'M / Dusty Blue', options: ['M', 'Dusty Blue'], stockStatus: 'in_stock', inStock: true, price: 49, currency: 'AUD' },
          ],
        },
      });
    }
    if (path === '/api/admin/retailers' && req.method() === 'POST') {
      savedPayload = req.postDataJSON();
      return route.fulfill({ json: { ...baseRetailer, variant_config: savedPayload.variant_config } });
    }

    return route.fulfill({ json: {} });
  });

  await page.goto('/admin/retailers');
  await page.locator('.settings-card', { hasText: 'myer.com.au' }).first().click({ force: true });

  await page.getByRole('button', { name: /Variant tracking/i }).click({ force: true });
  await page.getByPlaceholder('https://retailer.example.com/product-with-variants').fill('https://www.myer.com.au/p/shirt');
  await page.getByRole('button', { name: 'Detect Strategy' }).click({ force: true });

  await expect(page.getByText(/Detected JSON strategy \(1 variants found\)/)).toBeVisible();
  await expect(page.locator('input[value="script#__NEXT_DATA__"]')).toBeVisible();

  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/api/admin/retailers' && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Save', exact: true }).last().click({ force: true }),
  ]);
  expect(savedPayload?.variant_config?.mode).toBe('json');
  expect(savedPayload?.variant_config?.json?.variantsPath).toBe('props.pageProps.variants');
});

test('ProductForm: auto-detects variants and submits bound variant_id + options', async ({ page }) => {
  let createPayload: any = null;

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;

    if (path === '/api/profile') return route.fulfill({ json: adminUser });
    if (path === '/api/settings/discovery/status') return route.fulfill({ json: { enabled: false } });
    if (path === '/api/settings/product-defaults') return route.fulfill({ json: { refresh_interval: 43200, instance_refresh_interval: 43200 } });
    if (path === '/api/products' && req.method() === 'GET') return route.fulfill({ json: [] });
    if (path === '/api/products/items') return route.fulfill({ json: [] });
    if (path === '/api/products/discover-variants' && req.method() === 'POST') {
      return route.fulfill({
        json: {
          url: 'https://www.myer.com.au/p/shirt',
          strategy: 'json',
          variants: [
            { id: '315818620', label: 'M / Dusty Blue', options: ['M', 'Dusty Blue'], stockStatus: 'in_stock', inStock: true, price: 49, currency: 'AUD' },
          ],
        },
      });
    }
    if (path === '/api/products' && req.method() === 'POST') {
      createPayload = req.postDataJSON();
      return route.fulfill({ status: 201, json: { ...baseProduct, id: 99 } });
    }
    if (path === '/api/products/99') return route.fulfill({ json: { ...baseProduct, id: 99, stats: { min_price: 49, max_price: 49, avg_price: 49, price_count: 1 } } });
    if (path === '/api/prices/99/history') return route.fulfill({ json: { product: { ...baseProduct, id: 99 }, prices: [] } });

    return route.fulfill({ json: {} });
  });

  await page.goto('/products/new');
  await page.getByLabel('Product URL').fill('https://www.myer.com.au/p/shirt');
  await page.getByRole('button', { name: /Track specific variant/i }).click({ force: true });
  await page.getByRole('button', { name: /Auto-detect variants/i }).click({ force: true });

  await page.getByRole('button', { name: /M \/ Dusty Blue/i }).click({ force: true });
  await expect(page.getByText(/Bound variant ID:/)).toBeVisible();

  await page.getByRole('button', { name: /Add Product/i }).click({ force: true });
  expect(createPayload?.variant_id).toBe('315818620');
  expect(createPayload?.variant_options).toEqual(['M', 'Dusty Blue']);
  expect(createPayload?.variant_label).toBe('M / Dusty Blue');
});

test('ProductDetail: shows inline 422 error on invalid variant edit and updates on valid edit', async ({ page }) => {
  let currentProduct = { ...baseProduct };

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;

    if (path === '/api/profile') return route.fulfill({ json: adminUser });
    if (path === '/api/products/items') return route.fulfill({ json: [] });
    if (path === '/api/products/1' && req.method() === 'GET') {
      return route.fulfill({
        json: { ...currentProduct, stats: { min_price: 49, max_price: 49, avg_price: 49, price_count: 1 } },
      });
    }
    if (path === '/api/prices/1/history') return route.fulfill({ json: { product: currentProduct, prices: [] } });
    if (path === '/api/products/1' && req.method() === 'PUT') {
      const body = req.postDataJSON();
      if (Array.isArray(body.variant_options) && body.variant_options.includes('XXXL-MISSING')) {
        return route.fulfill({
          status: 422,
          json: { error: 'The selected variant could not be found on the page. Previous variant was kept.' },
        });
      }
      currentProduct = {
        ...currentProduct,
        variant_options: body.variant_options ?? null,
        variant_id: body.variant_id ?? null,
        variant_label: body.variant_label ?? 'L / Dusty Blue',
      };
      return route.fulfill({ json: currentProduct });
    }

    return route.fulfill({ json: {} });
  });

  await page.goto('/products/1');
  await expect(page.getByText('M / Dusty Blue')).toBeVisible();

  await page.getByRole('button', { name: 'Edit tracked variant' }).click({ force: true });
  await page.getByLabel('Target variant options').fill('XXXL-MISSING');
  await page.getByRole('button', { name: 'Save', exact: true }).click({ force: true });

  await expect(page.getByText('The selected variant could not be found on the page. Previous variant was kept.')).toBeVisible();

  await page.getByLabel('Target variant options').fill('L, Dusty Blue');
  await page.getByRole('button', { name: 'Save', exact: true }).click({ force: true });

  await expect(page.getByText('L / Dusty Blue')).toBeVisible();
});

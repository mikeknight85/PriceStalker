import { expect, test } from '@playwright/test';

const authenticatedUser = {
  id: 1,
  email: 'e2e@example.test',
  name: 'E2E User',
  currency: 'USD',
  locale: 'en-US',
  is_admin: false,
  categories: ['Electronics'],
};

const adminUser = { ...authenticatedUser, is_admin: true };

const marketplaceOnlineProduct = {
  id: 1,
  user_id: 1,
  name: 'Breville Kettle',
  url: 'https://www.bigw.com.au/product/breville-kettle/p/123',
  category: 'Electronics',
  current_price: 99,
  currency: 'USD',
  checking_paused: false,
  stock_status: 'in_stock',
  is_online_only: true,
  is_marketplace: true,
  sparkline: [],
};

const regularProduct = {
  id: 2,
  user_id: 1,
  name: 'Standard Toaster',
  url: 'https://www.bigw.com.au/product/toaster/p/456',
  category: 'Electronics',
  current_price: 45,
  currency: 'USD',
  checking_paused: false,
  stock_status: 'in_stock',
  is_online_only: false,
  is_marketplace: false,
  sparkline: [],
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/auth/registration-status': { enabled: true },
      '/api/auth/oidc/config/public': {
        policy: 'local',
        oidc_enabled: false,
        oidc_provider_name: null,
      },
      '/api/products': [marketplaceOnlineProduct, regularProduct],
      '/api/products/items': [],
      '/api/profile': authenticatedUser,
      '/api/settings/currencies': [],
      '/api/settings/product-defaults': { refresh_interval: 43200, instance_refresh_interval: 43200 },
      '/api/settings/notifications': {},
      '/api/notifications/recent': { notifications: [] },
      '/api/admin/debug/status': { enabled: false },
      '/api/admin/settings': {
        generic_fulfillment_negation_phrases: JSON.stringify([
          'not available in store',
          'not available for pickup',
        ]),
      },
      '/api/admin/retailers': [],
      '/api/admin/users': [],
      '/api/admin/system-tokens': [],
      '/api/admin/logs': { logs: [], total: 0, page: 1, pages: 1 },
      '/api/admin/settings/ai': {},
      '/api/admin/settings/ai/gemini/models': { models: [], refreshed_at: '' },
      '/api/admin/auth': {
        policy: 'local',
        oidc_enabled: false,
        oidc_provider_name: null,
        oidc_issuer_url: null,
        oidc_client_id: null,
        has_client_secret: false,
        oidc_scopes: 'openid email profile',
        oidc_jit_enabled: false,
        oidc_require_email_verified: true,
        updated_at: '',
      },
    };

    await route.fulfill({ json: responses[path] ?? {} });
  });
});

test('renders Online Only and Marketplace badges on dashboard product cards when flagged', async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('user', JSON.stringify(user));
  }, authenticatedUser);

  await page.goto('/products');
  await expect(page.getByText('Breville Kettle')).toBeVisible();
  await expect(page.getByText('Standard Toaster')).toBeVisible();

  await expect(page.locator('.pg-badge-v2', { hasText: 'Online Only' })).toHaveCount(1);
  await expect(page.locator('.pg-badge-v2', { hasText: 'Marketplace' })).toHaveCount(1);
});

test('renders Online Only and Marketplace badges on the product detail page', async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('user', JSON.stringify(user));
  }, authenticatedUser);

  await page.route('**/api/products/1', async (route) => {
    await route.fulfill({
      json: {
        ...marketplaceOnlineProduct,
        stats: { min_price: 99, max_price: 99, avg_price: 99, price_count: 1 },
      },
    });
  });

  await page.goto('/products/1');
  await expect(page.getByRole('heading', { name: 'Breville Kettle' })).toBeVisible();
  await expect(page.locator('.pg-badge-v2', { hasText: 'Online Only' })).toBeVisible();
  await expect(page.locator('.pg-badge-v2', { hasText: 'Marketplace' })).toBeVisible();
});

test('allows admins to view and add fulfillment negation phrases in Extraction Rules', async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('user', JSON.stringify(user));
  }, adminUser);

  let savedPayload: Record<string, unknown> | null = null;
  await page.route('**/api/admin/settings', async (route) => {
    if (route.request().method() === 'PUT') {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: savedPayload });
    }
    return route.fulfill({
      json: {
        generic_fulfillment_negation_phrases: JSON.stringify([
          'not available in store',
          'not available for pickup',
        ]),
      },
    });
  });

  await page.goto('/admin/selectors');
  await page.getByRole('button', { name: /Status phrases/ }).click({ force: true });
  await page.getByRole('button', { name: /Fulfillment negation/ }).click({ force: true });

  await expect(page.getByText('not available in store', { exact: true })).toBeVisible();

  const input = page.getByPlaceholder('not available in store, not available for pickup');
  await input.fill('retrait magasin indisponible');
  await input.press('Enter');

  await expect(page.getByText('retrait magasin indisponible', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Save' }).click({ force: true });
  await expect.poll(() => savedPayload).not.toBeNull();

  const phrases = JSON.parse(String(savedPayload?.generic_fulfillment_negation_phrases || '[]'));
  expect(phrases).toContain('retrait magasin indisponible');
});

test('handles malformed or unexpected API shapes for fulfillment negation phrases without crashing', async ({ page }) => {
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'e2e-token');
    localStorage.setItem('user', JSON.stringify(user));
  }, adminUser);

  await page.route('**/api/admin/settings', async (route) => {
    await route.fulfill({
      json: {
        generic_fulfillment_negation_phrases: '{bad json',
      },
    });
  });

  await page.goto('/admin/selectors');
  await expect(page.getByRole('heading', { name: 'Extraction Rules' })).toBeVisible();
  await page.getByRole('button', { name: /Status phrases/ }).click({ force: true });
  await page.getByRole('button', { name: /Fulfillment negation/ }).click({ force: true });
  await expect(page.getByText('0 items').first()).toBeVisible();
});

test.describe('together with the Stock unknown badge (#391)', () => {
  const store = (id: number, over: Record<string, unknown> = {}) => ({
    ...marketplaceOnlineProduct,
    id,
    item_id: 9,
    name: `Kettle ${id}`,
    url: `https://www.shop${id}.test/kettle`,
    retailer_name: `Shop ${id}`,
    stock_status: 'unknown',
    unavailable_reason: 'stock_unrecognised',
    last_checked: '2026-01-01T00:00:00Z',
    failure_streak: 0,
    converted_price: null,
    ...over,
  });
  const stores = [store(1), store(2, { stock_status: 'in_stock', unavailable_reason: null })];
  const item = {
    id: 9, name: 'Kettle', image_url: null, category: null, listings: stores, store_count: 2,
    any_in_stock: true, best_price: 99, best_price_currency: 'USD', best_price_listing_ids: [2],
    comparable_count: 2, excluded_count: 0, out_of_stock_count: 0, price_spread: null, all_tied: true,
    target_price: null,
  };

  const views = [
    { name: 'dashboard card', path: '/products?view=all', scope: '.pb-card' },
    { name: 'store list', path: '/items/9', scope: '.item-store-card' },
    { name: 'detail page', path: '/products/1', scope: '.product-detail-info-right' },
  ];
  const sizes = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ];

  for (const size of sizes) {
    for (const view of views) {
      test(`${view.name} on ${size.name}: all three fit, and the toggle is outside the link`, async ({ page }) => {
        await page.setViewportSize({ width: size.width, height: size.height });
        await page.addInitScript((user) => {
          localStorage.setItem('token', 'e2e-token');
          localStorage.setItem('user', JSON.stringify(user));
        }, authenticatedUser);
        await page.route('**/api/products', (route) => route.fulfill({ json: stores }));
        await page.route('**/api/products/1', (route) => route.fulfill({ json: stores[0] }));
        await page.route('**/api/products/items/9', (route) => route.fulfill({ json: item }));
        await page.goto(view.path);

        const card = page.locator(view.scope).first();
        const toggle = card.getByRole('button', { name: /^Stock unknown at Shop 1/ });
        await expect(toggle).toBeVisible();

        const boxes = [];
        for (const label of ['Online Only', 'Marketplace', 'Stock unknown']) {
          const badge = card.locator('.pg-badge-v2', { hasText: label });
          await expect(badge).toBeVisible();
          boxes.push((await badge.boundingBox())!);
        }
        const cardBox = (await card.boundingBox())!;
        boxes.forEach((a, i) => {
          expect(a.x).toBeGreaterThanOrEqual(cardBox.x);
          expect(a.x + a.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
          for (const b of boxes.slice(i + 1)) {
            const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
            expect(apart).toBe(true);
          }
        });

        // Interactive content inside a link is invalid HTML and swallows the click.
        // "Separate store" on the store list already did this before these badges.
        await expect(
          page.locator('a button:not(.item-store-detach-pill), a a, button button, button a')
        ).toHaveCount(0);

        if (view.scope !== '.product-detail-info-right') {
          // Keyboard: the card's link (and "Separate store" on the store list),
          // then the explanation, then the card's actions.
          const detach = card.locator('.item-store-detach-pill');
          await ((await detach.count()) ? detach : card.locator('a').first()).focus();
          await page.keyboard.press('Tab');
          await expect(toggle).toBeFocused();
          await page.keyboard.press('Enter');
          await expect(toggle).toHaveAttribute('aria-expanded', 'true');
          await page.keyboard.press('Tab');
          expect(await card.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        }
        await expect(card.getByText(/not in a form we recognise/)).toBeVisible();
      });
    }
  }
});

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

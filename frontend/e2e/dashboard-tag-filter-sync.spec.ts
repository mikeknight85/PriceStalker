import { expect, test, type Page } from '@playwright/test';

/**
 * The dashboard's tag filter, reconciled against the route (issue #259).
 *
 * #292 fixed the reported symptom -- "No stores found" after a tag had been
 * removed from every product -- by clearing `activeTag` when no product carries
 * it. It did not touch the route-to-state sync sitting beside it, which only
 * ever assigned a tag and never cleared one, and which listed `activeTag` among
 * its dependencies. The two then fight whenever the route names a tag no
 * product has: the guard clears the state, the sync restores it from the route,
 * and neither wins. It does not throw -- a passive effect scheduling an update
 * is not a nested update, so React's depth limit never trips -- so there is no
 * error to notice. The page simply re-renders for as long as it is open.
 *
 * These run against the real router because none of that lives in a predicate.
 * A unit test of the filter functions passes either way.
 */

const authenticatedUser = {
  id: 1,
  email: 'acceptance@example.test',
  name: 'Acceptance User',
  currency: 'USD',
  locale: 'en-US',
  is_admin: false,
  categories: [],
};

function listing(overrides: Record<string, unknown>) {
  return {
    user_id: 1,
    image_url: null,
    refresh_interval: 3600,
    last_checked: null,
    next_check_at: null,
    category: null,
    created_at: '2025-01-01T00:00:00.000Z',
    currency: 'USD',
    converted_price: 25,
    converted_currency: 'USD',
    ai_status: null,
    current_price: 25,
    member_price: null,
    original_price: null,
    price_drop_threshold: null,
    target_price: null,
    notify_back_in_stock: false,
    ai_verification_disabled: false,
    ai_extraction_disabled: false,
    sparkline: [],
    stock_status: 'in_stock',
    checking_paused: false,
    ...overrides,
  };
}

const kettle = listing({ id: 1, name: 'Kitchen Kettle', url: 'https://a.test/kettle', category: 'Kitchen' });
const lamp = listing({ id: 2, name: 'Office Lamp', url: 'https://b.test/lamp', category: 'Office' });

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/api/auth/registration-status': { enabled: true },
      '/api/auth/oidc/config/public': { policy: 'local', oidc_enabled: false, oidc_provider_name: null },
      '/api/products': [kettle, lamp],
      '/api/products/items': [],
      '/api/profile': { ...authenticatedUser, categories: [] },
      '/api/settings/currencies': [],
      '/api/settings/notifications': {},
      '/api/notifications/recent': { notifications: [] },
    };
    await route.fulfill({ json: responses[path] ?? {} });
  });
  await page.addInitScript((user) => {
    localStorage.setItem('token', 'acceptance-token');
    localStorage.setItem('user', JSON.stringify(user));
  }, authenticatedUser);
});

const tagRow = (page: Page) => page.getByRole('group', { name: 'Filter by tag' });
const pill = (page: Page, name: string) => tagRow(page).getByRole('button', { name, exact: true });

/**
 * The filter bar is settled: no DOM mutation inside it over a window several
 * frames long.
 *
 * This is the assertion the loop defeats, and the only one that does. Every
 * other check in these tests passed while the page was re-rendering thousands
 * of times a second, because the loop's two states alternate and the last one
 * written happens to be the correct one.
 */
async function expectFilterBarSettled(page: Page) {
  await tagRow(page).waitFor();
  const mutations = await page.evaluate(() => new Promise<number>((resolve) => {
    const row = document.querySelector('.tag-row');
    if (!row) { resolve(-1); return; }
    let count = 0;
    const observer = new MutationObserver(records => { count += records.length; });
    observer.observe(row, { attributes: true, subtree: true, childList: true, characterData: true });
    setTimeout(() => { observer.disconnect(); resolve(count); }, 400);
  }));
  expect(mutations, 'the tag filter bar re-rendered while idle').toBe(0);
}

const routeTag = (page: Page) => new URL(page.url()).searchParams.get('tag');

test('a route tag no product carries falls back to All without spinning', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  // A tag badge on a detail page links to `?tag=<name>`. Remove that tag from
  // the product and the link -- or a bookmark, or the back button -- outlives
  // it.
  await page.goto('/products?tag=Ghost');

  await expect(page.getByText('Kitchen Kettle')).toBeVisible();
  await expect(page.getByText('Office Lamp')).toBeVisible();
  await expect(pill(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  // Checked before the address bar, because this is the assertion that fails
  // first and matters most: everything above it passed while the page was
  // re-rendering ~5,000 times a second.
  await expectFilterBarSettled(page);
  // Dropped from the address bar as well, so a reload cannot reintroduce it.
  expect(routeTag(page)).toBeNull();
  expect(pageErrors).toEqual([]);
});

test('honours a route tag that products do carry', async ({ page }) => {
  await page.goto('/products?tag=Kitchen');

  await expect(page.getByText('Kitchen Kettle')).toBeVisible();
  await expect(page.getByText('Office Lamp')).toHaveCount(0);
  await expect(pill(page, 'Kitchen')).toHaveAttribute('aria-pressed', 'true');
  expect(routeTag(page)).toBe('Kitchen');
  await expectFilterBarSettled(page);
});

test('keeps the remembered tag on a route that names none, and says which', async ({ page }) => {
  await page.goto('/products?tag=Kitchen');
  // Settle before navigating away: `toHaveCount(0)` is satisfied by a page that
  // has not rendered yet, so the positive assertion has to come first or the
  // tag is never persisted and the test proves nothing.
  await expect(pill(page, 'Kitchen')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Office Lamp')).toHaveCount(0);

  // What "Back to Products" does: `/products`, no search. A bare route is "no
  // instruction", not "no filter" -- the tag is sticky, like the search box and
  // the stock filter. What #259 asked for is that the user can see it is on,
  // which the pill now shows.
  await page.goto('/products');

  await expect(pill(page, 'Kitchen')).toHaveAttribute('aria-pressed', 'true');
  await expect(pill(page, 'All')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('Kitchen Kettle')).toBeVisible();
  await expect(page.getByText('Office Lamp')).toHaveCount(0);
  await expectFilterBarSettled(page);

  // And it is one click to clear, from the pill row or the empty state's
  // Reset filters button (#292).
  await pill(page, 'All').click();
  await expect(page.getByText('Office Lamp')).toBeVisible();
});

test('recovers when the last product carrying the active tag is deleted', async ({ page }) => {
  // The route reaches the fighting state on its own here: filter by a tag, then
  // delete the only product that has it while a second product remains. The
  // guard clears the tag, the route still names it.
  await page.goto('/products?tag=Kitchen');
  await expect(page.getByText('Kitchen Kettle')).toBeVisible();

  await page.getByRole('button', { name: /delete|stop tracking/i }).first().click();
  await page.getByRole('button', { name: 'Stop Tracking' }).click();

  await expect(page.getByText('Office Lamp')).toBeVisible();
  await expect(pill(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  expect(routeTag(page)).toBeNull();
  await expectFilterBarSettled(page);
});

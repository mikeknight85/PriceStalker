import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * A product whose retailer has a price source (issue #352), over several checks.
 * Everything is real -- extraction, consensus, services, repositories, Postgres
 * -- except the download of the page, the API's HTTP answer and the delivery of
 * alerts.
 */
const connectionString = process.env.TEST_DATABASE_URL;

const fake = vi.hoisted(() => ({
  pool: null as unknown,
  /** What downloading the page does: an HTML string, or an error to throw. */
  page: '' as string | Error,
  challenge: null as string | null,
  maintenance: null as string | null,
}));

vi.mock('../../src/config/database', () => ({
  default: {
    query: (...args: unknown[]) => (fake.pool as { query: (...a: unknown[]) => unknown }).query(...args),
    connect: () => (fake.pool as { connect: () => unknown }).connect(),
    end: async () => {},
    on: () => {},
  },
}));
vi.mock('../../src/services/scraper/acquisition', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  acquireHtml: async () => {
    if (fake.page instanceof Error) throw fake.page;
    return {
      html: fake.page, $: cheerio.load(fake.page), learnedFlags: {}, usedRemoteFallback: false,
      challengeReason: fake.challenge, maintenanceReason: fake.maintenance,
    };
  },
}));
vi.mock('../../src/utils/system/url-safety', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertUrlIsSafe: async () => {},
}));

const page = (price: number | null, { stock = 'In Stock', currency = 'EUR', symbol = '€' } = {}) =>
  `<html lang="en"><head><title>Earbuds</title><meta property="og:title" content="Earbuds"><meta property="product:price:currency" content="${currency}"></head>
   <body><main><h1>Earbuds</h1>${price === null ? '' : `<div id="pp">${symbol}${price.toFixed(2)}</div>`}<div id="stock">${stock}</div></main></body></html>`;

const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });

describe.skipIf(!connectionString)('a product whose retailer has a price source', () => {
  const DOMAIN = 'amazon.it';
  const URL = 'https://www.amazon.it/dp/B0B92YY65J';
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  let add: typeof import('../../src/services/domain/product/add')['productAddService'];
  let refresher: typeof import('../../src/services/domain/product/ProductRefreshService')['productRefreshService'];
  let products: typeof import('../../src/models')['productRepository'];
  let caches: typeof import('../../src/utils/cache');
  let sources: typeof import('../../src/services/scraper/sources');
  const alerts: string[] = [];
  const post = vi.spyOn(axios, 'post');

  /** What the API answers with. */
  const api = (amazon_price: number | null, currency = 'EUR') => post.mockImplementation(async () => ({
    data: { asin: 'B0B92YY65J', marketplace: 'it', currency, fetched_at: new Date().toISOString(), amazon_price, lowest_new_price: 9.99, offers: [] },
  }));

  const cleanUp = async () => {
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM items WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    await pool.query(`DELETE FROM system_settings WHERE key = 'price_source_asin_api_key'`);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    fake.pool = pool;
    lock = await acquireSchemaLock(pool);
    ({ productAddService: add } = await import('../../src/services/domain/product/add'));
    ({ productRefreshService: refresher } = await import('../../src/services/domain/product/ProductRefreshService'));
    ({ productRepository: products } = await import('../../src/models'));
    caches = await import('../../src/utils/cache');
    sources = await import('../../src/services/scraper/sources');
    const { productNotificationService: notify } = await import('../../src/services/domain/product/notifications/index');
    vi.spyOn(notify, 'notifyPriceDrop').mockImplementation(async (_p, from, to) => { if (to.price < Number(from)) alerts.push(`drop ${Number(from)} to ${to.price}`); });
    vi.spyOn(notify, 'notifyTargetHit').mockImplementation(async (p, _from, to) => { if (to.price <= Number(p.target_price)) alerts.push(`target ${to.price}`); });
    vi.spyOn(notify, 'notifyBackInStock').mockImplementation(async () => { alerts.push('back in stock'); });
    vi.spyOn(notify, 'notifyNotAvailable').mockImplementation(async (_p, reason) => { alerts.push(`problem ${reason}`); });

    const users = await pool.query(
      `INSERT INTO users (email) VALUES ('price-source-352@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    userId = users.rows[0].id;
  });

  afterAll(async () => {
    await cleanUp();
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await cleanUp();
    await pool.query(
      `INSERT INTO retailer_configs (domain, name, active, admin_managed, price_source, price_selectors, stock_selectors, currency_hint)
       VALUES ($1, 'Amazon', true, true, 'asin', '["#pp"]', '["#stock"]', 'EUR')`, [DOMAIN]
    );
    await pool.query(`INSERT INTO system_settings (key, value) VALUES ('price_source_asin_api_key', 'test-key')`);
    caches.settingsCache.clear();
    caches.configCache.invalidate(DOMAIN);
    sources.clearPriceSourceError('asin');
    alerts.length = 0;
    fake.challenge = null;
    fake.maintenance = null;
    fake.page = page(31);
    post.mockClear();
    api(null);
  });

  const addProduct = async (item: Record<string, unknown> = {}) => {
    const product = await add.addProduct(userId, URL, {});
    expect(product.needsReview).toBe(false);
    const values = { price_drop_threshold: 1, notify_back_in_stock: true, target_price: null, ...item };
    await pool.query(
      'UPDATE items SET price_drop_threshold = $2, notify_back_in_stock = $3, target_price = $4 WHERE id = $1',
      [product.item_id, values.price_drop_threshold, values.notify_back_in_stock, values.target_price]
    );
    return product.id as number;
  };

  const state = async (id: number) => {
    const { rows: [p] } = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    const { rows } = await pool.query(
      `SELECT price::float, details FROM price_history WHERE product_id = $1 AND price_type = 'standard' ORDER BY recorded_at, id`, [id]
    );
    return { ...p, prices: rows.map(r => r.details?.price_source ? `${r.price} ${r.details.price_source}` : r.price) };
  };

  const check = async (id: number) => {
    await refresher.refreshProduct((await products.findById(id, userId))!);
    return state(id);
  };

  const retailer = async () => (await pool.query('SELECT * FROM retailer_configs WHERE domain = $1', [DOMAIN])).rows[0];

  it('follows the page again after a failed page load, and never alerts on the API price', async () => {
    const id = await addProduct();
    expect(await state(id)).toMatchObject({ prices: [31], preferred_extraction_method: 'custom-css', stock_status: 'in_stock' });

    api(25.99);
    fake.page = timeout();
    expect(await check(id)).toMatchObject({
      prices: [31, '25.99 asin'], preferred_extraction_method: 'custom-css', stock_status: 'in_stock',
      // The page still failed, and is counted as such.
      failure_streak: 1, unavailable_reason: 'site_timeout',
    });

    fake.page = page(31);
    expect(await check(id)).toMatchObject({ prices: [31, '25.99 asin', 31], failure_streak: 0, unavailable_reason: null });
    fake.page = page(35);
    expect(await check(id)).toMatchObject({ prices: [31, '25.99 asin', 31, 35], preferred_extraction_method: 'custom-css' });
    expect(alerts).toEqual([]);
  });

  it('still reports the real drop once a page confirms the price the API gave', async () => {
    const id = await addProduct({ target_price: 26 });
    api(25.99);
    fake.page = timeout();
    await check(id);
    expect(alerts).toEqual([]);

    fake.page = page(25.99);
    expect(await check(id)).toMatchObject({ prices: [31, '25.99 asin', 25.99] });
    expect(alerts).toEqual(['drop 31 to 25.99', 'target 25.99']);

    // Once.
    await check(id);
    expect(alerts).toHaveLength(2);
  });

  it('rejects a price in another currency when the page was not read', async () => {
    const id = await addProduct();
    api(25.99, 'USD');
    fake.page = timeout();
    expect(await check(id)).toMatchObject({ prices: [31], failure_streak: 1, unavailable_reason: 'site_timeout' });
    expect(alerts).toEqual([]);
  });

  it('keeps an out-of-stock product out of stock until a page says otherwise', async () => {
    const id = await addProduct();
    fake.page = page(null, { stock: 'Out of Stock' });
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock' });

    api(31);
    fake.page = timeout();
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock' });
    expect(alerts).toEqual([]);

    fake.page = page(31);
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock' });
    expect(alerts).toEqual(['back in stock']);
  });

  it('answers a challenged page, and keeps counting the challenge', async () => {
    const id = await addProduct();
    api(25.99);
    fake.page = '<html><head><title>Robot Check</title></head><body>Currently unavailable</body></html>';
    fake.challenge = 'Amazon Captcha';
    expect(await check(id)).toMatchObject({
      prices: [31, '25.99 asin'], stock_status: 'in_stock', failure_streak: 1, unavailable_reason: 'bot_or_challenge',
    });
    expect(alerts).toEqual([]);
  });

  it('keeps the last price while the shop is under maintenance', async () => {
    const id = await addProduct();
    api(25.99);
    fake.page = '<html><body>We will be right back</body></html>';
    fake.maintenance = 'Site Down Notice';
    expect(await check(id)).toMatchObject({ prices: [31], unavailable_reason: 'site_maintenance' });
  });

  it('keeps price and stock comparable while the browser a shop needs is switched off', async () => {
    const id = await addProduct();
    await pool.query('UPDATE retailer_configs SET use_browser_scraper = true WHERE domain = $1', [DOMAIN]);
    const setSwitch = async (value: string) => {
      await pool.query(`INSERT INTO system_settings (key, value) VALUES ('browser_scraper_enabled', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [value]);
      caches.settingsCache.clear();
      caches.configCache.invalidate(DOMAIN);
    };
    try {
      await setSwitch('false');
      api(25.99);
      // What HTTP gets from such a shop is evidence of nothing, "sold out" included.
      for (const stock of ['Out of Stock', 'In Stock']) {
        fake.page = page(null, { stock });
        expect(await check(id)).toMatchObject({
          prices: [31, '25.99 asin'], stock_status: 'in_stock', unavailable_reason: 'browser_scraper_disabled',
        });
      }
      expect(alerts).toEqual([]);
    } finally {
      await setSwitch('true');
    }
  });

  it('learns nothing about the retailer from the API, even when the user picks it', async () => {
    const id = await addProduct();
    const before = await retailer();
    api(25.99);
    const review = await add.scanProduct(userId, id);
    const candidate = review.priceCandidates.find((c: any) => c.method === 'price-source');
    expect(candidate).toMatchObject({ price: 25.99, currency: 'EUR' });
    expect(candidate.selector).toBeUndefined();

    await add.confirmProductSelection(userId, id, {
      selectedPrice: candidate.price, selectedMethod: candidate.method, selectedCurrency: candidate.currency, selector: candidate.selector,
      stockStatus: review.stockStatus, html: review.html,
    });
    expect(await state(id)).toMatchObject({ prices: [31, 25.99], preferred_extraction_method: 'price-source' });
    const after = await retailer();
    expect(after.price_selectors).toEqual(['#pp']);
    expect(after.selector_metadata).toEqual(before.selector_metadata);

    // Picked by the user, so the API's price is this product's price: it is
    // followed, and alerts, whenever the page is read as well.
    api(20);
    expect(await check(id)).toMatchObject({ prices: [31, 25.99, 20], preferred_extraction_method: 'price-source' });
    expect(alerts).toEqual(['drop 25.99 to 20']);
  });

  it('does not compare an API price with a page price when the page was read without one', async () => {
    const id = await addProduct();
    fake.page = page(null);
    api(25.99);
    expect(await check(id)).toMatchObject({ prices: [31, '25.99 asin'], unavailable_reason: null });
    expect(alerts).toEqual([]);

    // The next one is of the same kind.
    api(20);
    expect(await check(id)).toMatchObject({ prices: [31, '25.99 asin', '20 asin'], preferred_extraction_method: 'custom-css' });
    expect(alerts).toEqual(['drop 25.99 to 20']);
  });
});

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import * as cheerio from 'cheerio';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * A shop that sends its price over HTTP and its stock only with JavaScript
 * (issue #391), from adding a product to the browser no longer being used.
 * Extraction, services, repositories and Postgres are real; the two downloads
 * and the delivery of alerts are not.
 */
const connectionString = process.env.TEST_DATABASE_URL;

const fake = vi.hoisted(() => ({
  pool: null as unknown,
  http: '',
  browser: '' as string | Error,
  browserRuns: 0,
  duringBrowser: null as null | (() => Promise<unknown>),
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
  acquireHtml: async () => ({
    html: fake.http, $: cheerio.load(fake.http), learnedFlags: {}, challengeReason: null, maintenanceReason: null, usedRemoteFallback: false,
  }),
}));
vi.mock('../../src/services/scraper/acquisition/remote', () => ({
  acquireRemoteHtml: async () => {
    fake.browserRuns++;
    const page = fake.browser;
    await fake.duringBrowser?.();
    if (page instanceof Error) throw page;
    return page;
  },
}));

const httpPage = (price: number) => `<html lang="en-AU"><head><title>Mens Cotton Crew Tee</title>
  <script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'Mens Cotton Crew Tee', offers: { '@type': 'Offer', price, priceCurrency: 'AUD' },
  })}</script></head>
  <body><app-root ng-version="17"><h1>Mens Cotton Crew Tee</h1></app-root><script id="ng-state" type="application/json">{}</script></body></html>`;

/** Its price is never the one to record, and its button works whatever the stock. */
const browserPage = (availability: string | null) => `<html lang="en-AU"><head><title>Mens Cotton Crew Tee</title>
  ${availability ? `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Product', name: 'Mens Cotton Crew Tee', image: 'https://192.168.0.10/browser.jpg',
    offers: { '@type': 'Offer', price: '99.00', priceCurrency: 'AUD', availability: `https://schema.org/${availability}` },
  })}</script>` : ''}</head>
  <body><main><h1>Mens Cotton Crew Tee</h1><button>Add to bag</button></main></body></html>`;

const BLANK = '<html><head><title>Mens Cotton Crew Tee</title></head><body><main><h1>Mens Cotton Crew Tee</h1></main></body></html>';

describe.skipIf(!connectionString)('a stock status only the browser can see', () => {
  const URL = 'http://192.168.0.10/tee-391';
  const DOMAIN = '192.168.0.10';
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  let services: {
    add: typeof import('../../src/services/domain/product/add')['productAddService'];
    history: typeof import('../../src/services/domain/product/ProductHistoryService')['productHistoryService'];
    refresher: typeof import('../../src/services/domain/product/ProductRefreshService')['productRefreshService'];
    products: typeof import('../../src/models')['productRepository'];
    retailers: typeof import('../../src/services/domain/retailer')['retailerService'];
  };
  const alerts: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    fake.pool = pool;
    lock = await acquireSchemaLock(pool);
    services = {
      add: (await import('../../src/services/domain/product/add')).productAddService,
      history: (await import('../../src/services/domain/product/ProductHistoryService')).productHistoryService,
      refresher: (await import('../../src/services/domain/product/ProductRefreshService')).productRefreshService,
      products: (await import('../../src/models')).productRepository,
      retailers: (await import('../../src/services/domain/retailer')).retailerService,
    };
    const { settingsCache } = await import('../../src/utils/cache');
    vi.spyOn(settingsCache, 'getRemoteScraperUrl').mockResolvedValue('http://scraper:5100');
    const { productNotificationService: notify } = await import('../../src/services/domain/product/notifications/index');
    vi.spyOn(notify, 'notifyPriceDrop').mockImplementation(async (_p, from, to) => { if (to.price < from) alerts.push('drop'); });
    vi.spyOn(notify, 'notifyTargetHit').mockImplementation(async () => {});
    vi.spyOn(notify, 'notifyBackInStock').mockImplementation(async () => { alerts.push('back in stock'); });
    vi.spyOn(notify, 'notifyNotAvailable').mockImplementation(async () => { alerts.push('problem'); });
    const user = await pool.query(
      `INSERT INTO users (email) VALUES ('browser-stock-391@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    userId = user.rows[0].id;
  });

  const cleanUp = async () => {
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM items WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    const { configCache } = await import('../../src/utils/cache');
    configCache.invalidate();
  };

  afterAll(async () => {
    await cleanUp();
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await cleanUp();
    alerts.length = 0;
    fake.http = httpPage(10);
    fake.browser = browserPage('InStock');
    fake.browserRuns = 0;
    fake.duringBrowser = null;
  });

  const state = async (id: number) => {
    const { rows: [p] } = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    const { rows } = await pool.query(`SELECT price::float FROM price_history WHERE product_id = $1 ORDER BY recorded_at, id`, [id]);
    return { ...p, prices: rows.map(r => r.price) };
  };
  const retailer = async () => (await pool.query('SELECT * FROM retailer_configs WHERE domain = $1', [DOMAIN])).rows[0];

  const add = async () => {
    let product: any = await services.add.addProduct(userId, URL, {});
    if (product.needsReview) {
      const c = product.priceCandidates[0];
      product = await services.add.addProduct(userId, URL, {
        selectedPrice: c.price, selectedMethod: c.method, selectedCurrency: c.currency, selector: c.selector,
        name: product.name, stockStatus: product.stockStatus, stockFromBrowser: product.stockFromBrowser, html: product.html,
      });
    }
    await pool.query(`UPDATE items SET price_drop_threshold = 1, notify_back_in_stock = true WHERE id = $1`, [product.item_id]);
    return product.id as number;
  };
  /** A scheduled check, `hours` after the last browser pass. */
  const check = async (id: number, hours = 12) => {
    await pool.query(`UPDATE products SET browser_stock_checked_at = browser_stock_checked_at - $2 * interval '1 hour' WHERE id = $1`, [id, hours]);
    await services.refresher.refreshProduct((await services.products.findById(id, userId))!);
    return state(id);
  };

  it('is learned when the product is added, and leaves the retailer on HTTP', async () => {
    const id = await add();
    expect(await retailer()).toMatchObject({ browser_stock_mode: 'learned' });
    expect((await retailer()).use_browser_scraper).not.toBe(true);
    expect(await state(id)).toMatchObject({ stock_status: 'in_stock', stock_from_browser: true, prices: [10] });
  });

  it('follows the stock and sends one alert when it returns, never touching the price', async () => {
    const id = await add();
    fake.browser = browserPage('OutOfStock');
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock', stock_from_browser: true, prices: [10] });
    fake.http = httpPage(10.5);
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock', prices: [10, 10.5] });
    expect(alerts).toEqual([]);

    fake.browser = browserPage('InStock');
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock', prices: [10, 10.5], image_url: null });
    expect(alerts).toEqual(['back in stock']);
  });

  it('keeps "out of stock" through skipped and failed passes, so the alert is neither lost nor early', async () => {
    const id = await add();
    fake.browser = browserPage('OutOfStock');
    await check(id);
    const runs = fake.browserRuns;

    fake.browser = browserPage('InStock');
    expect(await check(id, 5)).toMatchObject({ stock_status: 'out_of_stock' });
    expect(fake.browserRuns).toBe(runs);

    fake.browser = new Error('scraper down');
    for (let i = 0; i < 4; i++) {
      expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock', failure_streak: 0, prices: [10] });
    }
    // The structured data is late; the button alone proves nothing.
    fake.browser = browserPage(null);
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock' });
    expect(alerts).toEqual([]);
    expect(await retailer()).toMatchObject({ browser_stock_mode: 'learned', browser_stock_misses: 1 });

    fake.browser = browserPage('InStock');
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock' });
    expect(alerts).toEqual(['back in stock']);
    expect(await retailer()).toMatchObject({ browser_stock_misses: 0 });
  });

  it('does not wait for the gap when the user refreshes', async () => {
    const id = await add();
    await check(id);
    fake.browser = browserPage('OutOfStock');
    await services.refresher.refreshProduct((await services.products.findById(id, userId))!, { manual: true });
    expect((await state(id)).stock_status).toBe('out_of_stock');
  });

  it('gives up after three empty passes in a row and says "unknown" again, for every listing it covered', async () => {
    const id = await add();
    await check(id);
    const { rows: [other] } = await pool.query(
      `INSERT INTO products (user_id, item_id, url, name, stock_status, stock_from_browser, is_primary)
       SELECT user_id, item_id, url || '-2', name, 'in_stock', true, false FROM products WHERE id = $1 RETURNING id`, [id]
    );
    fake.browser = BLANK;
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock' });
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock' });
    expect(await check(id)).toMatchObject({ stock_status: 'unknown', stock_from_browser: false, unavailable_reason: 'stock_not_found' });
    expect(await retailer()).toMatchObject({ browser_stock_mode: null, browser_stock_misses: 0 });

    const runs = fake.browserRuns;
    expect(await check(other.id)).toMatchObject({ stock_status: 'unknown', stock_from_browser: false });
    await check(id);
    expect(fake.browserRuns).toBe(runs);
    expect(alerts).toEqual([]);
  });

  it('never changes what an admin decided', async () => {
    const id = await add();
    await services.retailers.upsertRetailer({ domain: DOMAIN, browser_stock_mode: 'on' });
    fake.browser = BLANK;
    for (let i = 0; i < 4; i++) await check(id);
    expect(await retailer()).toMatchObject({ browser_stock_mode: 'on', browser_stock_misses: 0 });

    await services.retailers.upsertRetailer({ domain: DOMAIN, browser_stock_mode: 'off', re_auto_map: true });
    fake.browser = browserPage('InStock');
    const runs = fake.browserRuns;
    await check(id);
    expect(await retailer()).toMatchObject({ browser_stock_mode: 'off', re_auto_map: false });
    expect(fake.browserRuns).toBe(runs);
    await expect(services.retailers.upsertRetailer({ domain: DOMAIN, browser_stock_mode: 'x' })).rejects.toMatchObject({ statusCode: 400 });
  });

  it('is learned for an existing retailer only on a re-map', async () => {
    fake.browser = BLANK;
    const id = await add();
    fake.browser = browserPage('OutOfStock');
    fake.browserRuns = 0;
    expect((await check(id)).stock_status).toBe('unknown');
    expect(fake.browserRuns).toBe(0);

    await services.retailers.upsertRetailer({ domain: DOMAIN, re_auto_map: true });
    expect((await check(id)).stock_status).toBe('out_of_stock');
    expect(await retailer()).toMatchObject({ browser_stock_mode: 'learned' });
  });

  it('drops a pass that a newer variant choice overtook', async () => {
    const id = await add();
    await check(id);
    fake.browser = browserPage('OutOfStock');
    fake.duringBrowser = async () => {
      fake.duringBrowser = null;
      await services.products.setVariant(
        id, { url: URL, variant_options: ['M'], variant_id: null, variant_label: 'M', variant_key: 'opts:m' }, { startOver: true }
      );
    };
    expect(await check(id)).toMatchObject({
      variant_key: 'opts:m', stock_status: 'unknown', stock_from_browser: false, browser_stock_checked_at: null,
    });
  });
});

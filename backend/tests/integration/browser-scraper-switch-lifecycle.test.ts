import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import axios from 'axios';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * A JavaScript shop from the first add to a check while the browser scraper is
 * switched off (issue #306). Services, scraping, repositories and Postgres are
 * real; only the downloads are not.
 */
const connectionString = process.env.TEST_DATABASE_URL;
const fake = vi.hoisted(() => ({ pool: null as unknown }));

vi.mock('../../src/config/database', () => ({
  default: {
    query: (...args: unknown[]) => (fake.pool as { query: (...a: unknown[]) => unknown }).query(...args),
    connect: () => (fake.pool as { connect: () => unknown }).connect(),
    end: async () => {},
    on: () => {},
  },
}));
vi.mock('../../src/services/scraper/transport/impit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isImpitAvailable: async () => false,
}));

const DOMAIN = '192.168.0.30';
const PRODUCT_URL = `http://${DOMAIN}/products/copper-kettle`;
const SHELL = '<html><head><title>Shop</title></head><body><div id="root"></div></body></html>';
const SOLD_OUT_SHELL = SHELL.replace('</body>', '<main>Sold out</main></body>');
const PRODUCT = `<html lang="en-AU"><head><title>Copper Kettle</title><script type="application/ld+json">${JSON.stringify({
  '@type': 'Product', name: 'Copper Kettle',
  offers: { '@type': 'Offer', price: '49.95', priceCurrency: 'AUD', availability: 'https://schema.org/InStock' },
})}</script></head><body><main><h1>Copper Kettle</h1></main></body></html>`;

describe.skipIf(!connectionString)('a JavaScript shop and the browser scraper switch', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  let models: typeof import('../../src/models');
  let services: typeof import('../../src/services/domain/product');
  let retailers: typeof import('../../src/services/domain/retailer')['retailerService'];
  let clearCaches: () => void;

  const setting = async (key: string, value: string) => {
    await models.systemSettingsRepository.set(key, value);
    clearCaches();
  };
  const retailer = async () => (await pool.query(`SELECT * FROM retailer_configs WHERE domain = $1`, [DOMAIN])).rows[0];
  const clean = async () => {
    await pool.query(`DELETE FROM retailer_configs WHERE domain = $1`, [DOMAIN]);
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    fake.pool = pool;
    lock = await acquireSchemaLock(pool);
    models = await import('../../src/models');
    services = await import('../../src/services/domain/product');
    retailers = (await import('../../src/services/domain/retailer')).retailerService;
    const { settingsCache, configCache } = await import('../../src/utils/cache');
    clearCaches = () => { settingsCache.clear(); configCache.invalidate(); };
    await clean();
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash) VALUES ('switch-306@example.test', 'x')
       ON CONFLICT (email) DO UPDATE SET password_hash = 'x' RETURNING id`
    );
    userId = rows[0].id;
    await setting('remote_scraper_url', 'http://scraper:5100');
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: SHELL, headers: {}, request: {} });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: { html: PRODUCT } });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await clean();
    await pool.query(`DELETE FROM system_settings WHERE key = 'remote_scraper_url'`);
    await pool.query(`UPDATE system_settings SET value = 'true' WHERE key = 'browser_scraper_enabled'`);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('counts only an untouched retailer without products as a leftover', async () => {
    const isLeftover = () => models.retailerRepository.isLeftover(DOMAIN);
    await models.retailerRepository.upsert({ domain: DOMAIN, status: 'BLOCKED', active: true });
    expect(await isLeftover()).toBe(true);

    const track = (url: string) => models.productRepository.create(userId, url, 'Kettle', null, 3600);
    const remove = (id: number) => pool.query(`DELETE FROM products WHERE id = $1`, [id]);
    const elsewhere = await track(`http://${DOMAIN}.example/products/1`);
    expect(await isLeftover()).toBe(true);
    const here = await track(`http://${DOMAIN}/products/1`);
    expect(await isLeftover()).toBe(false);
    await remove(here.id);
    await remove(elsewhere.id);
    expect(await isLeftover()).toBe(true);

    await retailers.upsertRetailer({ domain: DOMAIN, name: 'My Shop' });
    expect(await isLeftover()).toBe(false);
    await pool.query(`DELETE FROM retailer_configs WHERE domain = $1`, [DOMAIN]);
  });

  it('adds the product after an earlier attempt failed, and keeps its price and stock while the switch is off', async () => {
    // What a blocked first attempt leaves behind.
    await models.retailerRepository.upsert({ domain: DOMAIN, status: 'BLOCKED', active: true });
    clearCaches();

    const product = await services.productAddService.addProduct(userId, PRODUCT_URL, {});
    expect(product).toMatchObject({ needsReview: false, stock_status: 'in_stock' });
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(await retailer()).toMatchObject({ use_browser_scraper: true, status: 'OK', admin_managed: false });

    await setting('browser_scraper_enabled', 'false');
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: SOLD_OUT_SHELL, headers: {}, request: {} });
    await services.productRefreshService.refreshProduct((await models.productRepository.findById(product.id, userId))!);

    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(await models.productRepository.findById(product.id, userId)).toMatchObject({
      stock_status: 'in_stock', unavailable_reason: 'browser_scraper_disabled', failure_streak: 1, checking_paused: false,
    });
    const prices = await pool.query(`SELECT price FROM price_history WHERE product_id = $1`, [product.id]);
    expect(prices.rows.map(r => Number(r.price))).toEqual([49.95]);
    expect(await retailer()).toMatchObject({ use_browser_scraper: true, status: 'OK' });

    await setting('browser_scraper_enabled', 'true');
    await services.productRefreshService.refreshProduct((await models.productRepository.findById(product.id, userId))!);
    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(await models.productRepository.findById(product.id, userId)).toMatchObject({
      stock_status: 'in_stock', unavailable_reason: null, failure_streak: 0,
    });
  });
});

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import * as cheerio from 'cheerio';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * A product stored at 100 times its price, because its page keeps the cents in
 * an element of their own. The history, the anchor and the saved method are all
 * wrong, and none of them may keep the right price out. Only the download and
 * the delivery of alerts are not real.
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

const price = `<span class="price chf" content="20.95"><span class="price-tag"><span class="currency">CHF</span><span class="integer-place">20</span><span class="decimal-place">95</span></span></span>`;
const PAGE = `<html lang="de-CH"><head><title>Basic T-Shirt</title></head><body><main itemscope itemtype="https://schema.org/Product">
  <h1>Basic T-Shirt</h1>${price}<button>In den Warenkorb</button>
  <span itemprop="offers" itemscope itemtype="https://schema.org/Offer"><meta itemprop="availability" content="https://schema.org/InStock"/>
  <meta itemprop="priceCurrency" content="CHF"/><span itemprop="price">20.95</span></span>
  <div class="hidden">${price.repeat(5)}</div></main></body></html>`;

vi.mock('../../src/services/scraper/acquisition', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  acquireHtml: async () => ({
    html: PAGE, $: cheerio.load(PAGE), learnedFlags: {}, challengeReason: null, maintenanceReason: null, usedRemoteFallback: false,
  }),
}));

describe.skipIf(!connectionString)('a product stored at 100 times its price', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  const alerts: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    fake.pool = pool;
    lock = await acquireSchemaLock(pool);
    const { productNotificationOrchestrator } = await import('../../src/services/domain/product/notifications/orchestrator');
    vi.spyOn(productNotificationOrchestrator, 'deliver').mockImplementation(async (_product, type) => { alerts.push(type); });
    const user = await pool.query(
      `INSERT INTO users (email) VALUES ('wrong-stored-price@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    userId = user.rows[0].id;
  });

  afterAll(async () => {
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM items WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.query(`DELETE FROM retailer_configs WHERE domain = '192.168.0.10'`);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('takes the right price at the next check, without a review', async () => {
    const item = await pool.query(
      `INSERT INTO items (user_id, name, price_drop_threshold, target_price) VALUES ($1, 'Basic T-Shirt', 1, 25) RETURNING id`, [userId]
    );
    const row = await pool.query(
      `INSERT INTO products (user_id, item_id, url, name, stock_status, anchor_price, preferred_extraction_method)
       VALUES ($1, $2, 'http://192.168.0.10/t-shirt', 'Basic T-Shirt', 'in_stock', 2095, 'generic-css') RETURNING id`,
      [userId, item.rows[0].id]
    );
    const id: number = row.rows[0].id;
    await pool.query(
      `INSERT INTO price_history (product_id, price, currency, price_type, recorded_at)
       VALUES ($1, 2095, 'CHF', 'standard', NOW() - INTERVAL '1 day')`, [id]
    );

    const { productRepository } = await import('../../src/models');
    const { productRefreshService } = await import('../../src/services/domain/product/ProductRefreshService');
    await productRefreshService.refreshProduct((await productRepository.findById(id, userId))!);

    const history = await pool.query('SELECT price::float, currency FROM price_history WHERE product_id = $1 ORDER BY recorded_at', [id]);
    expect(history.rows).toEqual([{ price: 2095, currency: 'CHF' }, { price: 20.95, currency: 'CHF' }]);
    const stored = await pool.query('SELECT anchor_price::float, needs_price_review FROM products WHERE id = $1', [id]);
    expect(stored.rows).toEqual([{ anchor_price: 20.95, needs_price_review: false }]);
    // The correction is a real change of the stored price, so it does alert.
    await vi.waitFor(() => expect(alerts.sort()).toEqual(['price_drop', 'target_price']));
  });
});

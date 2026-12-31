import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * The fulfillment badges (#261) and the reason a stock status is unknown (#391)
 * are written by the same save. Each save path has to leave both correct, so
 * this runs the real services and repositories against Postgres and fakes only
 * the scrape itself.
 */
const connectionString = process.env.TEST_DATABASE_URL;

const scrape = vi.hoisted(() => ({ result: {} as Record<string, unknown>, pool: null as unknown }));

vi.mock('../../src/config/database', () => ({
  default: {
    query: (...args: unknown[]) => (scrape.pool as { query: (...a: unknown[]) => unknown }).query(...args),
    connect: () => (scrape.pool as { connect: () => unknown }).connect(),
  },
}));
vi.mock('../../src/services/scraper/orchestration', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scrapeProductWithVoting: async () => scrape.result,
}));

describe.skipIf(!connectionString)('fulfillment badges and unknown stock are saved together', () => {
  const url = 'http://192.168.0.10/badges-261-391';
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  let itemId: number;
  let productId: number;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    scrape.pool = pool;
    lock = await acquireSchemaLock(pool);
    const user = await pool.query(
      `INSERT INTO users (email) VALUES ('badges-261-391@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    userId = user.rows[0].id;
  });

  afterAll(async () => {
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await pool.query(`DELETE FROM retailer_configs WHERE domain = '192.168.0.10'`);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM items WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    const item = await pool.query(`INSERT INTO items (name, user_id) VALUES ('badges', $1) RETURNING id`, [userId]);
    itemId = item.rows[0].id;
    const product = await pool.query(
      `INSERT INTO products (user_id, item_id, url, name, stock_status, is_primary)
       VALUES ($1, $2, $3, 'Kettle', 'unknown', true) RETURNING id`,
      [userId, itemId, url]
    );
    productId = product.rows[0].id;
  });

  const page = (over: Record<string, unknown> = {}) => ({
    name: 'Kettle',
    url,
    imageUrl: null,
    price: { price: 99, currency: 'AUD' },
    stockStatus: 'unknown',
    aiStatus: null,
    priceCandidates: [],
    needsReview: false,
    stockUnknownReason: 'stock_unrecognised',
    isMarketplace: true,
    isOnlineOnly: true,
    ...over,
  });
  /** What the orchestrator returns when a bot wall was served instead of the page. */
  const botWall = () => page({
    name: null,
    price: null,
    stockUnknownReason: 'stock_not_found',
    unavailableReason: 'bot_or_challenge',
    failureReason: 'bot_challenge',
    isMarketplace: undefined,
    isOnlineOnly: undefined,
  });

  const refresh = async (result: Record<string, unknown>) => {
    scrape.result = result;
    const { productRefreshService } = await import('../../src/services/domain/product/ProductRefreshService');
    const { productRepository } = await import('../../src/models');
    const product = await productRepository.findById(productId, userId);
    await productRefreshService.refreshProduct(product as never);
  };
  const stored = async (id = productId) => {
    const { rows } = await pool.query(
      `SELECT stock_status, unavailable_reason, failure_streak, is_marketplace, is_online_only
       FROM products WHERE id = $1`,
      [id]
    );
    return rows[0];
  };
  const badges = { is_marketplace: true, is_online_only: true };

  it('a scrape stores both, and a later one that finds stock drops only the reason', async () => {
    await refresh(page());
    expect(await stored()).toMatchObject({ ...badges, stock_status: 'unknown', unavailable_reason: 'stock_unrecognised' });

    await refresh(page({ stockStatus: 'in_stock', stockUnknownReason: undefined }));
    expect(await stored()).toMatchObject({ ...badges, stock_status: 'in_stock', unavailable_reason: null });
  });

  it('a bot wall keeps the badges and shows its own reason, and the next good scrape restores the stock reason', async () => {
    await refresh(page());
    await refresh(botWall());
    expect(await stored()).toMatchObject({
      ...badges, stock_status: 'unknown', unavailable_reason: 'bot_or_challenge', failure_streak: 1,
    });

    await refresh(page());
    expect(await stored()).toMatchObject({ ...badges, unavailable_reason: 'stock_unrecognised', failure_streak: 0 });
  });

  it('confirming a price keeps the badges and the reason', async () => {
    await refresh(page());
    const { productConfirmationService } = await import('../../src/services/domain/product/add/confirmation');
    const selection = { selectedPrice: 89, selectedCurrency: 'AUD', selectedMethod: 'json-ld', stockStatus: 'unknown' };

    // With the flags a rescan returns, and without them as an older client sends it.
    for (const flags of [{ isMarketplace: true, isOnlineOnly: true }, {}]) {
      await productConfirmationService.confirmProductSelection(userId, productId, { ...selection, ...flags });
      expect(await stored()).toMatchObject({ ...badges, stock_status: 'unknown', unavailable_reason: 'stock_unrecognised' });
    }
  });

  it('adding a product through the price review stores the badges and claims no reason', async () => {
    const { productConfirmationService } = await import('../../src/services/domain/product/add/confirmation');
    const created = await productConfirmationService.confirmNewProduct(userId, `${url}-new`, {
      selectedPrice: 99, selectedCurrency: 'AUD', selectedMethod: 'json-ld', name: 'Kettle',
      stockStatus: 'unknown', isMarketplace: true, isOnlineOnly: true,
    });
    expect(await stored(created!.id)).toMatchObject({ ...badges, stock_status: 'unknown', unavailable_reason: null });
  });
});

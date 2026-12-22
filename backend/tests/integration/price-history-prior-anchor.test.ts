import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * A product whose price has never changed still has a price history (#373).
 *
 * `recordPrices` only writes a `price_history` row when the price actually
 * changes, so a product tracked correctly for months at a steady price has
 * exactly one row. `findByProductId` filtered on
 * `recorded_at >= CURRENT_TIMESTAMP - ($2 || ' days')::interval`, and both the
 * Product Detail and Item Detail History tabs default to 30 days -- so that
 * single row fell outside the window and the endpoint returned `[]`. The UI
 * then said "No price history available yet" and "0 recordings" for a product
 * that was being scraped successfully the whole time.
 *
 * The same filter also truncated the opening price of any window whose only
 * change happened inside it, so a genuine drop was drawn as a flat line at the
 * new price with the old one invisible.
 *
 * The fix is the `prior_anchor` CTE that `product-dashboard.repository.ts`
 * already uses for the dashboard sparkline: carry the newest recording from
 * before the cutoff into the window, one per `price_type`.
 *
 * This is an integration test rather than a unit test on purpose. The bug was
 * a SQL predicate, the fix is a SQL rewrite, and `DISTINCT ON (price_type)`
 * over a `UNION ALL` is precisely the kind of thing `tsc` and a mocked pool
 * both wave through. `CLAUDE.md`: "tsc will not catch a bad query."
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database:
 *
 *   createdb ps_review && \
 *     DATABASE_URL=postgresql://localhost/ps_review pnpm run db:migrate:dev && \
 *     TEST_DATABASE_URL=postgresql://localhost/ps_review pnpm exec vitest run \
 *       tests/integration/price-history-prior-anchor.test.ts
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('issue #373: steady prices still have a history', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let findByProductId: (productId: number, days?: number) => Promise<any[]>;
  let userId: number;
  let itemId: number;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);

    // The repository's module-level pool is bound at import time from
    // DATABASE_URL, so the test pool is passed explicitly instead -- the same
    // `Executor` seam the file already uses for `create` and `getLatest`.
    const mod = await import('../../src/services/domain/product/repositories/price-history.repository');
    findByProductId = (productId, days) =>
      mod.priceHistoryRepository.findByProductId(productId, days, pool);

    const user = await pool.query(
      `INSERT INTO users (email) VALUES ('prior-anchor-373@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING id`
    );
    userId = user.rows[0].id;

    const item = await pool.query(
      `INSERT INTO items (name, user_id) VALUES ('prior anchor 373', $1) RETURNING id`,
      [userId]
    );
    itemId = item.rows[0].id;
  });

  afterAll(async () => {
    if (itemId) await pool.query('DELETE FROM items WHERE id = $1', [itemId]);
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  let productId: number;

  beforeEach(async () => {
    const product = await pool.query(
      `INSERT INTO products (url, user_id, item_id) VALUES ($1, $2, $3) RETURNING id`,
      [`https://prior-anchor-373.test/${Date.now()}-${Math.random()}`, userId, itemId]
    );
    productId = product.rows[0].id;
  });

  /** Records a price `daysAgo` days in the past. */
  const record = (price: number, daysAgo: number, priceType = 'standard') =>
    pool.query(
      `INSERT INTO price_history (product_id, price, currency, price_type, recorded_at)
       VALUES ($1, $2, 'AUD', $3, CURRENT_TIMESTAMP - ($4 || ' days')::interval)`,
      [productId, price, priceType, String(daysAgo)]
    );

  const pricesOf = (rows: any[]) => rows.map(r => Number(r.price));

  it('returns the single steady price even though it predates the window', async () => {
    // The reported case: added over three months ago, price never moved.
    await record(179.99, 95);

    const rows = await findByProductId(productId, 30);

    expect(pricesOf(rows)).toEqual([179.99]);
  });

  it('keeps the opening price of a window whose only change happened inside it', async () => {
    await record(199.0, 60);
    await record(149.0, 5);

    const rows = await findByProductId(productId, 30);

    // Without the anchor this was [149] alone, drawn as a flat line at the new
    // price -- the drop the user is tracking the product for was invisible.
    expect(pricesOf(rows)).toEqual([199.0, 149.0]);
  });

  it('anchors each price_type separately', async () => {
    await record(179.99, 95, 'standard');
    await record(249.0, 94, 'original-price');
    await record(89.99, 93, 'member-price');

    const rows = await findByProductId(productId, 30);

    // One anchor per series. A single newest-row anchor would have let the
    // member price stand in as the opening point of the standard line.
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map(r => r.price_type)))
      .toEqual(new Set(['standard', 'original-price', 'member-price']));
  });

  it('carries only the newest pre-window recording, not the whole history', async () => {
    await record(300.0, 200);
    await record(250.0, 120);
    await record(210.0, 40);
    await record(199.0, 3);

    const rows = await findByProductId(productId, 30);

    // The anchor is one point, not a replay of everything before the cutoff --
    // otherwise `days` would stop meaning anything.
    expect(pricesOf(rows)).toEqual([210.0, 199.0]);
  });

  it('leaves a history that is already inside the window alone', async () => {
    await record(10.0, 20);
    await record(11.0, 10);
    await record(12.0, 2);

    const rows = await findByProductId(productId, 30);

    expect(pricesOf(rows)).toEqual([10.0, 11.0, 12.0]);
  });

  it('still returns nothing for a product that has never been priced', async () => {
    const rows = await findByProductId(productId, 30);

    // "No price history available yet" is the correct answer here, and the
    // anchor must not invent a point to avoid it.
    expect(rows).toEqual([]);
  });

  it('returns the full history when no window is given', async () => {
    await record(300.0, 200);
    await record(250.0, 120);
    await record(199.0, 3);

    const rows = await findByProductId(productId);

    expect(pricesOf(rows)).toEqual([300.0, 250.0, 199.0]);
  });

  it('orders the anchor before the in-window recordings', async () => {
    await record(199.0, 3);
    await record(210.0, 40);

    const rows = await findByProductId(productId, 30);

    // The chart plots in array order, so an anchor appearing after the points
    // it precedes in time would draw the line backwards.
    const times = rows.map(r => new Date(r.recorded_at).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

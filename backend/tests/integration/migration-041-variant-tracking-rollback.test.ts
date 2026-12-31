import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';
import { logger } from '../../src/utils/system/logger';

const connectionString = process.env.TEST_DATABASE_URL;

type Migration = (ctx: { context: unknown }) => Promise<void>;

describe.skipIf(!connectionString)('migration 041 per-url variant tracking round trip', () => {
  const DOMAIN = 'migration-041.test';
  const URL = `https://${DOMAIN}/laptop`;
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: Migration;
  let down: Migration;
  let userId: number;
  let itemId: number;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    ({ up, down } = await import('../../src/migrations/041_per_url_variant_tracking') as unknown as { up: Migration; down: Migration });
    const user = await pool.query(
      `INSERT INTO users (email) VALUES ('migration-041@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    userId = user.rows[0].id;
    const item = await pool.query(`INSERT INTO items (name, user_id) VALUES ('migration 041', $1) RETURNING id`, [userId]);
    itemId = item.rows[0].id;
  });

  afterAll(async () => {
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    await up({ context: pool });
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    await pool.query('DELETE FROM items WHERE id = $1', [itemId]);
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await pool.query('DELETE FROM products WHERE user_id = $1', [userId]);
    await up({ context: pool });
  });

  const columns = async () => (await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE (table_name = 'retailer_configs' AND column_name = 'variant_config')
        OR (table_name = 'products' AND column_name LIKE 'variant\\_%')
     ORDER BY 1`
  )).rows.map(r => r.column_name);

  const uniqueConstraints = async () => (await pool.query(
    `SELECT conname FROM pg_constraint WHERE conrelid = 'products'::regclass AND contype = 'u' AND conname LIKE '%url%'`
  )).rows.map(r => r.conname);

  const addProduct = async (key = '', id: string | null = null) => (await pool.query(
    `INSERT INTO products (user_id, item_id, url, name, variant_key, variant_id, variant_options, variant_label, variant_changed_at)
     VALUES ($1, $2, $3, 'Laptop', $4, $5, $6, $5, CASE WHEN $4::text = '' THEN NULL ELSE TIMESTAMP '2026-05-01' END) RETURNING id`,
    [userId, itemId, URL, key, id, id ? JSON.stringify([id]) : null]
  )).rows[0].id as number;

  it('adds the columns and moves the unique constraint, and undoes both', async () => {
    await up({ context: pool });
    expect(await columns()).toEqual(['variant_changed_at', 'variant_config', 'variant_id', 'variant_key', 'variant_label', 'variant_options']);
    expect(await uniqueConstraints()).toEqual(['products_user_id_url_variant_key']);

    await down({ context: pool });
    await down({ context: pool });
    expect(await columns()).toEqual([]);
    expect(await uniqueConstraints()).toEqual(['products_user_id_url_key']);
  });

  it('leaves existing products as they were and still refuses the same URL twice', async () => {
    await down({ context: pool });
    const { rows: [before] } = await pool.query(
      `INSERT INTO products (user_id, item_id, url, name, stock_status, anchor_price) VALUES ($1, $2, $3, 'Laptop', 'in_stock', 1000) RETURNING *`,
      [userId, itemId, URL]
    );

    await up({ context: pool });
    const { rows: [after] } = await pool.query('SELECT * FROM products WHERE id = $1', [before.id]);
    expect(after).toEqual({
      ...before, variant_key: '', variant_id: null, variant_options: null, variant_label: null, variant_changed_at: null,
    });
    await expect(addProduct()).rejects.toThrow('products_user_id_url_variant_key');
    await expect(addProduct('id:l-512', 'L-512')).resolves.toBeGreaterThan(0);
  });

  it('brings chosen variants and retailer settings back after down and up', async () => {
    const chosen = await addProduct('id:l-512', 'L-512');
    const moved = await addProduct('id:l-256', 'L-256');
    await pool.query(
      `INSERT INTO retailer_configs (domain, name, variant_config) VALUES ($1, 'M41', '{"mode":"schema"}')
       ON CONFLICT (domain) DO UPDATE SET variant_config = EXCLUDED.variant_config`,
      [DOMAIN]
    );

    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await down({ context: pool });
    await pool.query('UPDATE products SET url = $2 WHERE id = $1', [moved, `${URL}-other`]);
    await up({ context: pool });

    const { rows } = await pool.query('SELECT id, variant_key, variant_id, variant_options, variant_changed_at FROM products WHERE user_id = $1 ORDER BY id', [userId]);
    expect(rows[0]).toEqual({ id: chosen, variant_key: 'id:l-512', variant_id: 'L-512', variant_options: ['L-512'], variant_changed_at: new Date(2026, 4, 1) });
    // Points at another page now, where the old choice means nothing.
    expect(rows[1]).toMatchObject({ id: moved, variant_key: '', variant_id: null });
    const { rows: [retailer] } = await pool.query('SELECT variant_config FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    expect(retailer.variant_config).toEqual({ mode: 'schema' });
    const { rows: backups } = await pool.query(`SELECT 1 FROM information_schema.tables WHERE table_name LIKE '\\_backup\\_041%'`);
    expect(backups).toEqual([]);
  });

  it('warns instead of deleting data when the old constraint cannot come back', async () => {
    const ids = [await addProduct('id:l-256', 'L-256'), await addProduct('id:l-512', 'L-512')];
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    await down({ context: pool });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('NOT restored: 1 URL(s)');
    expect(warn.mock.calls[0][2]).toEqual({ product_ids: [ids] });
    expect(await uniqueConstraints()).toEqual([]);
    expect((await pool.query('SELECT 1 FROM products WHERE user_id = $1', [userId])).rowCount).toBe(2);

    await up({ context: pool });
    expect(await uniqueConstraints()).toEqual(['products_user_id_url_variant_key']);
  });

  it('runs before or after 042 with the same result', async () => {
    const later = await import('../../src/migrations/042_fulfillment_disambiguation_and_badges') as unknown as { up: Migration };
    const describeSchema = async () => (await pool.query(
      `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
       WHERE table_name IN ('products', 'retailer_configs') ORDER BY 1, 2`
    )).rows;

    await later.up({ context: pool });
    const before = await describeSchema();
    await down({ context: pool });
    await later.up({ context: pool });
    await up({ context: pool });
    expect(await describeSchema()).toEqual(before);
  });
});

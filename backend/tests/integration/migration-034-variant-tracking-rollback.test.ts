import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 034 per-url variant tracking round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: (ctx: { context: unknown }) => Promise<void>;
  let down: (ctx: { context: unknown }) => Promise<void>;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    ({ up, down } = await import('../../src/migrations/034_per_url_variant_tracking') as any);
  });

  afterAll(async () => {
    await up({ context: pool });
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('adds variant columns and composite unique constraint, and rolls back cleanly', async () => {
    await up({ context: pool });
    // Idempotent second run
    await up({ context: pool });

    const cols = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE (table_name = 'retailer_configs' AND column_name = 'variant_config')
          OR (table_name = 'products' AND column_name IN ('variant_options', 'variant_id', 'variant_label', 'variant_key'))`
    );
    expect(cols.rows.length).toBe(5);

    const constraint = await pool.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'products_user_id_url_variant_key'`
    );
    expect(constraint.rows.length).toBe(1);

    await down({ context: pool });
    const afterDown = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE (table_name = 'retailer_configs' AND column_name = 'variant_config')
          OR (table_name = 'products' AND column_name IN ('variant_options', 'variant_id', 'variant_label', 'variant_key'))`
    );
    expect(afterDown.rows.length).toBe(0);
  });
});

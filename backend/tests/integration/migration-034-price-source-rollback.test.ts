import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Migration 034's round trip, against a real database (issue #352).
 *
 * `up` adds `retailer_configs.price_source` (NULL, so off for every existing
 * retailer) and must be safe to run twice. `down` drops it, removes the saved
 * price-source API keys so no orphaned secret survives the rollback, leaves
 * every other setting alone, and must also be safe to run twice.
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database; skips
 * without one.
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 034 retailer price source round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: (ctx: { context: unknown }) => Promise<void>;
  let down: (ctx: { context: unknown }) => Promise<void>;

  const DOMAIN = 'migration-034.test';

  const hasColumn = async () => {
    const { rows } = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'retailer_configs' AND column_name = 'price_source'`
    );
    return rows.length === 1;
  };

  const setting = async (key: string) => {
    const { rows } = await pool.query('SELECT value FROM system_settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    ({ up, down } = await import('../../src/migrations/034_retailer_price_source') as any);
  });

  afterAll(async () => {
    // Leave the database migrated for the other integration files.
    await up({ context: pool });
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    await pool.query(`DELETE FROM system_settings WHERE key IN ('price_source_asin_api_key', 'migration_034_unrelated')`);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('adds the column off for existing retailers, and running it twice changes nothing', async () => {
    await down({ context: pool });
    await pool.query(
      `INSERT INTO retailer_configs (domain, name) VALUES ($1, 'Migration 034') ON CONFLICT (domain) DO NOTHING`,
      [DOMAIN]
    );

    await up({ context: pool });
    await up({ context: pool });

    expect(await hasColumn()).toBe(true);
    const { rows } = await pool.query('SELECT price_source FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    expect(rows[0].price_source).toBeNull();
  });

  it('drops the column and the saved keys on rollback, and only those', async () => {
    await up({ context: pool });
    await pool.query(`UPDATE retailer_configs SET price_source = 'asin' WHERE domain = $1`, [DOMAIN]);
    await pool.query(
      `INSERT INTO system_settings (key, value) VALUES ('price_source_asin_api_key', 'test-key'), ('migration_034_unrelated', 'kept')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    );

    await down({ context: pool });

    expect(await hasColumn()).toBe(false);
    expect(await setting('price_source_asin_api_key')).toBeNull();
    expect(await setting('migration_034_unrelated')).toBe('kept');
    // The retailer row itself survives.
    const { rows } = await pool.query('SELECT name FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    expect(rows[0].name).toBe('Migration 034');
  });

  it('can be rolled back twice', async () => {
    await down({ context: pool });
    await expect(down({ context: pool })).resolves.toBeUndefined();
    expect(await hasColumn()).toBe(false);
  });
});

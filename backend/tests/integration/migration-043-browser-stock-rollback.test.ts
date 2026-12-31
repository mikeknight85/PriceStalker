import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';
import { up, down } from '../../src/migrations/043_browser_stock_pass';

/** Migration 043 (issue #391) up, up again, down and up on a real Postgres. */
const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 043 browser stock pass round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  const run = (step: typeof up) => step({ context: pool as unknown as Parameters<typeof up>[0]['context'] });

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM retailer_configs WHERE domain = 'migration-043.test'`);
    await run(up);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  const columns = async () => {
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name IN ('products', 'retailer_configs')
         AND column_name IN ('browser_stock_mode', 'browser_stock_misses', 'browser_stock_checked_at', 'stock_from_browser')
       ORDER BY column_name`
    );
    return rows.map(r => r.column_name);
  };

  it('adds the columns, can be repeated, and removes them again', async () => {
    await run(up);
    await run(up);
    expect(await columns()).toEqual(['browser_stock_checked_at', 'browser_stock_misses', 'browser_stock_mode', 'stock_from_browser']);
    await run(down);
    await run(down);
    expect(await columns()).toEqual([]);
    await run(up);
  });

  it('leaves existing retailers undecided and accepts only the known modes', async () => {
    const insert = (mode: string | null) => pool.query(
      `INSERT INTO retailer_configs (domain, browser_stock_mode) VALUES ('migration-043.test', $1)
       ON CONFLICT (domain) DO UPDATE SET browser_stock_mode = EXCLUDED.browser_stock_mode RETURNING *`, [mode]
    );
    expect((await insert(null)).rows[0]).toMatchObject({ browser_stock_mode: null, browser_stock_misses: 0 });
    await insert('learned');
    await expect(insert('maybe')).rejects.toThrow(/check constraint/);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';
import { up, down } from '../../src/migrations/044_browser_scraper_switch';

/** Migration 044 (issue #306) up, up again, down and up on a real Postgres. */
const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 044 browser scraper switch round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  const run = (step: typeof up) => step({ context: pool as unknown as Parameters<typeof up>[0]['context'] });
  const addRetailer = (domain: string) => pool.query(`INSERT INTO retailer_configs (domain) VALUES ($1)`, [domain]);
  const isManaged = async (domain: string) =>
    (await pool.query(`SELECT admin_managed FROM retailer_configs WHERE domain = $1`, [domain])).rows[0].admin_managed;
  const setting = async () =>
    (await pool.query(`SELECT value FROM system_settings WHERE key = 'browser_scraper_enabled'`)).rows[0]?.value;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
  });

  afterAll(async () => {
    await run(up);
    await pool.query(`DELETE FROM retailer_configs WHERE domain LIKE '%.migration-044.test'`);
    await pool.query(`UPDATE system_settings SET value = 'true' WHERE key = 'browser_scraper_enabled'`);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('switches on, counts existing retailers as managed and new ones as not, and can be repeated and undone', async () => {
    await run(down);
    await run(down);
    expect(await setting()).toBeUndefined();
    await addRetailer('old.migration-044.test');

    await run(up);
    expect(await setting()).toBe('true');
    await addRetailer('new.migration-044.test');
    await pool.query(`UPDATE system_settings SET value = 'false' WHERE key = 'browser_scraper_enabled'`);

    await run(up);
    expect(await setting()).toBe('false');
    expect(await isManaged('old.migration-044.test')).toBe(true);
    expect(await isManaged('new.migration-044.test')).toBe(false);
  });
});

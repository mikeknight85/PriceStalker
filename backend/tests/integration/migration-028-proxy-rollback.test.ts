import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Migration 028's round trip, against a real database (issue #284).
 *
 * `up` splits `use_proxy` into the tri-state `use_proxy_http` and
 * `use_proxy_browser`. `down` has to put a single boolean back from two
 * tri-states, and that is lossy in a way no amount of reading reveals: `NULL`
 * means "inherit the system default", not "off", so the obvious
 * `COALESCE(use_proxy_http, false) OR COALESCE(use_proxy_browser, false)`
 * silently turns the proxy off for a retailer that had it on before 028 ran.
 *
 * That is why `up` snapshots the column, the way 026 does for the selector
 * arrays, and why this test exists rather than a reading of the SQL: both
 * versions of `down` type-check and both leave a plausible-looking row behind.
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database; skips
 * without one, so CI reports it skipped rather than failing.
 *
 *   TEST_DATABASE_URL=postgresql://localhost/ps_review pnpm exec vitest run \
 *     tests/integration/migration-028-proxy-rollback.test.ts
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 028 proxy decoupling round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: (ctx: { context: unknown }) => Promise<void>;
  let down: (ctx: { context: unknown }) => Promise<void>;

  const PROXIED = 'm028-proxied.test';
  const DIRECT = 'm028-direct.test';

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    // Serialised against the other integration files; see helpers/schema-lock.
    lock = await acquireSchemaLock(pool);
    ({ up, down } = await import('../../src/migrations/028_decouple_retailer_proxy_settings') as any);
  });

  afterAll(async () => {
    // Released before the pool closes, or the unlock has no connection.
    await pool.query('DELETE FROM retailer_configs WHERE domain LIKE $1', ['m028-%']);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  const columns = async () => {
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'retailer_configs' AND column_name LIKE 'use_proxy%'`
    );
    return rows.map(r => r.column_name).sort();
  };

  const read = async (domain: string) => {
    const { rows } = await pool.query('SELECT * FROM retailer_configs WHERE domain = $1', [domain]);
    return rows[0];
  };

  /*
   * Each test drives `up`/`down` directly rather than through umzug, so it must
   * leave the schema migrated: umzug's ledger is not updated by these calls,
   * and a test that exits with the columns dropped leaves the database in a
   * state where `migrate up` reports success and changes nothing.
   */
  it('restores the pre-migration use_proxy on rollback, not a value derived from the tri-states', async () => {
    // Back to the pre-028 world, then seed it as it would really have been:
    // one retailer with the proxy on, one with it off.
    await up({ context: pool });
    await down({ context: pool });
    expect(await columns()).toEqual(['use_proxy']);

    await pool.query('DELETE FROM retailer_configs WHERE domain LIKE $1', ['m028-%']);
    await pool.query(
      `INSERT INTO retailer_configs (domain, name, use_proxy) VALUES ($1, 'Proxied', true), ($2, 'Direct', false)`,
      [PROXIED, DIRECT]
    );

    await up({ context: pool });
    expect(await columns()).toEqual(['use_proxy', 'use_proxy_browser', 'use_proxy_http']);

    // The backfill: true becomes "always" on both sides.
    expect((await read(PROXIED)).use_proxy_http).toBe(true);
    expect((await read(PROXIED)).use_proxy_browser).toBe(true);
    // false becomes "inherit the system default", not "never".
    expect((await read(DIRECT)).use_proxy_http).toBeNull();

    // The admin then narrows the proxied retailer: HTTP direct, browser left to
    // inherit. Nothing here says "this retailer should not use a proxy at all".
    await pool.query(
      `UPDATE retailer_configs SET use_proxy_http = false, use_proxy_browser = NULL WHERE domain = $1`,
      [PROXIED]
    );

    await down({ context: pool });

    // Without the snapshot this is `false OR false` = false: a rollback to an
    // older image silently drops the proxy for a retailer that had it before
    // 028 was ever applied, and the original value is unrecoverable.
    expect((await read(PROXIED)).use_proxy).toBe(true);
    expect((await read(DIRECT)).use_proxy).toBe(false);

    await up({ context: pool });
  });

  it('is idempotent in both directions', async () => {
    await up({ context: pool });
    const afterFirstUp = await columns();
    await up({ context: pool });
    expect(await columns()).toEqual(afterFirstUp);

    await down({ context: pool });
    const afterFirstDown = await columns();
    await down({ context: pool });
    expect(await columns()).toEqual(afterFirstDown);

    // Leave the database migrated for whatever runs next.
    await up({ context: pool });
  });

  it('derives a value for rows created after the migration, which have no snapshot', async () => {
    const LATE = 'm028-late.test';
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [LATE]);
    await pool.query(
      `INSERT INTO retailer_configs (domain, name, use_proxy_browser) VALUES ($1, 'Late', true)`,
      [LATE]
    );

    await down({ context: pool });

    // No snapshot row exists for it, so the derived OR is the best answer
    // available -- and it must still be applied, not skipped.
    expect((await read(LATE)).use_proxy).toBe(true);

    await up({ context: pool });
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [LATE]);
  });
});

import { MigrationContext } from '../config/migrate';

/**
 * Migration 028: Decouple Retailer Proxy Settings
 *
 * Separates the monolithic `use_proxy` flag on `retailer_configs` into:
 * - `use_proxy_http`: Routes standard Axios HTTP requests through the proxy.
 * - `use_proxy_browser`: Routes remote Puppeteer/Chromium requests through the proxy.
 *
 * The legacy `use_proxy` column is retained to ensure rolling back to older
 * images does not crash, and existing `use_proxy = true` configurations are
 * backfilled into both flags.
 *
 * `up` does not touch `use_proxy`, but `down` has to put a single boolean back
 * from two tri-state columns, and that is lossy: `NULL` on either new column
 * means "inherit the system default", not "off", so collapsing it with
 * `COALESCE(..., false)` turns the proxy off for a retailer that had it on
 * before this migration ran. Measured: a retailer with `use_proxy = true`
 * whose HTTP side an admin later set to Direct Only came back from `down` with
 * `use_proxy = false`. So `up` snapshots the column it cannot otherwise
 * reconstruct, the way 026 does for the selector arrays.
 */

const BACKUP_TABLE = '_backup_028_retailer_proxy';
export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE public.retailer_configs
        ADD COLUMN IF NOT EXISTS use_proxy_http boolean DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS use_proxy_browser boolean DEFAULT NULL;

      ALTER TABLE public.retailer_configs
        ALTER COLUMN use_proxy_http DROP NOT NULL,
        ALTER COLUMN use_proxy_http SET DEFAULT NULL,
        ALTER COLUMN use_proxy_browser DROP NOT NULL,
        ALTER COLUMN use_proxy_browser SET DEFAULT NULL;
    `);

    // Snapshot `use_proxy` before anything derives from it. Keyed by primary
    // key and written with ON CONFLICT DO NOTHING, so a re-run against a
    // partly-migrated database is a no-op and the first snapshot wins.
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        id integer PRIMARY KEY,
        use_proxy boolean,
        taken_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await client.query(`
      INSERT INTO ${BACKUP_TABLE} (id, use_proxy)
      SELECT rc.id, rc.use_proxy FROM public.retailer_configs rc
      ON CONFLICT (id) DO NOTHING;
    `);

    // Backfill existing use_proxy setting:
    // true -> true (Always Proxy), false/null -> null (System Default)
    await client.query(`
      UPDATE public.retailer_configs
      SET use_proxy_http = true,
          use_proxy_browser = true
      WHERE use_proxy = true;
    `);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

export const down = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Nothing to revert if the columns are already gone. `down` is reachable
    // twice -- a retried rollback, a hand-run CLI -- and the restore below
    // reads `use_proxy_http`, so without this guard the second call throws
    // instead of being a no-op.
    const { rows: present } = await client.query(`
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'retailer_configs'
        AND column_name = 'use_proxy_http'
    `);
    if (present.length === 0) {
      await client.query(`DROP TABLE IF EXISTS ${BACKUP_TABLE};`);
      await client.query('COMMIT');
      return;
    }

    // Tolerate a missing snapshot rather than failing the rollback. `down` runs
    // when an operator is already recovering from something, so it degrades to
    // the derived value for every row instead of refusing to run -- which is
    // what happens if the table was dropped by hand, or if `up` was applied by
    // a build that predates the snapshot.
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        id integer PRIMARY KEY,
        use_proxy boolean,
        taken_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Restore the snapshot first: it is the only record of what `use_proxy` was
    // before the tri-state columns existed, and no OR of them can recover it.
    await client.query(`
      UPDATE public.retailer_configs rc
      SET use_proxy = b.use_proxy
      FROM ${BACKUP_TABLE} b
      WHERE rc.id = b.id;
    `);

    // Rows created after this migration have no snapshot, so there is nothing
    // to restore and the derived value is the best available answer for them.
    await client.query(`
      UPDATE public.retailer_configs rc
      SET use_proxy = COALESCE(rc.use_proxy_http, false) OR COALESCE(rc.use_proxy_browser, false)
      WHERE NOT EXISTS (SELECT 1 FROM ${BACKUP_TABLE} b WHERE b.id = rc.id);
    `);

    await client.query(`
      ALTER TABLE public.retailer_configs
        DROP COLUMN IF EXISTS use_proxy_http,
        DROP COLUMN IF EXISTS use_proxy_browser;
    `);

    // Dropped last, so a later `up` snapshots the restored values rather than
    // restoring a stale snapshot on a second down.
    await client.query(`DROP TABLE IF EXISTS ${BACKUP_TABLE};`);

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

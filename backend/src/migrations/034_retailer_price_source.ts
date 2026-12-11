import { MigrationContext } from '../config/migrate';

/**
 * Migration 034: optional price source per retailer (issue #352).
 *
 * Adds `retailer_configs.price_source`, the id of a registered price-source
 * provider (`services/scraper/sources/registry.ts`) or NULL for none. NULL is
 * the default and means "off", so every existing retailer scrapes exactly as
 * before until an admin picks a source and saves an API key for it.
 *
 * The API keys themselves are not seeded: they live in `system_settings` under
 * `price_source_<id>_api_key`, written only through
 * `PUT /api/admin/price-sources/:id`, and a missing row is the "no key" state.
 *
 * `up` is idempotent (ADD COLUMN IF NOT EXISTS) and modifies no existing data,
 * so nothing needs a snapshot.
 *
 * `down` drops the column and also deletes any saved price-source keys. The
 * keys are written after `up`, not by it, but once the code that reads and
 * manages them is rolled back they become secrets no screen shows and no
 * endpoint can clear. A later `up` brings the column back empty; the keys have
 * to be entered again. Both statements are guarded, so running `down` twice is
 * a no-op.
 */

const KEY_PATTERN = '^price_source_[a-z0-9_]+_api_key$';

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE retailer_configs
      ADD COLUMN IF NOT EXISTS price_source TEXT;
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
    await client.query(`
      ALTER TABLE retailer_configs
      DROP COLUMN IF EXISTS price_source;
    `);
    await client.query(`DELETE FROM system_settings WHERE key ~ $1`, [KEY_PATTERN]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

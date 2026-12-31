import { MigrationContext } from '../config/migrate';

/**
 * Migration 044: the browser scraper's master switch, and which retailers an
 * admin has saved (issue #306).
 *
 * `browser_scraper_enabled` is stored as on for every install. Without a
 * `remote_scraper_url` it has no effect, and with one nothing changes.
 *
 * `retailer_configs.admin_managed` is false for a retailer the scraper created
 * and nobody has saved since. Nothing recorded that before, so every retailer
 * that already exists counts as managed: unknown must not read as untouched.
 */
const SETTING_KEY = 'browser_scraper_enabled';

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ($1, 'true', CURRENT_TIMESTAMP)
     ON CONFLICT (key) DO NOTHING`,
    [SETTING_KEY]
  );
  // Added with `true` for the rows that exist, then `false` for new ones. A
  // repeated run skips the first statement and so leaves the rows alone.
  await pool.query(`ALTER TABLE retailer_configs ADD COLUMN IF NOT EXISTS admin_managed BOOLEAN NOT NULL DEFAULT true`);
  await pool.query(`ALTER TABLE retailer_configs ALTER COLUMN admin_managed SET DEFAULT false`);
};

export const down = async ({ context: pool }: { context: MigrationContext }) => {
  await pool.query(`ALTER TABLE retailer_configs DROP COLUMN IF EXISTS admin_managed`);
  await pool.query(`DELETE FROM system_settings WHERE key = $1`, [SETTING_KEY]);
};

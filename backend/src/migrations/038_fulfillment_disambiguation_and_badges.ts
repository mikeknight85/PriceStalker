import { MigrationContext } from '../config/migrate';
import { CANONICAL_SELECTOR_ARRAYS } from '../utils/system/cache/SettingsCache';

/**
 * Migration 034: Fulfillment-channel disambiguation & badges (issue #261).
 *
 * 1. Adds `is_marketplace` and `is_online_only` boolean flags to `products`
 *    so the UI can surface 'Marketplace' and 'Online Only' badges.
 * 2. Seeds `generic_fulfillment_negation_phrases` in `system_settings` so
 *    store-only / pickup-only unavailability strings (e.g. "Not available in
 *    store") are masked before out-of-stock phrase matching.
 */
const SETTING_KEY = 'generic_fulfillment_negation_phrases';
const DEFAULT_PHRASES = JSON.stringify(CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases);

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS is_marketplace BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS is_online_only BOOLEAN NOT NULL DEFAULT false;
    `);

    await client.query(
      `
      INSERT INTO system_settings (key, value, updated_at)
      VALUES ($1, $2, CURRENT_TIMESTAMP)
      ON CONFLICT (key) DO NOTHING;
      `,
      [SETTING_KEY, DEFAULT_PHRASES]
    );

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
      ALTER TABLE products
        DROP COLUMN IF EXISTS is_marketplace,
        DROP COLUMN IF EXISTS is_online_only;
    `);

    await client.query(
      `
      DELETE FROM system_settings
      WHERE key = $1 AND value = $2;
      `,
      [SETTING_KEY, DEFAULT_PHRASES]
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

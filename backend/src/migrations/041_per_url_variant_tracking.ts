import type { PoolClient } from 'pg';
import type { MigrationContext } from '../config/migrate';
import { logger } from '../utils/system/logger';

/**
 * Lets a product track one variant of a page (issue #277).
 *
 * The same URL may now be tracked once per variant, so uniqueness moves from
 * (user_id, url) to (user_id, url, variant_key). Existing rows get the empty
 * key, which means "the page as a whole" and keeps the old rule for them.
 *
 * Runs before or after 042: the two share no table column.
 */

const PRODUCTS_BACKUP = '_backup_041_product_variants';
const RETAILERS_BACKUP = '_backup_041_variant_configs';

async function inTransaction(pool: MigrationContext, work: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function tableExists(client: PoolClient, name: string): Promise<boolean> {
  const { rows } = await client.query('SELECT to_regclass($1::text) IS NOT NULL AS found', [name]);
  return rows[0].found;
}

export const up = async ({ context: pool }: { context: MigrationContext }) => inTransaction(pool, async client => {
  await client.query(`
    ALTER TABLE retailer_configs
      ADD COLUMN IF NOT EXISTS variant_config JSONB DEFAULT NULL;

    ALTER TABLE products
      ADD COLUMN IF NOT EXISTS variant_options JSONB DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS variant_id TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS variant_label TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS variant_key TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS variant_changed_at TIMESTAMP WITHOUT TIME ZONE DEFAULT NULL;
  `);

  // Variants chosen before a rollback come back, unless the listing has since
  // been pointed at another page.
  if (await tableExists(client, PRODUCTS_BACKUP)) {
    await client.query(`
      UPDATE products p
      SET variant_options = b.variant_options, variant_id = b.variant_id, variant_label = b.variant_label,
          variant_key = b.variant_key, variant_changed_at = b.variant_changed_at
      FROM ${PRODUCTS_BACKUP} b
      WHERE p.id = b.id AND p.url = b.url AND p.variant_key = '';
      DROP TABLE ${PRODUCTS_BACKUP};
    `);
  }
  if (await tableExists(client, RETAILERS_BACKUP)) {
    await client.query(`
      UPDATE retailer_configs r
      SET variant_config = b.variant_config
      FROM ${RETAILERS_BACKUP} b
      WHERE r.id = b.id AND r.variant_config IS NULL;
      DROP TABLE ${RETAILERS_BACKUP};
    `);
  }

  await client.query(`
    ALTER TABLE products DROP CONSTRAINT IF EXISTS products_user_id_url_key;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'products_user_id_url_variant_key' AND conrelid = 'products'::regclass
      ) THEN
        ALTER TABLE products
          ADD CONSTRAINT products_user_id_url_variant_key UNIQUE (user_id, url, variant_key);
      END IF;
    END $$;
  `);
});

export const down = async ({ context: pool }: { context: MigrationContext }) => inTransaction(pool, async client => {
  const { rows: existing } = await client.query(`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'variant_key'
  `);
  if (existing.length === 0) return;

  await client.query(`
    DROP TABLE IF EXISTS ${PRODUCTS_BACKUP};
    CREATE TABLE ${PRODUCTS_BACKUP} AS
      SELECT id, url, variant_options, variant_id, variant_label, variant_key, variant_changed_at
      FROM products WHERE variant_key <> '';

    DROP TABLE IF EXISTS ${RETAILERS_BACKUP};
    CREATE TABLE ${RETAILERS_BACKUP} AS
      SELECT id, variant_config FROM retailer_configs WHERE variant_config IS NOT NULL;

    ALTER TABLE products DROP CONSTRAINT IF EXISTS products_user_id_url_variant_key;
  `);

  // Two variants of one page are two rows with the same URL. Deleting one of
  // them to fit the old rule would throw away a price history.
  const { rows: duplicates } = await client.query(`
    SELECT array_agg(id ORDER BY id) AS ids FROM products GROUP BY user_id, url HAVING COUNT(*) > 1
  `);
  if (duplicates.length > 0) {
    logger.warn(
      `Migration 041 | Rollback | UNIQUE (user_id, url) on products was NOT restored: ${duplicates.length} URL(s) are tracked more than once. ` +
        `Remove the extra listings, then run: ALTER TABLE products ADD CONSTRAINT products_user_id_url_key UNIQUE (user_id, url);`,
      'Database',
      { product_ids: duplicates.map(row => row.ids) }
    );
  } else {
    await client.query(`
      ALTER TABLE products DROP CONSTRAINT IF EXISTS products_user_id_url_key;
      ALTER TABLE products ADD CONSTRAINT products_user_id_url_key UNIQUE (user_id, url);
    `);
  }

  await client.query(`
    ALTER TABLE products
      DROP COLUMN IF EXISTS variant_options,
      DROP COLUMN IF EXISTS variant_id,
      DROP COLUMN IF EXISTS variant_label,
      DROP COLUMN IF EXISTS variant_key,
      DROP COLUMN IF EXISTS variant_changed_at;

    ALTER TABLE retailer_configs DROP COLUMN IF EXISTS variant_config;
  `);
});

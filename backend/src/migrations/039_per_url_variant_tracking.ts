import { MigrationContext } from '../config/migrate';

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE retailer_configs
        ADD COLUMN IF NOT EXISTS variant_config JSONB DEFAULT NULL;

      ALTER TABLE products
        ADD COLUMN IF NOT EXISTS variant_options JSONB DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS variant_id TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS variant_label TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS variant_key TEXT NOT NULL DEFAULT '';

      ALTER TABLE products
        DROP CONSTRAINT IF EXISTS products_user_id_url_key;

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'products_user_id_url_variant_key'
        ) THEN
          ALTER TABLE products
            ADD CONSTRAINT products_user_id_url_variant_key UNIQUE (user_id, url, variant_key);
        END IF;
      END $$;
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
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
        DROP CONSTRAINT IF EXISTS products_user_id_url_variant_key;

      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'products_user_id_url_key'
        ) AND NOT EXISTS (
          SELECT 1 FROM products GROUP BY user_id, url HAVING COUNT(*) > 1
        ) THEN
          ALTER TABLE products
            ADD CONSTRAINT products_user_id_url_key UNIQUE (user_id, url);
        END IF;
      END $$;

      ALTER TABLE products
        DROP COLUMN IF EXISTS variant_options,
        DROP COLUMN IF EXISTS variant_id,
        DROP COLUMN IF EXISTS variant_label,
        DROP COLUMN IF EXISTS variant_key;

      ALTER TABLE retailer_configs
        DROP COLUMN IF EXISTS variant_config;
    `);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

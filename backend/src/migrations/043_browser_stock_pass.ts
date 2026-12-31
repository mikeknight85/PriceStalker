import { MigrationContext } from '../config/migrate';

/**
 * Migration 043: reading only the stock status with the browser scraper (issue #391).
 *
 * Retailers: `browser_stock_mode` is NULL (off, may be learned), `learned` (the
 * system turned it on and may turn it off again), or an admin's `on` / `off`,
 * which the system never changes. `browser_stock_misses` counts the passes in a
 * row that loaded the page and found no stock status.
 *
 * Products: when the last pass ran, and whether the stored status came from one.
 */
export const up = async ({ context: pool }: { context: MigrationContext }) => {
  await pool.query(`
    ALTER TABLE retailer_configs
      ADD COLUMN IF NOT EXISTS browser_stock_mode TEXT
        CHECK (browser_stock_mode IN ('learned', 'on', 'off')),
      ADD COLUMN IF NOT EXISTS browser_stock_misses INTEGER NOT NULL DEFAULT 0;
  `);
  await pool.query(`
    ALTER TABLE products
      ADD COLUMN IF NOT EXISTS browser_stock_checked_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS stock_from_browser BOOLEAN NOT NULL DEFAULT false;
  `);
};

export const down = async ({ context: pool }: { context: MigrationContext }) => {
  await pool.query(`
    ALTER TABLE products
      DROP COLUMN IF EXISTS browser_stock_checked_at,
      DROP COLUMN IF EXISTS stock_from_browser;
  `);
  await pool.query(`
    ALTER TABLE retailer_configs
      DROP COLUMN IF EXISTS browser_stock_mode,
      DROP COLUMN IF EXISTS browser_stock_misses;
  `);
};

import { MigrationContext } from '../config/migrate';

/**
 * Adds per-user email event filter flags so transient scrape failures
 * ("Still retrying", e.g. bot-check challenges) can be kept in the in-app
 * notification feed without spamming the user's inbox.
 *
 * Defaults:
 *   - email_notify_price: true
 *   - email_notify_stock: true
 *   - email_notify_unavailable_paused: true
 *   - email_notify_unavailable_transient: false
 */
export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS email_notify_price                 BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS email_notify_stock                 BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS email_notify_unavailable_paused    BOOLEAN NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS email_notify_unavailable_transient BOOLEAN NOT NULL DEFAULT false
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
      ALTER TABLE users
        DROP COLUMN IF EXISTS email_notify_unavailable_transient,
        DROP COLUMN IF EXISTS email_notify_unavailable_paused,
        DROP COLUMN IF EXISTS email_notify_stock,
        DROP COLUMN IF EXISTS email_notify_price
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

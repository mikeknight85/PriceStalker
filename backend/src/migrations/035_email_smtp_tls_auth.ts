import { MigrationContext } from '../config/migrate';

/**
 * Adds per-user SMTP authentication and TLS configuration columns to `users`.
 *
 * `smtp_tls_mode` defaults to `'auto'` (implicit TLS on port 465, opportunistic
 * STARTTLS otherwise), and `smtp_reject_unauthorized` defaults to `false` to
 * preserve compatibility with existing self-signed/internal mail relays.
 */
export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS smtp_user                TEXT,
        ADD COLUMN IF NOT EXISTS smtp_pass                TEXT,
        ADD COLUMN IF NOT EXISTS smtp_tls_mode            TEXT NOT NULL DEFAULT 'auto',
        ADD COLUMN IF NOT EXISTS smtp_reject_unauthorized BOOLEAN NOT NULL DEFAULT false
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
        DROP COLUMN IF EXISTS smtp_reject_unauthorized,
        DROP COLUMN IF EXISTS smtp_tls_mode,
        DROP COLUMN IF EXISTS smtp_pass,
        DROP COLUMN IF EXISTS smtp_user
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

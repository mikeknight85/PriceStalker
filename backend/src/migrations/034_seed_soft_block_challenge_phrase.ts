import { MigrationContext } from '../config/migrate';

/**
 * Adds `"sorry, we couldn't load this page right now"` to
 * `generic_challenge_phrases` in `system_settings`.
 *
 * Retailers behind Kasada/Akamai (e.g. Kmart Australia's `.ko-kp` soft-block
 * shell) serve this phrase with HTTP 200 and no `<title>` challenge marker.
 * Seeding it into `generic_challenge_phrases` makes it visible and editable
 * under Admin -> Extraction Rules and lets the browser scraper's cold-origin
 * warm-up detect and resolve it automatically.
 *
 * Because `generic_challenge_phrases` may have been customised by an admin,
 * the previous value is snapshotted into `_backup_034_challenge_phrases` so
 * `down` restores it verbatim.
 */

const SETTING_KEY = 'generic_challenge_phrases';
const NEW_PHRASE = "sorry, we couldn't load this page right now";
const BACKUP_TABLE = '_backup_034_challenge_phrases';

const FALLBACK_PHRASES = [
  'are you a robot',
  'just a moment',
  'access denied',
  'verify you are human',
  'pardon our interruption',
  'security check',
  'attention required',
  'access is temporarily restricted',
  'unusual activity',
  'access to this page has been denied',
  'press & hold',
  'press and hold',
  NEW_PHRASE,
];

function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        key TEXT PRIMARY KEY,
        value TEXT,
        existed BOOLEAN NOT NULL
      )
    `);

    const existing = await client.query(
      `SELECT value FROM system_settings WHERE key = $1::text`,
      [SETTING_KEY]
    );

    if (existing.rows.length === 0) {
      await client.query(
        `INSERT INTO ${BACKUP_TABLE} (key, value, existed) VALUES ($1::text, NULL, FALSE) ON CONFLICT (key) DO NOTHING`,
        [SETTING_KEY]
      );
      await client.query(
        `INSERT INTO system_settings (key, value) VALUES ($1::text, $2::text) ON CONFLICT (key) DO NOTHING`,
        [SETTING_KEY, JSON.stringify(FALLBACK_PHRASES)]
      );
    } else {
      const currentRaw: string | null = existing.rows[0].value;
      await client.query(
        `INSERT INTO ${BACKUP_TABLE} (key, value, existed) VALUES ($1::text, $2::text, TRUE) ON CONFLICT (key) DO NOTHING`,
        [SETTING_KEY, currentRaw]
      );

      const list = parseList(currentRaw);
      if (!list.includes(NEW_PHRASE)) {
        list.push(NEW_PHRASE);
        await client.query(
          `UPDATE system_settings SET value = $2::text WHERE key = $1::text`,
          [SETTING_KEY, JSON.stringify(list)]
        );
      }
    }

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

    const backupExists = await client.query(
      `SELECT to_regclass($1::text) IS NOT NULL AS exists`,
      [BACKUP_TABLE]
    );

    if (backupExists.rows[0]?.exists) {
      const snap = await client.query(
        `SELECT value, existed FROM ${BACKUP_TABLE} WHERE key = $1::text`,
        [SETTING_KEY]
      );

      if (snap.rows.length > 0) {
        if (snap.rows[0].existed) {
          await client.query(
            `UPDATE system_settings SET value = $2::text WHERE key = $1::text`,
            [SETTING_KEY, snap.rows[0].value]
          );
        } else {
          await client.query(
            `DELETE FROM system_settings WHERE key = $1::text`,
            [SETTING_KEY]
          );
        }
      }

      await client.query(`DROP TABLE IF EXISTS ${BACKUP_TABLE}`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

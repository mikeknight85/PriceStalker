import { MigrationContext } from '../config/migrate';

/**
 * Removes `'coming soon'` from `generic_out_of_stock_phrases` (issue #316).
 *
 * It describes a release, not an absence of stock, and it already sits in
 * `generic_pre_order_phrases`, which every code path consults first
 * (`checkGenericStockPhrases` and `checkCustomStockSelectors` both order the
 * checks member, pre-order, out-of-stock, in-stock). Carrying it in both lists
 * was therefore harmless in the default configuration.
 *
 * The hazard is retailer overrides. The two lists fall back to the globals
 * independently:
 *
 *   const prePhrases = domainConfig.pre_order_phrases?.length
 *     ? domainConfig.pre_order_phrases : phrases?.pre;
 *   const oosPhrases = domainConfig.out_of_stock_phrases?.length
 *     ? domainConfig.out_of_stock_phrases : phrases?.oos;
 *
 * So a retailer that narrowed its own `pre_order_phrases` without 'coming soon'
 * had its list consulted and missed, then the *global* out-of-stock list
 * consulted and hit -- producing `out_of_stock` at 0.95 confidence, which
 * outranks the `pre_order` candidates from the global selectors. Out-of-stock
 * nullifies the extracted price, so that shop silently lost both the price
 * point and the pre-order state the UI is built to show.
 *
 * This is a system setting seeded by an earlier migration, so changing
 * `CANONICAL_SELECTOR_ARRAYS` alone reaches no live instance.
 *
 * The phrase list is configuration an admin may have edited, so the previous
 * value is snapshotted and `down` restores it verbatim.
 */

const SETTING_KEY = 'generic_out_of_stock_phrases';

const PHRASE_TO_REMOVE = 'coming soon';

const BACKUP_TABLE = '_backup_033_out_of_stock_phrases';

/** Parses a stored JSON array setting, tolerating nulls and malformed values. */
function parseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT value FROM system_settings WHERE key = $1`,
      [SETTING_KEY]
    );

    // A key that is absent takes its value from the canonical defaults, which no
    // longer carry the phrase. Nothing to do, and nothing to snapshot.
    if (existing.rows.length === 0) {
      await client.query('COMMIT');
      return;
    }

    const phrases = parseList(existing.rows[0]?.value);
    const filtered = phrases.filter(
      phrase => phrase.trim().toLowerCase() !== PHRASE_TO_REMOVE
    );

    // Exact-string match, not a pattern: 'coming soon' is removed while a
    // longer admin-written phrase that merely contains it is kept.
    if (filtered.length === phrases.length) {
      await client.query('COMMIT');
      return;
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        key text PRIMARY KEY,
        value text,
        taken_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // ON CONFLICT DO NOTHING keeps the first snapshot, so a re-applied
    // migration still rolls back to the pre-migration value.
    await client.query(
      `
      INSERT INTO ${BACKUP_TABLE} (key, value)
      VALUES ($1, $2)
      ON CONFLICT (key) DO NOTHING;
      `,
      [SETTING_KEY, existing.rows[0].value]
    );

    await client.query(
      `UPDATE system_settings SET value = $1 WHERE key = $2`,
      [JSON.stringify(filtered), SETTING_KEY]
    );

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
      `SELECT to_regclass($1) IS NOT NULL AS present`,
      [BACKUP_TABLE]
    );

    if (backupExists.rows[0]?.present) {
      await client.query(
        `
        UPDATE system_settings s
        SET value = b.value
        FROM ${BACKUP_TABLE} b
        WHERE s.key = b.key;
        `
      );
      await client.query(`DROP TABLE IF EXISTS ${BACKUP_TABLE};`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

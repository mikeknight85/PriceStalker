import { MigrationContext } from '../config/migrate';

/**
 * Makes discounted Steam products extractable (issue #291).
 *
 * Two system settings reach existing installs only through a migration, because
 * `SettingsCache.DEFAULT_CONFIG` is a cold fallback used when a key is absent
 * and earlier migrations seeded both of these keys.
 *
 * 1. `generic_pre_order_phrases` -- removes `'release date'`.
 *
 *    It is a *label*, printed beside a date on released and unreleased products
 *    alike. Steam prints "Release Date:" in the sidebar of every app page ever
 *    published. `checkGenericStockPhrases` reads the whole targeted area and
 *    returns on the first pre-order phrase it finds, *before* the add-to-cart
 *    check, so every Steam product -- on sale, released and buyable -- was
 *    reported as an unpriced pre-order. This is the failure mode CLAUDE.md
 *    documents for out-of-stock phrases, in the pre-order list.
 *
 *    The genuine signals ('pre-order', 'preorder', 'available starting',
 *    'expected to ship', 'pre-ordering', 'coming soon', 'vorbestellen') are
 *    left alone, and so is any phrase an admin has added.
 *
 * 2. `generic_deal_price_selectors` -- adds Steam's discount price classes.
 *
 *    "the final price after a discount" is the deal price by definition. On a
 *    discounted Steam page nothing else carries the figure a shopper pays: the
 *    standard-price selectors reach `.discount_prices`, whose text concatenates
 *    both children into "CHF 27.99CHF 16.79" and parses to the struck-through
 *    price, while `[class*="original" i]` claims the other child. Without this
 *    the pre-discount price won the vote two to one.
 *
 * Removing a phrase edits configuration an admin may have changed, so the
 * previous value of both keys is snapshotted and `down` restores them verbatim.
 */

const PRE_ORDER_PHRASE_TO_REMOVE = 'release date';

/**
 * The complete deal-price list, not just the two additions.
 *
 * `SettingsCache.DEFAULT_CONFIG` is a cold fallback used only when a key is
 * absent, so writing just the new entries to an install whose key happened to
 * be missing would shadow the canonical defaults with an incomplete list and
 * silently drop `.price-item--sale` and the rest. The values are frozen here
 * rather than imported from `CANONICAL_SELECTOR_ARRAYS` so a later change to
 * that array cannot retroactively alter what this shipped migration does.
 */
const DEAL_PRICE_SELECTORS = [
  '.price-item--sale',
  '.special-price .price',
  '.sale-price',
  '.deal-price',
  '.discount_final_price',
  '[class*="discount-final" i]'
];

const BACKUP_TABLE = '_backup_032_system_settings';

const TOUCHED_KEYS = ['generic_pre_order_phrases', 'generic_deal_price_selectors'];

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

    // Snapshot both keys first. ON CONFLICT DO NOTHING keeps the original
    // snapshot if the migration is re-applied, so `down` always restores the
    // pre-migration value rather than an already-migrated one.
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        key text PRIMARY KEY,
        value text,
        existed boolean NOT NULL,
        taken_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const key of TOUCHED_KEYS) {
      await client.query(
        `
        INSERT INTO ${BACKUP_TABLE} (key, value, existed)
        SELECT $1, s.value, true FROM system_settings s WHERE s.key = $1
        ON CONFLICT (key) DO NOTHING;
        `,
        [key]
      );
      // Record the absence of a key too, so `down` deletes a row this migration
      // created rather than leaving a seeded default behind.
      await client.query(
        `
        INSERT INTO ${BACKUP_TABLE} (key, value, existed)
        VALUES ($1, NULL, false)
        ON CONFLICT (key) DO NOTHING;
        `,
        [key]
      );
    }

    // 1. Drop 'release date' from the pre-order phrases, matching the exact
    //    string rather than a pattern, and only when the key already exists --
    //    a fresh install takes its value from the seeded default.
    const preRes = await client.query(
      `SELECT value FROM system_settings WHERE key = 'generic_pre_order_phrases'`
    );
    if (preRes.rows.length > 0) {
      const phrases = parseList(preRes.rows[0]?.value);
      const filtered = phrases.filter(
        phrase => phrase.trim().toLowerCase() !== PRE_ORDER_PHRASE_TO_REMOVE
      );
      if (filtered.length !== phrases.length) {
        await client.query(
          `UPDATE system_settings SET value = $1 WHERE key = 'generic_pre_order_phrases'`,
          [JSON.stringify(filtered)]
        );
      }
    }

    // 2. Merge the discount price selectors, preserving admin additions and
    //    order, and never duplicating on re-apply.
    const dealRes = await client.query(
      `SELECT value FROM system_settings WHERE key = 'generic_deal_price_selectors'`
    );
    const deal = parseList(dealRes.rows[0]?.value);
    for (const selector of DEAL_PRICE_SELECTORS) {
      if (!deal.includes(selector)) deal.push(selector);
    }
    await client.query(
      `
      INSERT INTO system_settings (key, value)
      VALUES ('generic_deal_price_selectors', $1)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
      `,
      [JSON.stringify(deal)]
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
      // Restore each key to exactly what it held before `up`, and delete the
      // ones that did not exist at all.
      await client.query(`
        UPDATE system_settings s
        SET value = b.value
        FROM ${BACKUP_TABLE} b
        WHERE s.key = b.key AND b.existed = true;
      `);

      await client.query(`
        DELETE FROM system_settings s
        USING ${BACKUP_TABLE} b
        WHERE s.key = b.key AND b.existed = false;
      `);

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

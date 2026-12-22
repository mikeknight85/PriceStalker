import { MigrationContext } from '../config/migrate';

/**
 * Appends canonical defaults that never reached `system_settings`.
 *
 * Primarily the gallery/media fallbacks from
 * `CANONICAL_SELECTOR_ARRAYS.generic_image_selectors` that never reached the
 * database (issue #361, a regression from #263/#281).
 *
 * #263 specified eight additions to the generic image list. When #281
 * implemented it, `026_repair_selectors_user_agent_and_remap.ts` merged only
 * the three `meta[...]` entries -- its `toAdd` array is literally those three --
 * and the five gallery/media selectors were left in TypeScript only.
 *
 * That makes them dead code on every install. `SettingsCache` reads
 * `system_settings` whenever the key exists, and `006_seed_generic_selectors`
 * seeds it, so `CANONICAL_SELECTOR_ARRAYS` is never consulted. `CLAUDE.md` says
 * this outright: the TypeScript default is a cold fallback for a key that is
 * absent or unparseable, and changing it never reaches an existing deployment.
 * Verified against a freshly migrated database -- 12 selectors stored, 15 in the
 * canonical list, and none of the five present.
 *
 * The visible symptom is an unillustrated product: a page with no `Product`
 * JSON-LD image, no `og:image`, no `twitter:image` and no preload hint gets
 * `image_url: null`, even where `[class*="gallery" i] img` would have matched
 * immediately.
 *
 * ## Why both keys
 *
 * `generic_ai_image_selectors` is missing the same five, and the comment above
 * it in `SettingsCache.ts` records why that matters: the AI evidence list has to
 * stay *at least as broad* as the extraction list, because auto-mapping can only
 * propose a selector for an element it was shown. When it was the narrower of
 * the two, the AI learned over-specific selectors -- and a site-specific
 * selector then outranks the generic one that would have worked. Appending to
 * the extraction list alone would recreate exactly that imbalance, so both are
 * repaired together.
 *
 * ## Safety
 *
 * Appends only; no existing entry is removed or rewritten, so a custom
 * admin-configured list keeps everything it had. The previous value of each key
 * is snapshotted into `_backup_038_image_selectors` so `down` restores it
 * verbatim, per the rule about migrations that modify learned or
 * user-configured data.
 *
 * Confidence ordering means this cannot displace anything that already works:
 * `generic_image_selectors` runs at 0.6 and only when site-specific
 * `image_selectors` (1.0) produced no candidates, below `json-ld` (0.99),
 * `link-preload` (0.85) and `og:image`/`twitter:image` (0.8).
 */

const BACKUP_TABLE = '_backup_038_image_selectors';

const GALLERY_SELECTORS = [
  '[class*="gallery" i] img',
  '[class*="media" i] img',
  '[class*="carousel" i] img',
  '[class*="slider" i] img',
  '.woocommerce-product-gallery__image img',
  // Also never seeded, and from the same canonical array. #361 lists five; this
  // is the sixth, confirmed missing against a freshly migrated database.
  'img[class*="product" i]',
];

/**
 * Every repair this migration makes: a `system_settings` key, and the canonical
 * entries that never reached it.
 *
 * Deliberately a short, verified list rather than a diff of the whole of
 * `CANONICAL_SELECTOR_ARRAYS`. Auditing all of it against a migrated database
 * turns up six arrays that have drifted, but "canonical has it and the database
 * does not" has two possible causes -- never seeded, or deliberately removed by
 * a repair migration (012 dropped the brand selectors, 026 dropped
 * `.productthumbnail`). Only entries checked individually against the migration
 * history belong here, and `generic_in_stock_phrases` in particular is not
 * something to widen without care, given what CLAUDE.md says about generic
 * phrases describing the wrong state.
 */
const REPAIRS: ReadonlyArray<{ key: string; additions: readonly string[] }> = [
  { key: 'generic_image_selectors', additions: GALLERY_SELECTORS },
  { key: 'generic_ai_image_selectors', additions: GALLERY_SELECTORS },
  // Restores the premise migration 033 was written on.
  //
  // 033 removed 'coming soon' from `generic_out_of_stock_phrases` for #316,
  // stating in its own comment that "it already sits in
  // `generic_pre_order_phrases`, which every code path consults first". That is
  // true of `CANONICAL_SELECTOR_ARRAYS` and false of the database -- the stored
  // pre-order list is
  // ["pre-order","preorder","available starting","expected to ship","pre-ordering"]
  // on a fresh install, and 006 never seeded the phrase.
  //
  // So the net effect of #316 is that 'coming soon' currently matches nothing
  // at all: not out-of-stock, because 033 removed it, and not pre-order,
  // because it was never there. A page whose only signal is "Coming soon"
  // resolves to `unknown` rather than `pre_order`. 033 applied the "a seeded
  // setting needs a migration" rule to the key it removed from and not to the
  // key it was relying on.
  { key: 'generic_pre_order_phrases', additions: ['coming soon'] },
];

function parseList(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : null;
  } catch {
    return null;
  }
}

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
        key TEXT PRIMARY KEY,
        value TEXT
      )
    `);

    for (const { key, additions } of REPAIRS) {
      const existing = await client.query<{ value: string | null }>(
        `SELECT value FROM system_settings WHERE key = $1::text`,
        [key]
      );

      // Absent key: SettingsCache falls back to CANONICAL_SELECTOR_ARRAYS, which
      // already contains these five. Nothing to repair, and seeding a value here
      // would turn a cold fallback into stored state for no gain.
      if (existing.rows.length === 0) continue;

      const currentRaw = existing.rows[0].value;
      const list = parseList(currentRaw);

      // Unparseable is also a cold-fallback case; CLAUDE.md's wording for
      // SettingsCache covers "absent or unparseable" alike. 026 leaves these
      // alone too, so this stays consistent with it.
      if (!list) continue;

      const existingLower = new Set(list.map(entry => entry.trim().toLowerCase()));
      const missing = additions.filter(
        addition => !existingLower.has(addition.trim().toLowerCase())
      );
      if (missing.length === 0) continue;

      // Snapshot before the first change to this key, and only then. DO NOTHING
      // keeps the original value if `up` is ever re-applied over its own result.
      await client.query(
        `INSERT INTO ${BACKUP_TABLE} (key, value) VALUES ($1::text, $2::text)
         ON CONFLICT (key) DO NOTHING`,
        [key, currentRaw]
      );

      // Appended, so the existing order -- which reflects admin intent and the
      // unshift order 026 applied -- is preserved ahead of the new fallbacks.
      await client.query(
        `UPDATE system_settings
            SET value = $2::text, updated_at = CURRENT_TIMESTAMP
          WHERE key = $1::text`,
        [key, JSON.stringify([...list, ...missing])]
      );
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

    const backupExists = await client.query<{ exists: boolean }>(
      `SELECT to_regclass($1::text) IS NOT NULL AS exists`,
      [BACKUP_TABLE]
    );

    if (backupExists.rows[0]?.exists) {
      for (const { key } of REPAIRS) {
        const snapshot = await client.query<{ value: string | null }>(
          `SELECT value FROM ${BACKUP_TABLE} WHERE key = $1::text`,
          [key]
        );
        if (snapshot.rows.length === 0) continue;

        await client.query(
          `UPDATE system_settings
              SET value = $2::text, updated_at = CURRENT_TIMESTAMP
            WHERE key = $1::text`,
          [key, snapshot.rows[0].value]
        );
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

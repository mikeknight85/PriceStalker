import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { CANONICAL_SELECTOR_ARRAYS } from '../../src/utils/system/cache/SettingsCache';

/**
 * The defaults that migration 038 repairs are actually in the database.
 *
 * `SettingsCache` reads `system_settings` whenever the key exists, and
 * `006_seed_generic_selectors` makes sure it exists -- so for a seeded key,
 * `CANONICAL_SELECTOR_ARRAYS` is never consulted and editing it reaches no
 * install. `CLAUDE.md` states this ("Default system settings require a
 * migration to reach existing installs"), and it has been broken twice:
 *
 * - #263 specified eight generic image selectors; #281 seeded only the three
 *   `meta[...]` ones, leaving six in TypeScript alone (#361).
 * - #316 removed 'coming soon' from `generic_out_of_stock_phrases` on the
 *   stated premise that `generic_pre_order_phrases` already carried it. The
 *   canonical array did; the database did not. So the phrase matched nothing
 *   at all until 038.
 *
 * Both are invisible to `tsc` and to any mocked test, because the only place
 * the discrepancy exists is between a TypeScript literal and a row.
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database and skips
 * without one; CI's `verify` job sets it (#336). To run locally:
 *
 *   createdb ps_defaults && \
 *     DATABASE_URL=postgresql://localhost/ps_defaults pnpm run db:migrate:dev && \
 *     TEST_DATABASE_URL=postgresql://localhost/ps_defaults pnpm exec vitest run \
 *       tests/integration/seeded-selector-defaults.test.ts
 */

const connectionString = process.env.TEST_DATABASE_URL;

/**
 * Only the entries migration 038 guarantees, not the whole canonical array.
 *
 * A full canonical-vs-stored comparison fails for six arrays, and not every
 * difference is a bug -- 012 deliberately dropped the brand selectors and 026
 * dropped `.productthumbnail`, so canonical being a superset is sometimes
 * correct and sometimes stale. Asserting the whole array would turn this into a
 * test that has to be edited every time a default is deliberately retired.
 */
const GUARANTEED: ReadonlyArray<{ key: string; entries: readonly string[] }> = [
  {
    key: 'generic_image_selectors',
    entries: [
      '[class*="gallery" i] img',
      '[class*="media" i] img',
      '[class*="carousel" i] img',
      '[class*="slider" i] img',
      '.woocommerce-product-gallery__image img',
      'img[class*="product" i]',
    ],
  },
  {
    key: 'generic_ai_image_selectors',
    entries: [
      '[class*="gallery" i] img',
      '[class*="media" i] img',
      '[class*="carousel" i] img',
      '[class*="slider" i] img',
      '.woocommerce-product-gallery__image img',
    ],
  },
  { key: 'generic_pre_order_phrases', entries: ['coming soon'] },
];

describe.skipIf(!connectionString)('seeded generic selector defaults', () => {
  let pool: Pool;
  const stored = new Map<string, string[]>();

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    const { rows } = await pool.query<{ key: string; value: string | null }>(
      `SELECT key, value FROM system_settings WHERE key = ANY($1::text[])`,
      [GUARANTEED.map(g => g.key)]
    );
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value ?? 'null');
        if (Array.isArray(parsed)) stored.set(row.key, parsed);
      } catch {
        // Left unset; the assertions below report it as a missing key.
      }
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  for (const { key, entries } of GUARANTEED) {
    describe(key, () => {
      it('is stored and parseable', () => {
        expect(stored.get(key), `${key} is absent or unparseable in system_settings`).toBeDefined();
      });

      it.each(entries)('carries %s', (entry) => {
        const list = (stored.get(key) ?? []).map(value => value.trim().toLowerCase());
        expect(
          list,
          `${key} is missing ${entry}. It is in CANONICAL_SELECTOR_ARRAYS, which a ` +
            'seeded key never consults -- add it in a migration, not only in TypeScript.'
        ).toContain(entry.trim().toLowerCase());
      });
    });
  }

  /*
   * The specific regression from #316: 'coming soon' describes a release, not an
   * absence of stock, and must be in exactly one of the two lists -- the
   * pre-order one, which every code path consults first.
   */
  it("keeps 'coming soon' out of the out-of-stock list", async () => {
    const { rows } = await pool.query<{ value: string | null }>(
      `SELECT value FROM system_settings WHERE key = 'generic_out_of_stock_phrases'`
    );
    const parsed: unknown = JSON.parse(rows[0]?.value ?? '[]');
    const list = (Array.isArray(parsed) ? parsed : []).map(v => String(v).trim().toLowerCase());
    expect(list).not.toContain('coming soon');
  });

  /*
   * Guards the invariant recorded above `generic_ai_image_selectors` in
   * SettingsCache: auto-mapping can only propose a selector for an element it
   * was shown, so the AI evidence list must stay at least as broad as the
   * extraction list. When it was the narrower of the two, the AI learned
   * over-specific selectors that then outranked the generic one.
   */
  it('keeps the AI image evidence list at least as broad as the extraction list', () => {
    const extraction = new Set((stored.get('generic_image_selectors') ?? []).map(v => v.trim().toLowerCase()));
    const evidence = new Set((stored.get('generic_ai_image_selectors') ?? []).map(v => v.trim().toLowerCase()));

    // Compared against what 038 guarantees in both, rather than the whole of
    // either list: the two legitimately differ elsewhere (the extraction list
    // carries `::attr(content)` forms the evidence pass has no use for).
    const shared = GUARANTEED.find(g => g.key === 'generic_ai_image_selectors')!.entries;
    const missingFromEvidence = shared
      .map(v => v.trim().toLowerCase())
      .filter(v => extraction.has(v) && !evidence.has(v));

    expect(missingFromEvidence, 'present for extraction but hidden from the AI').toEqual([]);
  });
});

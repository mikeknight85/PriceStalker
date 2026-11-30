import { MigrationContext } from '../config/migrate';

/**
 * Migration 029: URL Canonicalization Rules
 *
 * Adds system_settings key 'url_canonical_rules' containing a JSON array of
 * data-driven URL path rewrite rules for retailers (such as Amazon, eBay,
 * AliExpress, and Shopify).
 *
 * This normalizes product URLs to their canonical forms (stripping localized
 * title slugs, dynamic session paths, and category breadcrumbs from the pathname),
 * preventing duplicate listings and keeping URLs clean without hardcoding
 * retailer-specific logic in core engine code.
 */
const SETTING_KEY = 'url_canonical_rules';

/**
 * The seeded value, shared by `up` and `down`.
 *
 * `down` removes the row only when it still holds exactly this. `up` inserts
 * with ON CONFLICT DO NOTHING, so it never overwrites an existing value -- and
 * an unconditional DELETE in `down` was therefore not its inverse: it deleted
 * rules `up` had not written. Measured against Postgres 16, an admin who
 * edited their rules in the admin UI and then rolled back lost them outright,
 * and the next `up` reseeded the factory defaults over the gap.
 *
 * Leaving a diverged row in place on rollback is harmless -- an older image
 * simply does not read the key -- while deleting hand-written rules is not.
 */
const DEFAULT_RULES = JSON.stringify([
      {
        domain_pattern: '(?:^|\\.)amazon\\..*',
        path_match: '(?:^|.*\\/)(?:dp|gp\\/product)\\/([A-Z0-9]{10})(?:\\/.*)?$',
        path_replacement: '/dp/$1',
        description: 'Amazon ASIN canonicalizer'
      },
      {
        domain_pattern: '(?:^|\\.)ebay\\..*',
        path_match: '^/itm/(?:.+/)?([0-9]{10,14})(?:/.*)?$',
        path_replacement: '/itm/$1',
        description: 'eBay Item ID canonicalizer'
      },
      {
        domain_pattern: '(?:^|\\.)aliexpress\\..*',
        path_match: '^/item/(?:.+/)?([0-9]+)\\.html(?:/.*)?$',
        path_replacement: '/item/$1.html',
        description: 'AliExpress Item ID canonicalizer'
      },
      {
        domain_pattern: '.*',
        path_match: '^/collections/[^/]+/products/([^/?#]+)$',
        path_replacement: '/products/$1',
        description: 'Shopify collection path canonicalizer'
      }
]);

export const up = async ({ context: pool }: { context: MigrationContext }) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(
      `
      INSERT INTO system_settings (key, value, updated_at)
      VALUES ($1, $2, CURRENT_TIMESTAMP)
      ON CONFLICT (key) DO NOTHING;
      `,
      [SETTING_KEY, DEFAULT_RULES]
    );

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
    // Exact text match, deliberately. A value the admin re-saved unchanged may
    // serialise differently, and preserving a row in that case is the safe
    // direction: the alternative deletes configuration this migration never
    // wrote.
    await client.query(
      `
      DELETE FROM system_settings
      WHERE key = $1 AND value = $2;
      `,
      [SETTING_KEY, DEFAULT_RULES]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

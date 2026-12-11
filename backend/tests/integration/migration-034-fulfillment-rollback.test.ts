import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Migration 034 round-trip test against a real Postgres instance (issue #261).
 *
 * Verifies:
 * - `up` adds `is_marketplace` and `is_online_only` columns with DEFAULT false
 *   and seeds `generic_fulfillment_negation_phrases`.
 * - Re-running `up` is idempotent.
 * - `down` drops the columns and deletes the setting only if it still holds the
 *   seeded default, preserving admin edits.
 */
const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 034 fulfillment disambiguation and badges round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: (ctx: { context: unknown }) => Promise<void>;
  let down: (ctx: { context: unknown }) => Promise<void>;
  let CANONICAL_SELECTOR_ARRAYS: Record<string, string[]>;

  const KEY = 'generic_fulfillment_negation_phrases';

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    ({ up, down } = (await import('../../src/migrations/034_fulfillment_disambiguation_and_badges')) as any);
    ({ CANONICAL_SELECTOR_ARRAYS } = (await import('../../src/utils/system/cache/SettingsCache')) as any);
  });

  afterAll(async () => {
    await up({ context: pool });
    await releaseSchemaLock(lock);
    await pool.end();
  });

  const readSetting = async () => {
    const { rows } = await pool.query('SELECT value FROM system_settings WHERE key = $1', [KEY]);
    return rows[0]?.value ?? null;
  };

  const hasProductColumns = async () => {
    const { rows } = await pool.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'products' AND column_name IN ('is_marketplace', 'is_online_only')
       ORDER BY column_name`
    );
    return rows.map(r => r.column_name);
  };

  it('adds columns, seeds default phrases, and is idempotent on re-run', async () => {
    await down({ context: pool });
    await pool.query('DELETE FROM system_settings WHERE key = $1', [KEY]);

    await up({ context: pool });
    expect(await hasProductColumns()).toEqual(['is_marketplace', 'is_online_only']);

    const first = await readSetting();
    expect(first).not.toBeNull();
    expect(JSON.parse(first!)).toEqual(CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases);

    await up({ context: pool });
    expect(await hasProductColumns()).toEqual(['is_marketplace', 'is_online_only']);
    expect(await readSetting()).toBe(first);
  });

  it('down drops columns and removes unmodified default setting, but preserves admin edits', async () => {
    await up({ context: pool });
    await down({ context: pool });
    expect(await hasProductColumns()).toEqual([]);
    expect(await readSetting()).toBeNull();

    // Restore and simulate an admin-customized phrase list
    await up({ context: pool });
    const custom = JSON.stringify(['retrait magasin indisponible']);
    await pool.query('UPDATE system_settings SET value = $1 WHERE key = $2', [custom, KEY]);

    await down({ context: pool });
    expect(await hasProductColumns()).toEqual([]);
    expect(await readSetting()).toBe(custom);
  });
});

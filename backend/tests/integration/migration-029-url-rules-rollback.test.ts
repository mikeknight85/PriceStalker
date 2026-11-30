import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Migration 029's round trip, against a real database (issue #289).
 *
 * `up` seeds `url_canonical_rules` with ON CONFLICT DO NOTHING, so it never
 * overwrites a value that is already there. `down` deleted the row
 * unconditionally, which is therefore not its inverse: it removed rules `up`
 * had not written. The whole point of the feature is that an admin edits these
 * in the UI, so a rollback destroyed hand-written configuration -- and the
 * next `up` reseeded the factory defaults over the gap, leaving no trace.
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database; skips
 * without one, so CI reports it skipped rather than failing.
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('migration 029 url canonical rules round trip', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let up: (ctx: { context: unknown }) => Promise<void>;
  let down: (ctx: { context: unknown }) => Promise<void>;
  let CANONICAL_URL_RULES: unknown[];

  const KEY = 'url_canonical_rules';

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    // Serialised against the other integration files; see helpers/schema-lock.
    lock = await acquireSchemaLock(pool);
    ({ up, down } = await import('../../src/migrations/029_url_canonical_rules') as any);
    ({ CANONICAL_URL_RULES } = await import('../../src/utils/system/cache/SettingsCache') as any);
  });

  afterAll(async () => {
    // Released before the pool closes, or the unlock has no connection.
    await up({ context: pool });
    await releaseSchemaLock(lock);
    await pool.end();
  });

  const read = async () => {
    const { rows } = await pool.query('SELECT value FROM system_settings WHERE key = $1', [KEY]);
    return rows[0]?.value ?? null;
  };

  it('seeds the canonical rules, and seeding twice changes nothing', async () => {
    await down({ context: pool });
    await pool.query('DELETE FROM system_settings WHERE key = $1', [KEY]);

    await up({ context: pool });
    const first = await read();
    expect(first).not.toBeNull();
    expect(JSON.parse(first!)).toEqual(CANONICAL_URL_RULES);

    await up({ context: pool });
    expect(await read()).toBe(first);
  });

  it('removes only the value it seeded on rollback', async () => {
    await up({ context: pool });
    await down({ context: pool });
    expect(await read()).toBeNull();
  });

  it('leaves hand-written rules alone on rollback', async () => {
    await up({ context: pool });

    // What the admin UI writes. Measured before the fix: `down` deleted this
    // outright and the next `up` put the factory defaults back in its place.
    const handWritten = JSON.stringify([
      {
        domain_pattern: '(?:^|\\.)mycustomshop\\.ch',
        path_match: '^/p/([0-9]+).*',
        path_replacement: '/p/$1',
        description: 'Hand-written by the admin'
      }
    ]);
    await pool.query('UPDATE system_settings SET value = $2 WHERE key = $1', [KEY, handWritten]);

    await down({ context: pool });

    expect(await read()).toBe(handWritten);

    // And `up` still will not clobber it, so the admin's rules survive a full
    // rollback-and-upgrade cycle.
    await up({ context: pool });
    expect(await read()).toBe(handWritten);
  });
});

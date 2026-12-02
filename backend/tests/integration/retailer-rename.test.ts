import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Renaming a retailer from Admin actually changes the stored name (issue #337).
 *
 * Reported from a v2.2.0 install, with a symptom pair that looked strange and
 * turned out to describe the `name` CASE expression exactly:
 *
 *   "If the retailer was created automatically by adding a product with a new
 *    retailer, changing the name works once and afterwards all future changes
 *    are ignored. If the retailer was created manually via the Retailer menu,
 *    changing the name doesn't work at all."
 *
 * The upsert resolved `name` as:
 *
 *   WHEN $30 = true THEN EXCLUDED.name                        -- forceNameRemoval
 *   WHEN retailer_configs.name = INITCAP(SPLIT_PART(domain, '.', 1))
 *        THEN COALESCE(NULLIF(EXCLUDED.name, ''), ...)        -- still auto-named
 *   ELSE COALESCE(retailer_configs.name, ...)                 -- keep what is stored
 *
 * `$30` is `forceNameRemoval`, which the editor only offers when the name field
 * is *empty* (it is labelled "Allow name removal"), so a rename never sets it.
 * That leaves the middle branch as the only route to a new name, and it matches
 * only while the stored name is still the generated `INITCAP(domain)` form --
 * hence exactly one successful rename for an auto-created retailer, and none at
 * all for one that was named by hand. The third branch then keeps the old name
 * and returns it, so the UI reflects the save and the change is silently lost.
 *
 * The guard was meant to stop auto-mapping clobbering a human-chosen name. It
 * is redundant: `resolveRetailerName` (auto-config.helpers.ts) and
 * `handleHeuristicAutoMapping` both already resolve `existingConfig?.name`
 * first, applying the same "is it still the fallback name" test. The callers
 * protect the name correctly; only this copy of the check destroys writes.
 *
 * Needs `TEST_DATABASE_URL` pointing at a migrated throwaway database:
 *
 *   createdb ps_review && \
 *     DATABASE_URL=postgresql://localhost/ps_review pnpm run db:migrate:dev && \
 *     TEST_DATABASE_URL=postgresql://localhost/ps_review pnpm exec vitest run \
 *       tests/integration/retailer-rename.test.ts
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('issue #337: renaming a retailer persists', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let upsertWith: (config: Record<string, unknown>, client?: unknown) => Promise<any>;
  const upsert = (config: Record<string, unknown>) => upsertWith(config, pool);

  // INITCAP(SPLIT_PART('rename337.test', '.', 1)) === 'Rename337', which is
  // also what `autoNameFor` produces -- so this domain reproduces the
  // auto-created case faithfully.
  const DOMAIN = 'rename337.test';
  const AUTO_NAME = 'Rename337';

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    ({ retailerMutationRepository: { upsert: upsertWith } } = await import(
      '../../src/services/domain/retailer/repositories/retailer-mutation.repository'
    ) as any);
  });

  afterAll(async () => {
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
  });

  const storedName = async () => {
    const { rows } = await pool.query('SELECT name FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    return rows[0]?.name;
  };

  it('renames an auto-created retailer more than once', async () => {
    // Created by adding a product for an unknown domain: name is the generated
    // INITCAP form.
    await upsert({ domain: DOMAIN, name: AUTO_NAME });
    expect(await storedName()).toBe(AUTO_NAME);

    // First rename. This one always worked -- the stored name still equals the
    // generated form, so the middle branch matched.
    await upsert({ domain: DOMAIN, name: 'Shop One' });
    expect(await storedName()).toBe('Shop One');

    // Second rename: the reported failure. The stored name is no longer the
    // generated form, so the middle branch no longer matches and the ELSE
    // branch keeps 'Shop One'.
    await upsert({ domain: DOMAIN, name: 'Shop Two' });
    expect(await storedName()).toBe('Shop Two');
  });

  it('renames a manually created retailer', async () => {
    // Created from Admin with a friendly name, which never equals the
    // generated form -- so no rename ever worked for these.
    await upsert({ domain: DOMAIN, name: 'My Shop' });
    expect(await storedName()).toBe('My Shop');

    await upsert({ domain: DOMAIN, name: 'Renamed Shop' });
    expect(await storedName()).toBe('Renamed Shop');
  });

  it('returns the name it actually stored', async () => {
    // The UI shows the upsert's RETURNING row, which is why the save looked
    // successful: the response carried the old name and the page re-rendered
    // with it. A caller must not be told the rename happened when it did not.
    await upsert({ domain: DOMAIN, name: 'My Shop' });
    const returned = await upsert({ domain: DOMAIN, name: 'Renamed Shop' });

    expect(returned.name).toBe('Renamed Shop');
    expect(returned.name).toBe(await storedName());
  });

  /*
   * The behaviour the CASE expression was protecting. These must stay green:
   * the fix narrows what overwrites a name, it does not let auto-mapping
   * clobber one.
   */
  it('leaves a user-set name alone when the payload omits name entirely', async () => {
    await upsert({ domain: DOMAIN, name: 'My Shop' });

    // What heuristic auto-mapping sends after issue #318: the fields it
    // rediscovered, and nothing it did not.
    await upsert({ domain: DOMAIN, image_selectors: ['.hero img'], active: true });

    expect(await storedName()).toBe('My Shop');
  });

  it('leaves a user-set name alone when name is present but empty', async () => {
    await upsert({ domain: DOMAIN, name: 'My Shop' });

    // An empty name is not a rename. Clearing requires the explicit flag below,
    // so a payload that round-trips a blank field must not wipe the name.
    await upsert({ domain: DOMAIN, name: '' });

    expect(await storedName()).toBe('My Shop');
  });

  it('still clears the name when forceNameRemoval is set', async () => {
    await upsert({ domain: DOMAIN, name: 'My Shop' });
    await upsert({ domain: DOMAIN, name: '', forceNameRemoval: true });

    expect(await storedName()).toBeNull();
  });
});

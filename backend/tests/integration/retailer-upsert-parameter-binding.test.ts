import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Every hand-numbered parameter in `retailerMutationRepository.upsert` binds to
 * the column it names.
 *
 * The upsert's parameters are numbered by hand, and new fields are appended to
 * "the next two free slots" so that adding one does not renumber the
 * forty-odd above it. That note is in the file. What it does not say is that
 * two branches developed in parallel both append to the same free slots, and
 * nothing catches it: the query is a template string and the bindings are a
 * positional array, so `tsc` sees nothing wrong, and every unit test mocks the
 * repository.
 *
 * It has already happened once. #265 took $55/$56 for `re_auto_map` while #298
 * was apart taking $55/$56 for `use_proxy_http`. git marked three regions of
 * the file as conflicting -- the comment, the INSERT column list, and the tail
 * of the binding array -- and auto-merged the `ON CONFLICT DO UPDATE SET` body,
 * where `re_auto_map = CASE WHEN $56 = true` lives. So the one line that had to
 * be renumbered was the only one git did not flag, and resolving the three
 * marked regions correctly still left `re_auto_map` reading the proxy flag.
 *
 * This runs against a real database because that is the only place the mistake
 * is visible. It needs `TEST_DATABASE_URL` pointing at a migrated throwaway
 * database and skips without one. CI sets it (the `verify` job gained a
 * postgres:16 service in #336, precisely so this file runs rather than skips),
 * so to reproduce locally:
 *
 *   createdb ps_review && \
 *     DATABASE_URL=postgresql://localhost/ps_review pnpm run db:migrate:dev && \
 *     TEST_DATABASE_URL=postgresql://localhost/ps_review pnpm exec vitest run \
 *       tests/integration/retailer-upsert-parameter-binding.test.ts
 */

const connectionString = process.env.TEST_DATABASE_URL;

describe.skipIf(!connectionString)('retailer_configs upsert parameter binding', () => {
  let pool: Pool;
  let lock: PoolClient | undefined;
  let upsertWith: (config: Record<string, unknown>, client?: unknown) => Promise<any>;
  /** Always executed against this test's pool, not the repository's module one. */
  const upsert = (config: Record<string, unknown>) => upsertWith(config, pool);

  const DOMAIN = 'param-binding.test';

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    // Serialised against the other integration files; see helpers/schema-lock.
    lock = await acquireSchemaLock(pool);
    ({ retailerMutationRepository: { upsert: upsertWith } } = await import(
      '../../src/services/domain/retailer/repositories/retailer-mutation.repository'
    ) as any);
  });

  afterAll(async () => {
    // Released before the pool closes, or the unlock has no connection.
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);
  });

  const read = async () => {
    const { rows } = await pool.query('SELECT * FROM retailer_configs WHERE domain = $1', [DOMAIN]);
    return rows[0];
  };

  /*
   * The pair that collided. Asserted in both directions, because a shared
   * presence flag fails one way round and silently does nothing the other.
   */
  describe('re_auto_map and the proxy columns do not share a presence flag', () => {
    it('persists re_auto_map when it is the only field supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding' });
      await upsert({ domain: DOMAIN, re_auto_map: true });

      // With `re_auto_map` gated on the proxy's presence flag, a payload that
      // mentions no proxy field leaves the flag false: "Re-map on next scrape"
      // becomes a checkbox that cannot be ticked. `clearReAutoMap` is a plain
      // UPDATE, so it would still clear -- settable never, clearable always.
      expect((await read()).re_auto_map).toBe(true);
    });

    it('leaves a stored re_auto_map alone when only a proxy field is supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding', re_auto_map: true });
      await upsert({ domain: DOMAIN, use_proxy_http: true });

      const row = await read();
      expect(row.use_proxy_http).toBe(true);
      // The other direction: ticking "use the HTTP proxy" must not reach into
      // the re-map flag and clear a pending re-map.
      expect(row.re_auto_map).toBe(true);
    });

    it('keeps the two proxy columns independent of each other', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding', use_proxy_http: true, use_proxy_browser: true });
      await upsert({ domain: DOMAIN, use_proxy_http: false });

      const row = await read();
      expect(row.use_proxy_http).toBe(false);
      expect(row.use_proxy_browser).toBe(true);
    });
  });

  /*
   * The general invariant, so the next field appended to the next free slot
   * cannot repeat this. Supplying one presence-gated field must change that
   * field and nothing else.
   *
   * Each case stores a value, then upserts a *different* field on its own, and
   * checks the stored value survived. A shared or off-by-one parameter shows up
   * as a neighbour changing.
   */
  describe('a payload naming one field changes only that field', () => {
    const fields: Array<{ column: string; store: unknown; wire?: unknown; expected?: unknown }> = [
      { column: 'price_selectors', store: ['.stored-price'] },
      { column: 'deal_price_selectors', store: ['.stored-deal'] },
      { column: 'member_price_selectors', store: ['.stored-member'] },
      { column: 'pre_order_price_selectors', store: ['.stored-preorder'] },
      { column: 'original_price_selectors', store: ['.stored-rrp'] },
      { column: 'image_selectors', store: ['.stored-image'] },
      { column: 'name_selectors', store: ['.stored-name'] },
      { column: 'stock_selectors', store: ['.stored-stock'] },
      { column: 'exclusion_selectors', store: ['.stored-exclusion'] },
      { column: 'in_stock_phrases', store: ['stored in stock'] },
      { column: 'out_of_stock_phrases', store: ['stored out of stock'] },
      { column: 'pre_order_phrases', store: ['stored pre-order'] },
      { column: 'user_agent', store: 'StoredAgent/1.0' },
      { column: 'currency_hint', store: 'CHF' },
      { column: 'jsonld_price_key', store: 'offers[0].price' },
      { column: 'jsonld_image_key', store: 'image.url' },
      { column: 'jsonld_name_key', store: 'alternateName' },
      { column: 'prefer_jsonld_image', store: true },
      { column: 're_auto_map', store: true },
      { column: 'use_proxy_http', store: true },
      { column: 'use_proxy_browser', store: true },
      { column: 'use_impersonated_http', store: true },
      { column: 'browser_stock_mode', store: 'off' },
      { column: 'variant_config', store: { mode: 'dom', dom: { elementSelector: '.size', outOfStockRule: '[disabled]' } } },
      { column: 'price_source', store: 'asin' },
    ];

    // One unrelated field to poke with, chosen so it is never the field under
    // test and is itself presence-gated.
    const poke = (column: string) =>
      column === 'user_agent'
        ? { currency_hint: 'EUR' }
        : { user_agent: 'PokeAgent/1.0' };

    for (const field of fields) {
      it(`preserves ${field.column} across an unrelated update`, async () => {
        await upsert({ domain: DOMAIN, name: 'Param Binding', [field.column]: field.store });
        const stored = (await read())[field.column];
        // Guard the guard: if the write itself did not land, the preservation
        // assertion below would pass vacuously.
        expect(stored, `${field.column} was not stored at all`).not.toBeNull();

        await upsert({ domain: DOMAIN, ...poke(field.column) });

        expect((await read())[field.column]).toEqual(stored);
      });
    }
  });

  /*
   * $61, the newest slot, added for `name` in issue #337. It is the one a
   * branch appending "the next free parameter" will reach for next, and a
   * collision would land back where #337 started: renames silently discarded.
   */
  describe('the name presence flag holds its own slot', () => {
    it('stores a new name when name is the only field supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding' });
      await upsert({ domain: DOMAIN, name: 'Renamed' });

      expect((await read()).name).toBe('Renamed');
    });

    it('leaves a stored name alone when only re_auto_map is supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding' });
      await upsert({ domain: DOMAIN, re_auto_map: true });

      const row = await read();
      // Sharing a flag with $59/$60 would read the re-map flag as "a name was
      // supplied" and overwrite the name with the payload's absent one.
      expect(row.name).toBe('Param Binding');
      expect(row.re_auto_map).toBe(true);
    });

    it('stores, replaces and clears variant_config ($64/$65) without touching $62/$63', async () => {
      const config = { mode: 'json', json: { sourceType: 'raw', optionPaths: ['size'], availabilityPath: 'stock' } };
      await upsert({ domain: DOMAIN, name: 'Param Binding', use_impersonated_http: true });
      await upsert({ domain: DOMAIN, variant_config: config });
      expect(await read()).toMatchObject({ variant_config: config, use_impersonated_http: true, name: 'Param Binding' });

      await upsert({ domain: DOMAIN, use_impersonated_http: false });
      expect(await read()).toMatchObject({ variant_config: config, use_impersonated_http: false });

      await upsert({ domain: DOMAIN, variant_config: null });
      expect(await read()).toMatchObject({ variant_config: null, use_impersonated_http: false });
    });

    it('stores, replaces and clears browser_stock_mode ($66/$67) without touching $64/$65', async () => {
      const config = { mode: 'schema' };
      await upsert({ domain: DOMAIN, variant_config: config, browser_stock_mode: 'on' });
      await upsert({ domain: DOMAIN, browser_stock_mode: 'off' });
      expect(await read()).toMatchObject({ browser_stock_mode: 'off', variant_config: config });
      await upsert({ domain: DOMAIN, variant_config: null });
      expect(await read()).toMatchObject({ browser_stock_mode: 'off', variant_config: null });
      await upsert({ domain: DOMAIN, browser_stock_mode: null });
      expect((await read()).browser_stock_mode).toBeNull();
    });

    it('keeps use_impersonated_http ($62/$63) independent from name ($61)', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding', use_impersonated_http: false });
      await upsert({ domain: DOMAIN, use_impersonated_http: true });

      const row = await read();
      expect(row.name).toBe('Param Binding');
      expect(row.use_impersonated_http).toBe(true);

      await upsert({ domain: DOMAIN, name: 'Renamed Again' });
      const rowAfterRename = await read();
      expect(rowAfterRename.name).toBe('Renamed Again');
      expect(rowAfterRename.use_impersonated_http).toBe(true);
    });

    it('preserves use_proxy when a partial upsert only updates use_impersonated_http', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding', use_proxy: true });
      await upsert({ domain: DOMAIN, use_impersonated_http: true });

      const row = await read();
      expect(row.use_proxy).toBe(true);
      expect(row.use_impersonated_http).toBe(true);
    });
  });

  describe('variant_config holds its own parameter slot ($62/$63)', () => {
    it('stores, preserves, and clears variant_config independently', async () => {
      const cfg = {
        mode: 'dom',
        dom: {
          elementSelector: '.size-btn',
          outOfStockRule: '[disabled]',
        },
      };

      await upsert({ domain: DOMAIN, name: 'Param Binding', variant_config: cfg });
      expect((await read()).variant_config).toEqual(cfg);

      await upsert({ domain: DOMAIN, user_agent: 'PokeAgent/1.0' });
      expect((await read()).variant_config).toEqual(cfg);

      await upsert({ domain: DOMAIN, variant_config: null });
      expect((await read()).variant_config).toBeNull();
    });
  });

  /*
   * price_source (issue #352). A presence flag of its own, so the
   * auto-mapping and learning paths, which never mention it, cannot switch a
   * price source on or off.
   */
  describe('the price_source presence flag holds its own slot', () => {
    it('stores and clears a source when it is the only field supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding' });
      await upsert({ domain: DOMAIN, price_source: 'asin' });
      expect((await read()).price_source).toBe('asin');

      await upsert({ domain: DOMAIN, price_source: null });
      expect((await read()).price_source).toBeNull();
    });

    it('leaves a stored source alone when only name or re_auto_map is supplied', async () => {
      await upsert({ domain: DOMAIN, name: 'Param Binding', price_source: 'asin' });
      await upsert({ domain: DOMAIN, name: 'Renamed' });
      await upsert({ domain: DOMAIN, re_auto_map: true });

      const row = await read();
      expect(row.price_source).toBe('asin');
      expect(row.name).toBe('Renamed');
      expect(row.re_auto_map).toBe(true);
    });
  });
});

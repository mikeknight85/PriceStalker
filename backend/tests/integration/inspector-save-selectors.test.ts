import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * The Scrape Inspector saves the selector lists that were edited, and nothing
 * else (issue #376). Needs `TEST_DATABASE_URL`, see retailer-rename.test.ts.
 */
const connectionString = process.env.TEST_DATABASE_URL;

const fake = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock('../../src/config/database', () => ({
  default: {
    query: (...args: Parameters<Pool['query']>) => fake.pool!.query(...args),
    connect: () => fake.pool!.connect(),
  },
}));

describe.skipIf(!connectionString)('issue #376: saving selectors from the inspector', () => {
  const DOMAIN = 'inspect376.test';
  let pool: Pool;
  let lock: PoolClient | undefined;
  let save: (input: Record<string, unknown>) => Promise<any>;

  const row = async () => (await pool.query('SELECT * FROM retailer_configs WHERE domain = $1', [DOMAIN])).rows[0];
  const clean = () => pool.query('DELETE FROM retailer_configs WHERE domain = $1', [DOMAIN]);

  beforeAll(async () => {
    pool = fake.pool = new Pool({ connectionString });
    lock = await acquireSchemaLock(pool);
    const { RetailerMutationService } = await import('../../src/services/domain/retailer/RetailerMutationService');
    const service = new RetailerMutationService();
    save = service.saveSelectorChanges.bind(service);
  });

  beforeEach(async () => {
    await clean();
    await pool.query(
      `INSERT INTO retailer_configs (domain, name, active, price_selectors, name_selectors, use_browser_scraper, browser_stock_mode, currency_hint)
       VALUES ($1, 'My Name', true, '[".a", ".b"]', '["h1"]', true, 'learned', 'CHF')`,
      [DOMAIN]
    );
  });

  afterAll(async () => {
    await clean();
    await releaseSchemaLock(lock);
    await pool.end();
  });

  it('changes only the lists it was given', async () => {
    const before = await row();
    await save({ domain: DOMAIN, name: 'Scraped Name', changes: { price_selectors: { from: ['.a', '.b'], to: ['.b'] } } });
    const after = await row();

    const changed = Object.keys(after).filter(k => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
    expect(changed.filter(k => k !== 'updated_at').sort()).toEqual(['admin_managed', 'price_selectors']);
    expect(after.price_selectors).toEqual(['.b']);
  });

  it('can empty a list', async () => {
    await save({ domain: DOMAIN, changes: { name_selectors: { from: ['h1'], to: [] } } });
    expect((await row()).name_selectors ?? []).toEqual([]);
  });

  it('saves nothing when one of the lists changed in the meantime', async () => {
    await pool.query(`UPDATE retailer_configs SET price_selectors = '[".learned", ".a"]' WHERE domain = $1`, [DOMAIN]);
    await expect(save({
      domain: DOMAIN,
      changes: { name_selectors: { from: ['h1'], to: ['h2'] }, price_selectors: { from: ['.a', '.b'], to: ['.b'] } },
    })).rejects.toMatchObject({ statusCode: 409 });
    expect(await row()).toMatchObject({ price_selectors: ['.learned', '.a'], name_selectors: ['h1'] });
  });

  it('does not wait for a fight over a list it does not touch', async () => {
    await pool.query(`UPDATE retailer_configs SET name_selectors = '["h1.learned"]' WHERE domain = $1`, [DOMAIN]);
    await save({ domain: DOMAIN, changes: { price_selectors: { from: ['.a', '.b'], to: ['.a'] } } });
    expect(await row()).toMatchObject({ price_selectors: ['.a'], name_selectors: ['h1.learned'] });
  });

  it('leaves a switched-off retailer as it is', async () => {
    await pool.query('UPDATE retailer_configs SET active = false WHERE domain = $1', [DOMAIN]);
    await expect(save({ domain: DOMAIN, changes: { price_selectors: { from: ['.a', '.b'], to: ['.x'] } } })).rejects.toMatchObject({ statusCode: 409 });
    expect(await row()).toMatchObject({ active: false, price_selectors: ['.a', '.b'] });
  });

  it('creates a retailer that has no config yet, and leaves none behind on a conflict', async () => {
    await clean();
    await expect(save({ domain: DOMAIN, changes: { price_selectors: { from: ['.gone'], to: ['.x'] } } })).rejects.toMatchObject({ statusCode: 409 });
    expect(await row()).toBeUndefined();

    await save({ domain: DOMAIN, name: 'New Shop', changes: { price_selectors: { from: [], to: ['.x'] } } });
    expect(await row()).toMatchObject({ name: 'New Shop', active: true, admin_managed: true, price_selectors: ['.x'] });
  });

  it('refuses anything that is not a selector list', async () => {
    await expect(save({ domain: DOMAIN, changes: { use_browser_scraper: { from: [], to: [] } } })).rejects.toMatchObject({ statusCode: 400 });
    await expect(save({ domain: DOMAIN, changes: {} })).rejects.toMatchObject({ statusCode: 400 });
  });
});

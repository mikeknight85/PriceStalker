import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import * as cheerio from 'cheerio';
import { acquireSchemaLock, releaseSchemaLock } from './helpers/schema-lock';

/**
 * Tracking one variant of a page (issue #277), from adding it to checking and
 * changing it. Everything is real -- extraction, services, repositories,
 * Postgres -- except the download of the page and the delivery of alerts.
 */
const connectionString = process.env.TEST_DATABASE_URL;

const fake = vi.hoisted(() => ({
  pool: null as unknown,
  html: '',
  /** Runs while the page is "downloading". */
  during: null as null | (() => Promise<unknown>),
}));

vi.mock('../../src/config/database', () => ({
  default: {
    query: (...args: unknown[]) => (fake.pool as { query: (...a: unknown[]) => unknown }).query(...args),
    connect: () => (fake.pool as { connect: () => unknown }).connect(),
    end: async () => {},
    on: () => {},
  },
}));
vi.mock('../../src/services/scraper/acquisition', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  acquireHtml: async () => {
    const html = fake.html;
    await fake.during?.();
    return { html, $: cheerio.load(html), learnedFlags: {}, challengeReason: null, maintenanceReason: null, usedRemoteFallback: false };
  },
}));

interface Option { sku: string; size: string; price: number; stock?: string; currency?: string }

const page = (...options: Option[]) => `<html lang="en-US"><head><title>Laptop</title><script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'ProductGroup',
  name: 'Laptop',
  hasVariant: options.map(o => ({
    '@type': 'Product', name: `Laptop ${o.size}`, sku: o.sku, size: o.size,
    offers: { '@type': 'Offer', price: o.price, priceCurrency: o.currency ?? 'USD', availability: `https://schema.org/${o.stock ?? 'InStock'}` },
  })),
})}</script></head><body><h1>Laptop</h1></body></html>`;

const small: Option = { sku: 'L-256', size: '256 GB', price: 1000 };
const large: Option = { sku: 'L-512', size: '512 GB', price: 1300 };

describe.skipIf(!connectionString)('tracking one variant of a page', () => {
  const URL = 'http://192.168.0.10/laptop-277';
  let pool: Pool;
  let lock: PoolClient | undefined;
  let userId: number;
  let otherUserId: number;
  let add: typeof import('../../src/services/domain/product/add')['productAddService'];
  let history: typeof import('../../src/services/domain/product/ProductHistoryService')['productHistoryService'];
  let refresher: typeof import('../../src/services/domain/product/ProductRefreshService')['productRefreshService'];
  let products: typeof import('../../src/models')['productRepository'];
  const alerts: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    fake.pool = pool;
    lock = await acquireSchemaLock(pool);
    ({ productAddService: add } = await import('../../src/services/domain/product/add'));
    ({ productHistoryService: history } = await import('../../src/services/domain/product/ProductHistoryService'));
    ({ productRefreshService: refresher } = await import('../../src/services/domain/product/ProductRefreshService'));
    ({ productRepository: products } = await import('../../src/models'));
    const { productNotificationService: notify } = await import('../../src/services/domain/product/notifications/index');
    vi.spyOn(notify, 'notifyPriceDrop').mockImplementation(async (_p, from, to) => { if (to.price < from) alerts.push(`drop ${from} to ${to.price}`); });
    vi.spyOn(notify, 'notifyTargetHit').mockImplementation(async (p, _from, to) => { if (to.price <= Number(p.target_price)) alerts.push(`target ${to.price}`); });
    vi.spyOn(notify, 'notifyBackInStock').mockImplementation(async () => { alerts.push('back in stock'); });
    vi.spyOn(notify, 'notifyNotAvailable').mockImplementation(async (_p, reason) => { alerts.push(`problem ${reason}`); });

    const users = await pool.query(
      `INSERT INTO users (email) VALUES ('variants-277-a@test.invalid'), ('variants-277-b@test.invalid')
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`
    );
    [userId, otherUserId] = users.rows.map(r => r.id);
  });

  const cleanUp = async () => {
    await pool.query('DELETE FROM products WHERE user_id = ANY($1)', [[userId, otherUserId]]);
    await pool.query('DELETE FROM items WHERE user_id = ANY($1)', [[userId, otherUserId]]);
    await pool.query(`DELETE FROM retailer_configs WHERE domain = '192.168.0.10'`);
  };

  afterAll(async () => {
    await cleanUp();
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [[userId, otherUserId]]);
    await releaseSchemaLock(lock);
    await pool.end();
  });

  beforeEach(async () => {
    await cleanUp();
    alerts.length = 0;
    fake.during = null;
    fake.html = page(small, large);
  });

  /** What the frontend does with a picked price. */
  const pick = (review: any, price: number) => {
    const c = review.priceCandidates.find((x: any) => x.price === price);
    const { stock_status, ...variant } = c.variant ?? {};
    return {
      selectedPrice: c.price, selectedMethod: c.method, selectedCurrency: c.currency, selector: c.selector,
      name: review.name, imageUrl: review.imageUrl, stockStatus: stock_status ?? review.stockStatus, html: review.html, ...variant,
    };
  };

  const addByPicking = async (price: number, user = userId) => {
    const review = await add.addProduct(user, URL, {});
    expect(review).toMatchObject({ needsReview: true, reviewReason: 'multiple_options' });
    const product = await add.addProduct(user, URL, pick(review, price));
    await pool.query(
      `UPDATE items SET price_drop_threshold = 1, notify_back_in_stock = true WHERE id = $1`,
      [product.item_id]
    );
    return product.id as number;
  };

  const check = async (id: number) => {
    await refresher.refreshProduct((await products.findById(id, userId))!);
    return state(id);
  };

  const state = async (id: number) => {
    const { rows: [p] } = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    const { rows } = await pool.query(
      `SELECT price::float, currency FROM price_history WHERE product_id = $1 AND price_type = 'standard' ORDER BY recorded_at, id`, [id]
    );
    return { ...p, prices: rows.map(r => r.price), currency: rows.at(-1)?.currency };
  };

  it('asks which option, stores the one picked, and follows it when the prices move', async () => {
    const id = await addByPicking(1300);
    expect(await state(id)).toMatchObject({ variant_id: 'L-512', variant_label: '512 GB', variant_key: 'id:l-512', stock_status: 'in_stock', prices: [1300] });

    // The other option now costs what this one did.
    fake.html = page({ ...large, price: 1250 }, { ...small, price: 1300 });
    expect(await check(id)).toMatchObject({ prices: [1300, 1250], unavailable_reason: null });
    expect(alerts).toEqual(['drop 1300 to 1250']);
  });

  it('keeps price and stock, counts the failure and stays quiet when the option disappears', async () => {
    const id = await addByPicking(1300);
    fake.html = page(small);
    expect(await check(id)).toMatchObject({
      prices: [1300], stock_status: 'in_stock', unavailable_reason: 'variant_not_found', failure_streak: 1, needs_price_review: true,
    });
    expect(alerts).toEqual([]);

    fake.html = page(small, large);
    expect(await check(id)).toMatchObject({ prices: [1300], stock_status: 'in_stock', unavailable_reason: null, failure_streak: 0 });
    expect(alerts).toEqual([]);

    fake.html = page(small);
    for (let i = 0; i < 7; i++) await check(id);
    expect(alerts).toEqual(['problem variant_not_found']);
    expect((await state(id)).checking_paused).toBeFalsy();
  });

  it('offers the options again on a re-scan and replaces the lost one', async () => {
    const id = await addByPicking(1300);
    fake.html = page(small, { sku: 'L-1T', size: '1 TB', price: 1600 });
    await check(id);

    const review = await add.scanProduct(userId, id);
    expect(review.reviewReason).toBe('multiple_options');
    expect(review.priceCandidates.map((c: any) => c.variant?.variant_id)).toEqual(['L-256', 'L-1T']);
    await add.confirmProductSelection(userId, id, pick(review, 1000));

    expect(await state(id)).toMatchObject({ variant_id: 'L-256', stock_status: 'in_stock', unavailable_reason: null, needs_price_review: false, prices: [1300, 1000] });
    await check(id);
    // 1300 to 1000 is another option, not a cheaper one.
    expect(alerts).toEqual([]);
  });

  it('reports the stock of the option, and "back in stock" only for the option itself', async () => {
    const id = await addByPicking(1300);
    fake.html = page(small, { ...large, stock: 'OutOfStock' });
    expect(await check(id)).toMatchObject({ stock_status: 'out_of_stock', prices: [1300] });
    fake.html = page(small, large);
    expect(await check(id)).toMatchObject({ stock_status: 'in_stock' });
    expect(alerts).toEqual(['back in stock']);
  });

  it('sends no alert for changing the variant', async () => {
    const id = await addByPicking(1300);
    fake.html = page(small, { ...large, stock: 'OutOfStock' });
    await check(id);

    await history.updateProduct(id, userId, { variant_id: 'L-256', variant_options: ['256 GB'], variant_label: '256 GB' });
    expect(await state(id)).toMatchObject({ variant_key: 'id:l-256', stock_status: 'in_stock', prices: [1300, 1000], anchor_price: 1000 });
    await check(id);
    expect(alerts).toEqual([]);
  });

  it('starts from the listed price when the new variant is sold out', async () => {
    const id = await addByPicking(1300);
    fake.html = page({ ...small, stock: 'OutOfStock' }, large);
    await history.updateProduct(id, userId, { variant_id: 'L-256', variant_options: ['256 GB'] });
    expect(await state(id)).toMatchObject({ stock_status: 'out_of_stock', prices: [1300, 1000] });

    fake.html = page(small, large);
    await check(id);
    expect(alerts).toEqual(['back in stock']);
  });

  it('never compares with the previous variant, even when the new one had no price yet', async () => {
    const id = await addByPicking(1300);
    fake.html = page({ ...small, price: 0, stock: 'OutOfStock' }, large);
    await history.updateProduct(id, userId, { variant_id: 'L-256', variant_options: ['256 GB'] });
    expect((await state(id)).prices).toEqual([1300]);

    fake.html = page(small, large);
    expect((await check(id)).prices).toEqual([1300, 1000]);
    expect(alerts).toEqual(['back in stock']);
  });

  it('keeps the reason for an unknown stock after the variant changed', async () => {
    const id = await addByPicking(1300);
    fake.html = page({ ...small, stock: 'AvailableSoonish' }, large);
    await history.updateProduct(id, userId, { variant_id: 'L-256', variant_options: ['256 GB'] });
    expect(await state(id)).toMatchObject({ stock_status: 'unknown', unavailable_reason: 'stock_unrecognised', prices: [1300, 1000] });

    // Back to one whose stock is known: the reason goes with it.
    await history.updateProduct(id, userId, { variant_id: 'L-512', variant_options: ['512 GB'] });
    expect(await state(id)).toMatchObject({ stock_status: 'in_stock', unavailable_reason: null });
  });

  it('changes nothing when the new variant is not on the page', async () => {
    const id = await addByPicking(1300);
    const before = await state(id);
    await expect(history.updateProduct(id, userId, { variant_options: ['2 TB'] })).rejects.toMatchObject({ statusCode: 422 });
    expect(await state(id)).toEqual(before);
  });

  it('follows newly typed options although the old ID is still on the page', async () => {
    const id = await addByPicking(1300);
    await history.updateProduct(id, userId, { variant_options: ['256 GB'] });
    expect(await state(id)).toMatchObject({ variant_id: null, variant_key: 'opts:256gb', prices: [1300, 1000] });
  });

  it('asks again after the variant is cleared, and guesses nothing', async () => {
    const id = await addByPicking(1300);
    await history.updateProduct(id, userId, { variant_id: null, variant_options: null, variant_label: null });
    expect(await state(id)).toMatchObject({ variant_key: '', unavailable_reason: 'variant_choice_needed', prices: [1300] });
  });

  it('drops a check that the user overtook by changing the variant', async () => {
    const id = await addByPicking(1300);
    const product = (await products.findById(id, userId))!;
    fake.during = async () => {
      fake.during = null;
      await history.updateProduct(id, userId, { variant_id: 'L-256', variant_options: ['256 GB'] });
    };
    fake.html = page(small, { ...large, price: 1290 });
    await refresher.refreshProduct(product);
    expect(await state(id)).toMatchObject({ variant_id: 'L-256', prices: [1300, 1000], anchor_price: 1000 });
    expect(alerts).toEqual([]);
  });

  it('records a new currency without mixing it into the old one', async () => {
    const id = await addByPicking(1300);
    fake.html = page(small, { ...large, currency: 'EUR' });
    expect(await check(id)).toMatchObject({ prices: [1300, 1300], currency: 'EUR' });
  });

  it('tracks two variants of one URL for one user, once each, and separately per user', async () => {
    const first = await addByPicking(1300);
    const second = await add.addProduct(userId, URL, pick(await add.addProduct(userId, URL, {}), 1000));
    expect(second.id).not.toBe(first);

    await expect(add.addProduct(userId, URL, { variant_id: 'L-512' })).rejects.toMatchObject({ statusCode: 409, existingProductId: first });
    await expect(history.updateProduct(second.id, userId, { variant_id: 'L-512' })).rejects.toMatchObject({ statusCode: 409 });
    expect((await state(second.id)).variant_id).toBe('L-256');
    await expect(addByPicking(1300, otherUserId)).resolves.toBeGreaterThan(0);
  });

  it('does not take the variant key from a request', async () => {
    const id = await addByPicking(1300);
    await history.updateProduct(id, userId, { variant_key: 'forged', name: 'Renamed' });
    expect(await state(id)).toMatchObject({ variant_key: 'id:l-512', name: 'Renamed' });
  });

  describe('a product tracked before variants existed', () => {
    const existing = async (price: number) => {
      const item = await pool.query(
        `INSERT INTO items (name, user_id, price_drop_threshold, notify_back_in_stock) VALUES ('old', $1, 1, true) RETURNING id`, [userId]
      );
      const { rows: [p] } = await pool.query(
        `INSERT INTO products (user_id, item_id, url, name, stock_status, is_primary, anchor_price, preferred_extraction_method)
         VALUES ($1, $2, $3, 'Laptop', 'in_stock', true, $4, 'json-ld') RETURNING id`, [userId, item.rows[0].id, URL, price]
      );
      await pool.query(
        `INSERT INTO price_history (product_id, price, currency, recorded_at) VALUES ($1, $2, 'USD', NOW() - INTERVAL '3 days')`, [p.id, price]
      );
      return p.id as number;
    };

    it('keeps its price and history, whichever option it was', async () => {
      for (const price of [1000, 1300]) {
        const id = await existing(price);
        expect(await check(id)).toMatchObject({ prices: [price], stock_status: 'in_stock', unavailable_reason: null });
        await pool.query('DELETE FROM products WHERE id = $1', [id]);
      }
      expect(alerts).toEqual([]);
    });

    it('asks instead of jumping to another option once its price is gone', async () => {
      const id = await existing(1300);
      fake.html = page(small, { ...large, price: 1150 });
      expect(await check(id)).toMatchObject({ prices: [1300], unavailable_reason: 'variant_choice_needed', needs_price_review: true });
      expect(alerts).toEqual([]);

      await add.confirmProductSelection(userId, id, pick(await add.scanProduct(userId, id), 1150));
      expect(await state(id)).toMatchObject({ variant_id: 'L-512', prices: [1300, 1150], unavailable_reason: null, needs_price_review: false });
    });

    it('still reports an ordinary price drop on a page with one price', async () => {
      const id = await existing(1000);
      fake.html = page({ ...small, price: 800 });
      expect(await check(id)).toMatchObject({ prices: [1000, 800], unavailable_reason: null });
      expect(alerts).toEqual(['drop 1000 to 800']);
    });

    it('is still a duplicate when its URL is added again', async () => {
      const id = await existing(1000);
      await expect(add.addProduct(userId, URL, {})).rejects.toMatchObject({ statusCode: 409, existingProductId: id });
    });
  });
});

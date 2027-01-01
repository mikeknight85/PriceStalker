import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * These rules decide what becomes a product's authoritative price. Getting one
 * wrong does not throw -- it quietly writes a wrong number into history, or
 * quietly writes nothing, and the symptom only shows up on a chart weeks later.
 */

const priceHistory = {
  create: vi.fn().mockResolvedValue({}),
  getLatest: vi.fn().mockResolvedValue(null),
};
const product = {
  updateAnchorPrice: vi.fn().mockResolvedValue(undefined),
  updateExtractionMethod: vi.fn().mockResolvedValue(undefined),
  updateStockStatus: vi.fn().mockResolvedValue(undefined),
  setUnavailableReason: vi.fn().mockResolvedValue(undefined),
};
const stockHistory = {
  recordChange: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../../src/models', () => ({
  priceHistoryRepository: priceHistory,
  productRepository: product,
  stockHistoryRepository: stockHistory,
}));

const warn = vi.fn();
const info = vi.fn();
vi.mock('../../src/utils/system/logger', () => ({
  logger: {
    warn: (...a: unknown[]) => warn(...a),
    info: (...a: unknown[]) => info(...a),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

const CLIENT = { query: vi.fn() } as never;

async function record(scraped: Record<string, unknown>, source = 'refresh') {
  const { ProductPersistenceService } = await import(
    '../../src/services/domain/product/ProductPersistenceService'
  );
  const service = new ProductPersistenceService();
  // recordPrices is private; the rules under test are entirely inside it.
  await (service as never as { recordPrices: Function }).recordPrices(CLIENT, 42, scraped, source);
}

const price = (p: number, currency: string | null = 'USD') => ({ price: p, currency });

describe('Price history persistence rules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    priceHistory.getLatest.mockResolvedValue(null);
  });

  describe('everything runs on the caller transaction', () => {
    it('passes the transaction client to every price write and read', async () => {
      await record({ price: price(10), selectedMethod: 'css' });

      // The bug this replaces: these used the module-level pool, so a
      // price-history row committed on its own and survived a rollback of the
      // product write it belonged to.
      expect(priceHistory.getLatest).toHaveBeenCalledWith(42, 'standard', CLIENT);
      expect(priceHistory.create.mock.calls[0].at(-1)).toBe(CLIENT);
      expect(product.updateAnchorPrice).toHaveBeenCalledWith(42, 10, CLIENT);
      expect(product.updateExtractionMethod).toHaveBeenCalledWith(42, 'css', CLIENT);
    });
  });

  describe('a price API answer is kept apart from page prices (issue #352)', () => {
    const fromApi = { price: price(25.99), selectedMethod: 'price-source', priceSourceOnly: 'asin' };

    it('records it with its source, and changes neither the anchor nor the preferred method', async () => {
      await record(fromApi);
      expect(priceHistory.create.mock.calls[0][4]).toEqual({ price_source: 'asin' });
      expect(product.updateAnchorPrice).not.toHaveBeenCalled();
      expect(product.updateExtractionMethod).not.toHaveBeenCalled();
    });

    it.each(['refresh', 'manual-add', 'manual-confirm'])('prefers it only when the user picked it (%s)', async (source) => {
      await record({ price: price(25.99), selectedMethod: 'price-source' }, source);
      expect(product.updateExtractionMethod).not.toHaveBeenCalled();
      await record({ price: price(25.99), selectedMethod: 'price-source', methodPickedByUser: true }, source);
      expect(product.updateExtractionMethod).toHaveBeenCalledWith(42, 'price-source', CLIENT);
    });

    it('records a page price that equals the last API price, but not the reverse', async () => {
      priceHistory.getLatest.mockResolvedValue({ price: 25.99, currency: 'USD', details: { price_source: 'asin' } });
      await record({ price: price(25.99), selectedMethod: 'custom-css' });
      expect(priceHistory.create).toHaveBeenCalledTimes(1);

      priceHistory.getLatest.mockResolvedValue({ price: 25.99, currency: 'USD', details: null });
      await record(fromApi);
      expect(priceHistory.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('currency is part of change detection', () => {
    it('records when only the currency changed', async () => {
      priceHistory.getLatest.mockResolvedValue({ price: 100, currency: 'USD' });

      await record({ price: price(100, 'AUD') });

      // Comparing the number alone wrote no row, so the product kept reporting
      // the old currency indefinitely.
      expect(priceHistory.create).toHaveBeenCalledTimes(1);
      expect(priceHistory.create.mock.calls[0][2]).toBe('AUD');
    });

    it('does not record when price and currency are both unchanged', async () => {
      priceHistory.getLatest.mockResolvedValue({ price: 100, currency: 'USD' });
      await record({ price: price(100, 'USD') });
      expect(priceHistory.create).not.toHaveBeenCalled();
    });

    it('compares correctly when the driver returns the price as a string', async () => {
      priceHistory.getLatest.mockResolvedValue({ price: '100.00', currency: 'USD' });
      await record({ price: price(100, 'USD') });
      expect(priceHistory.create).not.toHaveBeenCalled();
    });
  });

  describe('prices awaiting review are not authoritative', () => {
    it('does not record a refresh price flagged for review', async () => {
      await record({ price: price(9.99), needsReview: true });

      expect(priceHistory.create).not.toHaveBeenCalled();
      // Nor may it become the anchor: that would make an unconfirmed
      // extraction the baseline for drift detection.
      expect(product.updateAnchorPrice).not.toHaveBeenCalled();
      expect(info.mock.calls.flat().join(' ')).toContain('awaiting review');
    });

    it('records when the user confirms it, because that is the review', async () => {
      await record({ price: price(9.99), needsReview: true }, 'manual-confirm');
      expect(priceHistory.create).toHaveBeenCalledTimes(1);
    });

    it('holds back member and original prices for the same reason', async () => {
      await record({
        price: price(10),
        memberPrice: price(8),
        originalPrice: price(12),
        needsReview: true,
      });
      expect(priceHistory.create).not.toHaveBeenCalled();
    });
  });

  describe('missing currency is reported for every price type', () => {
    it('warns and skips a standard price with no currency', async () => {
      await record({ price: price(10, null) });
      expect(priceHistory.create).not.toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(' ')).toContain('no currency resolved');
    });

    it('warns and skips a member price with no currency', async () => {
      // These were skipped silently, so a retailer whose member price never had
      // a resolvable currency looked identical to one with no member price.
      await record({ memberPrice: price(8, null) });
      expect(priceHistory.create).not.toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(' ')).toContain('member-price');
    });

    it('warns and skips an original price with no currency', async () => {
      await record({ originalPrice: price(12, null) });
      expect(priceHistory.create).not.toHaveBeenCalled();
      expect(warn.mock.calls.flat().join(' ')).toContain('original-price');
    });
  });

  describe('normal recording still works', () => {
    it('records a first price', async () => {
      await record({ price: price(19.99, 'EUR') });
      expect(priceHistory.create).toHaveBeenCalledWith(42, 19.99, 'EUR', undefined, null, 'standard', CLIENT);
    });

    it('records all three price types when they change', async () => {
      await record({ price: price(10), memberPrice: price(8), originalPrice: price(12) });
      const types = priceHistory.create.mock.calls.map((c) => c[5]);
      expect(types).toEqual(['standard', 'member-price', 'original-price']);
    });

    it('records an unchanged price on manual confirmation', async () => {
      priceHistory.getLatest.mockResolvedValue({ price: 10, currency: 'USD' });
      await record({ price: price(10) }, 'manual-confirm');
      expect(priceHistory.create).toHaveBeenCalledTimes(1);
    });
  });

  describe('stock status preservation on blocked scrapes (commit e82b05b)', () => {
    async function updateStock(currentStatus: string | null, scrapedStatus: string) {
      const { ProductPersistenceService } = await import(
        '../../src/services/domain/product/ProductPersistenceService'
      );
      const service = new ProductPersistenceService();
      return (service as never as { updateStockState: Function }).updateStockState(
        CLIENT,
        42,
        { id: 42, stock_status: currentStatus },
        { stockStatus: scrapedStatus, aiStatus: null }
      );
    }

    it.each(['in_stock', 'out_of_stock', 'pre_order', 'member_only'])(
      'does not overwrite a known %s status when a blocked scrape returns unknown',
      async (knownStatus) => {
        const transition = await updateStock(knownStatus, 'unknown');
        expect(transition).toBeNull();
        expect(product.updateStockStatus).not.toHaveBeenCalled();
        expect(stockHistory.recordChange).not.toHaveBeenCalled();
      }
    );

    it('still records a genuine stock transition when the scrape determines a real status', async () => {
      const transition = await updateStock('out_of_stock', 'in_stock');
      expect(transition).toEqual({ from: 'out_of_stock', to: 'in_stock' });
      expect(product.updateStockStatus).toHaveBeenCalledWith(42, 'in_stock', null, CLIENT);
      expect(stockHistory.recordChange).toHaveBeenCalledWith(42, 'in_stock', CLIENT);
    });
  });

  describe('why the stock status is unknown (issue #391)', () => {
    async function updateStock(current: object, scraped: object) {
      const { ProductPersistenceService } = await import(
        '../../src/services/domain/product/ProductPersistenceService'
      );
      const service = new ProductPersistenceService();
      return (service as never as { updateStockState: Function }).updateStockState(
        CLIENT,
        42,
        { id: 42, stock_status: 'unknown', unavailable_reason: null, ...current },
        { stockStatus: 'unknown', aiStatus: null, ...scraped }
      );
    }

    it.each(['stock_not_found', 'stock_unrecognised'])(
      'stores %s on the transaction client',
      async (stockUnknownReason) => {
        await updateStock({}, { stockUnknownReason });
        expect(product.setUnavailableReason).toHaveBeenCalledWith(42, stockUnknownReason, CLIENT);
      }
    );

    it('does not replace the reason of a scrape that could not read the page', async () => {
      await updateStock(
        { unavailable_reason: 'bot_or_challenge' },
        { stockUnknownReason: 'stock_not_found', unavailableReason: 'bot_or_challenge' }
      );
      expect(product.setUnavailableReason).not.toHaveBeenCalled();
    });

    it('stores nothing when a previously known status is kept', async () => {
      await updateStock({ stock_status: 'in_stock' }, { stockUnknownReason: 'stock_not_found' });
      expect(product.setUnavailableReason).not.toHaveBeenCalled();
    });

    it('leaves the stored reason alone when a confirmation does not carry one', async () => {
      await updateStock({ unavailable_reason: 'stock_unrecognised' }, {});
      expect(product.setUnavailableReason).not.toHaveBeenCalled();
    });

    it('drops the reason once the status is known, but only a stock reason', async () => {
      await updateStock({ unavailable_reason: 'stock_not_found' }, { stockStatus: 'in_stock' });
      expect(product.setUnavailableReason).toHaveBeenCalledWith(42, null, CLIENT);

      product.setUnavailableReason.mockClear();
      await updateStock({ unavailable_reason: 'http_404' }, { stockStatus: 'in_stock' });
      expect(product.setUnavailableReason).not.toHaveBeenCalled();
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runAutoRetailerConfig } from '../../src/services/domain/product/utils/auto-config';
import { productPersistenceService } from '../../src/services/domain/product/ProductPersistenceService';

// Hoist mock objects to resolve ReferenceError: Cannot access before initialization
const { mockClient } = vi.hoisted(() => {
  return {
    mockClient: {
      query: vi.fn().mockResolvedValue({ rows: [] }),
      release: vi.fn(),
    }
  };
});

// Mock database config/pool
vi.mock('../../src/config/database', () => {
  return {
    default: {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: vi.fn().mockResolvedValue({ rows: [] }),
    },
  };
});

// Mock models and repositories
vi.mock('../../src/models', () => {
  return {
    retailerRepository: {
      getByDomainForUpdate: vi.fn().mockResolvedValue({
        id: 1,
        domain: 'example.com',
        price_selectors: ['.old-price'],
      }),
      upsert: vi.fn().mockResolvedValue({}),
    },
    productRepository: {
      findById: vi.fn().mockResolvedValue({
        id: 123,
        url: 'https://example.com/product',
        refresh_interval: 3600,
        category: 'Electronics',
        stock_status: 'in_stock',
      }),
      update: vi.fn().mockResolvedValue({}),
      updateStockStatus: vi.fn().mockResolvedValue({}),
      updateLastChecked: vi.fn().mockResolvedValue({}),
      updateAnchorPrice: vi.fn().mockResolvedValue({}),
      updateExtractionMethod: vi.fn().mockResolvedValue({}),
      bulkSetCheckingPaused: vi.fn().mockResolvedValue({}),
    },
    priceHistoryRepository: {
      getLatest: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
    },
    stockHistoryRepository: {
      recordChange: vi.fn().mockResolvedValue({}),
    },
  };
});

// Mock caches including settingsCache with all required methods
vi.mock('../../src/utils/cache', () => {
  return {
    configCache: {
      invalidate: vi.fn(),
    },
    regionalMappingCache: {
      getLookupDomain: vi.fn().mockResolvedValue('example.com'),
    },
    settingsCache: {
      getPriceSelectors: vi.fn().mockResolvedValue([]),
      getDealPriceSelectors: vi.fn().mockResolvedValue([]),
      getMemberPriceSelectors: vi.fn().mockResolvedValue([]),
      getPreOrderPriceSelectors: vi.fn().mockResolvedValue([]),
      getOriginalPriceSelectors: vi.fn().mockResolvedValue([]),
      getNameSelectors: vi.fn().mockResolvedValue([]),
      getRetailerNameSelectors: vi.fn().mockResolvedValue([]),
      getImageSelectors: vi.fn().mockResolvedValue([]),
      getGenericExclusionSelectors: vi.fn().mockResolvedValue([]),
      getGenericStockSelectors: vi.fn().mockResolvedValue([]),
      getGenericInStockPhrases: vi.fn().mockResolvedValue([]),
      getGenericOutOfStockPhrases: vi.fn().mockResolvedValue([]),
      getGenericPreOrderPhrases: vi.fn().mockResolvedValue([]),
      getGenericAIPriceSelectors: vi.fn().mockResolvedValue([]),
      getAISettings: vi.fn().mockResolvedValue({
        ai_enabled: false,
        ai_verification_enabled: false,
        ai_auto_mapping_enabled: false,
        jsonld_price_key: 'price',
      }),
      get: vi.fn().mockResolvedValue('[]'),
    },
  };
});

// Mock helper services
vi.mock('../../src/services/domain/product/utils/category-sync', () => {
  return {
    syncUserCategories: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../../src/services/domain/system', () => {
  return {
    systemService: {
      getSetting: vi.fn().mockResolvedValue('false'),
    },
  };
});

describe('issue #308: a winning pre-order selector is learned as a pre-order selector', () => {
  /*
   * `auto-config.ts` compared the winning method against 'preorder-price'.
   * `ExtractionMethod` spells it 'pre-order-price', with two hyphens, so the
   * branch was dead and every winning or user-confirmed pre-order selector fell
   * through to the default `price_selectors` array.
   *
   * That is not a cosmetic misfiling. A selector in `price_selectors` is a
   * *standard* price rule, so the next scrape of that retailer read the
   * pre-order price as the product's normal price -- and `price_selectors`
   * outranks the global defaults, so the mistake was sticky and spread to every
   * product on the domain.
   */
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const paramsFor = (method: string, selector: string) => ({
    url: 'https://example.com/product',
    productId: 123,
    html: '<html></html>',
    scrapedData: {
      price: { price: 59.99, currency: 'USD' },
      priceCandidates: [
        { price: 59.99, currency: 'USD', method, selector, confidence: 0.95 },
      ],
      selectedMethod: method,
      needsReview: false,
      name: 'Unreleased Thing',
      stockStatus: 'pre_order' as const,
      imageUrl: '',
      url: 'https://example.com/product',
      aiStatus: null,
    },
    source: 'manual-confirm' as const,
  });

  it('files it under pre_order_price_selectors, not price_selectors', async () => {
    const { retailerRepository } = await import('../../src/models');
    await runAutoRetailerConfig(paramsFor('pre-order-price', '.preorder-price') as any);

    expect(retailerRepository.upsert).toHaveBeenCalled();
    const config = vi.mocked(retailerRepository.upsert).mock.calls[0][0] as any;

    expect(config.pre_order_price_selectors).toContain('.preorder-price');
    expect(config.price_selectors ?? []).not.toContain('.preorder-price');
  });

  it.each([
    ['deal-price', 'deal_price_selectors', '.sale-now'],
    ['member-price', 'member_price_selectors', '.club-price'],
    ['original-price', 'original_price_selectors', '.was-price'],
    ['custom-css', 'price_selectors', '.the-price'],
  ])('still files a winning %s selector under %s', async (method, field, selector) => {
    const { retailerRepository } = await import('../../src/models');
    await runAutoRetailerConfig(paramsFor(method, selector) as any);

    const config = vi.mocked(retailerRepository.upsert).mock.calls[0][0] as any;
    expect(config[field]).toContain(selector);
  });
});

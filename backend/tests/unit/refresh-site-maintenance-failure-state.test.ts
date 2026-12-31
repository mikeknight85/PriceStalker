import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Product } from '../../src/models/types';
import type { ScrapedProductWithVoting } from '../../src/types/scraper';

const { repo, prices, persistence, notifications, scrape } = vi.hoisted(() => ({
  repo: {
    findById: vi.fn().mockResolvedValue(null),
    getPreferredExtractionMethod: vi.fn().mockResolvedValue(null),
    getAnchorPrice: vi.fn().mockResolvedValue(null),
    isAiVerificationDisabled: vi.fn().mockResolvedValue(true),
    isAiExtractionDisabled: vi.fn().mockResolvedValue(true),
    recordFailure: vi.fn().mockResolvedValue(1),
    clearFailureState: vi.fn().mockResolvedValue(undefined),
    setPageGoneStreak: vi.fn().mockResolvedValue(undefined),
    setUnavailableReason: vi.fn().mockResolvedValue(undefined),
    setPaused: vi.fn().mockResolvedValue(undefined),
  },
  prices: { getLatest: vi.fn().mockResolvedValue(null) },
  persistence: { saveScrapeResult: vi.fn().mockResolvedValue(null) },
  notifications: {
    notifyNotAvailable: vi.fn().mockResolvedValue(undefined),
    notifyBackInStock: vi.fn().mockResolvedValue(undefined),
    notifyProductRestored: vi.fn().mockResolvedValue(undefined),
    notifyPriceDrop: vi.fn().mockResolvedValue(undefined),
    notifyTargetHit: vi.fn().mockResolvedValue(undefined),
    notifyPriceAnnounced: vi.fn().mockResolvedValue(undefined),
  },
  scrape: vi.fn(),
}));

vi.mock('../../src/models', () => ({
  productRepository: repo,
  priceHistoryRepository: prices,
}));

vi.mock('../../src/services/scraper', () => ({ scrapeProductWithVoting: scrape }));

vi.mock('../../src/services/domain/product/ProductPersistenceService', () => ({
  productPersistenceService: persistence,
}));

vi.mock('../../src/services/domain/product/notifications/index', () => ({
  productNotificationService: notifications,
}));

vi.mock('../../src/utils/system/url-safety', () => ({
  assertUrlIsSafe: vi.fn().mockResolvedValue(undefined),
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

const product = (over: Partial<Product> = {}): Product =>
  ({
    id: 42,
    user_id: 1,
    url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
    stock_status: 'in_stock',
    page_gone_streak: 0,
    checking_paused: false,
    auto_paused: false,
    ...over,
  } as Product);

const maintenanceScrape = (): ScrapedProductWithVoting => ({
  name: null,
  price: null,
  imageUrl: null,
  url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
  stockStatus: 'unknown',
  aiStatus: null,
  priceCandidates: [],
  needsReview: false,
  failureReason: 'site_maintenance',
  failureDetail: 'Site Down Notice',
  unavailableReason: 'site_maintenance',
});

async function refresh(over: Partial<Product> = {}) {
  scrape.mockResolvedValue(maintenanceScrape());
  const { productRefreshService } = await import('../../src/services/domain/product/ProductRefreshService');
  await productRefreshService.refreshProduct(product(over));
}

describe('ProductRefreshService handling of site_maintenance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.recordFailure.mockResolvedValue(1);
  });

  it('records transient failure without pausing or advancing page_gone_streak', async () => {
    await refresh();
    expect(repo.recordFailure).toHaveBeenCalledWith(42, 'site_maintenance');
    expect(repo.clearFailureState).not.toHaveBeenCalled();
    expect(repo.setPageGoneStreak).not.toHaveBeenCalled();
    expect(repo.setPaused).not.toHaveBeenCalled();
  });

  it('notifies once when failure streak reaches SITE_FAILURE_NOTIFY_THRESHOLD (6)', async () => {
    repo.recordFailure.mockResolvedValue(6);
    await refresh();
    expect(notifications.notifyNotAvailable).toHaveBeenCalledTimes(1);
    const [, reason, paused, failures] = notifications.notifyNotAvailable.mock.calls[0];
    expect(reason).toBe('site_maintenance');
    expect(paused).toBe(false);
    expect(failures).toBe(6);
  });
});

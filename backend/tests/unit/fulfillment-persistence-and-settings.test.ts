import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CANONICAL_SELECTOR_ARRAYS } from '../../src/utils/system/cache/SettingsCache';

const productRepositoryMock = {
  update: vi.fn().mockResolvedValue({}),
  updateStockStatus: vi.fn().mockResolvedValue(undefined),
};

const itemRepositoryMock = {
  updateImageIfMissingOrCorrupted: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../../src/models', () => ({
  productRepository: productRepositoryMock,
  itemRepository: itemRepositoryMock,
  priceHistoryRepository: { create: vi.fn(), getLatest: vi.fn() },
  stockHistoryRepository: { recordChange: vi.fn() },
  systemSettingsRepository: {
    getAll: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: {
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../src/utils/cache', async () => {
  const actual = await vi.importActual<typeof import('../../src/utils/system/cache/SettingsCache')>(
    '../../src/utils/system/cache/SettingsCache'
  );
  return {
    settingsCache: { clear: vi.fn() },
    configCache: { invalidate: vi.fn() },
    regionalMappingCache: { getLookupDomain: vi.fn().mockResolvedValue('example.com') },
    CANONICAL_SYSTEM_DEFAULTS: actual.CANONICAL_SYSTEM_DEFAULTS,
  };
});

const CLIENT = { query: vi.fn() } as never;

describe('issue #261: ProductPersistenceService fulfillment metadata updates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persists is_marketplace and is_online_only when they transition from false to true', async () => {
    const { ProductPersistenceService } = await import('../../src/services/domain/product/ProductPersistenceService');
    const service = new ProductPersistenceService();

    await (service as never as { updateMetadata: Function }).updateMetadata(
      CLIENT,
      10,
      1,
      {
        id: 10,
        name: 'Existing Product',
        image_url: 'https://cdn.example.com/img.jpg',
        is_marketplace: false,
        is_online_only: false,
        item_id: null,
      },
      {
        name: 'Existing Product',
        imageUrl: 'https://cdn.example.com/img.jpg',
        isMarketplace: true,
        isOnlineOnly: true,
      },
      'refresh'
    );

    expect(productRepositoryMock.update).toHaveBeenCalledWith(
      10,
      1,
      { is_marketplace: true, is_online_only: true },
      CLIENT
    );
  });

  it('clears flags when a listing transitions back to 1P / in-store', async () => {
    const { ProductPersistenceService } = await import('../../src/services/domain/product/ProductPersistenceService');
    const service = new ProductPersistenceService();

    await (service as never as { updateMetadata: Function }).updateMetadata(
      CLIENT,
      10,
      1,
      {
        id: 10,
        name: 'Existing Product',
        image_url: 'https://cdn.example.com/img.jpg',
        is_marketplace: true,
        is_online_only: true,
        item_id: null,
      },
      {
        name: 'Existing Product',
        imageUrl: 'https://cdn.example.com/img.jpg',
        isMarketplace: false,
        isOnlineOnly: false,
      },
      'refresh'
    );

    expect(productRepositoryMock.update).toHaveBeenCalledWith(
      10,
      1,
      { is_marketplace: false, is_online_only: false },
      CLIENT
    );
  });

  it('preserves existing flags when scrapedData leaves them undefined (e.g. failed/blocked scrape)', async () => {
    const { ProductPersistenceService } = await import('../../src/services/domain/product/ProductPersistenceService');
    const service = new ProductPersistenceService();

    await (service as never as { updateMetadata: Function }).updateMetadata(
      CLIENT,
      10,
      1,
      {
        id: 10,
        name: 'Existing Product',
        image_url: 'https://cdn.example.com/img.jpg',
        is_marketplace: true,
        is_online_only: true,
        item_id: null,
      },
      {
        name: 'Existing Product',
        imageUrl: 'https://cdn.example.com/img.jpg',
      },
      'refresh'
    );

    expect(productRepositoryMock.update).not.toHaveBeenCalled();
  });
});

describe('issue #261: SystemSettingsService fulfillment negation phrases', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows updating generic_fulfillment_negation_phrases and resetting phrases scope to defaults', async () => {
    const { systemSettingsRepository } = await import('../../src/models');
    const { SystemSettingsService } = await import('../../src/services/domain/system/settings/system');
    const service = new SystemSettingsService();

    const customPayload = JSON.stringify(['retrait magasin indisponible']);
    await service.updateSettings({ generic_fulfillment_negation_phrases: customPayload }, 1);

    expect(systemSettingsRepository.set).toHaveBeenCalledWith(
      'generic_fulfillment_negation_phrases',
      customPayload
    );

    vi.clearAllMocks();
    (systemSettingsRepository.getAll as any).mockResolvedValue({
      generic_fulfillment_negation_phrases: customPayload,
    });

    await service.resetToDefaults('phrases', 1);

    expect(systemSettingsRepository.set).toHaveBeenCalledWith(
      'generic_fulfillment_negation_phrases',
      JSON.stringify(CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases)
    );
  });
});

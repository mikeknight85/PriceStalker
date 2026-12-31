import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * `retailer_configs.price_source` accepts only a registered provider id, or
 * nothing (issue #352). An unknown id would be stored and then ignored by
 * every scrape, which looks like a working setting that does nothing.
 */

const upsert = vi.hoisted(() => vi.fn(async (config: Record<string, unknown>) => ({ ...config, name: 'Amazon', active: true })));

vi.mock('../../src/models', () => ({
  retailerRepository: { upsert, markAdminManaged: async () => {} },
}));

vi.mock('../../src/utils/cache', () => ({
  configCache: { invalidate: () => {} },
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

import { RetailerMutationService } from '../../src/services/domain/retailer/RetailerMutationService';

const service = new RetailerMutationService({} as never);

describe('retailer price_source validation', () => {
  beforeEach(() => upsert.mockClear());

  it('saves a registered source', async () => {
    await service.upsertRetailer({ domain: 'amazon.com', price_source: 'asin' });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ price_source: 'asin' }));
  });

  it('saves "none" as null or empty', async () => {
    await service.upsertRetailer({ domain: 'amazon.com', price_source: null });
    await service.upsertRetailer({ domain: 'amazon.com', price_source: '' });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it('leaves the source alone when the payload does not mention it', async () => {
    await service.upsertRetailer({ domain: 'amazon.com', name: 'Amazon' });
    expect(upsert.mock.calls[0][0]).not.toHaveProperty('price_source');
  });

  it('refuses an unknown source with a 400', async () => {
    await expect(service.upsertRetailer({ domain: 'amazon.com', price_source: 'scraperapi' }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });
});

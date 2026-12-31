import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Price-source API keys are write-only over the API (issue #352): the admin
 * endpoints report `has_api_key`, and the general settings endpoint never
 * carries the keys although they share `system_settings` with it.
 */

const store = vi.hoisted(() => new Map<string, string>());
const clearCache = vi.hoisted(() => vi.fn());

vi.mock('../../src/models', () => ({
  systemSettingsRepository: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => { store.set(key, value); },
    remove: async (key: string) => { store.delete(key); },
    getAll: async () => Object.fromEntries(store),
  },
}));

vi.mock('../../src/utils/cache', () => ({
  settingsCache: { clear: clearCache },
  CANONICAL_SYSTEM_DEFAULTS: {},
}));

vi.mock('../../src/utils/system/logger', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

import { PriceSourceSettingsService } from '../../src/services/domain/system/settings/price-sources';
import { SystemSettingsService, withoutPriceSourceKeys } from '../../src/services/domain/system/settings/system';
import { isPriceSourcePaused, recordPriceSourceError } from '../../src/services/scraper/sources';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const service = new PriceSourceSettingsService();

describe('price-source keys are write-only', () => {
  beforeEach(() => {
    store.clear();
    clearCache.mockClear();
    store.set('debug_page_enabled', 'true');
  });

  it('lists every source with has_api_key and never the key', async () => {
    store.set('price_source_asin_api_key', 'secret-asin');
    const views = await service.list();

    expect(views.map(v => [v.id, v.has_api_key])).toEqual([['asin', true]]);
    expect(JSON.stringify(views)).not.toContain('secret-asin');
  });

  it('sets, keeps and removes a key with the three-state contract', async () => {
    let views = await service.setApiKey('asin', '  secret-asin  ', 1);
    expect(store.get('price_source_asin_api_key')).toBe('secret-asin');
    expect(views.find(v => v.id === 'asin')?.has_api_key).toBe(true);
    expect(JSON.stringify(views)).not.toContain('secret-asin');
    expect(clearCache).toHaveBeenCalledTimes(1);

    // undefined leaves it alone
    views = await service.setApiKey('asin', undefined, 1);
    expect(store.get('price_source_asin_api_key')).toBe('secret-asin');
    expect(clearCache).toHaveBeenCalledTimes(1);

    // '' and null both remove it
    await service.setApiKey('asin', '', 1);
    expect(store.has('price_source_asin_api_key')).toBe(false);
    store.set('price_source_asin_api_key', 'again');
    views = await service.setApiKey('asin', null, 1);
    expect(store.has('price_source_asin_api_key')).toBe(false);
    expect(views.find(v => v.id === 'asin')?.has_api_key).toBe(false);
  });

  it('shows the last error next to the key, and forgets it when the key changes', async () => {
    store.set('price_source_asin_api_key', 'secret-asin');
    recordPriceSourceError('asin', { response: { status: 401, data: { error: { code: 'unauthorized', message: 'secret-asin is wrong' } } } }, NOW);

    const [view] = await service.list();
    expect(view.last_error).toEqual({ message: 'HTTP 401 unauthorized', at: '2026-12-31T12:00:00.000Z', paused_until: '2026-12-31T13:00:00.000Z' });
    expect(view.data_notice).toContain('ASIN');
    expect(isPriceSourcePaused('asin', NOW)).toBe(true);

    const [saved] = await service.setApiKey('asin', 'secret-new', 1);
    expect(saved.last_error).toBeNull();
    expect(isPriceSourcePaused('asin', NOW)).toBe(false);
  });

  it('refuses unknown sources and non-string keys', async () => {
    await expect(service.setApiKey('nope', 'x', 1)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.setApiKey('asin', 42, 1)).rejects.toMatchObject({ statusCode: 400 });
    expect(store.has('price_source_nope_api_key')).toBe(false);
  });

  it('keeps the keys out of the general settings responses', async () => {
    store.set('price_source_asin_api_key', 'secret-asin');

    const settingsService = new SystemSettingsService();
    const read = await settingsService.getSettings();
    expect(read.debug_page_enabled).toBe('true');
    expect(Object.keys(read).some(k => k.startsWith('price_source_'))).toBe(false);

    const written = await settingsService.updateSettings({ debug_page_enabled: false }, 1);
    expect(JSON.stringify(written)).not.toContain('secret-');

    // A key cannot be written through the general endpoint either.
    await settingsService.updateSettings({ price_source_asin_api_key: 'overwritten' }, 1);
    expect(store.get('price_source_asin_api_key')).toBe('secret-asin');
  });

  it('filters only price-source keys', () => {
    expect(withoutPriceSourceKeys({ a: '1', price_source_asin_api_key: 'x', price_source_note: 'kept' }))
      .toEqual({ a: '1', price_source_note: 'kept' });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SearchService } from '../../src/services/domain/product/SearchService';
import { settingsCache } from '../../src/utils/cache';
import axios from 'axios';

/*
 * The mock lists `settingsCache`'s methods explicitly, so a method added to the
 * real cache is `undefined` here and the service fails with "is not a function"
 * -- which surfaces as whatever assertion ran first, not as a missing mock.
 * `getSearXNGEngines` (#287) arrived that way: this test and that change were
 * developed in parallel, so neither branch's CI could see it.
 *
 * Defaulted to null, the real signature's "no engines configured", so the
 * tests that do not care about engines need say nothing about them.
 */
vi.mock('../../src/utils/cache', () => ({
  settingsCache: {
    isSearXNGEnabled: vi.fn(),
    getSearXNGUrl: vi.fn(),
    getSearXNGEngines: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('axios');

vi.mock('../../src/services/domain/retailer/RetailerQueryService', () => {
  return {
    RetailerQueryService: class {
      getRetailerForUrl = vi.fn().mockImplementation(async (url: string) => {
        if (url.includes('supported.test')) {
          return { id: 1, domain: 'supported.test' };
        }
        return null;
      });
    },
  };
});

describe('SearchService', () => {
  let searchService: SearchService;

  beforeEach(() => {
    vi.clearAllMocks();
    searchService = new SearchService();
  });

  it('throws an error when SearXNG is disabled in system settings', async () => {
    vi.mocked(settingsCache.isSearXNGEnabled).mockResolvedValueOnce(false);
    vi.mocked(settingsCache.getSearXNGUrl).mockResolvedValueOnce('http://searxng.test');

    await expect(searchService.search('keyboard')).rejects.toThrow(
      'SearXNG search is disabled or not configured in System Settings'
    );
  });

  it('throws an error when SearXNG URL is not configured', async () => {
    vi.mocked(settingsCache.isSearXNGEnabled).mockResolvedValueOnce(true);
    vi.mocked(settingsCache.getSearXNGUrl).mockResolvedValueOnce(null);

    await expect(searchService.search('keyboard')).rejects.toThrow(
      'SearXNG search is disabled or not configured in System Settings'
    );
  });

  it('executes search against SearXNG and enriches results with retailer support status', async () => {
    vi.mocked(settingsCache.isSearXNGEnabled).mockResolvedValueOnce(true);
    vi.mocked(settingsCache.getSearXNGUrl).mockResolvedValueOnce('http://searxng.test');

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: {
        results: [
          {
            title: 'Mechanical Keyboard - Supported Store',
            url: 'https://www.supported.test/product/123',
            content: 'In stock now',
          },
          {
            title: 'Random Item',
            url: 'https://otherstore.test/item/456',
            content: 'Description',
          },
        ],
      },
    });

    const results = await searchService.search('keyboard');
    expect(results).toHaveLength(2);

    /*
     * No `engines` parameter. The list used to be hardcoded to
     * 'google,bing,duckduckgo' here; it is now configurable (#287) and defaults
     * to unset, which means "send no engines and let the SearXNG instance use
     * the engines its own settings.yml enables". Forwarding a fixed list was
     * also a way to get nothing back, since none of the three has to be enabled
     * on the instance being queried.
     *
     * Asserted as an exact object so an engines parameter creeping back in
     * fails here rather than quietly narrowing every user's search.
     */
    expect(axios.get).toHaveBeenCalledWith('http://searxng.test/search', {
      params: {
        q: 'keyboard',
        format: 'json',
      },
      timeout: 10000,
    });

    const supported = results.find(r => r.domain === 'supported.test');
    expect(supported).toBeDefined();
    expect(supported?.isSupported).toBe(true);

    const unsupported = results.find(r => r.domain === 'otherstore.test');
    expect(unsupported).toBeDefined();
    expect(unsupported?.isSupported).toBe(false);
  });

  it('forwards a configured engine list and sends none when it is unset', async () => {
    vi.mocked(settingsCache.isSearXNGEnabled).mockResolvedValue(true);
    vi.mocked(settingsCache.getSearXNGUrl).mockResolvedValue('http://searxng.test');
    vi.mocked(axios.get).mockResolvedValue({ data: { results: [] } });

    vi.mocked(settingsCache.getSearXNGEngines).mockResolvedValueOnce('brave,startpage');
    await searchService.search('keyboard');
    expect(vi.mocked(axios.get).mock.calls.at(-1)?.[1]?.params).toEqual({
      q: 'keyboard',
      format: 'json',
      engines: 'brave,startpage',
    });

    // Whitespace-only is "unset", not an engine named ''. The serialiser
    // normalises on write, but a value already in the database predates it.
    vi.mocked(settingsCache.getSearXNGEngines).mockResolvedValueOnce('   ');
    await searchService.search('keyboard');
    expect(vi.mocked(axios.get).mock.calls.at(-1)?.[1]?.params).toEqual({
      q: 'keyboard',
      format: 'json',
    });
  });

  it('handles ECONNABORTED network timeout with descriptive error', async () => {
    vi.mocked(settingsCache.isSearXNGEnabled).mockResolvedValueOnce(true);
    vi.mocked(settingsCache.getSearXNGUrl).mockResolvedValueOnce('http://searxng.test');

    const timeoutError: any = new Error('timeout exceeded');
    timeoutError.code = 'ECONNABORTED';
    vi.mocked(axios.get).mockRejectedValueOnce(timeoutError);

    await expect(searchService.search('keyboard')).rejects.toThrow(
      'SearXNG search timed out. Please check your network or SearXNG instance.'
    );
  });
});

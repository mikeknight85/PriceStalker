import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';

/** The browser scraper's master switch and its connection test (issue #306). */
const stored = vi.hoisted(() => ({ settings: {} as Record<string, string> }));
vi.mock('../../src/models', () => ({ systemSettingsRepository: { getAll: async () => stored.settings } }));

import { settingsCache } from '../../src/utils/system/cache/SettingsCache';
import { fetchBrowserHtml } from '../../src/services/scraper/transport/browser';
import { acquireRemoteHtml } from '../../src/services/scraper/acquisition/remote';
import { handleAcquisitionFallback } from '../../src/services/scraper/acquisition/fallback';
import { browserScraperBaseUrl, testBrowserScraper } from '../../src/services/domain/system/browser-scraper-probe';

const URL_SET = { remote_scraper_url: 'http://scraper:5100/scrape' };

beforeEach(() => {
  vi.restoreAllMocks();
  settingsCache.clear();
});

describe('the master switch', () => {
  it.each([
    ['on', { ...URL_SET, browser_scraper_enabled: 'true' }, URL_SET.remote_scraper_url],
    ['never stored', URL_SET, URL_SET.remote_scraper_url],
    ['off', { ...URL_SET, browser_scraper_enabled: 'false' }, null],
    ['on without a URL', { browser_scraper_enabled: 'true' }, null],
  ])('%s', async (_what, settings: Record<string, string>, url) => {
    stored.settings = settings;
    expect(await settingsCache.getRemoteScraperUrl()).toBe(url);
  });

  it('keeps every caller from reaching the scraper, and the trace says why', async () => {
    stored.settings = { ...URL_SET, browser_scraper_enabled: 'false' };
    const post = vi.spyOn(axios, 'post');
    const extractionSteps: string[] = [];
    const page = { url: 'https://shop.example/p/1', domain: 'shop.example', extractionSteps };
    expect(await acquireRemoteHtml(page)).toBeNull();
    expect(await handleAcquisitionFallback({ ...page, challengeReason: 'Cloudflare Challenge' })).toBeNull();
    expect(await fetchBrowserHtml(page.url)).toBe('');
    expect(post).not.toHaveBeenCalled();
    expect(extractionSteps.join('\n')).toContain('switched off for the whole system');
  });
});

describe('the connection test', () => {
  it.each(['http://scraper:5100', 'http://scraper:5100/', 'http://scraper:5100/scrape', ' http://scraper:5100/scrape/ '])(
    'finds the service behind %s', url => expect(browserScraperBaseUrl(url)).toBe('http://scraper:5100')
  );

  it('reports the browsers in use', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ data: { status: 'ok', pool: { activeSessions: 1, maxBrowsers: 3 } } });
    expect(await testBrowserScraper(URL_SET.remote_scraper_url)).toEqual({
      success: true, message: 'Connected to the Browser Scraper. 1 of 3 browsers in use.',
    });
    expect(get).toHaveBeenCalledWith('http://scraper:5100/health', { timeout: 5000 });
  });

  it('does not take any web server for the scraper', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ data: '<html>hello</html>' });
    expect(await testBrowserScraper('http://nas.local')).toMatchObject({ success: false });
  });

  it('does not repeat the address in an error', async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(new axios.AxiosError('connect ECONNREFUSED 10.0.0.5:5100', 'ECONNREFUSED'));
    expect(await testBrowserScraper('http://10.0.0.5:5100')).toEqual({
      success: false, error: 'The Browser Scraper did not answer (connection refused).',
    });
  });
});

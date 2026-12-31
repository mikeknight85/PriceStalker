import { describe, expect, it } from 'vitest';
import { browserScraperState, describeUnusableBrowser } from './browserScraperState';

const url = { remote_scraper_url: 'http://scraper:5100' };

describe('browserScraperState', () => {
  it.each([
    [undefined, 'unknown'],
    [{}, 'unknown'],
    [url, 'ready'],
    [{ ...url, browser_scraper_enabled: 'true' }, 'ready'],
    [{ ...url, browser_scraper_enabled: 'false' }, 'off'],
    [{ ...url, browser_scraper_enabled: false }, 'off'],
    [{ remote_scraper_url: ' ', browser_scraper_enabled: true }, 'no_url'],
  ])('%o is %s', (settings, state) => expect(browserScraperState(settings)).toBe(state));
});

describe('describeUnusableBrowser', () => {
  it('warns only retailers that use the browser', () => {
    expect(describeUnusableBrowser('off', { use_browser_scraper: true })).toContain('switched off for the whole system');
    expect(describeUnusableBrowser('off', { browser_stock_mode: 'learned' })).toContain('stock');
    expect(describeUnusableBrowser('no_url', { use_browser_scraper: true })).toContain('No Browser Scraper URL');
    expect(describeUnusableBrowser('off', { browser_stock_mode: 'off' })).toBeNull();
    expect(describeUnusableBrowser('ready', { use_browser_scraper: true })).toBeNull();
    expect(describeUnusableBrowser('unknown', { use_browser_scraper: true })).toBeNull();
  });
});

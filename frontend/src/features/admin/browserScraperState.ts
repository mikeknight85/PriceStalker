import type { RetailerConfig, SystemSettings } from '../../types/api';

type Settings = Pick<SystemSettings, 'browser_scraper_enabled' | 'remote_scraper_url'>;

/** The master switch. Only a stored "false" is off, as in the backend. */
export const isBrowserScraperOn = (settings?: Settings | null): boolean =>
  settings?.browser_scraper_enabled !== false && settings?.browser_scraper_enabled !== 'false';

export type BrowserScraperState = 'ready' | 'off' | 'no_url' | 'unknown';

/** `unknown` until the settings have loaded, so that nothing warns too early. */
export function browserScraperState(settings?: Settings | null): BrowserScraperState {
  if (!settings || Object.keys(settings).length === 0) return 'unknown';
  if (!isBrowserScraperOn(settings)) return 'off';
  return settings.remote_scraper_url?.trim() ? 'ready' : 'no_url';
}

/** What it means for a retailer that the browser scraper cannot be used. Null: nothing. */
export function describeUnusableBrowser(
  state: BrowserScraperState,
  retailer: Partial<Pick<RetailerConfig, 'use_browser_scraper' | 'browser_stock_mode'>>
): string | null {
  if (state !== 'off' && state !== 'no_url') return null;
  const why = state === 'off'
    ? 'The Browser Scraper is switched off for the whole system'
    : 'No Browser Scraper URL is set for this system';
  if (retailer.use_browser_scraper) {
    return state === 'off'
      ? `${why}. This retailer is read over plain HTTP for now. If that fails, its products keep their last price and stock.`
      : `${why}. This retailer is read over plain HTTP instead.`;
  }
  if (retailer.browser_stock_mode === 'on' || retailer.browser_stock_mode === 'learned') {
    return `${why}. The stock of this retailer cannot be read from the browser.`;
  }
  return null;
}

import type { StockStatus } from './scraper';

/**
 * Whether the browser scraper is asked for the stock status when HTTP alone does
 * not show one (issue #391). `learned` is the system's own decision and the only
 * value it may clear; `on` and `off` are an admin's. Null: off, may be learned.
 */
export const BROWSER_STOCK_MODES = ['learned', 'on', 'off'] as const;
export type BrowserStockMode = (typeof BROWSER_STOCK_MODES)[number];

/** Sent with a scrape that may ask the browser for the stock status. */
export interface BrowserStockRequest {
  /** When this listing's last browser pass for stock ran. */
  lastPassAt?: Date | string | null;
  /** The user asked for this check, so the gap between passes does not apply. */
  manual?: boolean;
  storedStatus?: StockStatus | null;
}

/** What a scrape that read the page has to say about browser passes. */
export interface BrowserStockResult {
  /** Whether this retailer uses them. False: a status only they could see is no longer kept up. */
  active: boolean;
  /** Set when a pass ran, whatever came of it. */
  passedAt?: Date;
  /** True when `stockStatus` is what the pass found. */
  found: boolean;
}

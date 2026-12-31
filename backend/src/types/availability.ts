/**
 * Why a product could not be reached, recorded on the product itself.
 *
 * The distinction that matters is **definitive vs transient**, because the two
 * deserve opposite treatment: a page that is genuinely gone should stop being
 * checked and the user told, while a retailer having a bad afternoon should be
 * retried and nobody woken up.
 *
 * Before this existed, a scrape failure was either a `not_available` status with
 * a hardcoded "404/410" reason in the notification history regardless of the
 * actual cause, or -- for every network-shaped failure -- silence: the previous
 * status was kept, nothing was counted, and nothing was recorded.
 */
export type UnavailableReason =
  // --- Definitive: the page itself is gone. Pause and notify after a streak.
  | 'http_404'
  | 'http_410'
  | 'redirected_to_error_page'
  | 'soft_404_title'
  | 'soft_404_noindex'
  | 'soft_404_element'
  // --- Transient: the page may well be fine; we could not see it.
  | 'site_timeout'
  | 'dns_failure'
  | 'connection_failure'
  | 'remote_scraper_failure'
  | 'browser_scraper_disabled'
  | 'bot_or_challenge'
  | 'site_maintenance'
  // The page was read, but not the option being tracked. Counted like a failed
  // check so the user hears about it, and never recorded as a price or status.
  | 'variant_extraction_failed'
  | 'variant_not_found'
  | 'variant_choice_needed'
  | 'unknown_scrape_failure';

const DEFINITIVE: ReadonlySet<UnavailableReason> = new Set<UnavailableReason>([
  'http_404',
  'http_410',
  'redirected_to_error_page',
  'soft_404_title',
  'soft_404_noindex',
  'soft_404_element',
]);

/**
 * True when the evidence is about the product page rather than about our ability
 * to fetch it. Only these advance the page-gone streak toward pausing.
 */
export function isDefinitiveUnavailable(reason: UnavailableReason | null | undefined): boolean {
  return !!reason && DEFINITIVE.has(reason);
}

/** Wording for notifications and the UI. Written for a person, not a log. */
const DESCRIPTIONS: Record<UnavailableReason, string> = {
  http_404: 'The product page returned 404 Not Found',
  http_410: 'The product page returned 410 Gone',
  redirected_to_error_page: 'The product URL redirected to an error or home page',
  soft_404_title: 'The page title indicates the product no longer exists',
  soft_404_noindex: 'The page asks not to be indexed and has no product details',
  soft_404_element: 'The page shows a "not found" message',
  site_timeout: 'The retailer did not respond in time',
  dns_failure: 'The retailer’s domain could not be resolved',
  connection_failure: 'The connection to the retailer failed',
  remote_scraper_failure: 'The browser scraper could not fetch the page',
  browser_scraper_disabled: 'This shop needs the Browser Scraper, which is switched off for the whole system. The last known price and stock are kept',
  bot_or_challenge: 'The retailer served a bot check instead of the product page',
  site_maintenance: "The retailer's website is temporarily down or under maintenance",
  variant_extraction_failed: 'The options on the product page could not be read',
  variant_not_found: 'The option you track is no longer listed on the page. Use Troubleshoot Price to choose one',
  variant_choice_needed: 'The page sells several options at different prices. Use Troubleshoot Price to choose which one to track',
  unknown_scrape_failure: 'The page could not be read',
};

export function describeUnavailableReason(reason: UnavailableReason | null | undefined): string {
  if (!reason) return 'Unknown';
  return DESCRIPTIONS[reason] ?? 'The page could not be read';
}

/**
 * Classifies a transport-layer error.
 *
 * Node and axios report these through a mix of `code`, `errno` and message text
 * depending on which layer failed, so this checks all three rather than trusting
 * any one of them.
 */
export function classifyTransportError(error: unknown): UnavailableReason {
  const err = error as {
    name?: string;
    code?: string;
    errno?: string;
    message?: string;
    response?: { status?: number };
  };
  const code = String(err?.code || err?.errno || '').toUpperCase();
  const message = String(err?.message || '').toLowerCase();

  if (message.includes('browser scraper') || message.includes('remote scraper')) {
    return 'remote_scraper_failure';
  }
  if (err?.name === 'SiteMaintenanceError') {
    return 'site_maintenance';
  }
  const status = err?.response?.status;
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (typeof status === 'number' && status >= 520 && status <= 526)
  ) {
    return 'site_maintenance';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || message.includes('getaddrinfo')) {
    return 'dns_failure';
  }
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || message.includes('timeout')) {
    return 'site_timeout';
  }
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return 'connection_failure';
  }
  return 'unknown_scrape_failure';
}

/**
 * Why a page that *was* read left the stock status unknown (issue #391).
 *
 * Stored in the same `products.unavailable_reason` column as the codes above,
 * because the two can never both apply: those say the page could not be read,
 * these need it to have been. They are kept out of `UnavailableReason` so that
 * nothing can mistake them for a failed scrape and count or notify on one.
 *
 * - `stock_not_found`: nothing on the page mentioned stock.
 * - `stock_unrecognised`: the page stated a status we could not interpret.
 */
export type StockUnknownReason = 'stock_not_found' | 'stock_unrecognised';

export function isStockUnknownReason(reason: string | null | undefined): reason is StockUnknownReason {
  return reason === 'stock_not_found' || reason === 'stock_unrecognised';
}

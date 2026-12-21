import type { StockStatus } from '../../../types/scraper';

/**
 * Optional price sources (issue #352).
 *
 * A price source is a third-party API that can answer "what does this listing
 * cost right now" without reading the retailer's page. It is configured per
 * retailer (`retailer_configs.price_source`) and needs an instance-wide API key
 * (`system_settings`, write-only over the API). Without both, nothing runs.
 *
 * Its answer never decides the price on its own. The orchestration turns it
 * into one more `PriceCandidate` (method `price-source`) that goes through
 * `findPriceConsensus`, the saved preference and the out-of-stock guardrails
 * like any candidate read from the page.
 */
export interface PriceSourceQuote {
  /** The price to offer as a candidate, or null when the source has no offer. */
  price: number | null;
  /** ISO 4217 code. A quote without one is not turned into a candidate. */
  currency: string | null;
  name?: string | null;
  imageUrl?: string | null;
  /** `unknown` when the source cannot tell; the page then decides alone. */
  stockStatus: StockStatus;
  /** When the source last read the retailer, if it says. */
  observedAt?: string | null;
  /** One line for the scrape trace: which figure was chosen and why. */
  detail: string;
}

export interface PriceSourceRequest {
  url: string;
  apiKey: string;
  timeoutMs: number;
}

export interface PriceSourceProvider {
  /** Stored in `retailer_configs.price_source` and in the key's settings name. */
  readonly id: string;
  /** Shown in Admin. */
  readonly label: string;
  /** The retailer it covers, for the Admin hint. */
  readonly retailer: string;
  /** Where an admin gets a key. */
  readonly website: string;

  /**
   * Whether this provider can identify the listing behind a URL (an ASIN in an
   * Amazon link, an item ID in a Walmart link). Pure: no network.
   */
  supportsUrl(url: string): boolean;

  /**
   * Asks the API for the listing. Resolves to null when the API has nothing
   * usable for this listing; throws on transport or API errors, which the
   * caller records in the trace and treats as "no candidate".
   */
  fetchQuote(request: PriceSourceRequest): Promise<PriceSourceQuote | null>;
}

/** What Admin shows for one provider. The key itself never leaves the server. */
export interface PriceSourceAdminView {
  id: string;
  label: string;
  retailer: string;
  website: string;
  has_api_key: boolean;
}

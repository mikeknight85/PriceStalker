import { ParsedPrice } from '../utils/scraping/priceParser';
import type { StockUnknownReason, UnavailableReason } from './availability';
import type { BrowserStockResult } from './browser-stock';
import type { ExtractedVariant, VariantChoice, VariantExtractionMode, VariantIdentity } from './variants';

export type StockStatus = 'in_stock' | 'out_of_stock' | 'pre_order' | 'not_available' | 'member_only' | 'unknown';
export type AIStatus = 'verified' | 'corrected' | 'confirmed' | null;

export interface ExtractionCandidate {
  value?: string | number | null;
  method: string;
  selector?: string;
  context?: string;
  confidence: number;
}

export interface PriceCandidate extends ExtractionCandidate {
  price: number;
  currency: string;
  /** Set when the price belongs to one option of the page; stored if the user picks it. */
  variant?: VariantIdentity & { stock_status: StockStatus | null };
}

export interface ScrapedProduct {
  name: string | null;
  retailerName?: string | null;
  price: ParsedPrice | null;
  memberPrice?: ParsedPrice | null;
  originalPrice?: ParsedPrice | null;
  imageUrl: string | null;
  url: string;
  stockStatus: StockStatus;
  aiStatus: AIStatus;
  isMarketplace?: boolean;
  isOnlineOnly?: boolean;
  html?: string;
}

/**
 * Why a scrape produced no usable price. The log already knew this; the caller
 * did not, so an add failed with a flat "Could not extract price" no matter
 * whether the retailer served a CAPTCHA, the page was gone, or auto-mapping
 * rejected the config it generated.
 */
export type ScrapeFailureReason =
  | 'bot_challenge'
  | 'page_unavailable'
  | 'site_maintenance'
  | 'auto_map_rejected'
  | 'browser_scraper_failed'
  | 'browser_scraper_disabled'
  | 'no_variants_found'
  | 'variant_not_found'
  | 'variant_choice_needed'
  | 'no_price_found';

/**
 * What came of asking the browser for a page that HTTP returned without a price
 * and that looks like it needs JavaScript (issue #306). Only set while adding.
 */
export type BrowserRenderOutcome =
  /** It showed the price. */
  | 'found'
  /** Not asked, because the master switch is off, there is no URL, ... */
  | 'switched_off'
  | 'no_url'
  /** ... an admin stopped retailers from being updated automatically, ... */
  | 'updates_disabled'
  /** ... or the retailer is set up already, and the flag is for all its products. */
  | 'configured_retailer'
  /** Asked, without success. */
  | 'failed'
  | 'blocked'
  | 'no_price'
  | 'other_page';

export type ReviewReason = 'no_consensus' | 'ai_correction' | 'oos_guardrail' | 'manual_rescan' | 'first_scan' | 'missing_currency' | 'multiple_options';

export interface ScrapedProductWithVoting extends ScrapedProduct {
  priceCandidates: PriceCandidate[];
  nameCandidates?: ExtractionCandidate[];
  imageCandidates?: ExtractionCandidate[];
  retailerNameCandidates?: ExtractionCandidate[];
  stockCandidates?: ExtractionCandidate[];
  extractionSteps?: string[];
  needsReview: boolean;
  selectedMethod?: string;
  reviewReason?: ReviewReason;
  // Flags learned during acquisition (e.g. the page only rendered via the
  // browser scraper, or required an HTTP/browser proxy), persisted to the
  // retailer config on save.
  learnedFlags?: {
    use_browser_scraper?: boolean;
    use_impersonated_http?: boolean;
    use_proxy_http?: boolean;
    use_proxy_browser?: boolean;
  };
  browserRender?: BrowserRenderOutcome;
  /** Set only when the scrape produced no usable price. */
  failureReason?: ScrapeFailureReason;
  /** Free-text detail for the reason, e.g. which challenge was detected. */
  failureDetail?: string;
  /**
   * Why the page could not be read, when it could not be. Distinguishes a page
   * that is genuinely gone from one we merely failed to fetch -- the two get
   * opposite treatment during a refresh.
   */
  unavailableReason?: UnavailableReason;
  /**
   * The id of the price source (issue #352), when its price won without the user
   * having picked that method. It can be another kind of price than the page's,
   * so it is recorded as such and only ever compared with its own kind.
   *
   * With `unavailableReason` also set, the page was not read at all.
   */
  priceSourceOnly?: string;
  /** The user picked `selectedMethod` in the price dialog. */
  methodPickedByUser?: boolean;
  /** Set by stock extraction when it leaves `stockStatus` unknown. */
  stockUnknownReason?: StockUnknownReason;
  /** Undefined when the scrape did not get as far as deciding about a browser pass for stock. */
  browserStock?: BrowserStockResult;
  /** The price dialog's word for whether its `stockStatus` was read by a browser pass. */
  stockFromBrowser?: boolean;
  discoveredVariants?: ExtractedVariant[];
  variantStrategy?: VariantExtractionMode;
  /** Which variant this scrape is about, and who decided it. */
  variantChoice?: VariantChoice;
}

export type ExtractionMethod = 'json-ld' | 'schema-microdata' | 'site-specific' | 'generic-css' | 'custom-css' | 'custom-regex' | 'ai' | 'generic' | 'deal-price' | 'member-price' | 'pre-order-price' | 'original-price' | 'variant' | 'price-source';

export type SelectorDiagnosticCategory =
  | 'price'
  | 'deal-price'
  | 'member-price'
  | 'original-price'
  | 'pre-order-price'
  | 'name'
  | 'retailer'
  | 'image'
  | 'stock'
  | 'exclusion';

export type SelectorDiagnosticStatus =
  | 'winner'
  | 'matched'
  | 'parse_failed'
  | 'pruned'
  | 'no_match'
  | 'invalid';

export type SelectorTier = 'retailer' | 'default' | 'override' | 'json-ld';

export interface SelectorHealthStats {
  match_count: number;
  consecutive_failures: number;
  last_matched_at: string | null;
}

export interface SelectorDiagnosticEntry {
  category: SelectorDiagnosticCategory;
  selector: string;
  tier: SelectorTier;
  status: SelectorDiagnosticStatus;
  rawMatchCount: number;
  denoisedMatchCount: number;
  sampleValues: string[];
  parsedValues?: string[];
  reason?: string;
  health?: SelectorHealthStats;
}

export interface SingleSelectorEvalResult {
  selector: string;
  engine: string;
  method: string;
  rawMatchCount: number;
  denoisedMatchCount: number;
  prunedReason?: string;
  error: string | null;
  matches: Array<{
    value: string | null;
    status?: string | null;
    parsedPrice?: { price: number; currency: string } | null;
  }>;
}

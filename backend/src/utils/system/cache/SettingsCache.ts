import { logger } from '../logger';
import type { AISettings } from '../../../models/types/system';
import type { UrlCanonicalRule } from '../../scraping/urlHelper';
import { CANONICAL_USER_AGENT } from '../user-agent-constants';

/**
 * Canonical array defaults for extraction selectors and phrases.
 * Used as the single source of truth across system settings cache,
 * reset-to-defaults actions, and database migrations.
 */
export const CANONICAL_SELECTOR_ARRAYS: Record<string, string[]> = {
  generic_price_selectors: [
    'meta[itemprop="lowPrice"]::attr(content)',
    '[itemprop="lowPrice"]',
    '[itemprop="price"]',
    'meta[property="product:price:amount"]::attr(content)',
    'meta[property="og:price:amount"]::attr(content)',
    '[data-price-type="finalPrice"] .price',
    '[data-price]',
    '[data-price]::attr(data-price)',
    '[data-price-amount]',
    '[data-price-amount]::attr(data-price-amount)',
    '[data-product-price]',
    '[data-product-price]::attr(data-product-price)',
    '[data-test="price"]',
    '[data-test="product-price"]',
    '[data-test="current-price"]',
    '[data-automation-test-id*="price" i]',
    '[data-testid*="price" i]',
    '[data-test-id*="price" i]',
    '.price-item--sale',
    '.price-item--regular',
    '.woocommerce-Price-amount.amount',
    '.summary .price .amount',
    '.price-box .price',
    '.special-price .price',
    '.price',
    '.product-price',
    '.current-price',
    '.sale-price',
    '.final-price',
    '.offer-price',
    '#price',
    '[class*="price" i]'
  ],
  generic_deal_price_selectors: [
    '.price-item--sale',
    '.special-price .price',
    '.sale-price',
    '.deal-price',
    // "the final price after a discount" is the deal price by definition. Steam
    // names it this way on every discounted product and nothing else on the page
    // carries the figure a shopper actually pays: the standard-price selectors
    // reach `.discount_prices`, whose text concatenates both children into
    // "CHF 27.99CHF 16.79" and parses to the struck-through price, and
    // `[class*="original" i]` claims the other child. Without this the
    // pre-discount price won the vote two to one (issue #291).
    '.discount_final_price',
    '[class*="discount-final" i]'
  ],
  generic_member_price_selectors: [
    '.member-price',
    '.perks-price',
    '.club-price'
  ],
  generic_original_price_selectors: [
    '.rrp',
    '.was-price',
    '.price-item--regular',
    '.old-price',
    '[class*="original" i]',
    '[class*="rrp" i]',
    '[class*="was-price" i]',
    '[data-testid*="strikethrough-price"]'
  ],
  generic_pre_order_price_selectors: [
    '[class*="preorder-price" i]',
    '[class*="pre-order-price" i]',
    '[data-testid*="preorder-price" i]',
    '[data-testid*="pre-order-price" i]',
    '[id*="preorder-price" i]'
  ],
  generic_name_selectors: [
    'meta[property="og:title"]::attr(content)',
    'meta[name="twitter:title"]::attr(content)',
    '[itemprop="name"]',
    '[data-automation-test-id*="title" i]',
    '[data-automation-test-id*="name" i]',
    '[data-testid*="title" i]',
    '[data-testid*="name" i]',
    'h1[class*="product"]',
    'h1[class*="title"]',
    '.product-title',
    'h1'
  ],
  generic_retailer_name_selectors: [
    'meta[property="og:site_name"]::attr(content)',
    'meta[name="application-name"]::attr(content)',
    '.retailer-name',
    'a[class*="logo" i]::attr(aria-label)',
    'a[id*="logo" i]::attr(aria-label)'
  ],
  generic_image_selectors: [
    '[itemprop="image"]',
    'meta[property="og:image"]::attr(content)',
    'meta[name="twitter:image"]::attr(content)',
    'link[rel="preload"][as="image"]',
    '[data-automation-test-id*="image" i]',
    '[data-testid*="image" i]',
    '.product-image img',
    '.main-image img',
    '[data-zoom-image]',
    'img[class*="product" i]',
    '[class*="gallery" i] img',
    '[class*="media" i] img',
    '[class*="carousel" i] img',
    '[class*="slider" i] img',
    '.woocommerce-product-gallery__image img'
  ],
  generic_stock_selectors: [
    '[itemprop="availability"]',
    '.stock-status',
    '.availability',
    '[data-automation-test-id*="stock" i]',
    '[data-automation-test-id*="availability" i]',
    '[data-automation-test-id*="buy-box" i]',
    '[data-testid*="stock" i]',
    '[data-testid*="availability" i]',
    '[data-test-id*="stock" i]',
    '[data-test-id*="availability" i]',
    '[class*="stock-status" i]',
    '[class*="availability" i]'
  ],
  generic_exclusion_selectors: [
    '.site-wide-ad',
    // Recommendation and sponsored widgets only. These are pruned before
    // getPreservedElements() compiles, so a configured selector inside one cannot
    // be rescued -- which is why generic component classes such as
    // [class*="carousel"], [id*="bundle"] or [id*="accessory"] must never be
    // added here: product galleries and bundle listings legitimately use them.
    '[class*="recommendation" i]',
    '[class*="sponsored" i]',
    '[class*="similar-products" i]',
    '[class*="related-products" i]',
    '[id*="recommendations" i]',
    '[id*="similarities" i]',
    '#desktop-dp-sims_purchase-similarities-sims-feature',
    '#sp_detail',
    '#sp_detail2',
    '#rhf',
    '#huc-v2-subcart-feature-div'
  ],
  generic_ai_price_selectors: [
    '[class*="price" i]',
    '[class*="Price" i]',
    '[data-testid*="price" i]',
    '[data-automation*="price" i]',
    '[data-automation*="Price" i]',
    '[itemprop="price"]',
    '[data-price]',
    '[data-price]::attr(data-price)',
    '[data-price-amount]',
    '[data-price-amount]::attr(data-price-amount)',
    '[data-product-price]',
    '[data-product-price]::attr(data-product-price)'
  ],
  // These are the selectors used to gather *evidence* for AI auto-mapping. They
  // must stay at least as broad as generic_image_selectors (seeded by
  // 006_seed_generic_selectors), because the AI can only propose a selector for
  // an element it was shown. When this list was the narrower of the two, pages
  // whose image is matched by the broad `img[class*="product"]` were presented
  // to the AI only through narrow patterns, so it learned an over-specific
  // selector -- and site-specific selectors then outrank the generic one that
  // would have worked.
  generic_ai_image_selectors: [
    'link[rel="preload"][as="image"]',
    '[itemprop="image"]',
    'meta[property="og:image"]::attr(content)',
    'meta[name="twitter:image"]::attr(content)',
    'img#landingImage',
    'img#main-image',
    'img.main-image',
    'img.hero-image',
    'img[class*="product-image" i]',
    'img[class*="product__image" i]',
    'img[class*="product" i]',
    'img[class*="gallery" i]',
    'img[data-testid*="image" i]',
    '[data-automation-test-id*="image" i]',
    '[data-testid*="image" i]',
    '.product-image img',
    '.main-image img',
    '[data-zoom-image]',
    '[class*="gallery" i] img',
    '[class*="media" i] img',
    '[class*="carousel" i] img',
    '[class*="slider" i] img',
    '.woocommerce-product-gallery__image img'
  ],
  generic_in_stock_phrases: [
    'in stock', 'instock', 'add to cart', 'add to basket', 'add to bag',
    'buy now', 'available now', 'add to trolley', 'clearance', 'on sale',
    'special offer', 'limited stock', 'available', 'ready to ship',
    'dispatched within', 'dispatched from', 'auf lager', 'en stock'
  ],
  generic_out_of_stock_phrases: [
    // 'coming soon' is deliberately absent: it describes a release, not an
    // absence of stock, and it belongs to generic_pre_order_phrases, which
    // every code path consults first. Carrying it in both lists was harmless by
    // default but created an override hazard -- the two lists fall back to the
    // globals independently, so a retailer that narrowed its own
    // pre_order_phrases got the global out-of-stock reading instead, at higher
    // confidence, and out_of_stock nullifies the price (issue #316).
    'out of stock', 'sold out', 'currently unavailable', 'not available',
    'backorder', 'back-order', 'notify me when available',
    'unavailable', 'discontinued', 'nicht lieferbar',
    // Complete UI strings, deliberately not the fragments they contain. This list
    // is scanned against the whole document body and returns before the generic
    // in-stock check, so 'buying options' or 'other sellers on' would mark an
    // in-stock marketplace page out of stock (issue #236, #283).
    'see all buying options', 'available from these sellers'
  ],
  generic_pre_order_phrases: [
    // 'release date' is deliberately absent. It is a *label*, printed beside a
    // date on released and unreleased products alike -- Steam shows
    // "Release Date:" in the sidebar of every app page ever published. Because
    // this scan reads the whole targeted area and returns before the
    // add-to-cart check, matching it reported every Steam product, on sale and
    // buyable, as an unpriced pre-order (issue #291). Same failure mode as the
    // out-of-stock phrases documented in CLAUDE.md: a generic phrase must never
    // describe a page that is in stock.
    'pre-order', 'preorder', 'available starting', 'expected to ship',
    'pre-ordering', 'coming soon', 'vorbestellen'
  ],
  generic_fulfillment_negation_phrases: [
    'not available in store',
    'not available in stores',
    'not available in-store',
    'not available at your store',
    'not available for pickup',
    'not available for pick up',
    'not available for pick-up',
    'not available for store pickup',
    'not available for collection',
    'not available for click & collect',
    'not available for click and collect',
    'unavailable in store',
    'unavailable in stores',
    'unavailable in-store',
    'unavailable for pickup',
    'unavailable for store pickup',
    'unavailable for collection',
    'unavailable for click & collect',
    'unavailable for click and collect',
    'out of stock in store',
    'out of stock in stores',
    'out of stock in-store',
    'out of stock at your store',
    'out of stock for pickup',
    'out of stock for collection',
  ],
  generic_challenge_phrases: [
    'are you a robot',
    'just a moment',
    'access denied',
    'verify you are human',
    'pardon our interruption',
    'security check',
    'attention required',
    'access is temporarily restricted',
    'unusual activity',
    'access to this page has been denied',
    'press & hold',
    'press and hold',
    "sorry, we couldn't load this page right now"
  ]
};

/**
 * Canonical URL path rewrite rules (issue #289).
 *
 * Deliberately not part of `CANONICAL_SELECTOR_ARRAYS`: that object is typed
 * `Record<string, string[]>` and holds selectors and phrases, while these are
 * structured rules. It is published into `CANONICAL_SYSTEM_DEFAULTS` under its
 * own `system_settings` key below, so Reset to Defaults can restore it like
 * any other default.
 */
export const CANONICAL_URL_RULES: UrlCanonicalRule[] = [
    {
      domain_pattern: '(?:^|\\.)amazon\\..*',
      path_match: '(?:^|.*\\/)(?:dp|gp\\/product)\\/([A-Z0-9]{10})(?:\\/.*)?$',
      path_replacement: '/dp/$1',
      description: 'Amazon ASIN canonicalizer'
    },
    {
      domain_pattern: '(?:^|\\.)ebay\\..*',
      path_match: '^/itm/(?:.+/)?([0-9]{10,14})(?:/.*)?$',
      path_replacement: '/itm/$1',
      description: 'eBay Item ID canonicalizer'
    },
    {
      domain_pattern: '(?:^|\\.)aliexpress\\..*',
      path_match: '^/item/(?:.+/)?([0-9]+)\\.html(?:/.*)?$',
      path_replacement: '/item/$1.html',
      description: 'AliExpress Item ID canonicalizer'
    },
    {
      domain_pattern: '.*',
      path_match: '^/collections/[^/]+/products/([^/?#]+)$',
      path_replacement: '/products/$1',
      description: 'Shopify collection path canonicalizer'
    }
  ];

/**
 * Canonical dictionary mapping all configurable system settings to their factory defaults.
 */
export const CANONICAL_SYSTEM_DEFAULTS: Record<string, string> = {
  default_user_agent: CANONICAL_USER_AGENT,
  default_referrer: 'https://www.google.com/',
  default_refresh_interval: '43200',
  browser_timeout: '60000',
  browser_delay: '3000',
  jsonld_image_key: 'image',
  jsonld_name_key: 'name',
  jsonld_price_key: 'price',
  prefer_jsonld_image: 'true',
  url_canonical_rules: JSON.stringify(CANONICAL_URL_RULES),
  ...Object.fromEntries(
    Object.entries(CANONICAL_SELECTOR_ARRAYS).map(([k, arr]) => [k, JSON.stringify(arr)])
  )
};

/**
 * Default configuration values for fallback.
 */
const DEFAULT_CONFIG = {
  priceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_price_selectors,
  dealPriceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_deal_price_selectors,
  memberPriceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_member_price_selectors,
  preOrderPriceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_price_selectors,
  originalPriceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_original_price_selectors,
  nameSelectors: CANONICAL_SELECTOR_ARRAYS.generic_name_selectors,
  retailerNameSelectors: CANONICAL_SELECTOR_ARRAYS.generic_retailer_name_selectors,
  imageSelectors: CANONICAL_SELECTOR_ARRAYS.generic_image_selectors,
  stockSelectors: CANONICAL_SELECTOR_ARRAYS.generic_stock_selectors,
  exclusionSelectors: CANONICAL_SELECTOR_ARRAYS.generic_exclusion_selectors,
  genericInStockPhrases: CANONICAL_SELECTOR_ARRAYS.generic_in_stock_phrases,
  genericOutOfStockPhrases: CANONICAL_SELECTOR_ARRAYS.generic_out_of_stock_phrases,
  genericPreOrderPhrases: CANONICAL_SELECTOR_ARRAYS.generic_pre_order_phrases,
  genericFulfillmentNegationPhrases: CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases,
  genericChallengePhrases: CANONICAL_SELECTOR_ARRAYS.generic_challenge_phrases,
  genericAIPriceSelectors: CANONICAL_SELECTOR_ARRAYS.generic_ai_price_selectors,
  genericAIImageSelectors: CANONICAL_SELECTOR_ARRAYS.generic_ai_image_selectors,
  urlCanonicalRules: CANONICAL_URL_RULES,
  browserTimeout: 60000,
  browserDelay: 3000,
};

export class SystemSettingsCache {
  private settings: Record<string, string> = {};
  private parsedArrays = new Map<string, string[]>();
  private expiry = 0;
  private readonly TTL = 30 * 60 * 1000;

  async get(key: string): Promise<string | null> {
    await this.refresh();
    return this.settings[key] || null;
  }

  private async refresh(): Promise<void> {
    const now = Date.now();
    if (this.expiry > now) return;

    try {
      const { systemSettingsRepository } = await import('../../../models');
      const settings = await systemSettingsRepository.getAll();
      this.settings = settings;
      this.parsedArrays.clear();
      this.expiry = now + this.TTL;
    } catch (error) {
      logger.warn('Settings Cache | Failed to refresh from database', 'System', error);
    }
  }

  private async getArray(key: string, defaultKey: keyof typeof DEFAULT_CONFIG): Promise<string[]> {
    await this.refresh();
    if (this.parsedArrays.has(key)) return this.parsedArrays.get(key)!;
    
    let result: string[] = (DEFAULT_CONFIG as any)[defaultKey];
    if (this.settings[key]) {
      try {
        result = JSON.parse(this.settings[key]);
      } catch (e) {
        // Falling back silently hid a real bug for a long time: 001_baseline
        // stored several of these settings as unparseable JSON, so extraction
        // quietly ran on the hardcoded defaults instead of the seeded set and
        // nothing said so. Repaired by 013, but say it out loud if it recurs.
        logger.warn(
          `Settings | ${key} is not valid JSON; falling back to the built-in default. ` +
            `Re-save it under Admin -> Extraction Rules to fix.`,
          'System'
        );
      }
    }
    this.parsedArrays.set(key, result);
    return result;
  }

  private async getInt(key: string, defaultValue: number): Promise<number> {
    await this.refresh();
    return this.settings[key] ? parseInt(this.settings[key], 10) : defaultValue;
  }

  async getPriceSelectors(): Promise<string[]> { return this.getArray('generic_price_selectors', 'priceSelectors'); }
  async getDealPriceSelectors(): Promise<string[]> { return this.getArray('generic_deal_price_selectors', 'dealPriceSelectors'); }
  async getMemberPriceSelectors(): Promise<string[]> { return this.getArray('generic_member_price_selectors', 'memberPriceSelectors'); }
  async getPreOrderPriceSelectors(): Promise<string[]> { return this.getArray('generic_pre_order_price_selectors', 'preOrderPriceSelectors'); }
  async getOriginalPriceSelectors(): Promise<string[]> { return this.getArray('generic_original_price_selectors', 'originalPriceSelectors'); }
  async getNameSelectors(): Promise<string[]> { return this.getArray('generic_name_selectors', 'nameSelectors'); }
  async getRetailerNameSelectors(): Promise<string[]> { return this.getArray('generic_retailer_name_selectors', 'retailerNameSelectors'); }
  async getImageSelectors(): Promise<string[]> { return this.getArray('generic_image_selectors', 'imageSelectors'); }
  async getGenericExclusionSelectors(): Promise<string[]> { return this.getArray('generic_exclusion_selectors', 'exclusionSelectors'); }
  async getGenericAIPriceSelectors(): Promise<string[]> { return this.getArray('generic_ai_price_selectors', 'genericAIPriceSelectors'); }
  async getGenericAIImageSelectors(): Promise<string[]> { return this.getArray('generic_ai_image_selectors', 'genericAIImageSelectors'); }
  async getGenericStockSelectors(): Promise<string[]> { return this.getArray('generic_stock_selectors', 'stockSelectors'); }
  async getGenericInStockPhrases(): Promise<string[]> { return this.getArray('generic_in_stock_phrases', 'genericInStockPhrases'); }
  async getGenericOutOfStockPhrases(): Promise<string[]> { return this.getArray('generic_out_of_stock_phrases', 'genericOutOfStockPhrases'); }
  async getGenericPreOrderPhrases(): Promise<string[]> { return this.getArray('generic_pre_order_phrases', 'genericPreOrderPhrases'); }
  async getGenericFulfillmentNegationPhrases(): Promise<string[]> { return this.getArray('generic_fulfillment_negation_phrases', 'genericFulfillmentNegationPhrases'); }
  async getGenericChallengePhrases(): Promise<string[]> { return this.getArray('generic_challenge_phrases', 'genericChallengePhrases'); }
  /**
   * A price source's API key (issue #352), or null. Read here and nowhere
   * else: the admin endpoints only ever report whether one is set.
   */
  async getPriceSourceApiKey(id: string): Promise<string | null> {
    await this.refresh();
    return this.settings[`price_source_${id}_api_key`] || null;
  }
  async getUrlCanonicalRules(): Promise<UrlCanonicalRule[]> {
    await this.refresh();
    const key = 'url_canonical_rules';
    if (this.settings[key]) {
      try {
        const parsed = JSON.parse(this.settings[key]);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        logger.warn(
          `Settings | ${key} is not valid JSON; falling back to default rules.`,
          'System'
        );
      }
    }
    return DEFAULT_CONFIG.urlCanonicalRules;
  }
  
  async getBrowserTimeout(): Promise<number> { return this.getInt('browser_timeout', DEFAULT_CONFIG.browserTimeout); }
  async getBrowserDelay(): Promise<number> { return this.getInt('browser_delay', DEFAULT_CONFIG.browserDelay); }
  
  /**
   * Where to reach the browser scraper, or null when it must not be called: no
   * URL is set, or the master switch is off (issue #306). Everything that calls
   * the scraper gets its address here, so this is where the switch takes effect.
   */
  async getRemoteScraperUrl(): Promise<string | null> {
    if (await this.isBrowserScraperOff()) return null;
    return this.settings.remote_scraper_url || null;
  }
  /** Only a stored 'false' is off: a missing key must not disable a configured scraper. */
  async isBrowserScraperOff(): Promise<boolean> { await this.refresh(); return this.settings.browser_scraper_enabled === 'false'; }
  async getSearXNGUrl(): Promise<string | null> { await this.refresh(); return this.settings.searxng_url || null; }
  async isSearXNGEnabled(): Promise<boolean> { await this.refresh(); return this.settings.searxng_enabled === 'true'; }
  async getSearXNGEngines(): Promise<string | null> { await this.refresh(); return this.settings.searxng_engines || null; }
  async getScraperProxy(): Promise<string | null> { await this.refresh(); return this.settings.scraper_proxy || null; }
  async getHttpProxyAll(): Promise<boolean> { await this.refresh(); return this.settings.http_proxy_all === 'true'; }
  async getRemoteScraperProxy(): Promise<string | null> { await this.refresh(); return this.settings.remote_scraper_proxy || this.settings.scraper_proxy || null; }
  async getDefaultUserAgent(): Promise<string | null> { await this.refresh(); return this.settings.default_user_agent || null; }
  async getDefaultReferrer(): Promise<string | null> { await this.refresh(); return this.settings.default_referrer || null; }

  async getAISettings(): Promise<AISettings> {
    await this.refresh();
    const all = this.settings;
    return {
      ai_enabled: all.ai_enabled === 'true',
      ai_verification_enabled: all.ai_verification_enabled === 'true',
      ai_auto_mapping_enabled: all.ai_auto_mapping_enabled === 'true',
      ai_provider: (all.ai_provider as any) || 'anthropic',
      anthropic_api_key: all.anthropic_api_key || null,
      anthropic_model: all.anthropic_model || null,
      openai_api_key: all.openai_api_key || null,
      openai_model: all.openai_model || null,
      ollama_base_url: all.ollama_base_url || null,
      ollama_model: all.ollama_model || null,
      gemini_api_key: all.gemini_api_key || null,
      gemini_model: all.gemini_model || null,
      vertex_project_id: all.vertex_project_id || null,
      vertex_location: all.vertex_location || null,
      vertex_api_key: all.vertex_api_key || null,
      vertex_model: all.vertex_model || null,
      deepseek_api_key: all.deepseek_api_key || null,
      deepseek_model: all.deepseek_model || null,
      groq_api_key: all.groq_api_key || null,
      groq_model: all.groq_model || null,
      mistral_api_key: all.mistral_api_key || null,
      mistral_model: all.mistral_model || null,
      openrouter_api_key: all.openrouter_api_key || null,
      openrouter_model: all.openrouter_model || null,
      openai_compatible_base_url: all.openai_compatible_base_url || null,
      openai_compatible_api_key: all.openai_compatible_api_key || null,
      openai_compatible_model: all.openai_compatible_model || null,
      jsonld_image_key: all.jsonld_image_key || 'image',
      jsonld_price_key: all.jsonld_price_key || 'price',
      jsonld_name_key: all.jsonld_name_key || 'name',
      prefer_jsonld_image: all.prefer_jsonld_image === 'true',
      ai_timeout: parseInt(all.ai_timeout || '30000', 10),
      ai_max_retries: parseInt(all.ai_max_retries || '2', 10),
    };
  }

  clear(): void {
    this.settings = {};
    this.parsedArrays.clear();
    this.expiry = 0;
  }
}

export const settingsCache = new SystemSettingsCache();

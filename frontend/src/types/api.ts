/**
 * The wire format, exactly as the backend sends and accepts it.
 *
 * Note on `category` / `categories`: the UI calls these **tags** (issue #147).
 * The rename stops here on purpose. `products.category` and `users.categories`
 * are live database columns, and the field names are part of the public API
 * that system API tokens integrate against -- renaming them would break those
 * integrations for no visible gain. So the boundary sits at this file and at
 * the service layer that talks to it: below it the name is `category`, above it
 * everything a user reads or a component names is a tag.
 *
 * This is the same deliberate mismatch as `items` (database) vs "Product" (UI),
 * documented in CLAUDE.md. Do not "fix" the inconsistency by renaming either
 * side -- change the mapping, not the wire.
 */
export type StockStatus = 'in_stock' | 'out_of_stock' | 'pre_order' | 'not_available' | 'member_only' | 'unknown';
export type AIStatus = 'verified' | 'corrected' | 'confirmed' | null;

export interface SparklinePoint {
  price: number;
  recorded_at: string;
}

export interface Product {
  /** Why the page could not be read, or why its stock is unknown. See utils/availability. */
  unavailable_reason?: string | null;
  /** True when the system paused monitoring, false when the user did. */
  auto_paused?: boolean;
  /** Consecutive failed fetches; the product is still being retried. */
  failure_streak?: number;
  last_failure_at?: string | null;
  id: number;
  user_id: number;
  url: string;
  name: string | null;
  image_url: string | null;
  refresh_interval: number;
  last_checked: string | null;
  next_check_at: string | null;
  stock_status: StockStatus;
  price_drop_threshold: number | null;
  target_price: number | null;
  notify_back_in_stock: boolean;
  ai_verification_disabled: boolean;
  ai_extraction_disabled: boolean;
  checking_paused: boolean;
  is_marketplace?: boolean;
  is_online_only?: boolean;
  /** Comma-separated tags. Wire name only -- see the note at the top. */
  category: string | null;
  created_at: string;
  current_price: number | null;
  member_price: number | null;
  original_price: number | null;
  currency: string | null;
  converted_price: number | null;
  converted_currency: string | null;
  conversion_rate_date?: string | null;
  conversion_source?: string | null;
  ai_status: AIStatus;
  price_type?: 'standard' | 'member-price' | 'deal-price' | 'pre-order' | null;
  preferred_extraction_method?: string | null;
  sparkline?: SparklinePoint[];
  price_change_7d?: number | null;
  min_price?: number | null;
  retailer_name?: string | null;
  variant_options?: string[] | null;
  variant_id?: string | null;
  variant_label?: string | null;
}

export interface ProductWithStats extends Product {
  stats: {
    min_price: number;
    max_price: number;
    avg_price: number;
    price_count: number;
  };
}

export interface PriceCandidate {
  price: number;
  currency: string;
  method: string;
  context?: string;
  confidence: number;
  selector?: string;
  /** The option of the page this price belongs to, when the page has several. */
  variant?: {
    variant_options: string[] | null;
    variant_id: string | null;
    variant_label: string | null;
    stock_status?: string | null;
  };
}

export interface SearchResult {
  title: string;
  url: string;
  content: string;
  domain: string;
  isSupported: boolean;
}

export type ReviewReason = 'no_consensus' | 'ai_correction' | 'oos_guardrail' | 'manual_rescan' | 'first_scan' | 'missing_currency' | 'multiple_options';

export interface PriceReviewResponse {
  needsReview: true;
  name: string | null;
  imageUrl: string | null;
  stockStatus: string;
  /** The browser scraper read this status, because the page over HTTP showed none. */
  stockFromBrowser?: boolean;
  isMarketplace?: boolean;
  isOnlineOnly?: boolean;
  priceCandidates: PriceCandidate[];
  reviewReason: ReviewReason;
  url: string;
  /** Comma-separated tags. Wire name only -- see the note at the top. */
  category?: string | null;
  variant_options?: string[] | null;
  variant_id?: string | null;
  variant_label?: string | null;
  html?: string | null;
}

export type CreateProductResponse = Product | PriceReviewResponse;

export interface PriceHistory {
  id: number;
  product_id: number;
  price: number;
  currency: string;
  ai_status: AIStatus;
  recorded_at: string;
  price_type?: 'standard' | 'member-price' | 'original-price' | 'deal-price' | 'pre-order' | null;
}

export interface ProductSourceHistory {
  id: number;
  product_id: number;
  stock_status: StockStatus;
  recorded_at: string;
  status?: StockStatus;
  changed_at?: string;
}

export type StockStatusHistoryEntry = ProductSourceHistory;

export interface StockStatusStats {
  in_stock_count: number;
  out_of_stock_count: number;
  pre_order_count: number;
  not_available_count: number;
  unknown_count: number;
  availability_percent?: number;
  outage_count?: number;
  avg_outage_days?: number | null;
  longest_outage_days?: number | null;
  current_status?: StockStatus;
  days_in_current_status?: number;
}

export interface NotificationEntry {
  id: number;
  user_id: number;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  data: any;
  created_at: string;
}

export interface CreateNotification {
  type: string;
  title: string;
  message: string;
  data?: any;
}

export interface UserProfile {
  id: number;
  email: string;
  name: string | null;
  currency: string | null;
  locale: string | null;
  preferred_currency: string | null;
  /**
   * Seconds between checks for products this user adds (issue #239).
   * Null means follow the instance default set under Admin.
   */
  default_refresh_interval?: number | null;
  is_admin: boolean;
  disabled: boolean;
  /** Every tag this user has used. Wire name only -- see the note at the top. */
  categories: string[];
  created_at: string;
  /** 'local' or 'oidc'. Decides which fields an administrator may change. */
  auth_provider?: string;
  /** Null until the account signs in for the first time. */
  last_login_at?: string | null;
  /** Products this user tracks. Present only on the admin listing. */
  product_count?: number;
}

export interface NotificationSettings {
  telegram_bot_token: string | null;
  telegram_chat_id: string | null;
  telegram_enabled: boolean;
  telegram_message_template: string | null;
  discord_webhook_url: string | null;
  discord_enabled: boolean;
  discord_message_template: string | null;
  pushover_user_key: string | null;
  pushover_app_token: string | null;
  pushover_enabled: boolean;
  pushover_message_template: string | null;
  ntfy_topic: string | null;
  ntfy_server_url: string | null;
  ntfy_username: string | null;
  ntfy_password: string | null;
  ntfy_enabled: boolean;
  ntfy_message_template: string | null;
  gotify_url: string | null;
  gotify_app_token: string | null;
  gotify_enabled: boolean;
  gotify_message_template: string | null;
  apprise_url: string | null;
  apprise_config_key: string | null;
  apprise_urls: string | null;
  apprise_tag: string | null;
  apprise_enabled: boolean;
  apprise_message_template: string | null;
  webhook_url: string | null;
  webhook_headers: string | null;
  webhook_payload_template: string | null;
  webhook_enabled: boolean;
  email_enabled: boolean;
  smtp_host: string | null;
  smtp_port: number;
  smtp_user?: string | null;
  smtp_pass?: string | null;
  smtp_tls_mode?: 'auto' | 'tls' | 'starttls' | 'none' | null;
  smtp_reject_unauthorized?: boolean | null;
  email_from: string | null;
  email_to: string | null;
  email_subject_template: string | null;
  email_body_template: string | null;
  email_notify_price?: boolean;
  email_notify_stock?: boolean;
  email_notify_unavailable_paused?: boolean;
  email_notify_unavailable_transient?: boolean;

  /*
   * Channel credentials are write-only (issue #272). The fields above are
   * returned as null whatever is stored; these flags say whether a credential
   * is there, the same way the auth-config endpoint answers
   * `has_client_secret`.
   *
   * To change one, PUT the new value. To keep it, omit the field or send `''`.
   * To remove it, send `null`. See `features/settings/notificationSecrets.ts`.
   */
  has_telegram_bot_token: boolean;
  has_discord_webhook_url: boolean;
  has_pushover_user_key: boolean;
  has_pushover_app_token: boolean;
  has_ntfy_password: boolean;
  has_gotify_app_token: boolean;
  has_apprise_config_key: boolean;
  has_apprise_urls: boolean;
  has_webhook_url: boolean;
  has_webhook_headers: boolean;
  has_smtp_pass?: boolean;

  /*
   * Derived from the withheld `webhook_headers`: whether they set a non-JSON
   * Content-Type, so the payload template is plain text rather than JSON.
   *
   * The media type is not a credential and the settings page needs it to check
   * a template before saving (#268). Computed with the same rule the provider
   * sends by, so the two cannot disagree.
   */
  webhook_sends_plain_text: boolean;
}

export type VariantExtractionMode = 'schema' | 'json' | 'dom';

export type JsonVariantSourceType = 'css' | 'regex' | 'raw';

export interface JsonVariantConfig {
  sourceType: JsonVariantSourceType;
  source?: string;
  variantsPath?: string;
  optionPaths: string[];
  availabilityPath: string;
  pricePath?: string;
  priceMapPath?: string;
  priceKeyPath?: string;
  priceDivisor?: number;
  idPath?: string;
}

export interface DomVariantConfig {
  elementSelector: string;
  labelSelector?: string;
  outOfStockRule: string;
  priceSelector?: string;
  idSelector?: string;
}

export interface RetailerVariantConfig {
  mode: VariantExtractionMode;
  json?: JsonVariantConfig;
  dom?: DomVariantConfig;
}

export interface DiscoveredVariant {
  id?: string;
  label: string;
  options: string[];
  stockStatus: StockStatus;
  inStock: boolean;
  price?: number | null;
  currency?: string | null;
}

export interface RetailerConfig {
  id: number;
  domain: string;
  name: string | null;
  status: string | null;
  use_proxy: boolean;
  use_proxy_http?: boolean | null;
  use_proxy_browser?: boolean | null;
  use_browser_scraper: boolean;
  use_impersonated_http?: boolean;
  /** `learned` is set by the system; null is off, but may be learned. */
  browser_stock_mode?: 'learned' | 'on' | 'off' | null;
  currency_hint: string | null;
  name_selectors: string[];
  retailer_name_selectors: string[];
  price_selectors: string[];
  deal_price_selectors: string[];
  original_price_selectors: string[];
  member_price_selectors: string[];
  image_selectors: string[];
  stock_selectors: string[];
  price_regex: string[];
  name_regex: string[];
  image_regex: string[];
  in_stock_phrases: string[];
  out_of_stock_phrases: string[];
  pre_order_phrases: string[];
  pre_order_price_selectors: string[];
  exclusion_selectors: string[];
  jsonld_image_key: string | null;
  /** true prefer JSON-LD, false prefer CSS selectors, null inherit the global setting. */
  prefer_jsonld_image: boolean | null;
  jsonld_price_key: string | null;
  jsonld_name_key: string | null;
  user_agent: string | null;
  referrer: string | null;
  custom_selectors: any;
  variant_config?: RetailerVariantConfig | null;
  description: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
  re_auto_map?: boolean;
  /** Optional price source id (issue #352); null or absent means none. */
  price_source?: string | null;
  forceNameRemoval?: boolean;
  skip_denoising?: boolean;
  ai_selectors?: { price?: string[]; image?: string[] } | null;
  selector_metadata?: { selectors?: Record<string, SelectorHealthStats> } | null;
}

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

export interface ExtractionCandidate {
  value?: string | number | null;
  method: string;
  selector?: string;
  context?: string;
  confidence: number;
}

/** How the Scrape Inspector fetches one page, instead of the way the retailer is configured. */
export interface InspectFetchOverride {
  /** `plain` is one HTTP request without any fallback. */
  engine: 'standard' | 'impersonated' | 'browser' | 'plain';
  use_proxy_http: boolean;
  use_proxy_browser: boolean;
  user_agent?: string | null;
}

export interface InspectResponse {
  name: string | null;
  retailerName?: string | null;
  price: { price: number; currency: string } | null;
  memberPrice?: { price: number; currency: string } | null;
  originalPrice?: { price: number; currency: string } | null;
  imageUrl: string | null;
  url: string;
  stockStatus: StockStatus;
  aiStatus: AIStatus;
  html?: string;
  priceCandidates: PriceCandidate[];
  nameCandidates?: ExtractionCandidate[];
  imageCandidates?: ExtractionCandidate[];
  retailerNameCandidates?: ExtractionCandidate[];
  stockCandidates?: ExtractionCandidate[];
  extractionSteps?: string[];
  needsReview: boolean;
  selectedMethod?: string;
  reviewReason?: ReviewReason;
  failureReason?: string;
  failureDetail?: string;
  /** Codes of utils/availability. */
  unavailableReason?: string;
  stockUnknownReason?: 'stock_not_found' | 'stock_unrecognised';
  isMarketplace?: boolean;
  isOnlineOnly?: boolean;
  /** How it was decided which option of the page the result is about. */
  variantChoice?: {
    by: 'user' | 'url' | 'open' | 'none';
    options?: DiscoveredVariant[];
    resolution?: { status: 'matched' | 'no_match' | 'no_variants_found'; matchedVariants: DiscoveredVariant[] };
  };
  debugFileUrl?: string | null;
  debugSessionId?: string | null;
  selectorDiagnostics?: SelectorDiagnosticEntry[];
  resolvedDomain?: string;
  storedConfig?: RetailerConfig | null;
  fromCache?: boolean;
}

/**
 * The check interval a new product starts at, resolved server-side (issue #239).
 *
 * `refresh_interval` is what this user's Add Product form should show;
 * `instance_refresh_interval` is the instance default behind it, so the settings
 * screen can say what "follow the instance default" currently means.
 */
export interface ProductCheckDefaults {
  refresh_interval: number;
  instance_refresh_interval: number;
}

export interface SystemSettings {
  registration_enabled: boolean | string;
  password_reset_enabled?: boolean | string;
  debug_page_enabled?: boolean | string;
  scheduler_disabled?: boolean | string;
  retailer_updates_disabled?: boolean | string;
  browser_timeout?: number;
  browser_delay?: number;
  scraper_proxy?: string;
  remote_scraper_proxy?: string;
  http_proxy_all?: boolean | string;
  remote_scraper_url?: string;
  browser_scraper_enabled?: boolean | string;
  default_user_agent?: string;
  default_referrer?: string;
  searxng_url?: string;
  searxng_enabled?: boolean | string;
  searxng_engines?: string;
  generic_price_selectors?: string;
  generic_retailer_name_selectors?: string;
  generic_deal_price_selectors?: string;
  generic_member_price_selectors?: string;
  generic_pre_order_price_selectors?: string;
  generic_original_price_selectors?: string;
  generic_name_selectors?: string;
  generic_image_selectors?: string;
  generic_stock_selectors?: string;
  generic_exclusion_selectors?: string;
  generic_in_stock_phrases?: string;
  generic_out_of_stock_phrases?: string;
  generic_pre_order_phrases?: string;
  generic_fulfillment_negation_phrases?: string;
  generic_challenge_phrases?: string;
  prefer_jsonld_image?: boolean | string;
  url_canonical_rules?: string;
  telemetry_enabled?: boolean | string;
  telemetry_instance_id?: string;
  telemetry_last_ping_at?: string;
  /** Seconds. The instance-wide default check interval for new products (#239). */
  default_refresh_interval?: number | string;
  jsonld_name_key?: string;
  jsonld_image_key?: string;
  jsonld_price_key?: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface UrlCanonicalRule {
  domain_pattern: string;
  path_match: string;
  path_replacement: string;
  description?: string;
}

export interface TestCanonicalRuleResponse {
  originalUrl: string;
  canonicalUrl: string;
  matched: boolean;
  rule: UrlCanonicalRule | null;
}

export interface AISettings {
  ai_enabled: boolean;
  ai_verification_enabled: boolean;
  ai_auto_mapping_enabled: boolean;
  ai_provider: 'anthropic' | 'openai' | 'ollama' | 'gemini' | 'deepseek' | 'groq' | 'mistral' | 'vertex' | 'openrouter' | 'openai_compatible' | null;
  anthropic_api_key: string | null;
  anthropic_model: string | null;
  openai_api_key: string | null;
  openai_model: string | null;
  ollama_base_url: string | null;
  ollama_model: string | null;
  gemini_api_key: string | null;
  gemini_model: string | null;
  vertex_project_id: string | null;
  vertex_location: string | null;
  vertex_api_key: string | null;
  vertex_model: string | null;
  deepseek_api_key: string | null;
  deepseek_model: string | null;
  groq_api_key: string | null;
  groq_model: string | null;
  mistral_api_key: string | null;
  mistral_model: string | null;
  openrouter_api_key: string | null;
  openrouter_model: string | null;
  openai_compatible_base_url: string | null;
  openai_compatible_api_key: string | null;
  openai_compatible_model: string | null;
  ai_timeout?: number;
  ai_max_retries?: number;
  redact_api_keys?: boolean;
}

export interface GlobalCurrency {
  id: number;
  country_territory: string;
  currency_name: string;
  iso: string;
  symbol: string;
  locale: string;
  separation: string;
  position: string;
}

export interface SystemApiToken {
  id: number;
  admin_id: number | null;
  label: string;
  description: string | null;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  /**
   * What the token is allowed to do. `['*']` is full access, which is what
   * every token issued before scopes existed was backfilled with.
   */
  scopes: string[];
  /**
   * The token's public prefix, or null for a token issued before scopes
   * existed. Null is how a legacy token is recognised: its prefix could not be
   * recovered from the stored hash, so it is unscoped, has full access, and
   * still needs the slow verification path. The UI flags those for
   * regeneration.
   */
  token_prefix: string | null;
}

export interface TokenScopeOption {
  scope: string;
  description: string;
  deprecated: boolean;
}

export interface CreateSystemApiTokenResponse {
  message: string;
  token: string;
  systemToken: SystemApiToken;
}

export interface SystemLogDetails {
  tokens?: {
    input: number;
    output: number;
  };
  product_id?: number;
  retailer_domain?: string;
  domain?: string;
  requestId?: string;
  product_url?: string;
  url?: string;
  sql?: string;
  latency_ms?: number;
  status?: number;
  method?: string;
  path?: string;
  trace?: unknown;
  steps?: unknown;
  error?: unknown;
  stack?: string;
  [key: string]: unknown;
}

export interface SystemLog {
  id: number;
  level: string;
  context: string;
  message: string;
  details: SystemLogDetails | null;
  created_at: string;
}

export interface SystemLogsResponse {
  // The arrays are optional on purpose: the client must not assume a response
  // shape it cannot enforce. Rendering code maps over them, so a missing field
  // is a render crash rather than a missing filter.
  logs?: SystemLog[];
  total: number;
  pages: number;
  contexts?: string[];
}

export interface TestRetailerConfigResult {
  success: boolean;
  name?: string | null;
  price?: {
    price: number;
    currency: string;
  } | null;
  imageUrl?: string | null;
  stockStatus?: string;
  error?: string;
  priceCandidates?: PriceCandidate[];
  discoveredVariants?: DiscoveredVariant[];
}

/**
 * An item as the grouped dashboard shows it: the thing you want to buy, with
 * every store selling it (issue #143).
 *
 * Mirrors backend ItemWithListings. `best_price` is in the user's own currency
 * and is null when no store had a price we could convert -- see
 * `excluded_count`, which exists so the UI can say "cheapest of 2 of your 4
 * stores" rather than claiming more than we can support.
 */
export interface ItemWithListings {
  id: number;
  name: string;
  image_url: string | null;
  /** Comma-separated tags. Wire name only -- see the note at the top. */
  category: string | null;
  target_price: number | null;
  price_drop_threshold: number | null;
  notify_back_in_stock: boolean;
  listings: Product[];
  store_count: number;
  best_price: number | null;
  /** Every listing at the best price — plural, because ties are common. */
  best_price_listing_ids: number[];
  /** True when every comparable store is at the same price. */
  all_tied: boolean;
  best_price_currency: string | null;
  price_spread: number | null;
  comparable_count: number;
  excluded_count: number;
  out_of_stock_count: number;
  any_in_stock: boolean;
}

export interface AIModel {
  id: string;
  name: string;
  description?: string;
}

export interface AIProviderTestResult {
  success?: boolean;
  message?: string;
  error?: string;
  [key: string]: unknown;
}

export interface AIExtractionTestResult {
  success: boolean;
  price?: number | null;
  currency?: string | null;
  title?: string | null;
  image?: string | null;
  in_stock?: boolean | null;
  [key: string]: unknown;
}

export interface TelemetryStatusResponse {
  enabled: boolean;
  envDisabled: boolean;
  instanceId: string;
  lastPingAt: string | null;
  preview: {
    instance_id: string;
    version: string;
    build_commit?: string | null;
    os: { platform: string; arch: string; node_version: string };
    runtime: { is_docker: boolean };
    features: Record<string, boolean>;
    usage: { items_bucket: string; stores_bucket: string; users_bucket: string };
  };
}

export interface AdminAboutResponse {
  backend: {
    version: string;
    channel: string;
    commitSha: string | null;
    buildDate: string | null;
    nodeVersion: string;
    platform: string;
    arch: string;
    timezone: string;
    uptimeSeconds: number;
  };
  database: {
    version: string | null;
    latestMigration: string | null;
  };
  scraper: {
    configured: boolean;
    enabled?: boolean;
    reachable: boolean;
    version: string | null;
    channel: string | null;
    commitSha: string | null;
    buildDate: string | null;
    nodeVersion: string | null;
    chromiumVersion: string | null;
    pool: { active: number; max: number } | null;
    error: string | null;
  };
  integrations: {
    ssoEnabled: boolean;
    aiConfigured: boolean;
    aiProvider: string | null;
    aiModel: string | null;
    fallbackSmtpConfigured: boolean;
    proxyConfigured: boolean;
    searxngEnabled: boolean;
  };
}

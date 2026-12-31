import type { BrowserStockMode } from '../../types/browser-stock';
import type { RetailerVariantConfig } from '../../types/variants';

export interface RetailerConfig {
  id: number;
  domain: string;
  name: string | null;
  status: string | null;
  status_history: { status: string; timestamp: string }[];
  use_proxy: boolean;
  use_proxy_http: boolean | null;
  use_proxy_browser: boolean | null;
  use_browser_scraper: boolean;
  use_impersonated_http?: boolean;
  /** Whether the browser scraper supplies the stock status HTTP does not show (issue #391). */
  browser_stock_mode?: BrowserStockMode | null;
  /** Browser passes in a row that found no stock status. */
  browser_stock_misses?: number;
  currency_hint: string | null;
  name_selectors: string[];
  retailer_name_selectors: string[];
  price_selectors: string[];
  deal_price_selectors: string[];
  original_price_selectors: string[];
  member_price_selectors: string[];
  image_selectors: string[];
  stock_selectors: string[];
  in_stock_phrases: string[];
  out_of_stock_phrases: string[];
  pre_order_phrases: string[];
  member_only_phrases: string[];
  pre_order_price_selectors: string[];
  exclusion_selectors: string[];
  jsonld_image_key: string | null;
  jsonld_price_key: string | null;
  jsonld_name_key: string | null;
  /**
   * Tri-state override of the global prefer_jsonld_image setting:
   * true prefer JSON-LD, false prefer CSS selectors, null inherit the global.
   */
  prefer_jsonld_image: boolean | null;
  /**
   * Optional price source for this retailer (issue #352): the id of a provider
   * in `services/scraper/sources/registry.ts`, or null for none. Off unless an
   * admin picks one and the instance has that provider's API key.
   */
  price_source?: string | null;
  /** When true, the next scrape will regenerate retailer selectors (issue #265) */
  re_auto_map?: boolean;
  /** False: the scraper created this retailer and no admin has saved it (issue #306). */
  admin_managed?: boolean;
  user_agent: string | null;
  referrer: string | null;
  custom_selectors: any;
  variant_config?: RetailerVariantConfig | null;
  description: string | null;
  skip_denoising?: boolean;
  ai_selectors?: { price?: string[]; image?: string[] } | null;
  active: boolean;
  selector_metadata?: any;
  created_at: Date;
  updated_at: Date;
}

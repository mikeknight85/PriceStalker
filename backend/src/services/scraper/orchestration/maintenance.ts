import { logger } from '../../../utils/system/logger';
import { retailerRepository, RetailerConfig } from '../../../models';
import { configCache, settingsCache } from '../../../utils/cache';
import { flagBlockedRetailer, restoreRetailerStatus } from '../retailer-maintenance';
import { ScrapedProductWithVoting } from '../../../types/scraper';
import { parseSelector } from '../core/selectors';
import { findInJsonLd } from '../metadata/utils';
import { detectVariantConfigHeuristically } from '../extractors/variants';
import { resolveJsonLdNode } from '../extractors/jsonld-utils';

/**
 * Whether persisting `use_browser_scraper` can possibly help.
 *
 * The browser scraper is optional: with no `remote_scraper_url` there is no
 * browser path at all (`fetchBrowserHtml` returns '' without opening one). So
 * writing the flag on such an install does not route the domain anywhere -- it
 * only takes the HTTP attempt away from it, permanently, because nothing ever
 * clears the flag. Gate every write of it on the URL being set.
 */
async function browserScraperIsAvailable(): Promise<boolean> {
  return Boolean(await settingsCache.getRemoteScraperUrl());
}

function autoNameFor(domain: string): string {
  const baseName = domain.split('.')[0];
  return baseName.charAt(0).toUpperCase() + baseName.slice(1);
}

export async function handleRetailerMaintenance(
  domainConfig: RetailerConfig | null,
  challenge: string | null,
  overrideConfig: boolean,
  extractionSteps: string[],
  productId?: number,
  fallbackContext?: {
    domain: string;
    learnedFlags?: {
      use_browser_scraper?: boolean;
      use_impersonated_http?: boolean;
      use_proxy_http?: boolean;
      use_proxy_browser?: boolean;
    };
  }
): Promise<RetailerConfig | null> {
  const wantsBrowserScraper = Boolean(fallbackContext?.learnedFlags?.use_browser_scraper);
  const wantsImpersonatedHttp = Boolean(fallbackContext?.learnedFlags?.use_impersonated_http);
  const wantsProxyHttp = Boolean(fallbackContext?.learnedFlags?.use_proxy_http);
  const wantsProxyBrowser = Boolean(fallbackContext?.learnedFlags?.use_proxy_browser);

  if (challenge) {
    const blockDomain = domainConfig?.domain || fallbackContext?.domain;
    logger.warn(
      `Scraper | Block | Persistent challenge${blockDomain ? ` (${blockDomain})` : ''}: ${challenge}`,
      'Scraper',
      { product_id: productId, retailer_domain: blockDomain, challenge }
    );
    extractionSteps.push(`Scraper | Block | Persistent: ${challenge}`);
    
    if (domainConfig && !overrideConfig) {
      if (wantsBrowserScraper && !domainConfig.use_browser_scraper && await browserScraperIsAvailable()) {
        domainConfig.use_browser_scraper = true;
      }
      if (wantsProxyHttp && domainConfig.use_proxy_http !== false) {
        domainConfig.use_proxy_http = true;
      }
      if (wantsProxyBrowser && domainConfig.use_proxy_browser !== false) {
        domainConfig.use_proxy_browser = true;
      }
      await flagBlockedRetailer(domainConfig, challenge, extractionSteps);
      return domainConfig;
    } else if (!domainConfig && fallbackContext?.domain) {
      const domain = fallbackContext.domain;
      const useBrowserScraper = wantsBrowserScraper && await browserScraperIsAvailable();
      const newConfig: Partial<RetailerConfig> = {
        domain,
        name: autoNameFor(domain),
        status: 'BLOCKED',
        use_browser_scraper: useBrowserScraper,
        use_proxy_http: wantsProxyHttp ? true : null,
        use_proxy_browser: wantsProxyBrowser ? true : null,
        description: `Auto-flagged: ${challenge} detected during extraction`,
        active: true
      };
      const created = await retailerRepository.upsert(newConfig);
      configCache.invalidate(domain);
      extractionSteps.push(`Retailer | Config | Auto-created as BLOCKED with Browser Scraper: ${useBrowserScraper}`);
      return created;
    }
  } else if (!domainConfig && fallbackContext?.domain && (wantsBrowserScraper || wantsImpersonatedHttp || wantsProxyHttp || wantsProxyBrowser)) {
    const useBrowserScraper = wantsBrowserScraper && await browserScraperIsAvailable();
    if (!useBrowserScraper && !wantsImpersonatedHttp && !wantsProxyHttp && !wantsProxyBrowser) {
      // Nothing to learn for browser: writing the flag would only cut the domain off from HTTP.
      extractionSteps.push(`Retailer | Config | Browser Scraper not configured, no config auto-created`);
      return domainConfig;
    }
    const domain = fallbackContext.domain;
    const newConfig: Partial<RetailerConfig> = {
      domain,
      name: autoNameFor(domain),
      status: 'OK',
      use_browser_scraper: useBrowserScraper,
      use_impersonated_http: wantsImpersonatedHttp,
      use_proxy_http: wantsProxyHttp ? true : null,
      use_proxy_browser: wantsProxyBrowser ? true : null,
      description: 'Auto-created: extraction configuration learned',
      active: true
    };
    const created = await retailerRepository.upsert(newConfig);
    configCache.invalidate(domain);
    extractionSteps.push(`Retailer | Config | Auto-created with learned flags (Browser: ${useBrowserScraper}, Impit: ${wantsImpersonatedHttp}, ProxyHTTP: ${wantsProxyHttp}, ProxyBrowser: ${wantsProxyBrowser})`);
    return created;
  } else if (domainConfig && !overrideConfig) {
    const learnImpit = wantsImpersonatedHttp && !domainConfig.use_impersonated_http;
    const learnProxyHttp = wantsProxyHttp && domainConfig.use_proxy_http !== false && !domainConfig.use_proxy_http;
    if (learnImpit || learnProxyHttp) {
      const updates: Partial<RetailerConfig> = {
        domain: domainConfig.domain,
        ...(learnImpit ? { use_impersonated_http: true } : {}),
        ...(learnProxyHttp ? { use_proxy_http: true } : {}),
      };
      const updated = await retailerRepository.upsert(updates);
      configCache.invalidate(domainConfig.domain);
      extractionSteps.push(`Retailer | Config | Persisted learned flags (Impit: ${learnImpit}, ProxyHTTP: ${learnProxyHttp})`);
      return updated;
    }
  }
  return domainConfig;
}

export async function handleAutoMapping(
  options: {
    html: string;
    url: string;
    domain: string;
    currencyHint: string | null;
    localeHint: string;
    productId?: number;
    extractionSteps: string[];
    learnedFlags: any;
    isRefresh?: boolean;
  }
): Promise<RetailerConfig | null> {
  const { html, url, domain, currencyHint, localeHint, productId, extractionSteps, learnedFlags, isRefresh } = options;
  
  try {
    const logMsg = isRefresh 
      ? `Retailer | Auto-Map | Triggering config refresh/re-mapping for: ${domain}`
      : `Retailer | Auto-Map | Triggering for unknown domain: ${domain}`;
    logger.info(logMsg, 'Scraper', { product_id: productId });
    extractionSteps.push(isRefresh ? `Retailer | Auto-Map | Refresh Triggered` : `Retailer | Auto-Map | Triggered`);
    const { generateRetailerConfig } = await import('../../ai');
    const generatedConfig = await generateRetailerConfig(html, url, currencyHint || undefined, localeHint, productId);
    if (generatedConfig) {
      extractionSteps.push(`Retailer | Auto-Map | Success`);
      
      const upsertData = { 
        ...generatedConfig, 
        ...learnedFlags, 
        domain, 
        active: true, 
        currency_hint: generatedConfig.currency_hint || currencyHint,
        re_auto_map: false
      };

      const autoMapTrace: string[] = [
        `Name: ${upsertData.name || 'Unknown'}`,
        `Domain: ${upsertData.domain}`,
        `Currency Hint: ${upsertData.currency_hint || 'None'}`,
        `Engine: ${upsertData.use_browser_scraper ? 'Browser Scraper' : (upsertData.use_impersonated_http ? 'Impersonated HTTP (Impit)' : 'Standard (HTTP)')}`
      ];
      if (upsertData.name_selectors && upsertData.name_selectors.length > 0) autoMapTrace.push(`Name Selectors: ${JSON.stringify(upsertData.name_selectors)}`);
      if (upsertData.price_selectors && upsertData.price_selectors.length > 0) autoMapTrace.push(`Price Selectors: ${JSON.stringify(upsertData.price_selectors)}`);
      if (upsertData.deal_price_selectors && upsertData.deal_price_selectors.length > 0) autoMapTrace.push(`Deal Price Selectors: ${JSON.stringify(upsertData.deal_price_selectors)}`);
      if (upsertData.member_price_selectors && upsertData.member_price_selectors.length > 0) autoMapTrace.push(`Member Price Selectors: ${JSON.stringify(upsertData.member_price_selectors)}`);
      if (upsertData.original_price_selectors && upsertData.original_price_selectors.length > 0) autoMapTrace.push(`Original Price Selectors: ${JSON.stringify(upsertData.original_price_selectors)}`);
      if (upsertData.image_selectors && upsertData.image_selectors.length > 0) autoMapTrace.push(`Image Selectors: ${JSON.stringify(upsertData.image_selectors)}`);
      if (upsertData.stock_selectors && upsertData.stock_selectors.length > 0) autoMapTrace.push(`Stock Selectors: ${JSON.stringify(upsertData.stock_selectors)}`);
      
      const jsonldKeys = [];
      if (upsertData.jsonld_name_key) jsonldKeys.push(`name: ${upsertData.jsonld_name_key}`);
      if (upsertData.jsonld_price_key) jsonldKeys.push(`price: ${upsertData.jsonld_price_key}`);
      if (upsertData.jsonld_image_key) jsonldKeys.push(`image: ${upsertData.jsonld_image_key}`);
      if (jsonldKeys.length > 0) {
        autoMapTrace.push(`JSON-LD Keys: { ${jsonldKeys.join(', ')} }`);
      }

      const settingsList = [];
      if (upsertData.use_proxy_http && upsertData.use_proxy_browser) {
        settingsList.push('Proxy (HTTP & Browser)');
      } else if (upsertData.use_proxy_http) {
        settingsList.push('Proxy (HTTP)');
      } else if (upsertData.use_proxy_browser) {
        settingsList.push('Proxy (Browser)');
      } else if (upsertData.use_proxy) {
        settingsList.push('Proxy');
      }
      if (settingsList.length > 0) {
        autoMapTrace.push(`Settings: ${settingsList.join(', ')}`);
      }

      logger.info(`Retailer | Auto-Map | Saving config for ${domain}`, 'Scraper', { 
        product_id: productId,
        trace: autoMapTrace
      });

      const domainConfig = await retailerRepository.upsert(upsertData);
      // Scoped to the domain that changed (issue #169). An argument-less call
      // drops every retailer's config, so one auto-map save made the next
      // scrape of every other domain re-read from the database -- and they all
      // arrive together, because the scheduler batches.
      configCache.invalidate(domain);
      extractionSteps.push(`Retailer | Auto-Map | Saved (Currency Hint: ${currencyHint})`);
      return domainConfig;
    }
  } catch (e) {
    extractionSteps.push(`Retailer | Auto-Map | Failed: ${(e as any).message}`);
  }
  return null;
}

/**
 * Heuristic non-AI fallback that inspects generic selectors and JSON-LD
 * schema to discover retailer configurations when AI is disabled or fails (issue #265).
 */
export async function handleHeuristicAutoMapping(options: {
  html: string;
  url: string;
  domain: string;
  currencyHint: string | null;
  localeHint: string;
  extractionSteps: string[];
  learnedFlags: any;
  existingConfig?: RetailerConfig | null;
}): Promise<RetailerConfig | null> {
  const { html, domain, currencyHint, extractionSteps, learnedFlags, existingConfig } = options;
  const cheerio = await import('cheerio');
  const $ = cheerio.load(html);

  extractionSteps.push(`Retailer | Auto-Map | Attempting heuristic non-AI selector discovery`);

  const genericPriceSelectors = await settingsCache.getPriceSelectors() || [];
  const genericImageSelectors = await settingsCache.getImageSelectors() || [];
  const genericNameSelectors = await settingsCache.getNameSelectors() || [];

  const foundPrices: string[] = [];
  for (const sel of genericPriceSelectors) {
    try {
      const parsed = parseSelector(sel);
      if ($(parsed.realSelector).length > 0) {
        foundPrices.push(sel);
      }
    } catch {}
  }

  const foundImages: string[] = [];
  for (const sel of genericImageSelectors) {
    try {
      const parsed = parseSelector(sel);
      if ($(parsed.realSelector).length > 0) {
        foundImages.push(sel);
      }
    } catch {}
  }

  const foundNames: string[] = [];
  for (const sel of genericNameSelectors) {
    try {
      const parsed = parseSelector(sel);
      if ($(parsed.realSelector).length > 0) {
        foundNames.push(sel);
      }
    } catch {}
  }

  const foundStock: string[] = [];
  const atcButtons = [
    'button[data-automation*="cart" i]',
    'button[id*="add-to-cart" i]',
    'button.add-to-cart',
    'button[name="add-to-cart"]',
    '#add-to-cart-button',
    'button.buy-now'
  ];
  for (const atc of atcButtons) {
    try {
      if ($(atc).length > 0) foundStock.push(atc);
    } catch {}
  }

  let jsonldPriceKey: string | null = null;
  let jsonldImageKey: string | null = null;
  let jsonldNameKey: string | null = null;

  findInJsonLd($, ['ProductGroup', 'Product'], (obj, idIndex) => {
    if (!jsonldPriceKey) {
      const offersRaw = obj.offers;
      if (Array.isArray(offersRaw)) {
        const firstOffer = resolveJsonLdNode(offersRaw[0], idIndex);
        if (firstOffer?.price !== undefined && firstOffer.price !== null) {
          jsonldPriceKey = 'offers[0].price';
        } else if (firstOffer?.lowPrice !== undefined && firstOffer.lowPrice !== null) {
          jsonldPriceKey = 'offers[0].lowPrice';
        }
      } else if (offersRaw) {
        const offerObj = resolveJsonLdNode(offersRaw, idIndex);
        if (offerObj?.price !== undefined && offerObj.price !== null) {
          jsonldPriceKey = 'offers.price';
        } else if (offerObj?.lowPrice !== undefined && offerObj.lowPrice !== null) {
          jsonldPriceKey = 'offers.lowPrice';
        } else if (Array.isArray(offerObj?.offers)) {
          const nested = resolveJsonLdNode(offerObj.offers[0], idIndex);
          if (nested?.price !== undefined && nested.price !== null) {
            jsonldPriceKey = 'offers.offers[0].price';
          }
        }
      }

      if (!jsonldPriceKey && obj.price !== undefined && obj.price !== null) {
        jsonldPriceKey = 'price';
      }

      if (!jsonldPriceKey && Array.isArray(obj.hasVariant)) {
        const firstVariant = resolveJsonLdNode(obj.hasVariant[0], idIndex);
        if (firstVariant?.offers || firstVariant?.price) {
          jsonldPriceKey = 'price';
        }
      }
    }
    if (!jsonldImageKey && obj.image) {
      jsonldImageKey = 'image';
    }
    if (!jsonldNameKey && obj.name) {
      jsonldNameKey = 'name';
    }
  });

  const hasPrice = foundPrices.length > 0 || jsonldPriceKey !== null;
  if (!hasPrice) {
    extractionSteps.push(`Retailer | Auto-Map | Heuristic discovery found no price rules`);
    return null;
  }

  /*
   * `retailer_configs` updates are gated on presence, not emptiness: a field in
   * the payload replaces the stored value even when it is empty, which is how
   * an admin clears a list (issue #32). The repository spells out the
   * consequence -- "callers that must not clobber existing data (e.g. AI
   * auto-mapping) simply omit fields they have no values for" -- and the AI
   * path builds its payload field by field for exactly that reason.
   *
   * This one was a single object literal naming every field, so each sweep that
   * found nothing passed `[]` or `null` and deleted whatever a user or the AI
   * had learned for the domain: its image, name and stock selectors, its
   * JSON-LD keys, its currency hint and its `prefer_jsonld_image` choice. A
   * re-map of a page with no recognised gallery markup wiped a hand-curated
   * image selector (issue #318).
   */
  const upsertData: Partial<RetailerConfig> = {
    ...learnedFlags,
    domain,
    name: existingConfig?.name || autoNameFor(domain),
    active: true,
    re_auto_map: false,
  };

  if (currencyHint) upsertData.currency_hint = currencyHint;
  if (foundImages.length > 0) upsertData.image_selectors = foundImages.slice(0, 5);
  if (foundNames.length > 0) upsertData.name_selectors = foundNames.slice(0, 5);
  if (foundStock.length > 0) upsertData.stock_selectors = foundStock.slice(0, 5);
  if (jsonldPriceKey) upsertData.jsonld_price_key = jsonldPriceKey;
  if (jsonldImageKey) upsertData.jsonld_image_key = jsonldImageKey;
  if (jsonldNameKey) upsertData.jsonld_name_key = jsonldNameKey;
  // Only ever set positively. `false` is not "no opinion" here -- it pins the
  // domain against the global default, which a sweep that merely found no
  // JSON-LD image has no business doing.
  if (jsonldImageKey !== null && foundImages.length === 0) {
    upsertData.prefer_jsonld_image = true;
  }

  if (!existingConfig?.variant_config) {
    try {
      const detectedVariant = detectVariantConfigHeuristically(html, existingConfig || undefined, {
        currencyHint: currencyHint || undefined,
      });
      if (detectedVariant && detectedVariant.config.mode !== 'schema') {
        upsertData.variant_config = detectedVariant.config;
        extractionSteps.push(
          `Retailer | Auto-Map | Heuristic variant strategy detected (${detectedVariant.config.mode}: ${detectedVariant.variants.length} variants)`
        );
      }
    } catch {
      // Non-fatal: variant detection failure must not block heuristic retailer save
    }
  }

  /*
   * `foundPrices` is the subset of `generic_price_selectors` that matched, and
   * is deliberately not stored. Writing it to the domain's own
   * `price_selectors` would:
   *
   *  - switch the generic pass off for this domain. Extraction runs the
   *    retailer's price selectors *or* the global list, never both, so the
   *    domain would be frozen on whichever generic selectors happened to match
   *    this one page -- and a retailer that later moved its price to a
   *    different generically-matched element would no longer be followed;
   *  - reclassify those same matches from `generic-css` (consensus weight 0.2)
   *    to `custom-css` (1.5), so one loose generic match carries consensus on
   *    its own where five distinct ones were needed before. The low weight is
   *    the point: `.price` matching a page is not evidence that the number it
   *    holds is the product's price;
   *  - be undone regardless. `runAutoRetailerConfig` refuses to promote a
   *    generic selector and strips pre-existing ones from the stored arrays, so
   *    the next successful scrape emptied the list again.
   *
   * What this sweep does learn is knowledge the global defaults cannot express:
   * which JSON-LD key holds the price, and which add-to-cart button the page
   * uses (issue #318).
   */
  if (foundPrices.length > 0) {
    extractionSteps.push(
      `Retailer | Auto-Map | Heuristic matched ${foundPrices.length} global default price rule(s); not stored as retailer rules, they already run on every scrape`
    );
  }

  const domainConfig = await retailerRepository.upsert(upsertData);
  configCache.invalidate(domain);
  extractionSteps.push(`Retailer | Auto-Map | Heuristic discovery saved config successfully`);
  return domainConfig;
}

export async function handleRestoreStatus(
  result: ScrapedProductWithVoting,
  domainConfig: RetailerConfig | null,
  overrideConfig: boolean,
  challenge: string | null,
  extractionSteps: string[]
): Promise<void> {
  if (result.price && domainConfig && !overrideConfig && !challenge) {
    await restoreRetailerStatus(domainConfig, extractionSteps);
  }
}

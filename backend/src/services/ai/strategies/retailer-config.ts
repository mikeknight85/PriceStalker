import { load } from 'cheerio';
import { RetailerConfig } from '../../../models';
import { currencyCache } from '../../../utils/i18n/currency/cache';
import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import { RETAILER_GENERATION_PROMPT } from '../prompts';
import { extractJson } from '../parsers';
import { getAIProvider } from '../client';
import { prepareHtmlForAI } from '../html-preprocessor';
import { normalizeSelector, parseSelector } from '../../scraper/core/selectors';

export function validateSelector(selector: string, url: string, field?: string): boolean {
  if (!selector || typeof selector !== 'string') return false;
  const trimmed = selector.trim();
  
  // 1. Rejects bare single-tag selectors like span, div, p
  const bareTagPattern = /^(span|div|p)$/i;
  if (bareTagPattern.test(trimmed)) {
    logger.warn(`AI | Auto-Map | Selector Validation | Rejected bare tag selector "${trimmed}" for ${url}`, 'AI');
    return false;
  }

  // 2. Reject modal, dialog, popup, menu, and cross-sell noise for name and price
  if (
    field === 'name' ||
    field === 'name_selectors' ||
    field === 'price' ||
    field === 'price_selectors' ||
    field === 'deal_price_selectors'
  ) {
    if (/(modal|dialog|popup|alertdialog|toc-menu|cross-sell|\.d-none|\[hidden\])/i.test(trimmed)) {
      logger.warn(`AI | Auto-Map | Selector Validation | Rejected noise selector "${trimmed}" for ${field} on ${url}`, 'AI');
      return false;
    }
  }

  // 3. Rejects selectors matching hashed CSS-in-JS patterns or CSS modules (e.g. .css-1x84a9z, --3k9xZ1),
  // while permitting standard BEM modifier classes (e.g. .price--current, .product__price--compare-at).
  const hashPattern = /(\.(css|sc|styled|styles)-[a-z0-9]{5,10}\b|--(?=[a-z0-9_-]*\d)[a-z0-9_-]{5,}\b|\[class\*=['"]?(css|sc|styled)-)/i;
  if (hashPattern.test(trimmed)) {
    logger.warn(`AI | Auto-Map | Selector Validation | Rejected hashed CSS-in-JS class in "${trimmed}" for ${url}`, 'AI');
    return false;
  }

  // 4. Rejects bare un-scoped accessibility/utility classes (e.g. .a-offscreen, .sr-only,
  // .visually-hidden), which match every offscreen string on the page rather than the
  // product element. Amazon's .a-offscreen is the motivating case: unscoped it collects
  // carousel and accessory prices alongside the buy-box one (issue #236).
  const bareUtilityPattern = /^(?:span|div|p|a)?\.(?:a-offscreen|sr-only|visually-hidden|screen-reader-text|hidden-text)$/i;
  if (bareUtilityPattern.test(trimmed)) {
    logger.warn(`AI | Auto-Map | Selector Validation | Rejected bare utility selector "${trimmed}" for ${url} (must be scoped to a parent container)`, 'AI');
    return false;
  }

  // 5. Cheerio syntax check - parse selector first to separate realSelector from ::attr() and modifiers
  try {
    const parsed = parseSelector(trimmed);
    if (parsed.engine === 'regex' || parsed.engine === 'xpath') {
      return true;
    }
    const $ = load('<div></div>');
    $(parsed.realSelector || trimmed);
    return true;
  } catch (err: any) {
    logger.warn(`AI | Auto-Map | Selector Validation | Rejected invalid CSS syntax "${trimmed}" for ${url} | Error: ${err.message}`, 'AI');
    return false;
  }
}

function cleanAndValidateSelectors(selectors: any, url: string, field?: string): string[] {
  if (!Array.isArray(selectors)) return [];
  return selectors
    .filter((sel): sel is string => typeof sel === 'string')
    .map(sel => normalizeSelector(sel))
    .filter(sel => validateSelector(sel, url, field));
}

/**
 * Generates a retailer configuration (selectors) for a new domain.
 */
export async function generateRetailerConfig(
  html: string, 
  url: string, 
  currencyHint?: string, 
  localeHint?: string, 
  productId?: number
): Promise<Partial<RetailerConfig> | null> {
  try {
    const settings = await settingsCache.getAISettings();
    if (!settings?.ai_auto_mapping_enabled) return null;

    logger.info(`AI | Auto-Map | Generating config for ${url}`, 'AI');
    const preparedHtml = await prepareHtmlForAI(html, url);
    
    let prompt = RETAILER_GENERATION_PROMPT;
    if (currencyHint) {
      prompt = `Context: This site appears to use currency ${currencyHint}${localeHint ? ' and locale ' + localeHint : ''}.\n\n` + prompt;
    }
    prompt += preparedHtml;

    const provider = getAIProvider(settings);
    const response = await provider.generate(prompt, { 
      productId, 
      jsonMode: true,
      retryLabel: `${settings.ai_provider}-AutoMap` 
    });

    const data = extractJson(response.text);
    if (!data) {
      logger.warn(`AI | Auto-Map | Failed to parse JSON from AI response for ${url}`, 'AI', { response: response.text });
      return null;
    }
    
    logger.info(`AI | Auto-Map | Data received for ${url}`, 'AI', { 
      retailer_name: data.retailer_name,
      currency: data.currency,
      price_selectors: data.price_selectors,
      deal_selectors: data.deal_price_selectors,
      member_selectors: data.member_price_selectors,
      name_selectors: data.name_selectors,
      image_selectors: data.image_selectors,
      stock_selectors: data.stock_selectors,
      jsonld: {
        name: data.jsonld_name_key,
        price: data.jsonld_price_key,
        image: data.jsonld_image_key
      }
    });

    let finalCurrency = currencyHint || null;
    if (data.currency) {
      const cleanCurrency = data.currency.toUpperCase().trim();
      const globalCurrencies = await currencyCache.getGlobalCurrencies();
      const isValid = globalCurrencies.some(c => c.iso === cleanCurrency);
      if (isValid) {
        finalCurrency = cleanCurrency;
      } else {
        logger.warn(`AI | Auto-Map | Rejected invalid currency code from AI: "${data.currency}" for ${url}. Falling back to hint: ${currencyHint || 'none'}.`, 'AI');
      }
    }

    // Only include fields the AI actually produced values for. The upsert
    // treats a present-but-empty field as an explicit clear (issue #32), so
    // including empty lists here would wipe previously learned selectors.
    const resultConfig: Partial<RetailerConfig> = { active: true };
    if (data.retailer_name) resultConfig.name = data.retailer_name;
    if (finalCurrency) resultConfig.currency_hint = finalCurrency;

    const selectorFields = [
      ['name_selectors', data.name_selectors],
      ['price_selectors', data.price_selectors],
      ['deal_price_selectors', data.deal_price_selectors],
      ['member_price_selectors', data.member_price_selectors],
      ['pre_order_price_selectors', data.pre_order_price_selectors],
      ['original_price_selectors', data.original_price_selectors],
      ['image_selectors', data.image_selectors],
      ['stock_selectors', data.stock_selectors],
    ] as const;
    for (const [field, raw] of selectorFields) {
      const cleaned = cleanAndValidateSelectors(raw, url, field);
      if (cleaned.length > 0) resultConfig[field] = cleaned;
    }

    if (data.jsonld_name_key) resultConfig.jsonld_name_key = data.jsonld_name_key;
    if (data.jsonld_price_key) resultConfig.jsonld_price_key = data.jsonld_price_key;
    if (data.jsonld_image_key) resultConfig.jsonld_image_key = data.jsonld_image_key;
    if (typeof data.prefer_jsonld_image === 'boolean') {
      resultConfig.prefer_jsonld_image = data.prefer_jsonld_image;
    }

    // Quality gate: require at least one valid price selector (standard, deal, member, pre-order) or a JSON-LD price key
    const hasPriceSelector = Boolean(
      (resultConfig.price_selectors && resultConfig.price_selectors.length > 0) ||
      (resultConfig.deal_price_selectors && resultConfig.deal_price_selectors.length > 0) ||
      (resultConfig.member_price_selectors && resultConfig.member_price_selectors.length > 0) ||
      (resultConfig.pre_order_price_selectors && resultConfig.pre_order_price_selectors.length > 0)
    );
    const hasJsonLdPrice = !!resultConfig.jsonld_price_key;
    if (!hasPriceSelector && !hasJsonLdPrice) {
      let retailer_domain: string | undefined;
      try { retailer_domain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
      logger.warn(`AI | Auto-Map | Rejected generated config for ${url} because no valid price selectors or JSON-LD price keys were found after validation.`, 'AI', {
        retailer_domain,
        product_url: url,
      });
      return null;
    }
    
    return resultConfig;
  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    let retailer_domain: string | undefined;
    try { retailer_domain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
    if (errorMsg.includes('429') || errorMsg.includes('prepayment credits are depleted')) {
      logger.error(`AI | Auto-Map Failed | Quota/Billing Error (429) | ${url}`, 'AI', {
        retailer_domain,
        product_url: url,
        error: errorMsg,
      });
    } else {
      logger.error(`AI | Auto-Map Failed | ${url}`, 'AI', {
        retailer_domain,
        product_url: url,
        error,
      });
    }
    return null;
  }
}

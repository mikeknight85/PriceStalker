import { CheerioAPI } from 'cheerio';
import { RetailerConfig } from '../../../../models';
import { CANONICAL_SELECTOR_ARRAYS } from '../../../../utils/system/cache/SettingsCache';
import { StockCandidate } from './index';

export interface StockPhraseSet {
  pre: string[];
  oos: string[];
  is: string[];
  fulfillmentNegation?: string[];
}

const ACTIVE_BUY_CTA_PHRASES = [
  'add to cart',
  'add to basket',
  'add to bag',
  'add to trolley',
  'buy now',
  'buy it now',
  'purchase now',
  'order now',
  'in den warenkorb',
  'ajouter au panier',
  'añadir al carrito',
  'aggiungi al carrello',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Masks channel-specific fulfillment negation phrases (e.g. "Not available in store",
 * "Not available for pickup") before running out-of-stock phrase matching so items
 * available for online delivery are not falsely classified as out_of_stock.
 */
export function maskFulfillmentNegationPhrases(text: string, negationPhrases?: string[]): string {
  const normalized = text.replace(/\s+/g, ' ');
  const phrases = negationPhrases !== undefined
    ? negationPhrases
    : CANONICAL_SELECTOR_ARRAYS.generic_fulfillment_negation_phrases;

  const sorted = phrases
    .map(p => p.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  if (sorted.length === 0) return normalized;

  let masked = normalized;
  for (const phrase of sorted) {
    const patternBody = escapeRegex(phrase).replace(/\s+/g, '\\s+');
    const prefix = /^[a-z0-9]/i.test(phrase) ? '\\b' : '';
    const suffix = /[a-z0-9]$/i.test(phrase) ? '\\b' : '';
    const regex = new RegExp(`${prefix}${patternBody}${suffix}`, 'gi');
    masked = masked.replace(regex, ' ');
  }

  return masked.replace(/\s+/g, ' ');
}

function isElementDisabled($: CheerioAPI, el: any): boolean {
  const attribs = el?.attribs || {};
  if (attribs.disabled !== undefined && String(attribs.disabled).toLowerCase() !== 'false') {
    return true;
  }
  if (String(attribs['aria-disabled'] || '').toLowerCase() === 'true') {
    return true;
  }
  if (String(attribs['data-disabled'] || '').toLowerCase() === 'true') {
    return true;
  }
  if (attribs.hidden !== undefined || String(attribs['aria-hidden'] || '').toLowerCase() === 'true') {
    return true;
  }
  if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(String(attribs.style || ''))) {
    return true;
  }
  const classNames = String(attribs.class || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (classNames.some(c => c === 'disabled' || c === 'd-none' || c === 'hidden' || /(?:^|[-_])disabled$/i.test(c))) {
    return true;
  }
  if ($(el).closest('fieldset[disabled], [aria-disabled="true"], [hidden], [aria-hidden="true"], .disabled, .d-none').length > 0) {
    return true;
  }
  return false;
}

function getButtonLabel($: CheerioAPI, el: any): string {
  const attribs = el?.attribs || {};
  const raw = $(el).text().trim() || String(attribs.value || '') || String(attribs['aria-label'] || '');
  return raw.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Extracts stock status using generic phrases in targeted areas.
 */
export function checkGenericStockPhrases(
  $: CheerioAPI,
  phrases: StockPhraseSet,
  domainConfig?: Partial<RetailerConfig>
): StockCandidate | null {
  let targetedArea = $('main, [role="main"], #main, .main-content, .product-detail, .pdp-main, .product-info, [class*="product-page" i], [class*="product-container" i]').first();

  if (targetedArea.length === 0) {
    targetedArea = $('body');
  }

  if (targetedArea.length === 0) return null;

  // Clone and prune noise for phrase matching to prevent reading from script/style/json-ld blocks
  const prunedArea = targetedArea.clone();
  prunedArea.find('script, style, noscript').remove();

  const rawText = prunedArea.text().toLowerCase();
  const maskedText = maskFulfillmentNegationPhrases(rawText, phrases.fulfillmentNegation);

  const interactiveElements = prunedArea.find('button, a, input[type="submit"], input[type="button"], [role="button"], .btn, .button');

  const hasAddToCartButton = interactiveElements.filter((_, el) => {
    if (isElementDisabled($, el)) return false;
    const text = getButtonLabel($, el);
    if (!text) return false;
    return phrases.is.some((p: string) => text.includes(p.toLowerCase())) &&
           !text.includes('pre-order') && !text.includes('preorder') &&
           !text.includes('out of stock') && !text.includes('sold out');
  }).length > 0;

  // Strengthened primary purchase CTA check: only explicit purchase actions (never passive
  // tokens like 'available' or 'clearance') inside enabled, non-nav/footer/carousel controls.
  const hasActiveBuyCta = interactiveElements.filter((_, el) => {
    if (isElementDisabled($, el)) return false;
    if (
      $(el).closest(
        'nav, header, footer, aside, [class*="recommend" i], [class*="related" i], [class*="similar" i], [class*="carousel" i], [class*="upsell" i], [class*="cross-sell" i], [class*="frequently-bought" i], [class*="also-bought" i], [id*="recommend" i], [id*="related" i], [id*="carousel" i], [id*="upsell" i]'
      ).length > 0
    ) {
      return false;
    }
    const text = getButtonLabel($, el);
    if (!text || text.length > 60) return false;

    const matchesBuyAction = ACTIVE_BUY_CTA_PHRASES.some(p => text.includes(p));
    if (!matchesBuyAction) return false;

    if (
      /\b(?:buy\s+now[,.\s]+pay\s+later|afterpay|klarna|zip\s*pay|affirm|sezzle|humm|laybuy|pay\s+in\s+4|pay\s+later|learn\s+more|how\s+it\s+works|why\s+can'?t)\b/i.test(
        text
      )
    ) {
      return false;
    }

    if (
      text.includes('pre-order') ||
      text.includes('preorder') ||
      text.includes('out of stock') ||
      text.includes('sold out') ||
      text.includes('unavailable') ||
      text.includes('notify')
    ) {
      return false;
    }

    if (phrases.pre.some((p: string) => text.includes(p.toLowerCase()))) return false;
    if (phrases.oos.some((p: string) => text.includes(p.toLowerCase()))) return false;

    return true;
  }).length > 0;

  // Specific generic tokens
  if (rawText.includes('schema.org/instock') || rawText.includes('schema.org/onlineonly')) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'instock/onlineonly', confidence: 0.50 };
  }
  if (rawText.includes('schema.org/outofstock')) {
    return { value: 'out_of_stock', method: 'generic-phrases', context: 'outofstock', confidence: 0.50 };
  }
  if (rawText.includes('schema.org/preorder')) {
    return { value: 'pre_order', method: 'generic-phrases', context: 'preorder', confidence: 0.50 };
  }

  // Member only check
  const memberPhrases = (domainConfig?.member_only_phrases?.length ? domainConfig.member_only_phrases : []) || [];
  if (memberPhrases.some((p: string) => rawText.includes(p.toLowerCase()))) {
    return { value: 'member_only', method: 'generic-phrases', context: 'member-only-phrases', confidence: 0.50 };
  }

  // Pre-order phrases precede active buy CTA and OOS checks
  if (phrases.pre.some((p: string) => rawText.includes(p.toLowerCase()))) {
    return { value: 'pre_order', method: 'generic-phrases', context: 'generic-pre-phrases', confidence: 0.50 };
  }

  // An enabled, interactive primary purchase CTA supersedes ambient body OOS phrases
  // (e.g. store-fulfillment notices), unless explicit schema OOS or pre-order dictated otherwise.
  if (hasActiveBuyCta) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'active-buy-cta', confidence: 0.50 };
  }

  if (phrases.oos.some((p: string) => maskedText.includes(p.toLowerCase()))) {
    return { value: 'out_of_stock', method: 'generic-phrases', context: 'generic-oos-phrases', confidence: 0.50 };
  }

  if (hasAddToCartButton || phrases.is.some((p: string) => maskedText.includes(p.toLowerCase()))) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'generic-is-phrases', confidence: 0.50 };
  }

  return null;
}

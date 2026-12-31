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

type CheerioNode = ReturnType<CheerioAPI>;

const BUY_BUTTON_PHRASES = [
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

const BUY_BUTTON_SELECTOR =
  'button, a, input[type="submit"], input[type="button"], [role="button"], .btn, .button';

const MAX_BUY_BUTTON_LABEL_LENGTH = 60;

/** Labels that contain a buy phrase but do not buy the product right now. */
const NON_PURCHASE_LABEL_PATTERN =
  /\b(?:buy\s+now[,.\s]+pay\s+later|afterpay|klarna|zip\s*pay|affirm|sezzle|humm|laybuy|pay\s+in\s+4|pay\s+later|learn\s+more|how\s+it\s+works|why\s+can'?t)\b/i;

const NON_PURCHASE_LABEL_PHRASES = [
  'pre-order',
  'preorder',
  'out of stock',
  'sold out',
  'unavailable',
  'notify',
];

/** Containers whose buy buttons belong to some other product. */
const SECONDARY_CONTAINER_SELECTOR =
  'nav, header, footer, aside, [class*="recommend" i], [class*="related" i], [class*="similar" i], [class*="carousel" i], [class*="upsell" i], [class*="cross-sell" i], [class*="frequently-bought" i], [class*="also-bought" i], [id*="recommend" i], [id*="related" i], [id*="carousel" i], [id*="upsell" i]';

const INACTIVE_BUTTON_CLASS_PATTERN =
  /(?:^|[-_])(disabled|sold[-_]?out|out[-_]?of[-_]?stock|unavailable)(?:$|[-_])/;

const HIDDEN_CLASS_TOKENS = new Set(['hidden', 'is-hidden', 'visually-hidden', 'sr-only']);

const RESPONSIVE_VISIBLE_D_NONE_PATTERN =
  /\bd-(sm|md|lg|xl|xxl)-(block|inline|flex|grid|table)\b/i;

const INACTIVE_ANCESTOR_SELECTOR =
  'fieldset[disabled], [aria-disabled="true"], [hidden], [aria-hidden="true"], .disabled';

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

function hasHiddenInlineStyle(node: CheerioNode): boolean {
  const style = (node.attr('style') || '').toLowerCase();
  return (
    /(?:^|;)\s*display\s*:\s*none\b/.test(style) ||
    /(?:^|;)\s*visibility\s*:\s*hidden\b/.test(style)
  );
}

function isButtonInactive($: CheerioAPI, $el: CheerioNode): boolean {
  if ($el.attr('disabled') !== undefined) return true;
  if (($el.attr('aria-disabled') || '').toLowerCase() === 'true') return true;
  if (($el.attr('data-disabled') || '').toLowerCase() === 'true') return true;
  if (($el.attr('data-available') || '').toLowerCase() === 'false') return true;
  if (($el.attr('data-soldout') || '').toLowerCase() === 'true') return true;
  if (($el.attr('data-sold-out') || '').toLowerCase() === 'true') return true;

  const classTokens = ($el.attr('class') || '').toLowerCase().split(/\s+/).filter(Boolean);
  for (const token of classTokens) {
    if (HIDDEN_CLASS_TOKENS.has(token)) return true;
    if (INACTIVE_BUTTON_CLASS_PATTERN.test(token) && !/^(?:not|non)[-_]disabled$/.test(token)) {
      return true;
    }
  }

  if (hasHiddenInlineStyle($el)) return true;
  // `closest` starts at the button itself, so this also covers its own attributes.
  if ($el.closest(INACTIVE_ANCESTOR_SELECTOR).length > 0) return true;

  let ancestorHidden = false;
  $el.parents().each((_, parent) => {
    if (hasHiddenInlineStyle($(parent))) {
      ancestorHidden = true;
      return false;
    }
  });

  return ancestorHidden;
}

function getButtonLabel($el: CheerioNode): string {
  const raw = $el.text().trim() || $el.attr('value') || $el.attr('aria-label') || '';
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The single answer to "can this product be bought from this page right now?".
 *
 * A control counts only if its label is an explicit purchase action, nothing in
 * the label says otherwise (instalment plans, pre-orders, sold out), it does not
 * sit in a widget selling another product, and it is neither disabled nor hidden.
 * Checks run cheapest first: ancestors are walked only for matching labels.
 */
function hasActiveBuyButton($: CheerioAPI, area: CheerioNode, phrases: StockPhraseSet): boolean {
  const disqualifyingPhrases = [...NON_PURCHASE_LABEL_PHRASES, ...phrases.pre, ...phrases.oos]
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  return area.find(BUY_BUTTON_SELECTOR).toArray().some((el) => {
    const $el = $(el);
    const label = getButtonLabel($el);
    if (!label || label.length > MAX_BUY_BUTTON_LABEL_LENGTH) return false;
    if (!BUY_BUTTON_PHRASES.some((p) => label.includes(p))) return false;
    if (NON_PURCHASE_LABEL_PATTERN.test(label)) return false;
    if (disqualifyingPhrases.some((p) => label.includes(p))) return false;
    if ($el.closest(SECONDARY_CONTAINER_SELECTOR).length > 0) return false;
    return !isButtonInactive($, $el);
  });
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

  // Clone and prune noise for phrase matching to prevent reading from
  // script/style/json-ld blocks, page chrome, and closed or hidden modals and
  // templates. Scoped to the phrase-matching clone only -- `targetedArea`
  // itself is untouched, so this prunes nothing the extractors read.
  const prunedArea = targetedArea.clone();
  prunedArea
    .find('script, style, noscript, header, footer, nav, template, dialog:not([open]), [hidden]')
    .remove();
  prunedArea.find('.d-none').each((_, el) => {
    const classAttr = $(el).attr('class') || '';
    if (!RESPONSIVE_VISIBLE_D_NONE_PATTERN.test(classAttr)) {
      $(el).remove();
    }
  });
  const textToSearch = prunedArea.text().toLowerCase();
  const maskedText = maskFulfillmentNegationPhrases(textToSearch, phrases.fulfillmentNegation);

  // Specific generic tokens
  if (textToSearch.includes('schema.org/instock') || textToSearch.includes('schema.org/onlineonly')) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'instock/onlineonly', confidence: 0.50 };
  }
  if (textToSearch.includes('schema.org/outofstock')) {
    return { value: 'out_of_stock', method: 'generic-phrases', context: 'outofstock', confidence: 0.50 };
  }
  if (textToSearch.includes('schema.org/preorder')) {
    return { value: 'pre_order', method: 'generic-phrases', context: 'preorder', confidence: 0.50 };
  }

  // Member only check
  const memberPhrases = (domainConfig?.member_only_phrases?.length ? domainConfig.member_only_phrases : []) || [];
  if (memberPhrases.some((p: string) => textToSearch.includes(p.toLowerCase()))) {
    return { value: 'member_only', method: 'generic-phrases', context: 'member-only-phrases', confidence: 0.50 };
  }

  // Buy signals / Precedence Check
  // Check preorder phrases first, then an active buy CTA (issue #346) so stray body-text
  // OOS phrases (e.g. "discontinued" in press quotes) do not override an enabled Add to Cart button.
  if (phrases.pre.some((p: string) => textToSearch.includes(p.toLowerCase()))) {
    return { value: 'pre_order', method: 'generic-phrases', context: 'generic-pre-phrases', confidence: 0.50 };
  }
  if (hasActiveBuyButton($, prunedArea, phrases)) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'active-buy-button', confidence: 0.50 };
  }
  if (phrases.oos.some((p: string) => maskedText.includes(p.toLowerCase()))) {
    return { value: 'out_of_stock', method: 'generic-phrases', context: 'generic-oos-phrases', confidence: 0.50 };
  }
  if (phrases.is.some((p: string) => maskedText.includes(p.toLowerCase()))) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'generic-is-phrases', confidence: 0.50 };
  }

  return null;
}

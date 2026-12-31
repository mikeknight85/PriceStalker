import { CheerioAPI } from 'cheerio';
import { RetailerConfig } from '../../../../models';
import { StockCandidate } from './index';

const BUY_BUTTON_PHRASES = [
  'add to cart',
  'add to basket',
  'add to bag',
  'add to trolley',
  'buy now',
];

const INACTIVE_BUTTON_CLASS_PATTERN =
  /(?:^|[-_])(disabled|sold[-_]?out|out[-_]?of[-_]?stock|unavailable)(?:$|[-_])/;

const HIDDEN_CLASS_TOKENS = new Set(['hidden', 'is-hidden', 'visually-hidden', 'sr-only']);

const RESPONSIVE_VISIBLE_D_NONE_PATTERN =
  /\bd-(sm|md|lg|xl|xxl)-(block|inline|flex|grid|table)\b/i;

function hasHiddenInlineStyle(node: ReturnType<CheerioAPI>): boolean {
  const style = (node.attr('style') || '').toLowerCase();
  return (
    /(?:^|;)\s*display\s*:\s*none\b/.test(style) ||
    /(?:^|;)\s*visibility\s*:\s*hidden\b/.test(style)
  );
}

function isButtonInactive($: CheerioAPI, $el: ReturnType<CheerioAPI>): boolean {
  if ($el.attr('disabled') !== undefined) return true;
  if (($el.attr('aria-disabled') || '').toLowerCase() === 'true') return true;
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

  let ancestorHidden = false;
  $el.parents().each((_, parent) => {
    if (hasHiddenInlineStyle($(parent))) {
      ancestorHidden = true;
      return false;
    }
  });

  return ancestorHidden;
}

/**
 * Extracts stock status using generic phrases in targeted areas.
 */
export function checkGenericStockPhrases(
  $: CheerioAPI, 
  phrases: { pre: string[], oos: string[], is: string[] },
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

  const disqualifyingPhrases = [
    'pre-order',
    'preorder',
    'out of stock',
    'sold out',
    ...phrases.pre,
    ...phrases.oos,
  ]
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  const hasAddToCartButton =
    prunedArea
      .find('button, input[type="submit"], input[type="button"], a, .btn, .button')
      .filter((_, el) => {
        const $el = $(el);
        const rawText = $el.is('input') ? $el.attr('value') || '' : $el.text();
        const text = rawText.replace(/\s+/g, ' ').trim().toLowerCase();
        if (text.length === 0 || text.length > 80) return false;
        if (!BUY_BUTTON_PHRASES.some((p) => text.includes(p))) return false;
        if (disqualifyingPhrases.some((p) => text.includes(p))) return false;
        return !isButtonInactive($, $el);
      }).length > 0;
  
  // Specific generic tokens
  if (textToSearch.includes('schema.org/instock') || textToSearch.includes('add to trolley')) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'instock/trolley', confidence: 0.50 };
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
  if (hasAddToCartButton) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'active-buy-button', confidence: 0.50 };
  }
  if (phrases.oos.some((p: string) => textToSearch.includes(p.toLowerCase()))) {
    return { value: 'out_of_stock', method: 'generic-phrases', context: 'generic-oos-phrases', confidence: 0.50 };
  }
  if (phrases.is.some((p: string) => textToSearch.includes(p.toLowerCase()))) {
    return { value: 'in_stock', method: 'generic-phrases', context: 'generic-is-phrases', confidence: 0.50 };
  }

  return null;
}

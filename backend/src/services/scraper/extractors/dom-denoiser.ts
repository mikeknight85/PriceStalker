import { CheerioAPI } from 'cheerio';
import { RetailerConfig } from '../../../models/types';
import { parseSelector } from '../core/selectors';
import { isJsonLdScript } from './jsonld-utils';

// Target CSS selectors matching structural noise containers
export const NOISE_CONTAINERS = [
  'header', 'footer', 'nav', 'aside',
  'dialog', '[role="dialog"]', '[role="alertdialog"]',
  'div[class*="modal" i]', 'section[class*="modal" i]', 'aside[class*="modal" i]',
  'div[class*="popup" i]', 'section[class*="popup" i]', 'aside[class*="popup" i]',
  '.d-none', '[hidden]',
  '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
  'aside[class*="related" i]', 'section[class*="related" i]', 'div[class*="related-products" i]', 'div[class*="related-items" i]',
  'aside[class*="recommend" i]', 'section[class*="recommend" i]', 'div[class*="recommendations" i]', 'div[class*="recommended-products" i]',
  'aside[class*="upsell" i]', 'section[class*="upsell" i]', 'div[class*="upsell" i]',
  'aside[class*="cross-sell" i]', 'section[class*="cross-sell" i]', 'div[class*="cross-sell" i]',
  'aside[class*="crosssell" i]', 'section[class*="crosssell" i]', 'div[class*="crosssell" i]',
  'aside[class*="carousel" i]', 'section[class*="carousel" i]', 'div[class*="carousel" i]',
  'aside[class*="sidebar" i]', 'div[class*="sidebar" i]',
  'div[class*="breadcrumb" i]', 'nav[class*="breadcrumb" i]',
  'section[class*="review" i]', 'div[class*="reviews" i]', 'div[class*="customer-reviews" i]',
  'div[class*="rating" i]',
  'aside[class*="sponsored" i]', 'section[class*="sponsored" i]', 'div[class*="sponsored" i]',
  'aside[class*="advertisement" i]', 'section[class*="advertisement" i]', 'div[class*="advertisement" i]',
  'div[class*="social" i]', 'div[class*="share" i]',
  'aside[class*="recently-viewed" i]', 'section[class*="recently-viewed" i]', 'div[class*="recently-viewed" i]',
  'div[class*="similar-products" i]', 'section[class*="similar-products" i]', 'div[class*="similar-items" i]',
  '[id*="sponsored-products" i]', '[id*="customer-reviews" i]',
  '[id*="frequently-bought" i]', '[id*="dp-ads-" i]',
  '[id*="recommendations" i]', '[id*="similarities" i]',
  '#desktop-dp-sims_purchase-similarities-sims-feature', '#similarities_feature_div',
  '#sp_detail', '#sp_detail2', '#rhf', '#huc-v2-subcart-feature-div',
  'template'
  // `[aria-hidden="true"]` is deliberately NOT here.
  //
  // aria-hidden means "hide this from assistive technology", not "this is
  // invisible". It is routinely set on content that is perfectly visible,
  // precisely when a screen-reader-friendly equivalent sits beside it. Steam
  // does exactly that on every discounted product (issue #291):
  //
  //   <div class="discount_block" data-price-final="1679" data-discount="70">
  //     <div class="discount_pct" aria-hidden="true">-70%</div>
  //     <div class="discount_prices" aria-hidden="true">      <-- the visible price
  //       <div class="discount_original_price">CHF 55.99</div>
  //       <div class="discount_final_price">CHF 16.79</div>
  //     </div>
  //     <span class="discount_aria_label">70% off. CHF 55.99 normally,
  //       discounted to CHF 16.79</span>                      <-- the SR version
  //   </div>
  //
  // Pruning it deleted the sale price off every Steam page. A DLC on sale was
  // left with zero price candidates; a game was left with the "Add all DLC to
  // Cart" total standing in as its price, which is worse because it looks like
  // a successful scrape.
  //
  // Genuinely invisible content is still pruned by `[hidden]` and `.d-none`
  // above, and inactive carousel slides -- the other common use of aria-hidden
  // -- are covered by the `[class*="carousel" i]` containers and by
  // RECOMMENDATION_CONTAINERS (issues #236, #283). Do not add it back without
  // a page where it is the only thing standing between the engine and a wrong
  // price.
].join(', ');

// Strict recommendation and sponsored containers that never represent the primary product.
// Elements matching selectors inside these containers must not be preserved, ensuring recommendation
// and sponsored widgets do not survive noise pruning (issue #236).
export const RECOMMENDATION_CONTAINERS = [
  'aside[class*="recommend" i]', 'section[class*="recommend" i]', 'div[class*="recommendations" i]', 'div[class*="recommended-products" i]',
  'aside[class*="sponsored" i]', 'section[class*="sponsored" i]', 'div[class*="sponsored" i]',
  'aside[class*="advertisement" i]', 'section[class*="advertisement" i]', 'div[class*="advertisement" i]',
  'aside[class*="recently-viewed" i]', 'section[class*="recently-viewed" i]', 'div[class*="recently-viewed" i]',
  'div[class*="similar-products" i]', 'section[class*="similar-products" i]', 'div[class*="similar-items" i]',
  'div[class*="related-products" i]', 'div[class*="related-items" i]',
  '[id*="sponsored-products" i]',
  '[id*="frequently-bought" i]',
  '[id*="dp-ads-" i]',
  '[id*="recommendations" i]',
  '[id*="similarities" i]',
  '#rhf',
  '#sp_detail',
  '#sp_detail2',
  '#desktop-dp-sims_purchase-similarities-sims-feature',
  '#similarities_feature_div',
  '#huc-v2-subcart-feature-div'
].join(', ');

/**
 * Parses all custom selectors for the given retailer config, runs them against the DOM,
 * and compiles a Set of targeted nodes and all of their ancestors.
 * This guarantees custom selectors never break due to structural noise pruning.
 */
function getPreservedElements($: CheerioAPI, domainConfig?: Partial<RetailerConfig>, globalSelectors: string[] = []): Set<any> {
  const preserved = new Set<any>();
  
  // High-confidence patterns for global selector preservation
  const structuralIndicators = ['[data-', '[itemprop', '[property', '[itemtype'];

  // Compile all possible selector fields
  const customSelectors = [
    ...(domainConfig?.name_selectors || []),
    ...(domainConfig?.retailer_name_selectors || []),
    ...(domainConfig?.price_selectors || []),
    ...(domainConfig?.deal_price_selectors || []),
    ...(domainConfig?.original_price_selectors || []),
    ...(domainConfig?.member_price_selectors || []),
    ...(domainConfig?.image_selectors || []),
    ...(domainConfig?.stock_selectors || []),
    ...(domainConfig?.pre_order_price_selectors || []),
    ...(domainConfig?.variant_config?.dom?.elementSelector ? [domainConfig.variant_config.dom.elementSelector] : []),
    ...(domainConfig?.variant_config?.json?.sourceType === 'css' && domainConfig.variant_config.json.source
      ? [domainConfig.variant_config.json.source]
      : [])
  ];

  // Add global selectors if they match high-confidence structural patterns
  for (const gs of globalSelectors) {
    if (structuralIndicators.some(indicator => gs.toLowerCase().includes(indicator))) {
      customSelectors.push(gs);
    }
  }

  const noiseSelectorPattern = /(modal|dialog|popup|alertdialog|toc-menu|cross-sell|\.d-none|\[hidden\])/i;

  for (const selector of customSelectors) {
    if (!selector || (selector.startsWith('~') && selector.endsWith('~')) || noiseSelectorPattern.test(selector)) {
      continue; // Skip empty selectors, custom regexes, and rogue noise selectors
    }

    try {
      // Parse out the base CSS selector using the system's existing parseSelector utility
      const parsed = parseSelector(selector);
      const baseSelector = parsed.realSelector;
      if (!baseSelector) continue;

      $(baseSelector).each((_, el) => {
        // If this element is inside a carousel, recommendation, or accessory container,
        // it is not the primary product and must not preserve the noise container (issue #236).
        if ($(el).closest(RECOMMENDATION_CONTAINERS).length > 0) {
          return;
        }

        // Add the element itself
        preserved.add(el);
        // Add all ancestors up to the root
        $(el).parents().each((__, parent) => {
          preserved.add(parent);
        });
      });
    } catch (err) {
      // Gracefully ignore selector syntax exceptions
    }
  }

  return preserved;
}

/**
 * In-place Cheerio DOM cleaner. Strips layout/noise elements while keeping attributes,
 * JSON-LD script blocks, and elements targeted by custom configs.
 */
/**
 * Whether a script block looks like it carries product data rather than
 * marketing or tracking code.
 *
 * Deliberately keyword-based and cheap: the alternative is parsing every script
 * on the page. The keywords are the ones that appear in state blobs and
 * structured product payloads, and a false positive only costs a slightly
 * larger denoised document.
 */
const PRODUCT_DATA_KEYWORDS = ['price', 'sku', 'offers', 'availability', 'currency'];

function scriptCarriesProductData(content: string | null): boolean {
  if (!content) return false;
  // Only inspect the head of very large bundles; a state blob puts its keys
  // near the front, while a minified vendor bundle would cost a full scan.
  const sample = content.length > 200_000 ? content.slice(0, 200_000) : content;
  const lowered = sample.toLowerCase();
  return PRODUCT_DATA_KEYWORDS.some((keyword) => lowered.includes(keyword));
}

export function denoiseDomForExtraction(
  $: CheerioAPI, 
  domainConfig?: Partial<RetailerConfig>, 
  globalSelectors: string[] = [],
  exclusionSelectors: string[] = []
): void {
  if (domainConfig?.skip_denoising) {
    return; // Safety bypass switch
  }

  // 0. Explicit Exclusion Pruning
  const allExclusions = [...exclusionSelectors, ...(domainConfig?.exclusion_selectors || [])];
  if (allExclusions.length > 0) {
    const combinedExclusionSelector = allExclusions.join(', ');
    try {
      $(combinedExclusionSelector).remove();
    } catch (err) {
      // Ignore invalid selectors
    }
  }

  // 1. Compile the set of elements to preserve
  const preservedElements = getPreservedElements($, domainConfig, globalSelectors);

  // 2. Keep a copy of every JSON-LD block, to restore any that step 4 removes.
  //
  // Only their contents are needed. Step 5 used to re-append all of these
  // unconditionally, but step 3 never removes JSON-LD -- it excludes that type
  // explicitly -- so the originals were still in the document and every block
  // ended up present twice (issue #166). Downstream extractors querying
  // script[type="application/ld+json"] then read each block twice.
  const jsonLdBefore: string[] = [];
  $('script').each((_, el) => {
    if (isJsonLdScript($, el)) {
      jsonLdBefore.push($(el).html() || '');
    }
  });

  // 3. Remove non-JSON-LD scripts, styles, and noscript blocks.
  //
  // Scripts carrying product data are kept: many sites render the price from a
  // state blob (window.__INITIAL_STATE__, __NEXT_DATA__) rather than into the
  // DOM, and a custom regex rule aimed at one of those is the only way to reach
  // it. Stripping every script left those rules matching nothing.
  $('script, style, noscript').each((_, el) => {
    const tag = (el as { name?: string }).name;
    if (tag === 'script' && isJsonLdScript($, el)) return;
    if (preservedElements.has(el)) return;

    if (tag === 'script' && scriptCarriesProductData($(el).html())) return;

    $(el).remove();
  });

  // 4. Remove structural noise containers
  $(NOISE_CONTAINERS).each((_, el) => {
    const tag = (el as any).tagName?.toLowerCase() || (el as any).name?.toLowerCase();
    if (tag === 'html' || tag === 'body') return; // NEVER remove document root or body

    // Do not remove responsive breakpoint containers visible on desktop (e.g. d-none d-md-block)
    const classAttr = $(el).attr('class') || '';
    if (/\bd-none\b/i.test(classAttr) && /\bd-(sm|md|lg|xl|xxl)-(block|inline|flex|grid|table)\b/i.test(classAttr)) {
      return;
    }

    if (!preservedElements.has(el)) {
      $(el).remove();
    }
  });

  // 5. Restore only the JSON-LD blocks that step 4 actually removed.
  //
  // A block nested inside a noise container -- a footer, an aside -- goes with
  // it, and that data is worth rescuing. One that is still in the document does
  // not need re-adding, and adding it anyway is what caused the duplication.
  //
  // Matched on content and counted rather than de-duplicated by identity, so a
  // page that genuinely ships the same block twice keeps both, and cheerio node
  // identity does not have to survive removal.
  const body = $('body');
  if (body.length > 0 && jsonLdBefore.length > 0) {
    const remaining = new Map<string, number>();
    $('script').each((_, el) => {
      if (!isJsonLdScript($, el)) return;
      const key = $(el).html() || '';
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    });

    for (const content of jsonLdBefore) {
      const stillPresent = remaining.get(content) ?? 0;
      if (stillPresent > 0) {
        remaining.set(content, stillPresent - 1);
        continue;
      }
      body.append(`<script type="application/ld+json">${content}</script>`);
    }
  }
}

/**
 * Strips script and style block tags from raw HTML string before regex evaluation.
 */
export function denoiseHtmlForRegex(html: string): string {
  if (!html) return '';
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, '');
}

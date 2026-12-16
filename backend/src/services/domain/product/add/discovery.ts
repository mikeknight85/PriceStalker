import { productRepository } from '../../../../models';
import { scrapeProductWithVoting } from '../../../scraper';
import { hasMultiplePriceOptions } from '../../../scraper/arbitrators/multi-option';
import { productPersistenceService } from '../ProductPersistenceService';
import { sanitizeProductName } from '../utils';
import { assertUrlIsSafe } from '../../../../utils/system/url-safety';
import { FALLBACK_REFRESH_INTERVAL_SECONDS } from '../../../../utils/system/check-interval';
import type { ReviewReason, ScrapeFailureReason } from '../../../../types/scraper';
import { buildVariantKey, formatVariantDisplayLabel, hasVariantTarget, type VariantTarget } from '../../../../types/variants';

/**
 * Turns the scrape's failure reason into something the person adding the
 * product can act on.
 *
 * Every one of these previously surfaced as "Could not extract price from the
 * provided URL" with a bare 400, while the log recorded exactly what happened
 * a few lines earlier.
 */
function describeScrapeFailure(reason?: ScrapeFailureReason, detail?: string, usedBrowserScraper?: boolean): string {
  switch (reason) {
    case 'bot_challenge':
      if (usedBrowserScraper) {
        return `The retailer blocked the request${detail ? ` (${detail})` : ''}. The Browser Scraper was used, but the retailer presented a persistent challenge. Configure a Browser Proxy for this retailer under Admin -> Retailers, then try again.`;
      }
      return `The retailer blocked the request${detail ? ` (${detail})` : ''}. Enable the Browser Scraper for this retailer under Admin -> Retailers, or configure a proxy, then try again.`;
    case 'page_unavailable':
      return 'The product page could not be found. Check the URL is still live and points at a product rather than a search or category page.';
    case 'auto_map_rejected':
      return 'AI auto-mapping could not find a usable price on this page, so no retailer configuration was saved. Add price selectors for this retailer under Admin -> Retailers, or use the Live Tester to work them out.';
    case 'browser_scraper_failed':
      return `The Browser Scraper failed to fetch the page${detail ? ` (${detail})` : ''}. Check the Browser Scraper container and settings in Admin -> System.`;
    case 'no_variants_found':
      return 'No variants could be found on this page using the retailer variant strategy. Check Admin -> Retailers -> Variant Tracking or try without a variant filter.';
    case 'no_price_found':
    default:
      return 'No price could be found on this page. If the price is rendered by JavaScript, enable the Browser Scraper for this retailer under Admin -> Retailers.';
  }
}

export class ProductDiscoveryService {
  /**
   * Handles the "Auto-Track" vs "Review Required" logic for a new product.
   */
  async initiateProductDiscovery(
    userId: number,
    url: string,
    category: string | null,
    refreshInterval?: number,
    existingItemId?: number,
    variantTarget?: VariantTarget
  ) {
    // Any signed-in user reaches this with a URL of their choosing, and the
    // server then fetches it (issue #165). The lenient policy still allows a
    // shop on the user's own LAN -- a thing self-hosters legitimately track --
    // while refusing loopback and link-local, which is where the cloud
    // instance metadata endpoint lives and is never a shop.
    await assertUrlIsSafe(url, { policy: 'allow-private-lan' });

    const scrapedData = await scrapeProductWithVoting(
      url,
      userId,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      variantTarget
    );

    if (hasVariantTarget(variantTarget) && scrapedData.variantResolution?.status === 'no_match') {
      const err: Error & { statusCode?: number } = new Error(
        'The selected variant could not be found on the page. Check the variant options or choose one from Discover Variants.'
      );
      err.statusCode = 422;
      throw err;
    }

    if (!scrapedData.price && scrapedData.stockStatus !== 'out_of_stock' && scrapedData.stockStatus !== 'pre_order') {
      const usedBrowserScraper = Boolean(scrapedData.learnedFlags?.use_browser_scraper);
      throw new Error(describeScrapeFailure(scrapedData.failureReason, scrapedData.failureDetail, usedBrowserScraper));
    }

    const requiresCurrencyReview = Boolean(scrapedData.price && !scrapedData.price.currency);
    const variantMatched = hasVariantTarget(variantTarget) && scrapedData.variantResolution?.status === 'matched';
    const hasMultipleOptions = variantMatched
      ? false
      : hasMultiplePriceOptions(scrapedData.priceCandidates || [], scrapedData.selectedMethod);

    const variantPayload = hasVariantTarget(variantTarget)
      ? {
          variant_options: variantTarget?.variantOptions ?? null,
          variant_id: variantTarget?.variantId ?? null,
          variant_label: formatVariantDisplayLabel(variantTarget),
          variant_key: buildVariantKey(variantTarget),
        }
      : undefined;

    // AUTO-TRACK: Consensus is clear (either we have a price, or it's out of stock / pre-order).
    // A numeric price without a known currency or multi-option product page must be confirmed manually.
    if (!requiresCurrencyReview && !hasMultipleOptions && scrapedData.needsReview === false && (scrapedData.price || scrapedData.stockStatus === 'out_of_stock' || scrapedData.stockStatus === 'pre_order')) {
      const product = await productRepository.create(
        userId,
        url,
        sanitizeProductName(scrapedData.name),
        scrapedData.imageUrl || null,
        refreshInterval || FALLBACK_REFRESH_INTERVAL_SECONDS,
        scrapedData.stockStatus as any,
        scrapedData.aiStatus || null,
        category,
        existingItemId,
        ...(variantPayload ? [variantPayload] : [])
      );

      await productPersistenceService.saveScrapeResult(product.id, userId, scrapedData, 'manual-add');

      const savedProduct = await productRepository.findById(product.id, userId);
      return { ...savedProduct, needsReview: false };
    }

    // REVIEW REQUIRED: Return voting data to client
    const candidates: any[] = scrapedData.priceCandidates.map(c => ({
      price: c.price,
      currency: c.currency,
      method: c.method,
      context: c.context,
      confidence: c.confidence,
      selector: c.selector,
    }));

    if (scrapedData.memberPrice?.price) {
      candidates.push({
        price: scrapedData.memberPrice.price,
        currency: scrapedData.memberPrice.currency,
        method: 'member-price',
        context: 'Member / loyalty price',
        confidence: 0.90,
        selector: undefined
      });
    }

    if (scrapedData.originalPrice?.price) {
      candidates.push({
        price: scrapedData.originalPrice.price,
        currency: scrapedData.originalPrice.currency,
        method: 'original-price',
        context: 'Original / RRP price',
        confidence: 0.85,
        selector: undefined
      });
    }

    let reviewReason: ReviewReason;
    if (requiresCurrencyReview) {
      reviewReason = scrapedData.reviewReason || 'missing_currency';
    } else if (scrapedData.reviewReason === 'oos_guardrail' || scrapedData.reviewReason === 'ai_correction') {
      reviewReason = scrapedData.reviewReason;
    } else if (hasMultipleOptions) {
      reviewReason = 'multiple_options';
    } else {
      reviewReason = scrapedData.reviewReason || 'first_scan';
    }

    return {
      needsReview: true,
      name: scrapedData.name ? scrapedData.name.substring(0, 255) : null,
      imageUrl: scrapedData.imageUrl,
      stockStatus: scrapedData.stockStatus,
      priceCandidates: candidates,
      reviewReason,
      url,
      category,
      variant_options: variantPayload?.variant_options ?? null,
      variant_id: variantPayload?.variant_id ?? null,
      variant_label: variantPayload?.variant_label ?? null,
      html: scrapedData.html ? scrapedData.html.substring(0, 100_000) : null
    };
  }
}

export const productDiscoveryService = new ProductDiscoveryService();

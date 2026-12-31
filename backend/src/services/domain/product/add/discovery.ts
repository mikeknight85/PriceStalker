import { productRepository, userRepository } from '../../../../models';
import { scrapeProductWithVoting } from '../../../scraper';
import { hasMultiplePriceOptions } from '../../../scraper/arbitrators/multi-option';
import { productPersistenceService } from '../ProductPersistenceService';
import { describeAddFailure, type AdminLink } from './failure-message';
import { buildReviewCandidates } from './review-candidates';
import { sanitizeProductName } from '../utils';
import { regionalMappingCache, settingsCache } from '../../../../utils/cache';
import { assertUrlIsSafe } from '../../../../utils/system/url-safety';
import { FALLBACK_REFRESH_INTERVAL_SECONDS } from '../../../../utils/system/check-interval';
import type { ReviewReason } from '../../../../types/scraper';
import { hasVariantTarget, toVariantIdentity, type VariantTarget } from '../../../../types/variants';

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
      variantTarget,
      { manual: true },
      true
    );

    if (hasVariantTarget(variantTarget) && scrapedData.failureReason === 'variant_not_found') {
      const err: Error & { statusCode?: number } = new Error(
        'The selected variant could not be found on the page. Check the variant options or choose one from Discover Variants.'
      );
      err.statusCode = 422;
      throw err;
    }

    const choice = scrapedData.variantChoice;
    // Several options and no agreed price is a question for the user, not a failure.
    if (!scrapedData.price && choice?.by !== 'open' && scrapedData.stockStatus !== 'out_of_stock' && scrapedData.stockStatus !== 'pre_order') {
      const user = await userRepository.findById(userId);
      const { message, adminLink } = describeAddFailure(scrapedData, {
        isAdmin: user?.is_admin === true,
        retailer: await regionalMappingCache.getLookupDomain(url),
        isBrowserScraperOff: await settingsCache.isBrowserScraperOff(),
      });
      const err: Error & { statusCode?: number; adminLink?: AdminLink } = new Error(message);
      err.adminLink = adminLink;
      err.statusCode = 400;
      throw err;
    }

    const requiresCurrencyReview = Boolean(scrapedData.price && !scrapedData.price.currency);
    // A picked variant is the answer, and so is one named by the URL.
    const hasMultipleOptions = choice?.by !== 'user' && choice?.by !== 'url' && (
      choice?.by === 'open' || hasMultiplePriceOptions(scrapedData.priceCandidates || [], scrapedData.selectedMethod)
    );
    const variantPayload = variantTarget ? toVariantIdentity(variantTarget) : undefined;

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
      stockFromBrowser: scrapedData.browserStock?.found === true,
      isMarketplace: scrapedData.isMarketplace,
      isOnlineOnly: scrapedData.isOnlineOnly,
      priceCandidates: buildReviewCandidates(scrapedData),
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

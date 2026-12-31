import { productRepository } from '../../../../models';
import { scrapeProductWithVoting } from '../../../scraper';
import type { ScrapedProductWithVoting } from '../../../../types/scraper';
import { trackedVariant } from '../ProductVariantService';
import { buildReviewCandidates } from './review-candidates';
import { assertUrlIsSafe } from '../../../../utils/system/url-safety';

/** The page sells several options and we do not know which one to show. */
function needsVariantChoice({ variantChoice }: ScrapedProductWithVoting): boolean {
  if (variantChoice?.by === 'open') return true;
  return variantChoice?.by === 'user' && variantChoice.resolution.status === 'no_match';
}

export class ProductRescanService {
  /**
   * Scans an existing product to show the voting modal again.
   */
  async scanProduct(userId: number, productId: number): Promise<any> {
    const product = await productRepository.findById(productId, userId);
    if (!product) throw new Error('Product not found');

    // The URL is stored rather than typed here, but a row added before the
    // guard existed was never checked, and a hostname's DNS answer can change
    // after the fact. This is a user-triggered fetch like any other, so it is
    // checked at the point of use (issue #165).
    await assertUrlIsSafe(product.url, { policy: 'allow-private-lan' });

    const scrapedData = await scrapeProductWithVoting(
      product.url, 
      userId, 
      undefined, undefined, undefined, undefined, undefined, 
      productId,
      trackedVariant(product),
      { manual: true, storedStatus: product.stock_status }
    );

    return {
      needsReview: true,
      name: scrapedData.name ? scrapedData.name.substring(0, 255) : null,
      imageUrl: scrapedData.imageUrl,
      stockStatus: scrapedData.stockStatus,
      stockFromBrowser: scrapedData.browserStock?.found === true,
      isMarketplace: scrapedData.isMarketplace,
      isOnlineOnly: scrapedData.isOnlineOnly,
      priceCandidates: buildReviewCandidates(scrapedData),
      reviewReason: needsVariantChoice(scrapedData) ? 'multiple_options' : 'manual_rescan',
      url: product.url,
      id: productId,
      html: scrapedData.html ? scrapedData.html.substring(0, 100_000) : null
    };
  }
}

export const productRescanService = new ProductRescanService();

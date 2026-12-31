import { scrapeProductWithVoting } from '../../scraper';
import { logger } from '../../../utils/system/logger';
import { scrubUrlCredentials } from '../../../utils/system/logging/scrubber';
import { assertUrlIsSafe } from '../../../utils/system/url-safety';
import { acquireHtml } from '../../scraper/acquisition';
import { detectVariantConfigHeuristically } from '../../scraper/extractors/variants';
import { regionalMappingCache, settingsCache } from '../../../utils/cache';
import { randomUUID } from 'node:crypto';
import type { RetailerConfig } from '../../../models/types';

export class RetailerTestingService {
  /**
   * Test a retailer configuration live
   */
  async testRetailerConfig(url: string, config: any): Promise<any> {
    // The URL comes straight from the admin request body and is handed to the
    // scraper, so it is checked before anything leaves the process (issue
    // #165). UnsafeUrlError carries statusCode 400, which asyncHandler
    // surfaces with its message instead of a generic 500.
    await assertUrlIsSafe(url, { policy: 'block-all-private' });

    logger.info(`Retailer ${config?.domain || 'generic'} | Config Test | ${scrubUrlCredentials(url)}`, 'Retailers');

    // Run the scraper with this temporary config
    const result = await scrapeProductWithVoting(
      url, undefined, undefined, undefined, undefined, true, config, undefined, undefined, undefined, undefined, { mode: 'stored' }
    );

    return {
      success: !!result.price,
      name: result.name,
      price: result.price,
      imageUrl: result.imageUrl,
      stockStatus: result.stockStatus,
      priceCandidates: result.priceCandidates,
      discoveredVariants: result.discoveredVariants || [],
      html: result.html?.substring(0, 50000), // Include snippet of HTML for debugging
      error: result.price
        ? undefined
        : result.failureReason === 'browser_scraper_disabled'
          ? 'This retailer uses the Browser Scraper, which is switched off for the whole system. Switch it on under Admin -> System to test it.'
          : 'No price could be extracted with these settings'
    };
  }

  /**
   * Fetches a sample product URL and deterministically detects a variant
   * extraction strategy (Schema.org, WooCommerce, Shopify, or Next.js).
   */
  async detectVariantStrategy(url: string, overrideConfig?: Partial<RetailerConfig>) {
    await assertUrlIsSafe(url, { policy: 'block-all-private' });

    const domain = await regionalMappingCache.getLookupDomain(url);
    const extractionSteps: string[] = [];
    const acquired = await acquireHtml({
      url,
      domain,
      domainConfig: overrideConfig as RetailerConfig | undefined,
      extractionSteps,
      requestId: `VARDETECT-${randomUUID()}`,
    });

    if (!acquired.html) {
      return { found: false, variants: [], error: 'Could not fetch that page.' };
    }

    const [pre, oos, is] = await Promise.all([
      settingsCache.getGenericPreOrderPhrases(),
      settingsCache.getGenericOutOfStockPhrases(),
      settingsCache.getGenericInStockPhrases(),
    ]);

    const detected = detectVariantConfigHeuristically(acquired.html, overrideConfig, {
      currencyHint: overrideConfig?.currency_hint || undefined,
      phrases: { pre, oos, is },
    });

    if (!detected) {
      return { found: false, variants: [] };
    }

    return {
      found: true,
      variant_config: detected.config,
      variants: detected.variants,
    };
  }
}

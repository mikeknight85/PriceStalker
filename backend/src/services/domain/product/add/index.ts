import { productRepository } from '../../../../models';
import { cleanUrl } from '../../../../utils/scraping/urlHelper';
import { settingsCache } from '../../../../utils/cache';
import { productDiscoveryService } from './discovery';
import { productConfirmationService } from './confirmation';
import { productRescanService } from './rescan';
import { defaultCheckIntervalService } from '../DefaultCheckIntervalService';
import { scrapeProductWithVoting } from '../../../scraper';
import { assertUrlIsSafe } from '../../../../utils/system/url-safety';
import { buildVariantKey, formatVariantDisplayLabel, normalizeVariantOptions, type VariantTarget } from '../../../../types/variants';

export class ProductAddService {
  /**
   * Main entry point for adding a product.
   */
  async addProduct(userId: number, url: string, options: any): Promise<any> {
    const canonicalRules = await settingsCache.getUrlCanonicalRules();
    const cleanedUrl = cleanUrl(url, canonicalRules);
    
    const normalizedOptions = normalizeVariantOptions(options.variant_options);
    const variantId = typeof options.variant_id === 'string' && options.variant_id.trim()
      ? options.variant_id.trim()
      : null;
    const variantTarget: VariantTarget | undefined = (variantId || normalizedOptions)
      ? {
          variantId,
          variantOptions: normalizedOptions,
          variantLabel: typeof options.variant_label === 'string' && options.variant_label.trim()
            ? options.variant_label.trim()
            : formatVariantDisplayLabel({ variantId, variantOptions: normalizedOptions }),
        }
      : undefined;
    const variantKey = buildVariantKey(variantTarget);

    // Check for duplicate
    const existingId = await productRepository.findDuplicateUrl(cleanedUrl, userId, variantKey);
    if (existingId) {
      const err = new Error('Duplicate product');
      (err as any).statusCode = 409;
      (err as any).existingProductId = existingId;
      throw err;
    }

    const { selectedPrice, selectedMethod, category: rawCategory, refresh_interval } = options;
    const category = rawCategory?.trim() || null;

    // Resolved once, here, so both paths below create the product with the same
    // interval and neither needs its own fallback (issue #239). An interval the
    // request carried wins; otherwise this is the user's default, then the
    // instance default, then 12 hours.
    const refreshInterval = await defaultCheckIntervalService.resolveForNewProduct(userId, refresh_interval);

    if (selectedPrice !== undefined && selectedMethod) {
      return productConfirmationService.confirmNewProduct(userId, cleanedUrl, {
        ...options,
        refresh_interval: refreshInterval,
        variant_options: normalizedOptions,
        variant_id: variantId,
        variant_label: variantTarget?.variantLabel ?? null,
        variant_key: variantKey,
      });
    } 
    
    return productDiscoveryService.initiateProductDiscovery(
      userId,
      cleanedUrl,
      category,
      refreshInterval,
      options.itemId ? Number(options.itemId) : undefined,
      variantTarget
    );
  }

  async discoverVariants(userId: number, url: string) {
    await assertUrlIsSafe(url, { policy: 'allow-private-lan' });
    const canonicalRules = await settingsCache.getUrlCanonicalRules();
    const cleanedUrl = cleanUrl(url, canonicalRules);
    const scrapedData = await scrapeProductWithVoting(cleanedUrl, userId, undefined, undefined, true, true);
    return {
      url: cleanedUrl,
      strategy: scrapedData.variantStrategy || 'schema',
      variants: scrapedData.discoveredVariants || [],
    };
  }

  async scanProduct(userId: number, productId: number): Promise<any> {
    return productRescanService.scanProduct(userId, productId);
  }

  async confirmProductSelection(userId: number, productId: number, selection: any) {
    return productConfirmationService.confirmProductSelection(userId, productId, selection);
  }
}

export const productAddService = new ProductAddService();
export * from './discovery';
export * from './confirmation';
export * from './rescan';

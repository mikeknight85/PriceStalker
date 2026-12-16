import { productRepository, ProductWithLatestPrice } from '../../../../models';
import { productPersistenceService } from '../ProductPersistenceService';
import { sanitizeProductName } from '../utils';
import { logger } from '../../../../utils/system/logger';
import { FALLBACK_REFRESH_INTERVAL_SECONDS } from '../../../../utils/system/check-interval';
import { buildVariantKey, formatVariantDisplayLabel, normalizeVariantOptions } from '../../../../types/variants';

export class ProductConfirmationService {
  /**
   * Creates and confirms a product when the client provides a pre-selected candidate.
   */
  async confirmNewProduct(userId: number, url: string, options: any) {
    const { 
      refresh_interval, 
      selectedPrice, 
      selectedMethod, 
      selectedCurrency, 
      category,
      name,
      imageUrl,
      stockStatus,
      html,
      selector: manualSelector,
      memberPrice,
      originalPrice
    } = options;
    if (typeof selectedPrice !== 'number' || !selectedCurrency) {
      const err: Error & { statusCode?: number } = new Error('A price and currency are required to confirm a product');
      err.statusCode = 400;
      throw err;
    }

    const normalizedOptions = normalizeVariantOptions(options.variant_options);
    const variantId = typeof options.variant_id === 'string' && options.variant_id.trim()
      ? options.variant_id.trim()
      : null;
    const variantLabel = typeof options.variant_label === 'string' && options.variant_label.trim()
      ? options.variant_label.trim()
      : formatVariantDisplayLabel({ variantId, variantOptions: normalizedOptions });
    const variantKey = options.variant_key ?? buildVariantKey({ variantId, variantOptions: normalizedOptions });

    const variantPayload = variantKey
      ? {
          variant_options: normalizedOptions,
          variant_id: variantId,
          variant_label: variantLabel,
          variant_key: variantKey,
        }
      : undefined;

    const product = await productRepository.create(
      userId,
      url,
      sanitizeProductName(name),
      imageUrl || null,
      refresh_interval || FALLBACK_REFRESH_INTERVAL_SECONDS,
      (stockStatus || 'unknown') as any,
      'confirmed',
      category || null,
      options.itemId ? Number(options.itemId) : undefined,
      ...(variantPayload ? [variantPayload] : [])
    );

    await productPersistenceService.saveScrapeResult(
      product.id, 
      userId, 
      {
        ...options,
        needsReview: false,
        price: { price: selectedPrice, currency: selectedCurrency },
        memberPrice,
        originalPrice,
        selectedMethod,
        html
      } as any, 
      'manual-add',
      manualSelector
    );

    return await productRepository.findById(product.id, userId);
  }

  /**
   * Confirms a user's selection for an existing product (re-voting).
   */
  async confirmProductSelection(userId: number, productId: number, selection: any): Promise<ProductWithLatestPrice | null> {
    const product = await productRepository.findById(productId, userId);
    if (!product) throw new Error('Product not found');

    const { selectedPrice, selectedCurrency, selectedMethod, memberPrice, originalPrice } = selection;
    if (selectedPrice !== undefined && !selectedCurrency) {
      const err: Error & { statusCode?: number } = new Error('A currency is required when confirming a price');
      err.statusCode = 400;
      throw err;
    }

    await productPersistenceService.saveScrapeResult(
      productId,
      userId,
      {
        ...selection,
        price: selectedPrice !== undefined ? { price: selectedPrice, currency: selectedCurrency } : undefined,
        memberPrice,
        originalPrice,
        selectedMethod
      } as any,
      'manual-confirm',
      selection.selector
    );

    // EXPLICITLY clear needs_price_review and update checking status
    await productRepository.update(productId, userId, {
      needs_price_review: false,
      ai_status: 'confirmed'
    });

    if (product.checking_paused) {
      logger.info(`Product ${productId} | Status | Unpausing checking after manual selection confirmation.`, 'Products', { product_id: productId });
      await productRepository.bulkSetCheckingPaused([productId], userId, false);
    }

    return await productRepository.findById(productId, userId);
  }
}

export const productConfirmationService = new ProductConfirmationService();

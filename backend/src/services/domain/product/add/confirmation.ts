import { productRepository, ProductWithLatestPrice } from '../../../../models';
import { productPersistenceService } from '../ProductPersistenceService';
import { productVariantService } from '../ProductVariantService';
import { sanitizeProductName } from '../utils';
import { logger } from '../../../../utils/system/logger';
import { FALLBACK_REFRESH_INTERVAL_SECONDS } from '../../../../utils/system/check-interval';
import { isStockUnknownReason } from '../../../../types/availability';
import { readVariantTarget, toVariantIdentity } from '../../../../types/variants';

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

    const variant = readVariantTarget(options);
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
      ...(variant ? [toVariantIdentity(variant)] : [])
    );

    await productPersistenceService.saveScrapeResult(
      product.id, 
      userId, 
      {
        ...options,
        // Picking a price is the review. Without this the pick itself would not
        // be recorded, and the next check would have nothing to compare with.
        needsReview: false,
        price: { price: selectedPrice, currency: selectedCurrency },
        memberPrice,
        originalPrice,
        selectedMethod,
        methodPickedByUser: true,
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

    // Before saving, so that the save compares with the variant just picked and
    // the status it records is not cleared again afterwards.
    await productVariantService.setFromSelection(product, selection);
    if (product.unavailable_reason && !isStockUnknownReason(product.unavailable_reason)) {
      await productRepository.clearFailureState(productId);
    }

    await productPersistenceService.saveScrapeResult(
      productId,
      userId,
      {
        ...selection,
        price: selectedPrice !== undefined ? { price: selectedPrice, currency: selectedCurrency } : undefined,
        memberPrice,
        originalPrice,
        selectedMethod,
        methodPickedByUser: true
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

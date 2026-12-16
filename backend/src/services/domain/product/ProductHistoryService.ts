import { 
  productRepository, 
  priceHistoryRepository, 
  stockHistoryRepository, 
  userRepository,
  ProductWithLatestPrice,
  ProductWithSparkline,
  ItemWithListings,
  StockStatusHistory
} from '../../../models';
import { itemRepository } from './repositories/item.repository';
import { syncUserCategories } from './utils';
import { groupIntoItems } from './utils/group-into-items';
import { hostOf } from './repositories/store-context';
import { logger } from '../../../utils/system/logger';
import { scrapeProductWithVoting } from '../../scraper';
import { productPersistenceService } from './ProductPersistenceService';
import { assertUrlIsSafe } from '../../../utils/system/url-safety';
import { cleanUrl } from '../../../utils/scraping/urlHelper';
import { settingsCache } from '../../../utils/cache';
import {
  buildVariantKey,
  formatVariantDisplayLabel,
  hasVariantTarget,
  normalizeVariantOptions,
  type VariantTarget,
} from '../../../types/variants';

export class ProductHistoryService {
  async getUserProducts(userId: number): Promise<ProductWithSparkline[]> {
    return await productRepository.findByUserIdWithSparkline(userId);
  }

  /**
   * The same listings, grouped into the items they belong to (issue #143).
   *
   * Built from getUserProducts rather than its own query, so the flat and
   * grouped views cannot disagree about a price, and so the exchange rate
   * triangulation exists in one place.
   */
  async getUserItems(userId: number): Promise<ItemWithListings[]> {
    const [products, user] = await Promise.all([
      productRepository.findByUserIdWithSparkline(userId),
      userRepository.findById(userId),
    ]);
    return groupIntoItems(products, user?.currency ?? null);
  }

  async getUserItem(itemId: number, userId: number): Promise<ItemWithListings | null> {
    const items = await this.getUserItems(userId);
    return items.find(item => item.id === itemId) ?? null;
  }

  async getItemPriceHistory(itemId: number, userId: number, days?: number) {
    const item = await this.getUserItem(itemId, userId);
    if (!item) return null;

    const series = await Promise.all(
      item.listings.map(async (listing) => {
        const prices = await priceHistoryRepository.findByProductId(listing.id, days);
        const baseName = listing.retailer_name || hostOf(listing.url) || 'Store';
        const variantLabel = formatVariantDisplayLabel({
          variantId: listing.variant_id,
          variantOptions: listing.variant_options,
          variantLabel: listing.variant_label,
        });
        return {
          productId: listing.id,
          retailerName: variantLabel ? `${baseName} (${variantLabel})` : baseName,
          ...(variantLabel ? { variantLabel } : {}),
          url: listing.url,
          currency: listing.currency || 'USD',
          prices,
        };
      })
    );

    return { item, series };
  }

  async getItemStockHistory(itemId: number, userId: number, days: number = 30) {
    const item = await this.getUserItem(itemId, userId);
    if (!item) return null;

    const series = await Promise.all(
      item.listings.map(async (listing) => {
        let history = await stockHistoryRepository.getByProductId(listing.id, days);
        let stats = await stockHistoryRepository.getStats(listing.id, days);

        if (history.length === 0 && listing.stock_status) {
          const startOfPeriod = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
          const createdDate = listing.created_at ? new Date(listing.created_at) : startOfPeriod;

          const syntheticEntry: StockStatusHistory = {
            id: 0,
            product_id: listing.id,
            status: listing.stock_status,
            changed_at: createdDate,
          };

          history = [syntheticEntry];

          const isAvailable = listing.stock_status === 'in_stock' ||
                            listing.stock_status === 'pre_order' ||
                            listing.stock_status === 'member_only';
          const daysInStatus = Math.max(0, Math.floor((Date.now() - createdDate.getTime()) / (24 * 60 * 60 * 1000)));

          stats = {
            availability_percent: isAvailable ? 100 : 0,
            outage_count: isAvailable ? 0 : 1,
            avg_outage_days: null,
            longest_outage_days: null,
            current_status: listing.stock_status,
            days_in_current_status: daysInStatus
          };
        }

        const baseName = listing.retailer_name || hostOf(listing.url) || 'Store';
        const variantLabel = formatVariantDisplayLabel({
          variantId: listing.variant_id,
          variantOptions: listing.variant_options,
          variantLabel: listing.variant_label,
        });

        return {
          productId: listing.id,
          retailerName: variantLabel ? `${baseName} (${variantLabel})` : baseName,
          ...(variantLabel ? { variantLabel } : {}),
          url: listing.url,
          stockStatus: listing.stock_status,
          history,
          stats,
        };
      })
    );

    return { item, series };
  }

  async getProduct(productId: number, userId: number, asAdmin = false): Promise<ProductWithLatestPrice | null> {
    const product = await productRepository.findById(productId, userId, { asAdmin });
    this.auditAdminAccess('view', product, userId, asAdmin);
    return product;
  }

  async deleteProduct(productId: number, userId: number, asAdmin = false): Promise<boolean> {
    // Read first so the audit line can name the owner; the row is gone after.
    const product = await productRepository.findById(productId, userId, { asAdmin });
    if (!product) return false;
    this.auditAdminAccess('delete', product, userId, asAdmin);
    return await productRepository.delete(productId, userId, { asAdmin });
  }

  /**
   * An administrator reaching into another account's product is legitimate but
   * not routine, so it leaves a trace. Acting on your own product logs nothing.
   */
  private auditAdminAccess(
    action: string,
    product: { id: number; user_id?: number } | null,
    userId: number,
    asAdmin: boolean
  ): void {
    if (!asAdmin || !product || product.user_id === userId) return;
    logger.info(
      `Product ${product.id} | Admin ${action} | Admin ${userId} accessed a product owned by user ${product.user_id}`,
      'Admin',
      { product_id: product.id }
    );
  }

  async bulkUpdatePauseStatus(ids: number[], userId: number, paused: boolean): Promise<number> {
    return await productRepository.bulkSetCheckingPaused(ids, userId, paused);
  }

  async updateProduct(productId: number, userId: number, data: any, asAdmin = false): Promise<ProductWithLatestPrice | null> {
    if (data.category !== undefined) {
      data.category = data.category?.trim() || null;
    }

    const touchesVariantOrUrl =
      data.url !== undefined ||
      data.variant_id !== undefined ||
      data.variant_options !== undefined ||
      data.variant_label !== undefined;

    let reEvaluatedScrape: Awaited<ReturnType<typeof scrapeProductWithVoting>> | null = null;

    if (touchesVariantOrUrl) {
      const existing = await productRepository.findById(productId, userId, { asAdmin });
      if (!existing) return null;

      let nextUrl = existing.url;
      let urlChanged = false;
      if (data.url !== undefined && typeof data.url === 'string' && data.url.trim()) {
        const canonicalRules = await settingsCache.getUrlCanonicalRules();
        const cleaned = cleanUrl(data.url.trim(), canonicalRules);
        if (cleaned !== existing.url) {
          nextUrl = cleaned;
          urlChanged = true;
          data.url = cleaned;
        } else {
          delete data.url;
        }
      }

      // Clear cached/saved variant_id when the URL changes unless a new variant_id was explicitly provided
      if (urlChanged && data.variant_id === undefined) {
        data.variant_id = null;
        if (existing.variant_id && data.variant_label === undefined) {
          data.variant_label = null;
        }
      }

      const nextVariantId =
        data.variant_id !== undefined
          ? (typeof data.variant_id === 'string' && data.variant_id.trim() ? data.variant_id.trim() : null)
          : (existing.variant_id ?? null);

      const nextVariantOptions =
        data.variant_options !== undefined
          ? normalizeVariantOptions(data.variant_options)
          : (existing.variant_options ?? null);

      const nextVariantTarget: VariantTarget = {
        variantId: nextVariantId,
        variantOptions: nextVariantOptions,
        variantLabel:
          data.variant_label !== undefined
            ? (typeof data.variant_label === 'string' && data.variant_label.trim() ? data.variant_label.trim() : null)
            : (existing.variant_label ?? null),
      };

      const nextVariantKey = buildVariantKey(nextVariantTarget);
      const prevVariantKey = existing.variant_key ?? buildVariantKey({
        variantId: existing.variant_id,
        variantOptions: existing.variant_options,
      });

      if (urlChanged) {
        await assertUrlIsSafe(nextUrl, { policy: 'allow-private-lan' });
      }

      const duplicateId = await productRepository.findDuplicateUrl(nextUrl, existing.user_id, nextVariantKey, productId);
      if (duplicateId) {
        const err: Error & { statusCode?: number; existingProductId?: number } = new Error('Duplicate product');
        err.statusCode = 409;
        err.existingProductId = duplicateId;
        throw err;
      }

      const prevNormalizedOpts = normalizeVariantOptions(existing.variant_options);
      const optionsChanged = JSON.stringify(nextVariantOptions ?? []) !== JSON.stringify(prevNormalizedOpts ?? []);
      const variantChanged = nextVariantKey !== prevVariantKey || optionsChanged;
      if ((variantChanged || urlChanged) && hasVariantTarget(nextVariantTarget)) {
        const scraped = await scrapeProductWithVoting(
          nextUrl,
          existing.user_id,
          undefined,
          undefined,
          true,
          true,
          undefined,
          productId,
          nextVariantTarget
        );

        if (!scraped.variantResolution || scraped.variantResolution.status !== 'matched') {
          const err: Error & { statusCode?: number } = new Error('The selected variant could not be found on the page. Previous variant was kept.');
          err.statusCode = 422;
          throw err;
        }
        reEvaluatedScrape = scraped;
      }

      data.variant_id = nextVariantId;
      data.variant_options = nextVariantOptions;
      data.variant_label = hasVariantTarget(nextVariantTarget)
        ? (nextVariantTarget.variantLabel || formatVariantDisplayLabel(nextVariantTarget))
        : null;
      data.variant_key = nextVariantKey;
    }

    const updated = await productRepository.update(productId, userId, data, undefined, { asAdmin });

    if (updated && reEvaluatedScrape) {
      // Re-evaluate stock (and variant price) immediately without firing back-in-stock alerts
      await productPersistenceService.saveScrapeResult(productId, updated.user_id, reEvaluatedScrape, 'manual-confirm');
      await productRepository.clearFailureState(productId);
    }

    // Categories belong to the owner of the product, not to whoever edited it.
    // Syncing them to the admin's own list would pollute their category filter
    // with somebody else's categories.
    if (updated && data.category) {
      await syncUserCategories(updated.user_id ?? userId, data.category);
    }

    // If this product belongs to an item, keep the parent item and sibling stores in sync
    if (updated && data.category !== undefined) {
      await itemRepository.syncProductCategoryToItem(productId, updated.user_id ?? userId, data.category);
    }

    const product = await productRepository.findById(productId, userId, { asAdmin });
    this.auditAdminAccess('update', product, userId, asAdmin);
    return product;
  }

  async getPriceHistory(productId: number, userId: number, days?: number, asAdmin = false) {
    const product = await productRepository.findById(productId, userId, { asAdmin });
    if (!product) throw new Error('Product not found');

    const prices = await priceHistoryRepository.findByProductId(productId, days);
    return { product, prices };
  }

  async getStockHistory(productId: number, userId: number, days: number = 30, asAdmin = false) {
    const product = await productRepository.findById(productId, userId, { asAdmin });
    if (!product) throw new Error('Product not found');

    let history = await stockHistoryRepository.getByProductId(productId, days);
    let stats = await stockHistoryRepository.getStats(productId, days);

    if (history.length === 0 && product.stock_status) {
      const startOfPeriod = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const createdDate = product.created_at ? new Date(product.created_at) : startOfPeriod;
      
      const syntheticEntry = {
        id: 0,
        product_id: productId,
        status: product.stock_status,
        changed_at: createdDate.toISOString(),
      };
      
      history = [syntheticEntry as any];

      const isAvailable = product.stock_status === 'in_stock' || 
                        product.stock_status === 'pre_order' || 
                        product.stock_status === 'member_only';
      const daysInStatus = Math.max(0, Math.floor((Date.now() - createdDate.getTime()) / (24 * 60 * 60 * 1000)));

      stats = {
        availability_percent: isAvailable ? 100 : 0,
        outage_count: isAvailable ? 0 : 1,
        avg_outage_days: null,
        longest_outage_days: null,
        current_status: product.stock_status,
        days_in_current_status: daysInStatus
      };
    }

    return { history, stats };
  }
}

export const productHistoryService = new ProductHistoryService();
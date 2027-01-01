import { 
  productRepository, 
  itemRepository,
  priceHistoryRepository, 
  stockHistoryRepository, 
} from '../../../models';
import { ScrapedProductWithVoting } from '../../../types/scraper';
import { logger } from '../../../utils/system/logger';
import { syncUserCategories, runAutoRetailerConfig, sanitizeProductName, sanitizeProductImage } from './utils';
import { isSameListing, StaleScrapeError } from './utils/listing-identity';
import pool from '../../../config/database';
import { PoolClient } from 'pg';
import { configCache, regionalMappingCache } from '../../../utils/cache';
import { Product } from '../../../models/types';
import { StockStatus } from '../../../models/types/base';
import { isStockUnknownReason } from '../../../types/availability';

/** A stock change that was actually written, as observed under the lock. */
export interface StockTransition {
  from: StockStatus | null;
  to: StockStatus;
}

export class ProductPersistenceService {
  /**
   * Saves metadata, price history, and stock history for a product.
   * Handles Standard, Member, and Original prices.
   *
   * Returns the stock transition it actually applied, or null if the status did
   * not change. Callers must decide whether to notify from this rather than
   * from their own pre-scrape snapshot: the snapshot is read outside the
   * advisory lock, so two concurrent refreshes both saw the old status and both
   * fired a back-in-stock alert for the same event (issue #92). The transition
   * returned here is observed under the lock, so exactly one of them sees it.
   */
  async saveScrapeResult(
    productId: number, 
    userId: number, 
    scrapedData: ScrapedProductWithVoting,
    source: 'manual-add' | 'refresh' | 'manual-confirm' | 'auto-track',
    manualSelector?: string,
    /** What was scraped. Nothing is saved if the product tracks something else by now. */
    scraped?: Pick<Product, 'url' | 'variant_key'>
  ): Promise<StockTransition | null> {
    const client = await pool.connect();
    
    try {
      await client.query('BEGIN');
      
      // Acquire a session-level advisory lock for this product ID
      // This prevents concurrent updates for the same product
      await client.query('SELECT pg_advisory_xact_lock($1)', [productId]);

      // 1. Fetch current state
      const product = await productRepository.findById(productId, userId, { executor: client });
      if (!product) {
        await client.query('ROLLBACK');
        return null;
      }
      if (scraped && !isSameListing(scraped, product)) throw new StaleScrapeError(productId);

      // Resolve domain early — needed for cache invalidation post-commit
      const configDomain = await regionalMappingCache.getLookupDomain(product.url);

      // 2. Update metadata (Name/Image)
      await this.updateMetadata(client, productId, userId, product, scrapedData, source);

      // 3. Update stock status and history
      const transition = await this.updateStockState(client, productId, product, scrapedData);

      // 4. Record Prices
      await this.recordPrices(client, productId, scrapedData, source);

      // 5. Sync Categories
      if (product.category) {
        await syncUserCategories(userId, product.category);
      }

      // 6. Auto-Retailer Config discovery (participates in THIS transaction)
      await runAutoRetailerConfig({
        url: product.url,
        productId,
        html: scrapedData.html,
        manualSelector,
        scrapedData,
        source,
        client // join outer transaction
      });

      // 7. Reschedule check
      await productRepository.updateLastChecked(productId, product.refresh_interval, client);

      // 7.5 Write needs_price_review = true to DB on refresh if needsReview is true
      if (source === 'refresh' && scrapedData.needsReview) {
        await productRepository.update(productId, userId, { needs_price_review: true }, client);
      }

      await client.query('COMMIT');

      // Flush the in-memory retailer config cache AFTER commit so the next scrape
      // immediately picks up any selector changes confirmed by this save operation.
      configCache.invalidate(configDomain);

      return transition;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof StaleScrapeError) throw error;
      logger.error(`Product ${productId} | Persistence | Failed: ${error}`, 'Products', { product_id: productId, error });
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Updates product metadata if missing or generic.
   */
  private async updateMetadata(
    client: PoolClient,
    productId: number,
    userId: number,
    product: Product,
    scrapedData: ScrapedProductWithVoting,
    source: string
  ) {
    const metadataUpdates: any = {};

    const sanitizedName = sanitizeProductName(scrapedData.name);
    const currentNameIsGeneric = !product.name || sanitizeProductName(product.name) === null;

    if (sanitizedName && currentNameIsGeneric) {
      metadataUpdates.name = sanitizedName;
    }

    const sanitizedImage = sanitizeProductImage(scrapedData.imageUrl, product.image_url);
    if (sanitizedImage) {
      metadataUpdates.image_url = sanitizedImage;
    }

    if (typeof scrapedData.isMarketplace === 'boolean' && scrapedData.isMarketplace !== Boolean(product.is_marketplace)) {
      metadataUpdates.is_marketplace = scrapedData.isMarketplace;
    }
    if (typeof scrapedData.isOnlineOnly === 'boolean' && scrapedData.isOnlineOnly !== Boolean(product.is_online_only)) {
      metadataUpdates.is_online_only = scrapedData.isOnlineOnly;
    }

    if (Object.keys(metadataUpdates).length > 0) {
      await productRepository.update(productId, userId, metadataUpdates, client);
      logger.debug(`Product ${productId} | Metadata Updated | ${source}`, 'Products');
    }

    // Keep items.image_url in sync with the canonical listing image when
    // the item has no image or holds a corrupted URL (issue #263).
    if (sanitizedImage && product.item_id) {
      await itemRepository.updateImageIfMissingOrCorrupted(product.item_id, sanitizedImage, client);
    }
  }

  /**
   * Handles stock status transitions and history recording.
   */
  private async updateStockState(
    client: PoolClient,
    productId: number,
    product: Product,
    scrapedData: ScrapedProductWithVoting
  ): Promise<StockTransition | null> {
    const browserStock = scrapedData.browserStock;
    // The exception to the rule below. A status only the browser could see is
    // not kept up any more once the retailer stops using it, so it would stay
    // the same whatever happens in the shop.
    const isAbandoned = product.stock_from_browser === true
      && browserStock?.active === false
      && !scrapedData.unavailableReason;
    await this.updateBrowserStock(client, productId, product, scrapedData, isAbandoned);

    // 'unknown' means the scrape could not determine anything (blocked page,
    // failed extraction) — it is not an observation, so never let it
    // overwrite a real previously-known status.
    // Nor may a price API replace it when the page was not read (issue #352).
    const notObserved = scrapedData.stockStatus === 'unknown'
      || (!!scrapedData.priceSourceOnly && !!scrapedData.unavailableReason);
    if (notObserved && product.stock_status && product.stock_status !== 'unknown' && !isAbandoned) {
      logger.debug(`Product ${productId} | Stock | Status not read from the page; keeping '${product.stock_status}'`, 'Products', { product_id: productId });
      return null;
    }

    await this.updateStockUnknownReason(client, productId, product, scrapedData);

    if (scrapedData.stockStatus !== product.stock_status) {
      await productRepository.updateStockStatus(productId, scrapedData.stockStatus, scrapedData.aiStatus, client);
      await stockHistoryRepository.recordChange(productId, scrapedData.stockStatus, client);
      logger.info(`Product ${productId} | Stock | Changed: ${product.stock_status} -> ${scrapedData.stockStatus}`, 'Products', { product_id: productId });
      return { from: product.stock_status, to: scrapedData.stockStatus };
    }

    return null;
  }

  /** Records that a browser pass for stock ran, and whether the status about to be stored is from one. */
  private async updateBrowserStock(
    client: PoolClient,
    productId: number,
    product: Product,
    scrapedData: ScrapedProductWithVoting,
    isAbandoned: boolean
  ): Promise<void> {
    const browserStock = scrapedData.browserStock;
    if (!browserStock) {
      // A confirmed price dialog: the scrape behind it was not saved itself.
      const { stockFromBrowser } = scrapedData;
      if (typeof stockFromBrowser === 'boolean' && scrapedData.stockStatus && scrapedData.stockStatus !== 'unknown') {
        await productRepository.setBrowserStock(productId, { fromBrowser: stockFromBrowser }, client);
      }
      return;
    }
    const isObserved = scrapedData.stockStatus !== 'unknown';
    const fromBrowser = isObserved ? browserStock.found : isAbandoned ? false : Boolean(product.stock_from_browser);
    if (!browserStock.passedAt && fromBrowser === Boolean(product.stock_from_browser)) return;
    await productRepository.setBrowserStock(productId, { checkedAt: browserStock.passedAt, fromBrowser }, client);
  }

  /**
   * Records why the status is unknown, or drops that reason once it is known.
   *
   * Only ever touches the stock reasons: a scrape that failed to read the page
   * has already recorded its own, and that one must survive. A confirmation
   * carries no reason of its own, so it leaves the column as it found it.
   */
  private async updateStockUnknownReason(
    client: PoolClient,
    productId: number,
    product: Product,
    scrapedData: ScrapedProductWithVoting
  ): Promise<void> {
    if (scrapedData.stockStatus === 'unknown') {
      const reason = scrapedData.stockUnknownReason;
      if (reason && !scrapedData.unavailableReason && reason !== product.unavailable_reason) {
        await productRepository.setUnavailableReason(productId, reason, client);
      }
    } else if (isStockUnknownReason(product.unavailable_reason)) {
      await productRepository.setUnavailableReason(productId, null, client);
    }
  }

  /**
   * Records Standard, Member, and Original prices.
   *
   * Every statement runs on the caller's transaction client. These used to run
   * on the shared pool, so a price-history row could commit on its own and
   * survive a rollback of the product write it belonged to -- leaving history
   * that describes a state the product never reached.
   */
  private async recordPrices(
    client: PoolClient,
    productId: number,
    scrapedData: ScrapedProductWithVoting,
    source: string
  ) {
    // A price that still needs a human decision is not authoritative yet.
    // Recording it makes it the current price and the anchor, so a wrong
    // extraction becomes the product's price before anyone has confirmed it.
    // A manual confirmation is the act of reviewing, so it always records.
    const awaitingReview = scrapedData.needsReview === true && source !== 'manual-confirm';

    // A. Standard Price
    if (scrapedData.price && !scrapedData.price.currency) {
      // A price without a resolved currency must never enter history, but the
      // skip has to be loud: arbitration flags it for review, and this log is
      // the trace for why the history did not advance.
      logger.warn(`Product ${productId} | Price | Skipped recording ${scrapedData.price.price}: no currency resolved (${source})`, 'Products', { product_id: productId });
    } else if (awaitingReview && scrapedData.price?.currency) {
      logger.info(`Product ${productId} | Price | Skipped recording ${scrapedData.price.currency} ${scrapedData.price.price}: awaiting review (${source})`, 'Products', { product_id: productId });
    } else if (scrapedData.price?.currency) {
      const latestStandardPrice = await priceHistoryRepository.getLatest(productId, 'standard', client);
      // A manual confirmation always records, even at an unchanged price: the
      // user explicitly verified it, and the fresh row is what repopulates a
      // stale product's history and anchor (issue #55).
      // A page price is also recorded when it equals the last API-only one, or
      // it could not be told apart from it afterwards.
      const confirmsSourcePrice = !scrapedData.priceSourceOnly && !!latestStandardPrice?.details?.price_source;
      if (source === 'manual-confirm' || confirmsSourcePrice || this.hasChanged(latestStandardPrice, scrapedData.price)) {
        await priceHistoryRepository.create(
          productId,
          scrapedData.price.price,
          scrapedData.price.currency,
          scrapedData.aiStatus,
          scrapedData.priceSourceOnly ? { price_source: scrapedData.priceSourceOnly } : null,
          'standard',
          client
        );

        logger.info(`Product ${productId} | Price | Recorded: ${scrapedData.price.currency} ${scrapedData.price.price} (${source})`, 'Products', { product_id: productId });

        // Update anchor price for drift tracking
        if (!scrapedData.priceSourceOnly) {
          await productRepository.updateAnchorPrice(productId, scrapedData.price.price, client);
        }

        // Record extraction method if we're moving to a stable one. A saved
        // method beats consensus on the next check, so a price API is saved only
        // when the user picked it. Otherwise one failed page load would keep the
        // product on the API's price for good (issue #352).
        const isPreferable = scrapedData.selectedMethod !== 'price-source' || scrapedData.methodPickedByUser;
        if (scrapedData.selectedMethod && isPreferable) {
          await productRepository.updateExtractionMethod(productId, scrapedData.selectedMethod, client);
        }
      }
    }

    // B. Member Price
    await this.recordSecondaryPrice(client, productId, scrapedData, source, 'member-price', scrapedData.memberPrice, awaitingReview);

    // C. Original Price
    await this.recordSecondaryPrice(client, productId, scrapedData, source, 'original-price', scrapedData.originalPrice, awaitingReview);
  }

  /**
   * Member and original prices follow the same rules as the standard price,
   * including the missing-currency diagnostic that only the standard price used
   * to emit -- these were skipped silently, so a retailer whose member price
   * never had a resolvable currency looked identical to one that had no member
   * price at all.
   */
  private async recordSecondaryPrice(
    client: PoolClient,
    productId: number,
    scrapedData: ScrapedProductWithVoting,
    source: string,
    priceType: 'member-price' | 'original-price',
    candidate: { price: number; currency?: string | null } | null | undefined,
    awaitingReview: boolean
  ) {
    if (!candidate) return;

    if (!candidate.currency) {
      logger.warn(`Product ${productId} | Price | Skipped recording ${priceType} ${candidate.price}: no currency resolved (${source})`, 'Products', { product_id: productId });
      return;
    }

    if (awaitingReview) {
      logger.info(`Product ${productId} | Price | Skipped recording ${priceType}: awaiting review (${source})`, 'Products', { product_id: productId });
      return;
    }

    const latest = await priceHistoryRepository.getLatest(productId, priceType, client);
    if (this.hasChanged(latest, candidate)) {
      await priceHistoryRepository.create(
        productId,
        candidate.price,
        candidate.currency,
        scrapedData.aiStatus,
        null,
        priceType,
        client
      );
    }
  }

  /**
   * True when the scraped price differs from the last recorded one.
   *
   * Currency is part of the comparison. Comparing the number alone meant a
   * retailer switching 100 USD to 100 AUD wrote no row at all, so the product
   * kept reporting the old currency indefinitely.
   */
  private hasChanged(
    latest: { price: number | string; currency?: string | null } | null,
    candidate: { price: number; currency?: string | null }
  ): boolean {
    if (!latest) return true;
    const latestPrice = typeof latest.price === 'string' ? parseFloat(latest.price) : latest.price;
    return latestPrice !== candidate.price || (latest.currency ?? null) !== (candidate.currency ?? null);
  }

}

export const productPersistenceService = new ProductPersistenceService();

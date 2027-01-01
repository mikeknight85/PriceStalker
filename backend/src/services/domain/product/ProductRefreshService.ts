import { 
  productRepository, 
  priceHistoryRepository, 
  Product,
} from '../../../models';
import { scrapeProductWithVoting } from '../../scraper';
import { ExtractionMethod } from '../../../types/scraper';
import { logger } from '../../../utils/system/logger';
import { productNotificationService } from './notifications/index';
import { isSameListing, StaleScrapeError } from './utils/listing-identity';
import { productPersistenceService } from './ProductPersistenceService';
import { isDefinitiveUnavailable, describeUnavailableReason } from '../../../types/availability';
import { assertUrlIsSafe, UnsafeUrlError } from '../../../utils/system/url-safety';
import { trackedVariant } from './ProductVariantService';
import { StockStatus } from '../../../models/types/base';

// Consecutive page-gone scrapes required before a product is marked
// not_available, monitoring is paused, and the user is notified.
const PAGE_GONE_THRESHOLD = 3;

/**
 * Consecutive transport failures before the user is told the retailer looks
 * unreachable.
 *
 * Higher than the page-gone threshold, and deliberately does not pause: a
 * timeout is evidence about the network, not about the product, so the right
 * response is to keep trying and say so once it stops looking like a blip.
 */
const SITE_FAILURE_NOTIFY_THRESHOLD = 6;

/**
 * Which previous statuses make a move to `in_stock` worth announcing.
 *
 * `member_only` is included, and was not before (issue #92). From the user's
 * side it is the same event as any other on this list: the item exists, they
 * could not buy it, and now they can. Leaving it out meant a members-only
 * product opening to everyone passed silently.
 *
 * `unknown` stays out deliberately. It does not mean the item was unavailable,
 * it means the last scrape could not tell -- so treating it as a transition
 * would fire "back in stock" on the first successful scrape after any parse
 * failure, for a product that had been in stock the whole time. `null` is out
 * for the same reason: a product that has never had a status is not a product
 * that has come back.
 */
const BACK_IN_STOCK_FROM: readonly StockStatus[] = ['out_of_stock', 'pre_order', 'not_available', 'member_only'];

export function isBackInStockFrom(previous: StockStatus | null): boolean {
  return previous !== null && BACK_IN_STOCK_FROM.includes(previous);
}

function isBeforeVariantChange(product: Product, recordedAt: Date | string | undefined): boolean {
  if (!product.variant_changed_at || !recordedAt) return false;
  return new Date(recordedAt) < new Date(product.variant_changed_at);
}

export class ProductRefreshService {
  /**
   * Dispatches a notification without blocking the refresh caller (manual HTTP
   * refresh or scheduler). Delivery errors are already caught inside
   * `ProductNotificationOrchestrator.deliver`; this guard prevents unhandled
   * rejections from any unexpected failure before delivery starts.
   */
  private dispatchNotification(promise: Promise<void>): void {
    promise.catch((err) => {
      logger.error('Product | Notify | Unexpected dispatch error', 'Products', { error: err });
    });
  }

  /**
   * Refreshes a product by scraping its URL and updating its state.
   * Orchestrates notifications for price drops and stock changes.
   * `manual`: the user asked for this check.
   */
  async refreshProduct(product: Product, options: { manual?: boolean } = {}): Promise<any> {
    try {
      return await this.checkProduct(product, options);
    } catch (error) {
      if (!(error instanceof StaleScrapeError)) throw error;
      // The change that overtook this check has read the page itself.
      logger.info(`Product ${product.id} | Refresh | Discarded: ${error.message}`, 'Products', { product_id: product.id });
      const current = await productRepository.findById(product.id, product.user_id);
      return { stockStatus: current?.stock_status, aiStatus: current?.ai_status };
    }
  }

  private async checkProduct(product: Product, options: { manual?: boolean }): Promise<any> {
    const productId = product.id;
    const userId = product.user_id;

    const preferredMethod = await productRepository.getPreferredExtractionMethod(productId);
    const anchorPrice = await productRepository.getAnchorPrice(productId);
    const skipAiVerification = await productRepository.isAiVerificationDisabled(productId);
    const skipAiExtraction = await productRepository.isAiExtractionDisabled(productId);

    // 0. Capture state before refresh
    const latestPrice = await priceHistoryRepository.getLatest(productId, 'standard');

    // A stored URL is not a trusted URL: rows added before the guard existed
    // were never checked, and a hostname that was public when the product was
    // added can be repointed at an internal address afterwards -- which on
    // this path would be fetched on a schedule, unattended, forever (issue
    // #165). Same lenient policy as adding a product, so a shop on the user's
    // own LAN keeps working.
    //
    // A host that simply does not resolve is deliberately allowed through to
    // the scraper: DNS failure is a transient condition this method already
    // records, counts and eventually notifies on a few lines below, and
    // throwing here would replace that with a bare scheduler log.
    try {
      await assertUrlIsSafe(product.url, { policy: 'allow-private-lan' });
    } catch (error) {
      if (!(error instanceof UnsafeUrlError) || error.reason !== 'unresolvable') throw error;
    }

    // 1. Scrape
    const scrapedData = await scrapeProductWithVoting(
      product.url,
      userId,
      preferredMethod as ExtractionMethod | undefined,
      anchorPrice || undefined,
      skipAiVerification,
      skipAiExtraction,
      undefined,
      productId,
      trackedVariant(product),
      {
        lastPassAt: product.browser_stock_checked_at,
        manual: options.manual,
        storedStatus: product.stock_status,
      },
      undefined,
      { expectedCurrency: latestPrice?.currency }
    );

    // Before anything is counted or cleared. Saving checks again under the lock.
    const current = await productRepository.findById(productId, userId);
    if (current && !isSameListing(product, current)) throw new StaleScrapeError(productId);

    // Compare like with like. A price API's figure can be another kind of price
    // than the page's (issue #352), so each is compared with the last of its own.
    const fromPriceSource = !!scrapedData.priceSourceOnly;
    const comparablePrice = !latestPrice || fromPriceSource === !!latestPrice.details?.price_source
      ? latestPrice
      : await priceHistoryRepository.getLatestOfKind(productId, fromPriceSource);
    // A price of the variant tracked before is nothing to compare with: moving
    // from the 512 GB to the 256 GB model is not a price drop.
    const preScrapePrice = comparablePrice && isBeforeVariantChange(product, comparablePrice.recorded_at) ? null : comparablePrice;

    // 1.5 Separate two things that used to be conflated.
    //
    // A *definitive* result -- 404, 410, a redirect to the home page, a soft 404
    // -- is evidence about the product, and after a streak it pauses monitoring
    // and tells the user. Bot walls serve 404 for a while, hence the streak.
    //
    // A *transient* failure -- timeout, DNS, refused connection, a bot challenge
    // -- is evidence about the network or the retailer. It previously produced
    // `unknown`, which preserved the status, counted nothing and recorded
    // nothing, so a retailer could be down for a week leaving no trace. It now
    // counts separately, never pauses, and never marks a product gone.
    const reason = scrapedData.unavailableReason;
    const isDefinitive = isDefinitiveUnavailable(reason);
    const isTransient = !!reason && !isDefinitive;
    // The page was not read and a price API answered alone. Its price is kept,
    // without any alert: the next page that is read is compared with the last
    // page price, so a real change is still reported then.
    const pageUnread = fromPriceSource && !!reason;
    let retailerDomain: string | undefined;
    try {
      retailerDomain = new URL(product.url).hostname.replace(/^www\./, '');
    } catch {
      retailerDomain = undefined;
    }

    if (isTransient) {
      const failures = await productRepository.recordFailure(productId, reason!);
      const transientMsg = `Product ${productId} | Availability | ${describeUnavailableReason(reason)} (failure ${failures}). Status unchanged.`;
      const transientDetails = {
        product_id: productId,
        retailer_domain: retailerDomain,
        product_url: product.url,
        failure_streak: failures,
        reason,
      };
      if (failures <= 3 || failures === SITE_FAILURE_NOTIFY_THRESHOLD || failures % 10 === 0) {
        logger.warn(transientMsg, 'Products', transientDetails);
      } else {
        logger.debug(transientMsg, 'Products', transientDetails);
      }
      if (failures === SITE_FAILURE_NOTIFY_THRESHOLD) {
        // Once, on crossing the threshold -- not every scrape thereafter.
        this.dispatchNotification(productNotificationService.notifyNotAvailable(product, reason!, false, failures));
      }
    } else if (isDefinitive && product.stock_status !== 'not_available') {
      const streak = (product.page_gone_streak || 0) + 1;
      await productRepository.setPageGoneStreak(productId, streak);
      await productRepository.setUnavailableReason(productId, reason!);
      if (streak < PAGE_GONE_THRESHOLD) {
        logger.warn(`Product ${productId} | Status | ${describeUnavailableReason(reason)} (${streak}/${PAGE_GONE_THRESHOLD} consecutive). Keeping status '${product.stock_status}' until the streak completes.`, 'Products', { product_id: productId, retailer_domain: retailerDomain });
        scrapedData.stockStatus = product.stock_status;
      }
    } else if (!reason) {
      // The page was actually read, so any previous failure state is stale.
      if (product.page_gone_streak) await productRepository.setPageGoneStreak(productId, 0);
      await productRepository.clearFailureState(productId);
    }

    // 2. Persist results (DB State Sync)
    //
    // The transition comes back from inside the advisory lock. The check below
    // used to compare against `product.stock_status`, read before the scrape
    // and outside any lock, so two concurrent refreshes of the same product
    // both saw `out_of_stock` and both sent a back-in-stock alert for one
    // event. Only the refresh that actually wrote the change sees it here.
    const transition = await productPersistenceService.saveScrapeResult(
      productId, userId, scrapedData, 'refresh', undefined, product
    );

    // Resume only a pause the system applied. A user who deliberately paused a
    // product does not want it silently resumed because the page came back --
    // that decision is theirs, and previously it was overridden.
    if (product.checking_paused && product.auto_paused && scrapedData.stockStatus !== 'not_available' && !pageUnread) {
      logger.info(`Product ${productId} | Status | Page is available again. Resuming checks.`, 'Products', { product_id: productId });
      await productRepository.setPaused(productId, false, false);
      await productRepository.setUnavailableReason(productId, null);
      product.checking_paused = false;
      // Close the loop. Without this the lifecycle only ever reports bad news:
      // the user was told monitoring stopped and never told it started again.
      this.dispatchNotification(productNotificationService.notifyProductRestored(product));
    }

    // 3. Handle Notifications (Side-effects of change)
    if (transition && !pageUnread) {
      if (transition.to === 'not_available') {
        logger.warn(`Product ${productId} | Status | ${describeUnavailableReason(reason)}. Pausing further checks.`, 'Products', { product_id: productId });
        await productRepository.setPaused(productId, true, false);
        this.dispatchNotification(productNotificationService.notifyNotAvailable(product, reason, true, (product.page_gone_streak || 0) + 1));
      } else if (transition.to === 'in_stock' && isBackInStockFrom(transition.from) && product.notify_back_in_stock) {
        this.dispatchNotification(productNotificationService.notifyBackInStock(product, scrapedData, transition.from));
      }
    }

    if (scrapedData.price && !pageUnread) {
      // Check if this was a pre-order product with no prior recorded price
      const isPreOrderNoPrice = product.stock_status === 'pre_order' && (!preScrapePrice || !preScrapePrice.price);
      if (isPreOrderNoPrice) {
        this.dispatchNotification(productNotificationService.notifyPriceAnnounced(product, scrapedData.price));
      }

      if (!preScrapePrice || preScrapePrice.price !== scrapedData.price.price) {
        if (preScrapePrice && product.price_drop_threshold) {
          this.dispatchNotification(productNotificationService.notifyPriceDrop(product, preScrapePrice.price, scrapedData.price));
        }
        if (product.target_price) {
          this.dispatchNotification(productNotificationService.notifyTargetHit(product, preScrapePrice?.price || null, scrapedData.price));
        }
        
        let statusLabel = scrapedData.aiStatus === 'confirmed' ? ' (System confirmed)' : (scrapedData.aiStatus ? ` (AI: ${scrapedData.aiStatus})` : '');
        logger.info(`Product ${productId} | Price | Updated to ${scrapedData.price.currency} ${scrapedData.price.price}${statusLabel}`, 'Products', { product_id: productId });
      }
    }

    return {
      stockStatus: pageUnread && product.stock_status ? product.stock_status : scrapedData.stockStatus,
      aiStatus: scrapedData.aiStatus,
    };
  }
}

export const productRefreshService = new ProductRefreshService();

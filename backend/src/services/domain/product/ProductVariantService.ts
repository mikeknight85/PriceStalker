import { productRepository, type Product } from '../../../models';
import { scrapeProductWithVoting } from '../../scraper';
import type { ScrapedProductWithVoting } from '../../../types/scraper';
import { settingsCache } from '../../../utils/cache';
import { cleanUrl } from '../../../utils/scraping/urlHelper';
import { assertUrlIsSafe } from '../../../utils/system/url-safety';
import { buildVariantKey, normalizeVariantOptions, readVariantTarget, toVariantIdentity, type VariantTarget } from '../../../types/variants';
import { productPersistenceService } from './ProductPersistenceService';

type HttpError = Error & { statusCode?: number; existingProductId?: number };

function httpError(statusCode: number, message: string, existingProductId?: number): HttpError {
  return Object.assign(new Error(message), { statusCode, existingProductId });
}

export interface ListingChange {
  url?: unknown;
  variant_id?: unknown;
  variant_options?: unknown;
  variant_label?: unknown;
}

/** What a product tracks: a URL and, if the user picked one, a variant of it. */
export class ProductVariantService {
  /**
   * Points an existing product at another variant or URL.
   *
   * The page is read first, so a variant that is not there changes nothing. The
   * product then starts over: its status, tracked price and failures described
   * something else, and comparing against them would send an alert for a change
   * that never happened.
   */
  async change(product: Product, change: ListingChange): Promise<void> {
    const url = await this.resolveUrl(product, change.url);
    const urlChanged = url !== product.url;
    const target = this.resolveTarget(product, change, urlChanged);
    const identity = toVariantIdentity(target);

    if (!urlChanged && identity.variant_key === (product.variant_key ?? '')) {
      // Same variant, perhaps with another label.
      await productRepository.setVariant(product.id, { url, ...identity });
      return;
    }

    if (urlChanged) await assertUrlIsSafe(url, { policy: 'allow-private-lan' });
    await this.assertNotTracked(url, product.user_id, identity.variant_key, product.id);

    const scraped = await scrapeProductWithVoting(
      url, product.user_id, undefined, undefined, true, true, undefined, product.id, target, { manual: true }
    );
    if (target && !this.hasVariant(scraped)) {
      throw httpError(422, 'The selected variant could not be found on the page. Previous variant was kept.');
    }

    await productRepository.setVariant(product.id, { url, ...identity }, { startOver: true });

    if (scraped.unavailableReason) {
      await productRepository.setUnavailableReason(product.id, scraped.unavailableReason);
      return;
    }
    if (scraped.variantChoice?.by === 'open') {
      // Whole page tracked, several prices: nothing may be recorded until the
      // user says which one.
      await productRepository.setUnavailableReason(product.id, 'variant_choice_needed');
      return;
    }
    await productPersistenceService.saveScrapeResult(
      product.id, product.user_id, this.withListedPrice(scraped), 'manual-confirm'
    );
  }

  /** Stores the variant that came with a price picked in the dialog. */
  async setFromSelection(product: Product, selection: ListingChange): Promise<void> {
    const target = readVariantTarget(selection);
    if (!target) return;
    const identity = toVariantIdentity(target);
    if (identity.variant_key === (product.variant_key ?? '')) return;
    await this.assertNotTracked(product.url, product.user_id, identity.variant_key, product.id);
    await productRepository.setVariant(product.id, { url: product.url, ...identity }, { startOver: true });
  }

  hasVariant(scraped: ScrapedProductWithVoting): boolean {
    return scraped.variantChoice?.by === 'user' && scraped.variantChoice.resolution.status === 'matched';
  }

  private async assertNotTracked(url: string, userId: number, variantKey: string, productId: number): Promise<void> {
    const duplicateId = await productRepository.findDuplicateUrl(url, userId, variantKey, productId);
    if (duplicateId) throw httpError(409, 'Duplicate product', duplicateId);
  }

  private async resolveUrl(product: Product, url: unknown): Promise<string> {
    if (typeof url !== 'string' || !url.trim()) return product.url;
    return cleanUrl(url.trim(), await settingsCache.getUrlCanonicalRules());
  }

  /**
   * What the request leaves out stays as it is, unless it belonged to the
   * previous choice. An ID wins over options when a page is read, so keeping it
   * next to newly typed options would make the edit do nothing.
   */
  private resolveTarget(product: Product, change: ListingChange, urlChanged: boolean): VariantTarget | undefined {
    const sameId = change.variant_id === undefined || (change.variant_id || null) === (product.variant_id ?? null);
    const sameOptions = change.variant_options === undefined
      || buildVariantKey({ variantOptions: normalizeVariantOptions(change.variant_options) })
        === buildVariantKey({ variantOptions: product.variant_options });

    const keep = (field: 'variant_id' | 'variant_options' | 'variant_label', stillApplies: boolean) =>
      change[field] !== undefined ? change[field] : stillApplies ? product[field] : null;
    return readVariantTarget({
      variant_id: keep('variant_id', sameOptions && !urlChanged),
      variant_options: keep('variant_options', sameId),
      variant_label: keep('variant_label', sameId && sameOptions && !urlChanged),
    });
  }

  /**
   * A sold-out variant has no current price, but the page may still list one.
   * Recording it here keeps the previous variant's price from standing in for it.
   */
  private withListedPrice(scraped: ScrapedProductWithVoting): ScrapedProductWithVoting {
    if (scraped.price || scraped.variantChoice?.by !== 'user') return scraped;
    const listed = scraped.variantChoice.resolution.matchedVariants.find(v => v.price && v.currency);
    return listed ? { ...scraped, price: { price: listed.price!, currency: listed.currency! } } : scraped;
  }
}

export const productVariantService = new ProductVariantService();

/** The variant a stored product tracks, as the scraper expects it. */
export function trackedVariant(product: Pick<Product, 'variant_id' | 'variant_options' | 'variant_label'>): VariantTarget | undefined {
  return readVariantTarget(product);
}

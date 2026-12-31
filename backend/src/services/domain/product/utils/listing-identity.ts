import type { Product } from '../../../../models/types';

type Listing = Pick<Product, 'url' | 'variant_key'>;

/** The product was pointed at another variant or URL while its page was being read. */
export class StaleScrapeError extends Error {
  constructor(productId: number) {
    super(`Product ${productId} now tracks another variant or URL; this scrape no longer describes it`);
    this.name = 'StaleScrapeError';
  }
}

/** True when both describe the same listing. */
export function isSameListing(a: Listing, b: Listing): boolean {
  return a.url === b.url && (a.variant_key ?? '') === (b.variant_key ?? '');
}

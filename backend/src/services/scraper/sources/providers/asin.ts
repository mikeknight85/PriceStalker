import axios from 'axios';
import type { PriceSourceProvider, PriceSourceQuote, PriceSourceRequest } from '../types';

const ENDPOINT = 'https://www.asin.dev/api/v1/offers';

/**
 * Amazon stores the Asin API reads, keyed by the part of the hostname after
 * `amazon.`. The API names them the same way (`com`, `co.uk`, `de`, ...).
 */
const MARKETPLACES = new Set(['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'co.jp', 'com.br', 'com.mx', 'in']);

/**
 * The ASIN forms Amazon uses in product links. The canonical-URL rule in
 * SettingsCache rewrites the first two to `/dp/<ASIN>`; the others still reach
 * the scraper when that rule is disabled or edited.
 */
const ASIN_PATTERNS = [
  /\/dp\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/gp\/product\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/gp\/aw\/d\/([A-Z0-9]{10})(?:[/?#]|$)/i,
  /\/exec\/obidos\/asin\/([A-Z0-9]{10})(?:[/?#]|$)/i,
];

export function parseAmazonUrl(url: string): { asin: string; marketplace: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^(www|smile|m)\./, '');
  if (!host.startsWith('amazon.')) return null;
  const marketplace = host.slice('amazon.'.length);
  if (!MARKETPLACES.has(marketplace)) return null;

  for (const pattern of ASIN_PATTERNS) {
    const match = parsed.pathname.match(pattern);
    if (match) return { asin: match[1].toUpperCase(), marketplace };
  }
  return null;
}

interface AsinOffer {
  seller: string;
  price: number;
  amazon: boolean;
  used: boolean;
}

interface AsinOffersResponse {
  asin: string;
  currency: string;
  fetched_at: string | null;
  amazon_price: number | null;
  lowest_new_price: number | null;
  offers: AsinOffer[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Asin (https://www.asin.dev): reads who sells an ASIN on Amazon and at what
 * price, with Amazon's own offer kept apart from marketplace sellers.
 *
 * Which figure becomes the candidate follows what the default Amazon price
 * selectors read on the page (`#corePriceDisplay_desktop_feature_div`,
 * `.apex-pricetopay-value`, see migration 027): the featured offer. That is
 * Amazon's own offer when Amazon sells the item, and otherwise a marketplace
 * seller's, so the candidate is `amazon_price` when there is one and the
 * cheapest new offer when there is not. Used and renewed offers are never
 * used: the page's price block does not show them either.
 *
 * `POST /offers` costs one credit, unless anyone read the same ASIN in the
 * last three hours, in which case that read is returned free.
 */
export const asinProvider: PriceSourceProvider = {
  id: 'asin',
  label: 'Asin',
  retailer: 'Amazon',
  website: 'https://www.asin.dev',

  supportsUrl(url: string): boolean {
    return parseAmazonUrl(url) !== null;
  },

  async fetchQuote({ url, apiKey, timeoutMs }: PriceSourceRequest): Promise<PriceSourceQuote | null> {
    const target = parseAmazonUrl(url);
    if (!target) return null;

    const response = await axios.post<AsinOffersResponse>(
      ENDPOINT,
      { asin: target.asin, marketplace: target.marketplace },
      {
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        timeout: timeoutMs,
      }
    );
    const body = response.data;
    if (!body || typeof body !== 'object') return null;

    const currency = typeof body.currency === 'string' && body.currency ? body.currency.toUpperCase() : null;
    const newOffers = Array.isArray(body.offers) ? body.offers.filter(o => o && !o.used) : [];

    let price: number | null = null;
    let detail: string;
    if (isFiniteNumber(body.amazon_price)) {
      price = body.amazon_price;
      detail = `Amazon's own offer ${price} (${target.asin} on amazon.${target.marketplace})`;
    } else if (isFiniteNumber(body.lowest_new_price)) {
      price = body.lowest_new_price;
      const seller = newOffers.find(o => o.price === price)?.seller;
      detail = `Not sold by Amazon; cheapest new offer ${price}${seller ? ` from ${seller}` : ''} (${target.asin} on amazon.${target.marketplace})`;
    } else {
      detail = `No new offer for ${target.asin} on amazon.${target.marketplace}`;
    }

    return {
      price,
      currency,
      // The offers answer carries no title or image.
      name: null,
      imageUrl: null,
      // An offer list proves the item is sold. An empty one is not proof of the
      // opposite (a suppressed Buy Box, a read that found no seller block), so
      // stock is left to the page in that case.
      stockStatus: price !== null ? 'in_stock' : 'unknown',
      observedAt: body.fetched_at ?? null,
      detail,
    };
  },
};

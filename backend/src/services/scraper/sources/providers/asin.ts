import axios from 'axios';
import type { PriceSourceProvider, PriceSourceQuote, PriceSourceRequest } from '../types';

const ENDPOINT = 'https://www.asin.dev/api/v1/offers';
const TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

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

interface AsinOffersResponse {
  asin: string;
  currency: string;
  fetched_at: string | null;
  amazon_price: number | null;
}

/**
 * Asin (https://www.asin.dev): reads who sells an ASIN on Amazon and at what
 * price, with Amazon's own offer kept apart from marketplace sellers.
 *
 * Only Amazon's own price is used. The answer also has the cheapest offer of
 * all sellers, but that is not the same thing as the price on the page: it is
 * not always the featured offer, its delivery cost is separate, and the API
 * recognises used offers only from Amazon's own outlet, so it can be a
 * third-party used one. When Amazon does not sell the item there is no quote.
 *
 * `POST /offers` reads Amazon for one credit, unless anyone read the same ASIN
 * in the last three hours, in which case that read is returned free.
 * `GET /offers` returns the last read, never reads Amazon and is always free of
 * credits.
 */
export const asinProvider: PriceSourceProvider = {
  id: 'asin',
  label: 'Asin',
  retailer: 'Amazon',
  website: 'https://www.asin.dev',
  dataNotice:
    'On every check, the ASIN and Amazon store of each tracked product of this retailer are sent to asin.dev, under the account the API key belongs to.',

  supportsUrl(url: string): boolean {
    return parseAmazonUrl(url) !== null;
  },

  async fetchQuote({ url, apiKey, storedOnly }: PriceSourceRequest): Promise<PriceSourceQuote | null> {
    const target = parseAmazonUrl(url);
    if (!target) return null;

    const listing = { asin: target.asin, marketplace: target.marketplace };
    const options = {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: TIMEOUT_MS,
      // `timeout` only covers a silent connection; this ends a slow answer as well.
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // The host is fixed, so a redirect is never followed with the key on it.
      maxRedirects: 0,
      maxContentLength: MAX_RESPONSE_BYTES,
    };
    const response = storedOnly
      ? await axios.get<AsinOffersResponse>(ENDPOINT, { ...options, params: listing })
      : await axios.post<AsinOffersResponse>(ENDPOINT, listing, options);

    const body = response.data;
    if (!body || typeof body !== 'object') return null;
    // An answer about another listing is no answer about this one.
    if (typeof body.asin === 'string' && body.asin.toUpperCase() !== target.asin) return null;

    const price = typeof body.amazon_price === 'number' && Number.isFinite(body.amazon_price) && body.amazon_price > 0
      ? body.amazon_price
      : null;
    const where = `${target.asin} on amazon.${target.marketplace}`;

    return {
      price,
      currency: typeof body.currency === 'string' && body.currency ? body.currency.toUpperCase() : null,
      // Not being sold by Amazon itself says nothing about the other sellers.
      stockStatus: price !== null ? 'in_stock' : 'unknown',
      observedAt: body.fetched_at ?? null,
      detail: price !== null ? `Amazon's own offer ${price} (${where})` : `No offer from Amazon itself for ${where}`,
    };
  },
};

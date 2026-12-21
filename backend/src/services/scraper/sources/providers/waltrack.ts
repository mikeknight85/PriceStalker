import axios from 'axios';
import type { StockStatus } from '../../../../types/scraper';
import type { PriceSourceProvider, PriceSourceQuote, PriceSourceRequest } from '../types';

const BASE_URL = 'https://www.waltrack.dev/api/v1';

/** `walmart.com/ip/<slug>/<item id>` or `walmart.com/ip/<item id>`. */
const ITEM_ID_PATTERN = /^\/ip\/(?:[^/]+\/)?(\d{6,13})(?:\/|$)/;

export function parseWalmartUrl(url: string): { itemId: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  // Waltrack reads walmart.com only; walmart.ca and the others are other stores.
  if (host !== 'walmart.com') return null;
  const match = parsed.pathname.match(ITEM_ID_PATTERN);
  return match ? { itemId: match[1] } : null;
}

interface WaltrackProduct {
  product_id: string;
  item_id: string;
  title: string | null;
  image: string | null;
  currency: string | null;
  price: number | null;
  in_stock: boolean | null;
  seller: string | null;
  alert_on_drop: boolean;
  checking: boolean;
  last_error: string | null;
  last_checked_at: string | null;
}

function toStockStatus(inStock: boolean | null | undefined): StockStatus {
  if (inStock === true) return 'in_stock';
  if (inStock === false) return 'out_of_stock';
  return 'unknown';
}

/**
 * Waltrack (https://www.waltrack.dev): Walmart prices.
 *
 * Waltrack has no read-only call that reads Walmart on demand. `GET /history`
 * is read-only and free, but it only holds prices for items somebody already
 * tracks, so a new item has an empty history. The call that reads Walmart is
 * `POST /products`, which adds the item to the key's watchlist (one product
 * slot, checked daily by Waltrack at about 30 credits a month) and returns the
 * latest check; `wait: true` makes the first one answer once that check is
 * done. Adding an item that is already tracked returns it unchanged, so calling
 * it on every scrape costs nothing more than the daily check.
 *
 * PriceStalker sends its own notifications, so when this call is the one that
 * created the watchlist entry (HTTP 201), the entry's drop alert is turned off:
 * Waltrack's alert emails cost credits and would duplicate PriceStalker's. An
 * entry the key's owner created themselves (HTTP 200) is left as it is.
 *
 * The price is Waltrack's last check, not a live read. `observedAt` carries its
 * time, and the orchestration discards quotes that are too old.
 */
export const waltrackProvider: PriceSourceProvider = {
  id: 'waltrack',
  label: 'Waltrack',
  retailer: 'Walmart',
  website: 'https://www.waltrack.dev',

  supportsUrl(url: string): boolean {
    return parseWalmartUrl(url) !== null;
  },

  async fetchQuote({ url, apiKey, timeoutMs }: PriceSourceRequest): Promise<PriceSourceQuote | null> {
    const target = parseWalmartUrl(url);
    if (!target) return null;

    const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    const response = await axios.post<WaltrackProduct>(
      `${BASE_URL}/products`,
      { product: target.itemId, marketplace: 'com', wait: true },
      { headers, timeout: timeoutMs }
    );
    const product = response.data;
    if (!product || typeof product !== 'object') return null;

    let alertNote = '';
    if (response.status === 201 && product.alert_on_drop && product.product_id) {
      try {
        await axios.patch(
          `${BASE_URL}/products/${encodeURIComponent(product.product_id)}`,
          { alert_on_drop: false },
          { headers, timeout: timeoutMs }
        );
        alertNote = '; added to the Waltrack watchlist with its drop alert off';
      } catch {
        alertNote = '; added to the Waltrack watchlist, but turning its drop alert off failed';
      }
    } else if (response.status === 201) {
      alertNote = '; added to the Waltrack watchlist';
    }

    const currency = typeof product.currency === 'string' && product.currency ? product.currency.toUpperCase() : null;
    const price = typeof product.price === 'number' && Number.isFinite(product.price) && product.price > 0
      ? product.price
      : null;

    let detail: string;
    if (product.checking) {
      detail = `First check of item ${target.itemId} still running${alertNote}`;
    } else if (price === null) {
      detail = `No offer for item ${target.itemId}${product.last_error ? ` (${product.last_error})` : ''}${alertNote}`;
    } else {
      detail = `Item ${target.itemId}: ${price}${product.seller ? ` from ${product.seller}` : ''}${alertNote}`;
    }

    return {
      // A first check still in progress has no figure yet.
      price: product.checking ? null : price,
      currency,
      name: product.title ?? null,
      imageUrl: product.image ?? null,
      stockStatus: product.checking ? 'unknown' : toStockStatus(product.in_stock),
      observedAt: product.last_checked_at ?? null,
      detail,
    };
  },
};

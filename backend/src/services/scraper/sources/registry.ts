import type { PriceSourceProvider } from './types';
import { asinProvider } from './providers/asin';
import { waltrackProvider } from './providers/waltrack';

/**
 * Registry of optional price sources (issue #352).
 *
 * Adding a source means a new file in `providers/` implementing
 * `PriceSourceProvider` and one entry here, like the AI and notification
 * providers. The id is what `retailer_configs.price_source` stores and what the
 * key's `system_settings` row is named after.
 */
export const PRICE_SOURCE_REGISTRY: Record<string, PriceSourceProvider> = {
  [asinProvider.id]: asinProvider,
  [waltrackProvider.id]: waltrackProvider,
};

export function getPriceSourceProvider(id: string | null | undefined): PriceSourceProvider | null {
  if (!id) return null;
  return Object.prototype.hasOwnProperty.call(PRICE_SOURCE_REGISTRY, id) ? PRICE_SOURCE_REGISTRY[id] : null;
}

export function listPriceSourceProviders(): PriceSourceProvider[] {
  return Object.values(PRICE_SOURCE_REGISTRY);
}

/** The `system_settings` key holding a provider's API key. */
export function priceSourceKeySetting(id: string): string {
  return `price_source_${id}_api_key`;
}

/** Matches every key `priceSourceKeySetting` can produce. */
export const PRICE_SOURCE_KEY_SETTING_PATTERN = /^price_source_[a-z0-9_]+_api_key$/;

export interface VariantMatchCandidate {
  url?: string;
  sku?: string;
}

/**
 * Normalizes a URL pathname by stripping trailing slashes; returns null for root paths.
 */
export function normalizePathname(rawUrl: string, baseOrigin: string): string | null {
  try {
    const parsed = new URL(rawUrl, baseOrigin);
    const trimmed = parsed.pathname.replace(/\/+$/, '') || '/';
    return trimmed === '/' ? null : trimmed;
  } catch {
    return null;
  }
}

/**
 * Checks whether an offer's URL or SKU matches the tracked target URL.
 */
export function matchesTargetUrl(
  offerUrl: string | undefined,
  offerSku: string | undefined,
  targetUrl: string,
  allowPathOnlyMatch: boolean
): boolean {
  try {
    const target = new URL(targetUrl, 'https://dummy.base');
    const targetVariant = target.searchParams.get('variant') || target.searchParams.get('sku') || target.searchParams.get('id');

    if (offerSku && targetVariant && offerSku.toLowerCase() === targetVariant.toLowerCase()) {
      return true;
    }

    if (offerUrl) {
      const offer = new URL(offerUrl, target.origin);
      const offerVariant = offer.searchParams.get('variant') || offer.searchParams.get('sku') || offer.searchParams.get('id');

      if (targetVariant && offerVariant) {
        return targetVariant.toLowerCase() === offerVariant.toLowerCase();
      }

      if (offer.pathname === target.pathname && offer.search && offer.search === target.search) {
        return true;
      }

      if (allowPathOnlyMatch && !targetVariant && !offerVariant) {
        const normOfferPath = offer.pathname.replace(/\/+$/, '') || '/';
        const normTargetPath = target.pathname.replace(/\/+$/, '') || '/';
        if (normOfferPath !== '/' && normOfferPath === normTargetPath && offer.search === target.search) {
          return true;
        }
      }
    }
  } catch {
    if (offerSku && targetUrl.toLowerCase().includes(offerSku.toLowerCase())) {
      return true;
    }
    if (offerUrl && (targetUrl.includes(offerUrl) || offerUrl.includes(targetUrl))) {
      return true;
    }
  }
  return false;
}

/**
 * Selects the first variant/offer candidate matching `targetUrl`, or null if none match.
 */
export function selectMatchingVariantItem<T extends VariantMatchCandidate>(
  items: T[],
  targetUrl?: string
): T | null {
  if (!targetUrl || items.length === 0) return null;

  let baseOrigin = 'https://dummy.base';
  try {
    baseOrigin = new URL(targetUrl, baseOrigin).origin;
  } catch {
    // Keep dummy origin
  }

  const distinctOfferPaths = new Set(
    items
      .map(i => (i.url ? normalizePathname(i.url, baseOrigin) : null))
      .filter((p): p is string => Boolean(p))
  );
  const allowPathOnlyMatch = distinctOfferPaths.size > 1;

  return items.find(i => matchesTargetUrl(i.url, i.sku, targetUrl, allowPathOnlyMatch)) ?? null;
}

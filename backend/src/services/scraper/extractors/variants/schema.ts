import { CheerioAPI } from 'cheerio';
import type { StockStatus } from '../../../../types/scraper';
import type { ExtractedVariant } from '../../../../types/variants';
import { splitOptionTokens } from '../../../../types/variants';
import { parsePrice } from '../../../../utils/scraping/priceParser';
import { CURRENCY_MAP } from '../../../../utils/scraping/price/constants';

function hasType(obj: unknown, targetType: string): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const t = (obj as Record<string, unknown>)['@type'];
  if (Array.isArray(t)) return t.includes(targetType);
  return t === targetType;
}

function normalizeCurrency(raw: unknown, fallback?: string): string {
  let currency = typeof raw === 'string' && raw.trim() ? raw.trim() : fallback || '';
  if (currency === '$') {
    currency = fallback || '';
  } else if (currency) {
    currency = CURRENCY_MAP[currency] || currency;
  }
  return currency;
}

function parseSchemaAvailability(val: unknown): StockStatus {
  if (!val) return 'unknown';
  const a = String(val).toLowerCase();
  if (a.includes('outofstock') || a.includes('discontinued') || a.includes('soldout')) {
    return 'out_of_stock';
  }
  if (a.includes('preorder')) {
    return 'pre_order';
  }
  if (
    a.endsWith('/instock') ||
    a.endsWith('/limitedavailability') ||
    a.includes('instock') ||
    a === 'in stock' ||
    a === 'available' ||
    a.endsWith('/onlineonly')
  ) {
    return 'in_stock';
  }
  return 'unknown';
}

function readAttrValue(val: unknown): string[] {
  if (typeof val === 'string') {
    return splitOptionTokens(val);
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return [String(val)];
  }
  if (Array.isArray(val)) {
    return val.flatMap(readAttrValue);
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (obj.value !== undefined) return readAttrValue(obj.value);
    if (obj.name !== undefined) return readAttrValue(obj.name);
  }
  return [];
}

function normalizeVariesByKeys(variesBy: unknown): string[] {
  const entries = Array.isArray(variesBy) ? variesBy : variesBy ? [variesBy] : [];
  const keys: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry
      .trim()
      .replace(/^https?:\/\/schema\.org\//i, '')
      .replace(/^schema:/i, '');
    if (cleaned) keys.push(cleaned);
  }
  return keys;
}

function hasExplicitVariantProperty(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  for (const prop of ['size', 'color', 'material', 'pattern']) {
    if (readAttrValue(rec[prop]).length > 0) return true;
  }
  if (rec.additionalProperty !== undefined) {
    const props = Array.isArray(rec.additionalProperty) ? rec.additionalProperty : [rec.additionalProperty];
    for (const p of props) {
      if (p && typeof p === 'object' && readAttrValue((p as Record<string, unknown>).value).length > 0) {
        return true;
      }
    }
  }
  return false;
}

function collectOptionValues(obj: Record<string, unknown>, extraKeys: string[] = []): string[] {
  const baseKeys = ['size', 'color', 'material', 'pattern', ...extraKeys];
  const seen = new Set<string>();
  const options: string[] = [];

  const pushOption = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push(trimmed);
  };

  for (const key of baseKeys) {
    const matchedKey = Object.keys(obj).find(k => k.toLowerCase() === key.toLowerCase());
    if (matchedKey) {
      for (const val of readAttrValue(obj[matchedKey])) {
        pushOption(val);
      }
    }
  }

  if (obj.additionalProperty !== undefined) {
    const props = Array.isArray(obj.additionalProperty) ? obj.additionalProperty : [obj.additionalProperty];
    for (const entry of props) {
      if (entry && typeof entry === 'object') {
        for (const val of readAttrValue((entry as Record<string, unknown>).value)) {
          pushOption(val);
        }
      }
    }
  }

  return options;
}

function extractIdFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl, 'https://dummy.base');
    return (
      parsed.searchParams.get('variant') ||
      parsed.searchParams.get('sku') ||
      parsed.searchParams.get('id') ||
      undefined
    );
  } catch {
    return undefined;
  }
}

function extractOfferPrice(
  offer: Record<string, unknown>,
  inheritedCurrency: string,
  localeHint?: string
): { price: number | null; currency: string | null } {
  const currency = normalizeCurrency(offer.priceCurrency, inheritedCurrency) || null;
  let rawPrice = offer.price ?? offer.lowPrice;

  if ((rawPrice === undefined || rawPrice === null || rawPrice === '') && offer.priceSpecification) {
    const specs = Array.isArray(offer.priceSpecification)
      ? offer.priceSpecification
      : [offer.priceSpecification];
    for (const spec of specs) {
      if (!spec || typeof spec !== 'object') continue;
      const specObj = spec as Record<string, unknown>;
      if (specObj.price !== undefined && specObj.price !== null && specObj.price !== '') {
        rawPrice = specObj.price;
        break;
      }
    }
  }

  if (rawPrice === undefined || rawPrice === null || rawPrice === '') {
    return { price: null, currency };
  }

  const parsed = parsePrice(String(rawPrice), currency || undefined, localeHint);
  if (parsed && Number.isFinite(parsed.price) && parsed.price > 0) {
    return { price: parsed.price, currency: parsed.currency || currency };
  }
  return { price: null, currency };
}

function flattenOffers(rawOffers: unknown): Record<string, unknown>[] {
  const list = Array.isArray(rawOffers) ? rawOffers : rawOffers ? [rawOffers] : [];
  const out: Record<string, unknown>[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (obj.offers !== undefined) {
      out.push(...flattenOffers(obj.offers));
    } else {
      out.push(obj);
    }
  }
  return out;
}

function stripParentPrefix(name: string, parentName?: string): string {
  const trimmed = name.trim();
  if (!parentName) return trimmed;
  const p = parentName.trim();
  if (!p) return trimmed;
  if (trimmed.toLowerCase() === p.toLowerCase()) return '';
  if (trimmed.toLowerCase().startsWith(p.toLowerCase())) {
    return trimmed.slice(p.length).replace(/^[\s\-–—:/|]+/, '').trim();
  }
  return trimmed;
}

function resolveBestOfferForVariant(
  offers: Record<string, unknown>[],
  inheritedCurrency: string,
  localeHint?: string
): { stockStatus: StockStatus; price: number | null; currency: string | null; sku?: string; url?: string } {
  if (offers.length === 0) {
    return { stockStatus: 'unknown', price: null, currency: inheritedCurrency || null };
  }

  let bestStatus: StockStatus = 'unknown';
  let bestPrice: number | null = null;
  let bestCurrency: string | null = inheritedCurrency || null;
  let sku: string | undefined;
  let url: string | undefined;

  for (const offer of offers) {
    const status = parseSchemaAvailability(offer.availability);
    const { price, currency } = extractOfferPrice(offer, inheritedCurrency, localeHint);
    if (!sku && (typeof offer.sku === 'string' || typeof offer.sku === 'number')) {
      sku = String(offer.sku).trim() || undefined;
    }
    if (!url && typeof offer.url === 'string' && offer.url.trim()) {
      url = offer.url.trim();
    }

    if (bestStatus === 'unknown' && status !== 'unknown') {
      bestStatus = status;
    } else if (status === 'in_stock' && bestStatus !== 'in_stock') {
      bestStatus = 'in_stock';
    } else if (status === 'pre_order' && bestStatus === 'out_of_stock') {
      bestStatus = 'pre_order';
    }

    if (price !== null && (status === 'in_stock' || status === 'pre_order' || bestPrice === null)) {
      if (bestPrice === null || (status === 'in_stock' && price < bestPrice)) {
        bestPrice = price;
        bestCurrency = currency || bestCurrency;
      }
    }
  }

  return { stockStatus: bestStatus, price: bestPrice, currency: bestCurrency, sku, url };
}

/**
 * Extracts variants from Schema.org JSON-LD blocks (`ProductGroup.hasVariant` and `Product.offers`).
 */
export function extractSchemaVariants(
  $: CheerioAPI,
  currencyHint?: string,
  localeHint?: string
): ExtractedVariant[] {
  const variants: ExtractedVariant[] = [];
  const seenKeys = new Set<string>();
  const MAX_DEPTH = 64;

  const pushVariant = (v: ExtractedVariant) => {
    const dedupeKey = `${(v.id || '').toLowerCase()}|${v.label.toLowerCase()}|${v.options.map(o => o.toLowerCase()).join(',')}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    variants.push(v);
  };

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const content = $(el).html();
      if (!content) return;
      const parsed = JSON.parse(content);

      const walk = (
        node: unknown,
        depth = 0,
        inheritedCurrency?: string,
        parentGroupName?: string,
        variesByKeys: string[] = []
      ) => {
        if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return;

        if (Array.isArray(node)) {
          for (const item of node) {
            walk(item, depth + 1, inheritedCurrency, parentGroupName, variesByKeys);
          }
          return;
        }

        const obj = node as Record<string, unknown>;
        const currentCurrency = normalizeCurrency(obj.priceCurrency, inheritedCurrency || currencyHint);

        // 1. ProductGroup with hasVariant
        if (hasType(obj, 'ProductGroup') || obj.hasVariant !== undefined) {
          const groupName = typeof obj.name === 'string' ? obj.name.trim() : parentGroupName;
          const groupVariesBy = [
            ...variesByKeys,
            ...normalizeVariesByKeys(obj.variesBy),
          ];

          if (obj.hasVariant !== undefined) {
            const hasVariants = Array.isArray(obj.hasVariant) ? obj.hasVariant : [obj.hasVariant];
            for (const rawVar of hasVariants) {
              if (!rawVar || typeof rawVar !== 'object') continue;
              const vObj = rawVar as Record<string, unknown>;
              const vCurrency = normalizeCurrency(vObj.priceCurrency, currentCurrency);
              const options = collectOptionValues(vObj, groupVariesBy);

              const rawName = typeof vObj.name === 'string' ? stripParentPrefix(vObj.name, groupName) : '';
              if (options.length === 0 && rawName) {
                options.push(...splitOptionTokens(rawName));
              }

              const offers = flattenOffers(vObj.offers);
              const offerSummary = resolveBestOfferForVariant(offers, vCurrency, localeHint);

              const id =
                (typeof vObj.sku === 'string' || typeof vObj.sku === 'number' ? String(vObj.sku).trim() : undefined) ||
                (typeof vObj.productID === 'string' || typeof vObj.productID === 'number'
                  ? String(vObj.productID).trim()
                  : undefined) ||
                offerSummary.sku ||
                extractIdFromUrl(vObj.url) ||
                extractIdFromUrl(offerSummary.url) ||
                (typeof vObj['@id'] === 'string' ? vObj['@id'].trim() : undefined);

              const label = options.length > 0 ? options.join(' / ') : rawName || id || '';
              if (!label && !id) continue;

              pushVariant({
                id,
                label: label || id || 'Variant',
                options,
                stockStatus: offerSummary.stockStatus,
                inStock: offerSummary.stockStatus === 'in_stock',
                price: offerSummary.price,
                currency: offerSummary.currency,
              });
            }
            return;
          }
        }

        // 2. Product with offers array (or single offer with explicit itemOffered variant property)
        if (hasType(obj, 'Product') && obj.offers !== undefined) {
          const productName = typeof obj.name === 'string' ? obj.name.trim() : parentGroupName;
          const offers = flattenOffers(obj.offers);

          if (offers.length === 1) {
            const loneOffer = offers[0];
            if (!hasExplicitVariantProperty(loneOffer.itemOffered)) {
              // Lone offer without explicit variant property on itemOffered represents the whole product
              return;
            }
          }

          if (offers.length >= 1) {
            for (const offer of offers) {
              const itemOffered =
                offer.itemOffered && typeof offer.itemOffered === 'object'
                  ? (offer.itemOffered as Record<string, unknown>)
                  : undefined;

              const options: string[] = [];
              if (itemOffered) {
                options.push(...collectOptionValues(itemOffered));
              }

              const offerName = typeof offer.name === 'string' ? stripParentPrefix(offer.name, productName) : '';
              const itemOfferedName =
                itemOffered && typeof itemOffered.name === 'string'
                  ? stripParentPrefix(itemOffered.name, productName)
                  : '';

              if (options.length === 0) {
                const nameCandidate = itemOfferedName || offerName;
                if (nameCandidate) {
                  options.push(...splitOptionTokens(nameCandidate));
                }
              }

              const id =
                (typeof offer.sku === 'string' || typeof offer.sku === 'number'
                  ? String(offer.sku).trim()
                  : undefined) ||
                (itemOffered && (typeof itemOffered.sku === 'string' || typeof itemOffered.sku === 'number')
                  ? String(itemOffered.sku).trim()
                  : undefined) ||
                extractIdFromUrl(offer.url) ||
                (itemOffered ? extractIdFromUrl(itemOffered.url) : undefined);

              const label = options.length > 0 ? options.join(' / ') : itemOfferedName || offerName || id || '';
              if (!label && !id) continue;

              const stockStatus = parseSchemaAvailability(offer.availability);
              const { price, currency } = extractOfferPrice(offer, currentCurrency, localeHint);

              pushVariant({
                id,
                label: label || id || 'Variant',
                options,
                stockStatus,
                inStock: stockStatus === 'in_stock',
                price,
                currency,
              });
            }
            return;
          }
        }

        if (obj['@graph']) {
          walk(obj['@graph'], depth + 1, currentCurrency, parentGroupName, variesByKeys);
        } else {
          for (const [key, val] of Object.entries(obj)) {
            if (key !== 'offers' && key !== 'hasVariant' && val && typeof val === 'object') {
              walk(val, depth + 1, currentCurrency, parentGroupName, variesByKeys);
            }
          }
        }
      };

      walk(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  return variants;
}

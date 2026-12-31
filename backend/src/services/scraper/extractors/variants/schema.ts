import { CheerioAPI } from 'cheerio';
import type { StockStatus } from '../../../../types/scraper';
import type { ExtractedVariant } from '../../../../types/variants';
import { splitOptionTokens } from '../../../../types/variants';
import {
  IGNORED_SCHEMA_KEYS,
  JSONLD_MAX_DEPTH,
  buildJsonLdIdIndex,
  decodeBasicHtmlEntities,
  hasSchemaType,
  isIgnoredSchemaNode,
  normalizeSchemaCurrency,
  normalizeSchemaTypeToken,
  parseJsonLdScripts,
  resolveJsonLdNode,
} from '../jsonld-utils';
import { normalizePathname } from '../schema-variant';
import { extractJsonLdNodePrice } from '../price-extraction';
import { parseAvailability } from '../stock/schema';

type SchemaRecord = Record<string, unknown>;
type IdIndex = ReadonlyMap<string, SchemaRecord>;

export interface SchemaVariantOptions {
  currencyHint?: string;
  localeHint?: string;
  /** The retailer's configured `jsonld_price_key`, honoured as for any other price. */
  priceKey?: string;
  /** The tracked URL. Picks the right product when a page describes several. */
  pageUrl?: string;
}

const VARIANT_PROPERTIES = ['size', 'color', 'material', 'pattern'];

const RANGE_LOW_LABEL = 'Base / starting option';
const RANGE_HIGH_LABEL = 'Upgraded / top option';

function asList(val: unknown): unknown[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function readString(val: unknown): string {
  return typeof val === 'string' ? decodeBasicHtmlEntities(val.trim()) : '';
}

function readId(val: unknown): string | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return (typeof val === 'string' && val.trim()) || undefined;
}

function readAttrValue(val: unknown): string[] {
  if (typeof val === 'string') return splitOptionTokens(decodeBasicHtmlEntities(val));
  if (typeof val === 'number' && Number.isFinite(val)) return [String(val)];
  if (Array.isArray(val)) return val.flatMap(readAttrValue);
  if (val && typeof val === 'object') {
    const obj = val as SchemaRecord;
    return readAttrValue(obj.value ?? obj.name);
  }
  return [];
}

function collectOptionValues(obj: SchemaRecord, extraKeys: string[] = []): string[] {
  const values: string[] = [];
  for (const key of [...VARIANT_PROPERTIES, ...extraKeys]) {
    const matchedKey = Object.keys(obj).find(k => k.toLowerCase() === key.toLowerCase());
    if (matchedKey) values.push(...readAttrValue(obj[matchedKey]));
  }
  for (const entry of asList(obj.additionalProperty)) {
    if (entry && typeof entry === 'object') values.push(...readAttrValue((entry as SchemaRecord).value));
  }

  const seen = new Set<string>();
  return values.filter(value => {
    const key = value.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractIdFromUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined;
  try {
    const { searchParams } = new URL(rawUrl, 'https://dummy.base');
    return searchParams.get('variant') || searchParams.get('sku') || searchParams.get('id') || undefined;
  } catch {
    return undefined;
  }
}

function stripParentPrefix(name: string, parentName: string): string {
  if (!parentName || !name.toLowerCase().startsWith(parentName.toLowerCase())) return name;
  return name.slice(parentName.length).replace(/^[\s\-–—:/|]+/, '').trim();
}

/**
 * The purchasable offers below a node, looking through `AggregateOffer.offers`.
 * The currency is often stated on the aggregate only, so it is handed down.
 */
function flattenOffers(raw: unknown, idIndex: IdIndex, currency?: unknown, depth = 0): SchemaRecord[] {
  if (depth > JSONLD_MAX_DEPTH) return [];
  return asList(raw).flatMap(item => {
    const offer = resolveJsonLdNode(item, idIndex);
    if (!offer) return [];
    const ownCurrency = offer.priceCurrency ?? currency;
    if (offer.offers !== undefined) return flattenOffers(offer.offers, idIndex, ownCurrency, depth + 1);
    return [ownCurrency === offer.priceCurrency ? offer : { ...offer, priceCurrency: ownCurrency }];
  });
}

function sellerOf(offer: SchemaRecord, idIndex: IdIndex): string {
  if (typeof offer.seller === 'string') return offer.seller.trim().toLowerCase();
  const seller = resolveJsonLdNode(offer.seller, idIndex);
  return readString(seller?.name).toLowerCase();
}

interface OfferSummary {
  stockStatus: StockStatus;
  availabilityText?: string;
  price: number | null;
  currency: string | null;
}

/** One status and price for a variant that is offered once or several times. */
function summariseOffers(
  offers: SchemaRecord[],
  currency: string,
  idIndex: IdIndex,
  options: SchemaVariantOptions
): OfferSummary {
  const rank: StockStatus[] = ['in_stock', 'pre_order', 'unknown', 'out_of_stock'];
  const read = offers.map(offer => {
    const price = extractJsonLdNodePrice(offer, idIndex, currency, options.priceKey, options.localeHint);
    return {
      stockStatus: parseAvailability(offer.availability) ?? 'unknown' as StockStatus,
      availabilityText: readId(offer.availability),
      price: price?.price ?? null,
      currency: price?.currency || currency || null,
    };
  });
  if (read.length === 0) return { stockStatus: 'unknown', price: null, currency: currency || null };

  // The offer a shopper would take: available first, then cheapest.
  return read.sort((a, b) =>
    rank.indexOf(a.stockStatus) - rank.indexOf(b.stockStatus) ||
    (a.price ?? Infinity) - (b.price ?? Infinity) || 0
  )[0];
}

function toVariant(
  id: string | undefined,
  options: string[],
  fallbackLabel: string,
  summary: OfferSummary,
  url: string | undefined
): ExtractedVariant | null {
  const label = options.length > 0 ? options.join(' / ') : fallbackLabel || id || '';
  if (!label) return null;
  return {
    id,
    label,
    options,
    stockStatus: summary.stockStatus,
    inStock: summary.stockStatus === 'in_stock',
    price: summary.price,
    currency: summary.currency,
    ...(url ? { url } : {}),
    ...(summary.availabilityText ? { availabilityText: summary.availabilityText } : {}),
  };
}

function readProductGroup(
  group: SchemaRecord,
  currency: string,
  idIndex: IdIndex,
  options: SchemaVariantOptions
): ExtractedVariant[] {
  const groupName = readString(group.name);
  const variesBy = asList(group.variesBy)
    .filter((v): v is string => typeof v === 'string')
    .map(normalizeSchemaTypeToken)
    .filter(Boolean);

  return asList(group.hasVariant).flatMap(raw => {
    const variant = resolveJsonLdNode(raw, idIndex);
    if (!variant) return [];

    const offers = flattenOffers(variant.offers, idIndex);
    const name = stripParentPrefix(readString(variant.name), groupName);
    const values = collectOptionValues(variant, variesBy);
    if (values.length === 0) values.push(...splitOptionTokens(name));

    const url = [variant.url, ...offers.map(o => o.url)].find((u): u is string => typeof u === 'string' && !!u.trim());
    const id =
      readId(variant.sku) ||
      readId(variant.productID) ||
      offers.map(o => readId(o.sku)).find(Boolean) ||
      extractIdFromUrl(url) ||
      readId(variant['@id']);

    const summary = summariseOffers(
      offers,
      normalizeSchemaCurrency(variant.priceCurrency, currency),
      idIndex,
      options
    );
    return toVariant(id, values, name, summary, url) ?? [];
  });
}

function readProductOffers(
  product: SchemaRecord,
  currency: string,
  idIndex: IdIndex,
  options: SchemaVariantOptions
): ExtractedVariant[] {
  const productName = readString(product.name);
  const offers = flattenOffers(product.offers, idIndex);
  const itemOf = (offer: SchemaRecord) => resolveJsonLdNode(offer.itemOffered, idIndex);

  // A lone offer is the whole product unless it says which variant it sells.
  if (offers.length === 1 && collectOptionValues(itemOf(offers[0]) ?? {}).length === 0) return [];
  // Several shops selling one thing are not variants of it.
  if (new Set(offers.map(o => sellerOf(o, idIndex)).filter(Boolean)).size > 1) return [];

  return offers.flatMap(offer => {
    const item = itemOf(offer);
    const name =
      stripParentPrefix(readString(item?.name), productName) ||
      stripParentPrefix(readString(offer.name), productName);
    const values = item ? collectOptionValues(item) : [];
    if (values.length === 0) values.push(...splitOptionTokens(name));

    const url = [offer.url, item?.url].find((u): u is string => typeof u === 'string' && !!u.trim());
    const id = readId(offer.sku) || readId(item?.sku) || extractIdFromUrl(url);
    return toVariant(id, values, name, summariseOffers([offer], currency, idIndex, options), url) ?? [];
  });
}

/**
 * The two ends of a price range that names no options, as schema.org allows and
 * configurators such as Apple's use. Synthetic ids let a chosen end be followed
 * without mistaking it for the other one.
 */
function readPriceRange(
  product: SchemaRecord,
  currency: string,
  idIndex: IdIndex,
  options: SchemaVariantOptions
): ExtractedVariant[] {
  for (const raw of asList(product.offers)) {
    const offer = resolveJsonLdNode(raw, idIndex);
    if (!offer || offer.offers !== undefined || !hasSchemaType(offer, 'AggregateOffer')) continue;

    const offerCurrency = normalizeSchemaCurrency(offer.priceCurrency, currency);
    const read = (price: unknown) =>
      extractJsonLdNodePrice({ '@type': 'Offer', price }, idIndex, offerCurrency, 'price', options.localeHint);
    const low = read(offer.lowPrice);
    const high = read(offer.highPrice);
    if (!low || !high || high.price <= low.price) continue;

    const availabilityText = readId(offer.availability);
    const stockStatus = parseAvailability(offer.availability) ?? 'unknown';
    return ([['range:low', RANGE_LOW_LABEL, low], ['range:high', RANGE_HIGH_LABEL, high]] as const).map(
      ([id, label, price]) => ({
        id,
        label,
        options: [],
        stockStatus,
        inStock: stockStatus === 'in_stock',
        price: price.price,
        currency: price.currency || null,
        usesPageStock: true,
        ...(availabilityText ? { availabilityText } : {}),
      })
    );
  }
  return [];
}

type NodeReader = typeof readProductGroup;

/**
 * Runs `read` over every product on the page and returns the variants of one of
 * them: the product the tracked URL names, else the first that has any. Mixing
 * products would let "Small" of a recommended item stand in for the tracked one.
 */
function readFirstProduct(
  $: CheerioAPI,
  options: SchemaVariantOptions,
  read: NodeReader
): ExtractedVariant[] {
  const docs = parseJsonLdScripts($);
  const idIndex = buildJsonLdIdIndex(docs);
  const pagePath = options.pageUrl ? normalizePathname(options.pageUrl, 'https://dummy.base') : null;
  const visited = new WeakSet<object>();
  const products: { variants: ExtractedVariant[]; isPage: boolean }[] = [];

  const walk = (node: unknown, depth: number, currency: string) => {
    if (!node || typeof node !== 'object' || depth > JSONLD_MAX_DEPTH) return;
    if (Array.isArray(node)) {
      node.forEach(item => walk(item, depth + 1, currency));
      return;
    }
    const record = resolveJsonLdNode(node, idIndex);
    if (!record || visited.has(node) || visited.has(record) || isIgnoredSchemaNode(record)) return;
    visited.add(node);
    visited.add(record);

    const ownCurrency = normalizeSchemaCurrency(record.priceCurrency, currency);
    const variants = read(record, ownCurrency, idIndex, options);
    if (variants.length > 0) {
      const path = typeof record.url === 'string' ? normalizePathname(record.url, 'https://dummy.base') : null;
      products.push({ variants, isPage: path !== null && path === pagePath });
      return;
    }
    for (const [key, val] of Object.entries(record)) {
      if (key !== 'offers' && key !== 'hasVariant' && !IGNORED_SCHEMA_KEYS.has(key)) walk(val, depth + 1, ownCurrency);
    }
  };

  docs.forEach(doc => walk(doc, 0, options.currencyHint || ''));
  return (products.find(p => p.isPage) ?? products[0])?.variants ?? [];
}

/**
 * Extracts variants from schema.org JSON-LD (`ProductGroup.hasVariant` and
 * `Product.offers`). Parsing, prices and availability all come from the shared
 * JSON-LD helpers, so a variant's price is read exactly as the page's price is.
 */
export function extractSchemaVariants(
  $: CheerioAPI,
  currencyHint?: string,
  localeHint?: string,
  extra: Pick<SchemaVariantOptions, 'priceKey' | 'pageUrl'> = {}
): ExtractedVariant[] {
  return readFirstProduct($, { currencyHint, localeHint, ...extra }, (record, currency, idIndex, options) => {
    if (record.hasVariant !== undefined) return readProductGroup(record, currency, idIndex, options);
    if (hasSchemaType(record, 'Product') && record.offers !== undefined) {
      return readProductOffers(record, currency, idIndex, options);
    }
    return [];
  });
}

/** The ends of an `AggregateOffer` range, for pages that name no variants. */
export function extractSchemaPriceRange(
  $: CheerioAPI,
  currencyHint?: string,
  localeHint?: string,
  pageUrl?: string
): ExtractedVariant[] {
  return readFirstProduct($, { currencyHint, localeHint, pageUrl }, (record, currency, idIndex, options) =>
    hasSchemaType(record, ['Product', 'ProductGroup']) ? readPriceRange(record, currency, idIndex, options) : []
  );
}

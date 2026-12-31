import { type CheerioAPI } from 'cheerio';
import { ScrapedProductWithVoting } from '../../../types/scraper';
import { RetailerConfig } from '../../../models';
import { getSpacedText } from '../extractors/spaced-text';
import { findInJsonLd } from './utils';

export interface FulfillmentSignals {
  isMarketplace: boolean;
  isOnlineOnly: boolean;
  signals: string[];
}

const GENERIC_SELLER_PLACEHOLDERS = new Set([
  'unknown',
  'default',
  'online store',
  'official store',
]);

const EXPLICIT_MARKETPLACE_SELLER_PATTERN = /\b(?:big\s*w\s+market|walmart\s+marketplace|target\s+plus|marketplace|market\s*place|third[\s-]party)\b/i;

/** "Shipped by Monday", "shipped by 24 December": a deadline, not a seller. */
const SHIPPING_DEADLINE_PATTERN =
  /^(?:\d{1,2}(?:st|nd|rd|th)?\b|(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)\b|(?:january|february|march|april|june|july|august|september|october|november|december)\b|(?:today|tomorrow|christmas)\b)/i;

function normalizeAlnum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stripDomainTld(host: string): string {
  return host
    .toLowerCase()
    .replace(/^(?:www|shop|store|m|mobile|au|us|uk|ca|de|fr)\./, '')
    .replace(/\.(?:com|co|net|org|shop|store|io)(?:\.[a-z]{2,3})?$/i, '')
    .replace(/\.[a-z]{2,3}$/i, '');
}

function buildRetailerTokens(pageUrl?: string | null, domainConfig?: Partial<RetailerConfig>): string[] {
  const tokens = new Set<string>();
  const subdomainStrip = /^(?:www|shop|store|m|mobile|au|us|uk|ca|de|fr)\./;
  if (pageUrl) {
    try {
      const host = new URL(pageUrl).hostname;
      const withoutTld = stripDomainTld(host);
      const stripped = normalizeAlnum(withoutTld);
      if (stripped.length >= 2) tokens.add(stripped);
      // `eu.store.example.com` is still run by "Example".
      const brandLabel = normalizeAlnum(withoutTld.split('.').pop() || '');
      if (brandLabel.length >= 2) tokens.add(brandLabel);
      const fullHost = normalizeAlnum(host.replace(subdomainStrip, ''));
      if (fullHost.length >= 2) tokens.add(fullHost);
    } catch {
      // Ignore malformed URLs
    }
  }
  if (domainConfig?.domain) {
    const stripped = normalizeAlnum(stripDomainTld(domainConfig.domain));
    if (stripped.length >= 2) tokens.add(stripped);
    const fullDomain = normalizeAlnum(domainConfig.domain.replace(subdomainStrip, ''));
    if (fullDomain.length >= 2) tokens.add(fullDomain);
  }
  if (domainConfig?.name) {
    const nameToken = normalizeAlnum(domainConfig.name);
    if (nameToken.length >= 2) tokens.add(nameToken);
  }
  return Array.from(tokens);
}

function isSameAsRetailer(vendor: string, retailerTokens: string[]): boolean {
  if (EXPLICIT_MARKETPLACE_SELLER_PATTERN.test(vendor)) return false;
  const normVendor = normalizeAlnum(vendor);
  if (!normVendor) return true;
  if (GENERIC_SELLER_PLACEHOLDERS.has(vendor.trim().toLowerCase())) return true;
  if (retailerTokens.length === 0) return true;

  return retailerTokens.some(token => {
    if (normVendor.includes(token)) return true;
    if (normVendor.length >= 5 && normVendor.length >= Math.ceil(token.length * 0.75) && token.includes(normVendor)) {
      return true;
    }
    return false;
  });
}

function extractSellerName(seller: unknown): string | null {
  if (!seller) return null;
  if (typeof seller === 'string') return seller.trim() || null;
  if (typeof seller === 'object' && seller !== null && 'name' in seller) {
    const name = (seller as { name?: unknown }).name;
    if (typeof name === 'string') return name.trim() || null;
  }
  return null;
}

/**
 * Extracts optional fulfillment-channel signals (`isMarketplace` and `isOnlineOnly`)
 * from scoped product DOM, schema.org attributes, JSON-LD offers, and inline scripts.
 */
export function extractFulfillmentSignals(
  $: CheerioAPI,
  pageUrl?: string | null,
  domainConfig?: Partial<RetailerConfig>
): FulfillmentSignals {
  let isMarketplace = false;
  let isOnlineOnly = false;
  const signals: string[] = [];

  const retailerTokens = buildRetailerTokens(pageUrl, domainConfig);

  // 1. Online-only via schema.org itemprop="availability"
  const availAttr = ($('[itemprop="availability"]').attr('content') || $('[itemprop="availability"]').attr('href') || '').toLowerCase();
  if (availAttr.includes('onlineonly')) {
    isOnlineOnly = true;
    signals.push('schema:OnlineOnly');
  }

  // 2. JSON-LD Product & Offer inspection
  const offersWithSeller: Array<{ seller: string; is1P: boolean; isInStock: boolean }> = [];
  let hasOnlineOnlyOffer = false;
  let hasInStoreOnlyOffer = false;

  const inspectOffer = (offer: any) => {
    if (!offer || typeof offer !== 'object') return;
    const avail = typeof offer.availability === 'string' ? offer.availability.toLowerCase() : '';
    if (avail.includes('onlineonly')) {
      hasOnlineOnlyOffer = true;
    }
    if (avail.includes('instoreonly')) {
      hasInStoreOnlyOffer = true;
    }
    const sellerName = extractSellerName(offer.seller);
    if (sellerName) {
      const is1P = isSameAsRetailer(sellerName, retailerTokens);
      const isInStock =
        !avail ||
        (!avail.includes('outofstock') && !avail.includes('discontinued') && !avail.includes('soldout'));
      offersWithSeller.push({ seller: sellerName, is1P, isInStock });
    }
  };

  findInJsonLd($, 'Product', (productObj: any) => {
    if (productObj?.offers) {
      const offers = Array.isArray(productObj.offers) ? productObj.offers : [productObj.offers];
      for (const offer of offers) {
        inspectOffer(offer);
        if (Array.isArray(offer?.offers)) {
          for (const nested of offer.offers) inspectOffer(nested);
        }
      }
    }
  });

  findInJsonLd($, 'Offer', (offerObj: any) => {
    inspectOffer(offerObj);
  });

  if (hasOnlineOnlyOffer && !hasInStoreOnlyOffer) {
    isOnlineOnly = true;
    signals.push('jsonld:OnlineOnly');
  }

  const has1PInStock = offersWithSeller.some(o => o.is1P && o.isInStock);
  const thirdPartyOffers = offersWithSeller.filter(o => !o.is1P);
  if (thirdPartyOffers.length > 0 && !has1PInStock) {
    isMarketplace = true;
    signals.push(`jsonld:seller(${thirdPartyOffers[0].seller})`);
  }

  // 3. Inline script flags (e.g. Big W / Next.js hydration payloads)
  $('script').each((_, el) => {
    const content = $(el).html();
    if (!content) return undefined;
    const match = content.match(/"isHomeDeliveryOnly"\s*:\s*(true|false)\b/i);
    if (match) {
      if (match[1].toLowerCase() === 'true') {
        isOnlineOnly = true;
        signals.push('script:isHomeDeliveryOnly');
      }
      return false;
    }
    return undefined;
  });

  // 4. Scoped product DOM text
  let targetedArea = $('main, [role="main"], #main, .main-content, .product-detail, .pdp-main, .product-info, [class*="product-page" i], [class*="product-container" i]').first();
  if (targetedArea.length === 0) {
    targetedArea = $('body');
  }

  if (targetedArea.length > 0) {
    const scoped = targetedArea.clone();
    scoped
      .find(
        'script, style, noscript, header, footer, nav, aside, [class*="recommend" i], [class*="related" i], [class*="similar" i], [class*="carousel" i], [class*="upsell" i], [class*="cross-sell" i], [id*="recommend" i], [id*="related" i], [id*="carousel" i]'
      )
      .remove();
    const scopedText = getSpacedText(scoped.toArray());

    // Online-only badges / labels (guarded against "not online only")
    if (/(?<!\bnot\s+)\b(online\s+only|delivery\s+only|home\s+delivery\s+only|available\s+online\s+only|web\s+only)\b/i.test(scopedText)) {
      isOnlineOnly = true;
      signals.push('dom:online-only');
    }

    // Explicit marketplace labels
    if (/\b(big\s*w\s+market|walmart\s+marketplace|target\s+plus|marketplace\s+(?:seller|item|partner|product)|third[\s-]party\s+seller|sold\s+by\s+a\s+marketplace)\b/i.test(scopedText)) {
      isMarketplace = true;
      signals.push('dom:marketplace-label');
    }

    // Badge/seller/fulfillment sub-elements containing standalone "marketplace"
    scoped
      .find('[class*="badge" i], [class*="market" i], [class*="seller" i], [class*="fulfil" i], [data-testid*="market" i], [data-testid*="seller" i], [data-testid*="badge" i]')
      .each((_, el) => {
        if (/\bmarketplace\b/i.test($(el).text())) {
          isMarketplace = true;
          signals.push('dom:marketplace-badge');
          return false;
        }
        return undefined;
      });

    // "Sold by <vendor>" / "Sold and shipped by <vendor>" / "Shipped by <vendor>"
    const sellerRegex = /\b(sold(?:\s+and\s+shipped)?|shipped)\s+by\s+([^\n.,;|()]{2,60})/gi;
    const unitOrSelfSoldPattern = /^(?:the\s+(?:metre|meter|foot|yard|kg|kilogram|gram|pound|lb|roll|pack|box|piece|each|set|pair|dozen|unit|case)|each|weight|volume|length|pack|box|pair|set|piece|unit|case|roll|kg|lb|us|our\s+store|retailer)\b/i;
    const carrierShippedPattern = /^(?:usps|ups|fedex|dhl|tnt|toll|startrack|aramex|auspost|australia\s+post|royal\s+mail|canada\s+post|dpd|hermes|evri|gls|postnl|chronopost|standard|express|ground|freight|courier|post|mail|parcel|air|sea|truck|delivery|next[\s-]day|same[\s-]day|us|our\s+warehouse)\b/i;

    let match: RegExpExecArray | null;
    while ((match = sellerRegex.exec(scopedText)) !== null) {
      const verb = match[1].toLowerCase();
      const rawVendor = match[2]
        .split(/\b(?:and\s+fulfilled\s+by|fulfilled\s+by|ships\s+from|returns|add\s+to\s+cart|delivery|shipping|free\s+shipping|details|learn\s+more)\b/i)[0]
        .trim();
      if (!rawVendor) continue;
      if (verb.startsWith('sold') && unitOrSelfSoldPattern.test(rawVendor)) continue;
      if (verb === 'shipped' && carrierShippedPattern.test(rawVendor)) continue;
      if (/^(?:a\s+third[\s-]party|marketplace)/i.test(rawVendor)) {
        isMarketplace = true;
        signals.push(`dom:seller(${rawVendor})`);
        break;
      }
      if (verb === 'shipped' && SHIPPING_DEADLINE_PATTERN.test(rawVendor)) continue;
      // Seller names are capitalised; "sold by hand" and "sold by independent shops" are prose.
      if (/^[a-z'-]+$/.test(rawVendor.split(' ')[0])) continue;
      if (!isSameAsRetailer(rawVendor, retailerTokens)) {
        isMarketplace = true;
        signals.push(`dom:seller(${rawVendor})`);
        break;
      }
    }
  }

  return { isMarketplace, isOnlineOnly, signals: Array.from(new Set(signals)) };
}

export async function extractProductFulfillment(
  $: CheerioAPI,
  domainConfig: Partial<RetailerConfig> | undefined,
  extractionSteps: string[],
  result: ScrapedProductWithVoting,
  pageUrl?: string | null
): Promise<void> {
  const { isMarketplace, isOnlineOnly, signals } = extractFulfillmentSignals($, pageUrl, domainConfig);
  result.isMarketplace = isMarketplace;
  result.isOnlineOnly = isOnlineOnly;

  if (isMarketplace || isOnlineOnly) {
    extractionSteps.push(
      `Extract | Fulfillment | Signals: marketplace=${isMarketplace}, onlineOnly=${isOnlineOnly} (${signals.join(', ')})`
    );
  }
}

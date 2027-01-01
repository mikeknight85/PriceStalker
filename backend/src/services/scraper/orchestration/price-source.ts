import { RetailerConfig } from '../../../models';
import { ScrapedProductWithVoting, PriceCandidate } from '../../../types/scraper';
import { hasVariantTarget, type VariantTarget } from '../../../types/variants';
import { settingsCache } from '../../../utils/cache';
import {
  clearPriceSourceError,
  getPriceSourceError,
  getPriceSourceProvider,
  isPriceSourcePaused,
  recordPriceSourceError,
  PriceSourceProvider,
  PriceSourceQuote,
} from '../sources';

/**
 * The method every price-source candidate carries. Weighted in
 * `findPriceConsensus` and labelled in the Voting Modal.
 */
export const PRICE_SOURCE_METHOD = 'price-source';

/** A quote read longer ago than this is no evidence about today's price. */
export const PRICE_SOURCE_MAX_AGE_MS = 30 * 60 * 60 * 1000;

export interface PriceSourceOptions {
  /**
   * `stored` returns only what the service already knows, so that testing a
   * retailer costs no credits. `off` skips the source.
   */
  mode?: 'live' | 'stored' | 'off';
  /** The currency the product is tracked in. A quote in another one is dropped. */
  expectedCurrency?: string | null;
}

export interface PriceSourceOutcome {
  provider: PriceSourceProvider;
  /** Null unless there is a price, a currency and a recent read behind it. */
  quote: PriceSourceQuote | null;
  /** Trace lines produced while asking. */
  steps: string[];
}

/**
 * Starts the retailer's price-source call, if it has one, so it runs while the
 * page is fetched.
 *
 * Returns null without touching settings or the network unless the retailer
 * has a registered `price_source`. That is the opt-in: a retailer nobody
 * configured behaves exactly as before.
 *
 * The returned promise never rejects. An API error becomes a trace line and a
 * null quote, and the scrape carries on from the page alone.
 */
export async function startPriceSourceQuote(
  url: string,
  domainConfig: Pick<RetailerConfig, 'price_source'> | null | undefined,
  options: PriceSourceOptions = {},
  variantTarget?: VariantTarget,
  now: () => number = Date.now
): Promise<PriceSourceOutcome | null> {
  const provider = getPriceSourceProvider(domainConfig?.price_source);
  if (!provider || options.mode === 'off') return null;

  const outcome = (step: string, quote: PriceSourceQuote | null = null): PriceSourceOutcome => ({
    provider,
    quote,
    steps: [`Price Source | ${provider.label} | ${step}`],
  });

  // The URL names one listing; the option the user picked may be another.
  if (variantTarget && hasVariantTarget(variantTarget)) {
    return outcome('Skipped: the user tracks one option of this page');
  }

  try {
    const apiKey = await settingsCache.getPriceSourceApiKey(provider.id);
    if (!apiKey) return outcome('Selected for this retailer but no API key is saved; skipped');
    if (!provider.supportsUrl(url)) return outcome(`Cannot identify a ${provider.retailer} listing in this URL; skipped`);
    if (isPriceSourcePaused(provider.id, now())) {
      const error = getPriceSourceError(provider.id)!;
      return outcome(`Paused until ${error.paused_until} after ${error.message}; skipped`);
    }

    const quote = await provider.fetchQuote({ url, apiKey, storedOnly: options.mode === 'stored' });
    clearPriceSourceError(provider.id);

    if (!quote) return outcome('No answer for this listing');
    if (quote.price === null || !quote.currency) return outcome(`${quote.detail}; not used`);
    const age = now() - Date.parse(quote.observedAt ?? '');
    if (!(age <= PRICE_SOURCE_MAX_AGE_MS)) {
      return outcome(`${quote.detail}; not used, last read ${quote.observedAt ?? 'at an unknown time'}`);
    }
    if (options.expectedCurrency && options.expectedCurrency !== quote.currency) {
      return outcome(`${quote.detail}; not used, in ${quote.currency} while the product is tracked in ${options.expectedCurrency}`);
    }
    return outcome(quote.detail, quote);
  } catch (error) {
    const { message, paused_until } = recordPriceSourceError(provider.id, error, now());
    return outcome(`Request failed: ${message}${paused_until ? `; paused until ${paused_until}` : ''}`);
  }
}

/**
 * Adds the quote to the scrape as one candidate among the page's, so consensus,
 * the saved preference and the out-of-stock guardrails all apply to it.
 *
 * Its stock status, name and image are used only when the page was not read.
 * The candidate has no selector: one would be learned as a CSS rule.
 */
export function applyPriceSourceQuote(
  outcome: PriceSourceOutcome | null,
  result: ScrapedProductWithVoting,
  extractionSteps: string[],
  pageWasRead: boolean
): void {
  if (!outcome?.quote) return;
  const { provider, quote } = outcome;
  const candidates = result.priceCandidates;

  if (result.variantChoice?.by === 'open') {
    extractionSteps.push(`Price Source | ${provider.label} | Not used: the page has several options and none is chosen`);
    return;
  }
  // Prices are grouped by amount alone, so 25.99 USD would back up 25.99 EUR.
  const pageCurrencies = candidates.map(c => c.currency).filter(Boolean);
  if (pageCurrencies.length > 0 && !pageCurrencies.includes(quote.currency!)) {
    extractionSteps.push(`Price Source | ${provider.label} | Not used: in ${quote.currency}, the page is in ${pageCurrencies[0]}`);
    return;
  }

  const candidate: PriceCandidate = {
    price: quote.price!,
    currency: quote.currency!,
    method: PRICE_SOURCE_METHOD,
    confidence: 0.9,
    context: `${provider.label} API`,
  };
  result.priceCandidates = [...candidates, candidate];
  extractionSteps.push(`Price Source | ${provider.label} | Candidate ${quote.price} ${quote.currency} added to consensus`);

  if (!pageWasRead) {
    result.stockStatus = quote.stockStatus;
    result.name = quote.name ?? null;
    result.imageUrl = quote.imageUrl ?? null;
  }
}

import { RetailerConfig } from '../../../models';
import { ScrapedProductWithVoting, PriceCandidate } from '../../../types/scraper';
import { settingsCache } from '../../../utils/cache';
import { getPriceSourceProvider, PriceSourceProvider, PriceSourceQuote } from '../sources';

/**
 * The method every price-source candidate carries. Weighted in
 * `findPriceConsensus` (see `PRICE_SOURCE_WEIGHT` there) and labelled in the
 * Voting Modal.
 */
export const PRICE_SOURCE_METHOD = 'price-source';

/** How long one API call may take. It runs alongside page acquisition. */
export const PRICE_SOURCE_TIMEOUT_MS = 60_000;

/**
 * A quote older than this is dropped rather than offered as a candidate. A
 * source that answers from its own last check (Waltrack checks daily) can be a
 * day behind; anything past two days is no longer evidence about today's price.
 */
export const PRICE_SOURCE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export interface PriceSourceOutcome {
  provider: PriceSourceProvider;
  quote: PriceSourceQuote | null;
  /** Trace lines produced while asking, appended when the outcome is applied. */
  steps: string[];
}

/**
 * Starts the retailer's price-source call, if it has one, so it runs while the
 * page is fetched.
 *
 * Returns null without touching settings or the network unless the retailer
 * has a `price_source`, the provider is registered, the instance has a key for
 * it and the provider recognises the URL. That is the opt-in: a retailer
 * nobody configured behaves exactly as before.
 *
 * The returned promise never rejects. An API error becomes a trace line and a
 * null quote, and the scrape carries on from the page alone.
 */
export async function startPriceSourceQuote(
  url: string,
  domainConfig: Pick<RetailerConfig, 'price_source'> | null | undefined,
  now: () => number = Date.now
): Promise<PriceSourceOutcome | null> {
  const sourceId = domainConfig?.price_source;
  if (!sourceId) return null;

  const provider = getPriceSourceProvider(sourceId);
  if (!provider) {
    return null;
  }

  const steps: string[] = [];
  const apiKey = await settingsCache.getPriceSourceApiKey(provider.id);
  if (!apiKey) {
    steps.push(`Price Source | ${provider.label} | Selected for this retailer but no API key is saved; skipped`);
    return { provider, quote: null, steps };
  }
  if (!provider.supportsUrl(url)) {
    steps.push(`Price Source | ${provider.label} | Cannot identify a ${provider.retailer} listing in this URL; skipped`);
    return { provider, quote: null, steps };
  }

  try {
    const quote = await provider.fetchQuote({ url, apiKey, timeoutMs: PRICE_SOURCE_TIMEOUT_MS });
    if (!quote) {
      steps.push(`Price Source | ${provider.label} | No answer for this listing`);
      return { provider, quote: null, steps };
    }
    steps.push(`Price Source | ${provider.label} | ${quote.detail}`);

    if (quote.observedAt) {
      const observed = Date.parse(quote.observedAt);
      if (Number.isFinite(observed) && now() - observed > PRICE_SOURCE_MAX_AGE_MS) {
        steps.push(`Price Source | ${provider.label} | Last read ${quote.observedAt} is older than 48 hours; not used`);
        return { provider, quote: null, steps };
      }
    }
    return { provider, quote, steps };
  } catch (error) {
    steps.push(`Price Source | ${provider.label} | Request failed: ${describeError(error)}`);
    return { provider, quote: null, steps };
  }
}

/** Whether the outcome holds a figure that can become a price candidate. */
export function hasUsablePrice(outcome: PriceSourceOutcome | null | undefined): boolean {
  return !!outcome?.quote && outcome.quote.price !== null && !!outcome.quote.currency;
}

/**
 * Feeds a quote into the scrape result as evidence, never as a verdict:
 *
 * - the price becomes one `price-source` candidate among the page's, so
 *   consensus, the saved preference and the out-of-stock guardrails all apply;
 * - its stock status is added to the stock candidates and adopted only when the
 *   page left stock `unknown`;
 * - its name and image fill only what the page did not provide.
 *
 * Idempotent: Phase 4 can re-run extraction, and this is applied again after it
 * without adding the candidate twice.
 */
export function applyPriceSourceQuote(
  outcome: PriceSourceOutcome | null,
  result: ScrapedProductWithVoting,
  extractionSteps: string[]
): void {
  if (!outcome) return;

  if (outcome.steps.length > 0) {
    extractionSteps.push(...outcome.steps);
    // Recorded once.
    outcome.steps = [];
  }

  const { provider, quote } = outcome;
  if (!quote) return;

  if (hasUsablePrice(outcome)) {
    const candidates = result.priceCandidates || [];
    const already = candidates.some(c => c.method === PRICE_SOURCE_METHOD && c.selector === provider.id);
    if (!already) {
      const candidate: PriceCandidate = {
        price: quote.price!,
        currency: quote.currency!,
        method: PRICE_SOURCE_METHOD,
        selector: provider.id,
        confidence: 0.9,
        context: `${provider.label} API`,
      };
      result.priceCandidates = [...candidates, candidate];
      extractionSteps.push(`Price Source | ${provider.label} | Candidate ${quote.price} ${quote.currency} added to consensus`);
    }
  }

  if (quote.stockStatus !== 'unknown') {
    const stockCandidates = result.stockCandidates || [];
    if (!stockCandidates.some(c => c.method === PRICE_SOURCE_METHOD)) {
      result.stockCandidates = [
        ...stockCandidates,
        { value: quote.stockStatus, method: PRICE_SOURCE_METHOD, selector: provider.id, confidence: 0.9 },
      ];
    }
    if (result.stockStatus === 'unknown') {
      result.stockStatus = quote.stockStatus;
      extractionSteps.push(`Price Source | ${provider.label} | Stock ${quote.stockStatus} (the page did not say)`);
    }
  }

  if (!result.name && quote.name) result.name = quote.name;
  if (!result.imageUrl && quote.imageUrl) result.imageUrl = quote.imageUrl;
}

function describeError(error: unknown): string {
  if (error && typeof error === 'object') {
    const response = (error as { response?: { status?: number; data?: unknown } }).response;
    if (response?.status) {
      // Both APIs answer errors as { error: { code, message } }. The code alone
      // is enough for the trace and carries nothing about the key.
      const body = response.data as { error?: { code?: unknown } } | undefined;
      const code = body && typeof body === 'object' && body.error && typeof body.error.code === 'string'
        ? ` ${body.error.code}`
        : '';
      return `HTTP ${response.status}${code}`;
    }
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error);
}

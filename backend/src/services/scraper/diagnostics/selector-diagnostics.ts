import * as cheerio from 'cheerio';
import { type CheerioAPI } from 'cheerio';
import * as xpath from 'xpath';
import { RetailerConfig } from '../../../models';
import {
  ScrapedProductWithVoting,
  SelectorDiagnosticCategory,
  SelectorDiagnosticEntry,
  SelectorHealthStats,
  SelectorTier,
  SingleSelectorEvalResult,
} from '../../../types/scraper';
import { SELECTOR_FIELD_BY_CATEGORY, SELECTOR_FIELDS, type SelectorLists } from '../../../types/selector-fields';
import type { VariantTarget } from '../../../types/variants';
import { settingsCache } from '../../../utils/cache';
import { parsePrice } from '../../../utils/scraping/priceParser';
import { applyChosenVariant, holdPriceOfOpenChoice } from '../arbitrators/variant-choice';
import { resolveScrapeContext } from '../context';
import { evaluateSelector, type EvaluationResult } from '../core/engine';
import { parseSelector } from '../core/selectors';
import { skipsFormerPrices } from '../extractors/generic-prices';
import { denoiseDomForExtraction, RECOMMENDATION_CONTAINERS } from '../extractors/dom-denoiser';
import { checkCustomStockSelectors } from '../extractors/stock/custom';
import type { StockPhraseSet } from '../extractors/stock/generic';
import { extractAllImageAttributes } from '../metadata/image';
import { resolveImageUrl } from '../metadata/image-url';
import { runConsensusPhase } from '../orchestration/consensus';
import { runExtractionPhase } from '../orchestration/extraction';
import { runBounded, SelectorTooSlowError } from './bounded';

/** Exported by the package, but missing from its type definitions. */
const { parse: parseXPath } = xpath as typeof xpath & { parse(expression: string): unknown };

/** Selectors are checked for syntax on this, which takes no time whatever they are. */
const $empty = cheerio.load('');

const MAX_SAMPLES = 5;
const MAX_SAMPLE_LENGTH = 300;
const MAX_TEST_MATCHES = 15;
/** All selectors of one audit together. Default lists are long, and one page can be megabytes. */
const AUDIT_BUDGET_MS = 10_000;

type PriceCategory = 'price' | 'deal-price' | 'member-price' | 'original-price' | 'pre-order-price';
const PRICE_CATEGORIES: PriceCategory[] = ['deal-price', 'member-price', 'pre-order-price', 'original-price', 'price'];

/** Why a page could not be read when it was fetched. Trying selectors on it does not change that. */
export type BlockedPage = Pick<ScrapedProductWithVoting, 'failureReason' | 'failureDetail' | 'unavailableReason'>;

export interface DiagnoseSelectorsParams {
  html: string;
  url: string;
  /** The config the result was produced with. */
  effectiveConfig: Partial<RetailerConfig> | null;
  /** The config in the database. Selectors that are not in it are reported as a draft. */
  storedConfig: Partial<RetailerConfig> | null;
  result: ScrapedProductWithVoting;
}

export interface EvaluateSingleSelectorParams {
  html: string;
  url: string;
  selector: string;
  category?: SelectorDiagnosticCategory;
  effectiveConfig?: Partial<RetailerConfig> | null;
}

export interface EvaluateCachedHtmlParams {
  html: string;
  url: string;
  storedConfig: RetailerConfig | null;
  draft?: SelectorLists;
  variantTarget?: VariantTarget;
  blocked?: BlockedPage;
}

function cleanUnique(list?: string[] | null): string[] {
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.map(s => s.trim()))).filter(Boolean);
}

function getHealthStats(storedConfig: Partial<RetailerConfig> | null, selector: string): SelectorHealthStats | undefined {
  const metadata = storedConfig?.selector_metadata as { selectors?: Record<string, SelectorHealthStats> } | undefined;
  const stats = metadata?.selectors?.[selector.trim().toLowerCase()];
  if (!stats) return undefined;
  return {
    match_count: Number(stats.match_count || 0),
    consecutive_failures: Number(stats.consecutive_failures || 0),
    last_matched_at: stats.last_matched_at || null,
  };
}

const samePrice = (a?: number | null, b?: number | null): boolean =>
  typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.01;

const toSamples = (values: string[]): string[] => values.slice(0, MAX_SAMPLES).map(v => v.slice(0, MAX_SAMPLE_LENGTH));

/** Why the scraper would not run a selector at all, or null. */
function syntaxError(category: SelectorDiagnosticCategory, selector: string): string | null {
  // The denoiser hands exclusions to Cheerio as they are, without the selector syntax.
  if (category === 'exclusion') {
    try {
      $empty(selector);
      return null;
    } catch (err) {
      return `Invalid CSS selector: ${(err as Error).message}`;
    }
  }

  const parsed = parseSelector(selector);
  if (!parsed.realSelector) return 'The selector is empty once its syntax is stripped.';
  if (parsed.engine !== 'css' && (category === 'image' || category === 'retailer')) {
    return `The scraper only runs CSS selectors for the ${category === 'image' ? 'image' : 'retailer name'}.`;
  }
  try {
    if (parsed.engine === 'css') $empty(parsed.realSelector);
    else if (parsed.engine === 'regex') new RegExp(parsed.realSelector, 'g');
    else parseXPath(parsed.realSelector);
    return null;
  } catch (err) {
    const kind = parsed.engine === 'css' ? 'CSS selector' : parsed.engine === 'regex' ? 'regex pattern' : 'XPath expression';
    return `Invalid ${kind}: ${(err as Error).message}`;
  }
}

/** What the scraper would take from the page for this selector. */
function readMatches(
  $: CheerioAPI,
  html: string,
  category: SelectorDiagnosticCategory,
  selector: string,
  pageUrl: string
): EvaluationResult[] {
  const parsed = parseSelector(selector);
  if (category !== 'image') return evaluateSelector($, html, parsed, { asPrice: PRICE_CATEGORIES.some(c => c === category) });
  if (parsed.method !== 'text') {
    return evaluateSelector($, html, parsed).map(r => ({ ...r, value: r.value && (resolveImageUrl(r.value, pageUrl) || r.value) }));
  }
  const urls = new Set<string>();
  $(parsed.realSelector).each((_, el) => {
    for (const found of extractAllImageAttributes(el, $)) {
      const resolved = resolveImageUrl(found, pageUrl);
      if (resolved) urls.add(resolved);
    }
  });
  return [...urls].map(value => ({ value }));
}

interface GlobalRules {
  defaults: Record<SelectorDiagnosticCategory, string[]>;
  phrases: StockPhraseSet;
}

async function loadGlobalRules(): Promise<GlobalRules> {
  const [
    price, deal, member, original, preOrder, name, retailer, image, stock, exclusion, is, oos, pre, fulfillmentNegation,
  ] = await Promise.all([
    settingsCache.getPriceSelectors(),
    settingsCache.getDealPriceSelectors(),
    settingsCache.getMemberPriceSelectors(),
    settingsCache.getOriginalPriceSelectors(),
    settingsCache.getPreOrderPriceSelectors(),
    settingsCache.getNameSelectors(),
    settingsCache.getRetailerNameSelectors(),
    settingsCache.getImageSelectors(),
    settingsCache.getGenericStockSelectors(),
    settingsCache.getGenericExclusionSelectors(),
    settingsCache.getGenericInStockPhrases(),
    settingsCache.getGenericOutOfStockPhrases(),
    settingsCache.getGenericPreOrderPhrases(),
    settingsCache.getGenericFulfillmentNegationPhrases(),
  ]);
  return {
    defaults: {
      price, 'deal-price': deal, 'member-price': member, 'original-price': original, 'pre-order-price': preOrder,
      name, retailer, image, stock, exclusion,
    },
    phrases: { pre, oos, is, fulfillmentNegation },
  };
}

/** The page before and after denoising, with a clock on everything that is run against it. */
class PageProbe {
  readonly $raw: CheerioAPI;
  readonly $denoised: CheerioAPI;
  /** The rules the denoiser applied. One it cannot parse makes it skip all of them. */
  readonly exclusions: string[];
  readonly brokenExclusion: string | undefined;
  private spentMs = 0;
  private lastYield = Date.now();

  constructor(
    readonly html: string,
    readonly url: string,
    config: Partial<RetailerConfig> | null | undefined,
    { defaults }: GlobalRules
  ) {
    this.$raw = cheerio.load(html);
    this.$denoised = cheerio.load(html);
    denoiseDomForExtraction(
      this.$denoised,
      config || undefined,
      [...defaults.price, ...defaults.stock, ...defaults.name, ...defaults.image],
      defaults.exclusion
    );
    this.exclusions = [...cleanUnique(defaults.exclusion), ...cleanUnique(config?.exclusion_selectors)];
    this.brokenExclusion = this.exclusions.find(s => syntaxError('exclusion', s) !== null);
  }

  /** Lets waiting requests run between selectors. */
  async breathe(): Promise<void> {
    if (Date.now() - this.lastYield < 50) return;
    await new Promise(resolve => setImmediate(resolve));
    this.lastYield = Date.now();
  }

  bounded<T>(work: () => T, selector: string): T {
    if (this.spentMs >= AUDIT_BUDGET_MS) throw new Error('Not checked: the selectors before it used up the time for this page.');
    const start = Date.now();
    try {
      return runBounded(work, selector);
    } finally {
      this.spentMs += Date.now() - start;
    }
  }

  evaluate(category: SelectorDiagnosticCategory, selector: string): { raw: number; found: EvaluationResult[] } | { error: string } {
    const invalid = syntaxError(category, selector);
    if (invalid) return { error: invalid };
    try {
      return this.bounded(() => ({
        raw: readMatches(this.$raw, this.html, category, selector, this.url).length,
        found: readMatches(this.$denoised, this.html, category, selector, this.url),
      }), selector);
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  /** The matches of a default price selector that the scraper takes for the current price. */
  currentPrices(selector: string): EvaluationResult[] {
    return this.bounded(() => evaluateSelector(this.$denoised, this.html, selector, { asPrice: true, skipFormer: true }), selector);
  }

  whyPruned(selector: string): string {
    const parsed = parseSelector(selector);
    const general = 'Removed by the denoiser (page furniture such as header, footer, pop-up or script)';
    if (parsed.engine !== 'css') return general;
    try {
      return this.bounded(() => {
        const nodes = this.$raw(parsed.realSelector).slice(0, 20);
        const exclusion = this.brokenExclusion ? undefined : this.exclusions.find(rule => nodes.closest(rule).length > 0);
        if (exclusion) return `Pruned by exclusion selector: ${exclusion}`;
        if (nodes.closest(RECOMMENDATION_CONTAINERS).length > 0) {
          return 'Inside a recommendation or sponsored container, which is always removed';
        }
        return general;
      }, selector);
    } catch {
      return general;
    }
  }
}

/** The candidate that decided a field, so that a selector is only called the winner if its own match won. */
function winningCandidate(
  category: SelectorDiagnosticCategory,
  result: ScrapedProductWithVoting
): { selector?: string; price?: number }[] {
  if (category === 'name') return result.name ? (result.nameCandidates ?? []).slice(0, 1) : [];
  if (category === 'retailer') return (result.retailerNameCandidates ?? []).filter(c => c.value === result.retailerName).slice(0, 1);
  if (category === 'image') return result.imageUrl ? (result.imageCandidates ?? []).filter(c => c.value === result.imageUrl) : [];
  if (category === 'stock') {
    const choice = result.variantChoice;
    const isFromVariant = (choice?.by === 'user' || choice?.by === 'url') && !choice.resolution.usesPageStock;
    const decided = (result.stockCandidates ?? []).find(c => c.value !== 'unknown');
    return decided && !isFromVariant && decided.value === result.stockStatus ? [decided] : [];
  }

  const typed = category === 'price' ? null : category;
  const won = category === 'member-price' ? result.memberPrice : category === 'original-price' ? result.originalPrice : result.price;
  const isSecondary = category === 'member-price' || category === 'original-price';
  if (!won || (!isSecondary && (typed ? result.selectedMethod !== typed : PRICE_CATEGORIES.some(c => c === result.selectedMethod)))) return [];
  const method = typed ?? result.selectedMethod;
  return (result.priceCandidates ?? []).filter(c => c.method === method && samePrice(c.price, won.price));
}

function jsonLdEntry(probe: PageProbe, result: ScrapedProductWithVoting): SelectorDiagnosticEntry | null {
  const selector = 'script[type="application/ld+json"]';
  const blocks = probe.$raw(selector).length;
  const prices = (result.priceCandidates || []).filter(c => c.method === 'json-ld').map(c => `${c.currency} ${c.price}`.trim());
  if (blocks === 0 && prices.length === 0) return null;
  const won = result.selectedMethod === 'json-ld' && Boolean(result.price);
  const isVariantMissing = result.failureReason === 'variant_not_found' || result.failureReason === 'no_variants_found';
  return {
    category: 'price',
    selector,
    tier: 'json-ld',
    status: won ? 'winner' : prices.length > 0 ? 'matched' : 'no_match',
    rawMatchCount: blocks,
    denoisedMatchCount: probe.$denoised(selector).length,
    sampleValues: prices.slice(0, MAX_SAMPLES),
    parsedValues: prices.slice(0, MAX_SAMPLES),
    reason: prices.length > 0
      ? undefined
      : isVariantMissing
        ? 'The option this product tracks was not found, so no price on the page was used'
        : `Found ${blocks} JSON-LD block(s), none with a usable offer price`,
  };
}

/**
 * Audits every selector the scraper would run (retailer or draft, global
 * defaults, JSON-LD and exclusions) against the page before and after denoising:
 * which one won, matched, could not be read, was pruned or found nothing.
 */
export async function diagnoseSelectors(params: DiagnoseSelectorsParams): Promise<SelectorDiagnosticEntry[]> {
  const { html, url, effectiveConfig, storedConfig, result } = params;
  if (!html) return [];

  const rules = await loadGlobalRules();
  const context = await resolveScrapeContext(url, undefined, html, effectiveConfig?.currency_hint || undefined);
  const currencyHint = effectiveConfig?.currency_hint || context.currency || undefined;
  const probe = new PageProbe(html, url, effectiveConfig, rules);
  const entries: SelectorDiagnosticEntry[] = [];

  const tierOf = (category: SelectorDiagnosticCategory, selector: string): SelectorTier =>
    cleanUnique(storedConfig?.[SELECTOR_FIELD_BY_CATEGORY[category]]).includes(selector) ? 'retailer' : 'override';

  /** Reports one selector. Returns whether it gave the scraper a value. */
  const audit = async (category: SelectorDiagnosticCategory, selector: string, tier: SelectorTier): Promise<boolean> => {
    await probe.breathe();
    const health = tier === 'default' ? undefined : getHealthStats(storedConfig, selector);
    const add = (entry: Pick<SelectorDiagnosticEntry, 'status'> & Partial<SelectorDiagnosticEntry>): void => {
      entries.push({ category, selector, tier, rawMatchCount: 0, denoisedMatchCount: 0, sampleValues: [], health, ...entry });
    };

    const match = probe.evaluate(category, selector);
    if ('error' in match) {
      add({ status: 'invalid', reason: match.error });
      return false;
    }
    const counts = { rawMatchCount: match.raw, denoisedMatchCount: match.found.length };
    if (match.found.length === 0) {
      add(match.raw === 0 ? { status: 'no_match' } : { status: 'pruned', ...counts, reason: probe.whyPruned(selector) });
      return false;
    }
    let values = match.found.map(r => (r.value ?? '').trim()).filter(Boolean);
    if (category === 'price' && tier === 'default' && skipsFormerPrices(selector)) {
      let current: string[];
      try {
        current = probe.currentPrices(selector).map(r => (r.value ?? '').trim()).filter(v => /\d/.test(v));
      } catch (err) {
        add({ status: 'invalid', ...counts, reason: (err as Error).message });
        return false;
      }
      if (current.length > 0) {
        values = current;
      } else if (values.some(v => /\d/.test(v)) && !result.priceCandidates?.some(c => c.selector === selector)) {
        add({
          status: 'parse_failed', ...counts, sampleValues: toSamples(values),
          reason: 'The page marks this as a former price, or it is only a discount, so it is not used as the current price',
        });
        return false;
      }
    }
    if (values.length === 0) {
      add({ status: 'parse_failed', ...counts, reason: 'The matched element is empty' });
      return false;
    }

    let parsedValues: string[] | undefined;
    if (category === 'stock') {
      const isDefault = tier === 'default';
      const read = checkCustomStockSelectors(
        probe.$denoised,
        { ...(isDefault ? {} : effectiveConfig), stock_selectors: [selector] },
        rules.phrases,
        isDefault,
        html
      );
      parsedValues = [...new Set(read.filter(c => c.value !== 'unknown').map(c => c.value))];
      if (parsedValues.length === 0) {
        const notice = read.find(c => c.value === 'unknown')?.context;
        add({
          status: 'parse_failed', ...counts, sampleValues: toSamples(values),
          reason: notice
            ? `"${notice}" is about delivery or pickup, so it does not decide the stock`
            : 'The text did not match any stock phrase or modifier',
        });
        return false;
      }
    } else if (PRICE_CATEGORIES.some(c => c === category)) {
      parsedValues = values
        .map(v => parsePrice(v, currencyHint, context.locale))
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .map(p => `${p.currency} ${p.price}`.trim());
      if (parsedValues.length === 0) {
        add({ status: 'parse_failed', ...counts, sampleValues: toSamples(values), reason: 'The text could not be read as a price' });
        return false;
      }
    }

    const won = winningCandidate(category, result).some(c => c.selector === selector);
    add({
      status: won ? 'winner' : 'matched', ...counts, sampleValues: toSamples(values),
      ...(parsedValues ? { parsedValues: parsedValues.slice(0, MAX_SAMPLES) } : {}),
    });
    return true;
  };

  const jsonLd = jsonLdEntry(probe, result);
  if (jsonLd) entries.push(jsonLd);

  // Same cascade as the scraper. A price type with its own rules never falls back
  // to the defaults; name, retailer and image do when their rules find nothing;
  // the default stock selectors always run as well.
  const categories = [...PRICE_CATEGORIES, 'name', 'retailer', 'image', 'stock'] as const;
  for (const category of categories) {
    const own = cleanUnique(effectiveConfig?.[SELECTOR_FIELD_BY_CATEGORY[category]]);
    let hasValue = false;
    for (const selector of own) hasValue = await audit(category, selector, tierOf(category, selector)) || hasValue;
    const isPriceType = PRICE_CATEGORIES.some(c => c === category);
    if (own.length > 0 && category !== 'stock' && (isPriceType || hasValue)) continue;
    for (const selector of cleanUnique(rules.defaults[category])) await audit(category, selector, 'default');
  }

  const exclusionTiers: [string, SelectorTier][] = [
    ...cleanUnique(effectiveConfig?.exclusion_selectors).map((s): [string, SelectorTier] => [s, tierOf('exclusion', s)]),
    ...cleanUnique(rules.defaults.exclusion).map((s): [string, SelectorTier] => [s, 'default']),
  ];
  for (const [selector, tier] of exclusionTiers) {
    await probe.breathe();
    const entry = { category: 'exclusion' as const, selector, tier, denoisedMatchCount: 0, sampleValues: [] };
    const invalid = syntaxError('exclusion', selector);
    try {
      if (invalid) throw new Error(`${invalid}. While it is here, no exclusion selector is applied`);
      const count = probe.bounded(() => probe.$raw(selector).length, selector);
      entries.push({
        ...entry,
        status: count > 0 ? 'matched' : 'no_match',
        rawMatchCount: count,
        reason: count === 0
          ? undefined
          : probe.brokenExclusion ? `Not applied, because "${probe.brokenExclusion}" is invalid` : `Removes ${count} element(s) before extraction`,
      });
    } catch (err) {
      entries.push({ ...entry, status: 'invalid', rawMatchCount: 0, reason: (err as Error).message });
    }
  }

  return entries;
}

/** Runs one selector on a page as if it had been added to the retailer's list. */
export async function evaluateSingleSelectorServerSide(params: EvaluateSingleSelectorParams): Promise<SingleSelectorEvalResult> {
  const { html, url, category = 'price' } = params;
  const selector = params.selector.trim();
  const { engine, method } = parseSelector(selector);
  const outcome = { selector, engine, method, rawMatchCount: 0, denoisedMatchCount: 0, error: null, matches: [] };

  // The denoiser keeps whatever a configured selector points at, so judge it as configured.
  const field = SELECTOR_FIELD_BY_CATEGORY[category];
  const config: Partial<RetailerConfig> = category === 'exclusion'
    ? { ...params.effectiveConfig }
    : { ...params.effectiveConfig, [field]: [...(params.effectiveConfig?.[field] ?? []), selector] };

  const $page = cheerio.load(html);
  const invalid = syntaxError(category, selector);
  if (invalid) return { ...outcome, error: invalid };
  if (category === 'exclusion') {
    return { ...outcome, rawMatchCount: runBounded(() => $page(selector).length, selector) };
  }
  // Before the denoiser, which runs the selector without a clock.
  runBounded(() => readMatches($page, html, category, selector, url), selector);

  const probe = new PageProbe(html, url, config, await loadGlobalRules());
  const match = probe.evaluate(category, selector);
  if ('error' in match) return { ...outcome, error: match.error };

  const context = await resolveScrapeContext(url, undefined, html, config.currency_hint || undefined);
  const isPrice = PRICE_CATEGORIES.some(c => c === category);
  return {
    ...outcome,
    rawMatchCount: match.raw,
    denoisedMatchCount: match.found.length,
    prunedReason: match.raw > 0 && match.found.length === 0 ? probe.whyPruned(selector) : undefined,
    matches: match.found.slice(0, MAX_TEST_MATCHES).map(r => {
      const value = r.value?.trim() ?? null;
      const price = value && isPrice ? parsePrice(value, config.currency_hint || context.currency || undefined, context.locale) : null;
      return {
        value: value && value.slice(0, MAX_SAMPLE_LENGTH),
        status: r.status ?? null,
        parsedPrice: price ? { price: price.price, currency: price.currency } : null,
      };
    }),
  };
}

/** Refuses a draft with a selector that would stall the server. Stored selectors already run on every check. */
function assertDraftIsQuick(html: string, url: string, draft: SelectorLists, storedConfig: RetailerConfig | null): void {
  const $ = cheerio.load(html);
  for (const field of SELECTOR_FIELDS) {
    const stored = new Set(cleanUnique(storedConfig?.[field]));
    for (const selector of draft[field] ?? []) {
      if (stored.has(selector)) continue;
      try {
        runBounded(() => field === 'exclusion_selectors' ? $(selector).length : readMatches($, html, 'price', selector, url), selector);
      } catch (error) {
        // An invalid selector is harmless, and the audit reports it.
        if (error instanceof SelectorTooSlowError) throw error;
      }
    }
  }
}

/**
 * Repeats extraction and consensus on a page that was already fetched, with draft
 * selector lists over the stored config. No request to the retailer or an AI
 * provider, and nothing is written.
 */
export async function evaluateCachedHtml(
  params: EvaluateCachedHtmlParams
): Promise<ScrapedProductWithVoting & { selectorDiagnostics: SelectorDiagnosticEntry[]; fromCache: true }> {
  const { html, url, storedConfig, draft = {}, variantTarget, blocked } = params;
  assertDraftIsQuick(html, url, draft, storedConfig);

  const hasDraft = Object.keys(draft).length > 0;
  const effectiveConfig = hasDraft ? ({ ...storedConfig, ...draft } as RetailerConfig) : storedConfig;
  const extractionSteps: string[] = [
    'Inspector | Page | Using the page that was already fetched',
    `Retailer | Config | ${hasDraft ? 'Draft over the stored config' : effectiveConfig ? `Found for ${effectiveConfig.domain}` : 'Using generic'}`,
  ];
  const result: ScrapedProductWithVoting = {
    name: null,
    price: null,
    imageUrl: null,
    url,
    stockStatus: 'unknown',
    aiStatus: null,
    priceCandidates: [],
    needsReview: false,
  };

  await runExtractionPhase({
    url, html, $: cheerio.load(html), domainConfig: effectiveConfig, currencyHint: null, localeHint: 'en-US',
    variantTarget, extractionSteps, offline: true,
  }, result);

  // The same decision as phase 5 of the orchestrator, which cannot be called without a fetch.
  const choice = result.variantChoice ?? { by: 'none' as const };
  const isResolvedHere = choice.by === 'user' || (choice.by === 'url' && result.variantStrategy !== 'schema');
  if (!isResolvedHere || applyChosenVariant(choice, result, extractionSteps)) {
    const variantStock = isResolvedHere ? result.stockStatus : null;
    await runConsensusPhase({ url, html, finalSkipAiExtraction: true, extractionSteps }, result);
    if (variantStock) result.stockStatus = variantStock;
    holdPriceOfOpenChoice(choice, result, undefined, extractionSteps);
  }

  if (!result.price && blocked?.failureReason) {
    // A challenge or maintenance page says nothing about the product.
    Object.assign(result, blocked, { stockStatus: 'unknown', stockCandidates: [], name: null, imageUrl: null });
  } else if (!result.price && !result.failureReason && ['unknown', 'in_stock'].includes(result.stockStatus)) {
    result.failureReason = 'no_price_found';
  }
  result.extractionSteps = extractionSteps;

  return {
    ...result,
    selectorDiagnostics: await diagnoseSelectors({ html, url, effectiveConfig, storedConfig, result }),
    fromCache: true,
  };
}

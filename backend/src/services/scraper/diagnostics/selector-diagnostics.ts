import * as cheerio from 'cheerio';
import { type CheerioAPI } from 'cheerio';
import { RetailerConfig } from '../../../models';
import {
  ScrapedProductWithVoting,
  SelectorDiagnosticCategory,
  SelectorDiagnosticEntry,
  SelectorDiagnosticStatus,
  SelectorHealthStats,
  SelectorTier,
  SingleSelectorEvalResult,
  StockStatus,
} from '../../../types/scraper';
import { configCache, regionalMappingCache, settingsCache } from '../../../utils/cache';
import { parsePrice } from '../../../utils/scraping/priceParser';
import { getUrlLookup } from '../../../utils/scraping/urlHelper';
import { resolveScrapeContext } from '../context';
import { evaluateSelector } from '../core/engine';
import { parseSelector } from '../core/selectors';
import { denoiseDomForExtraction, RECOMMENDATION_CONTAINERS } from '../extractors/dom-denoiser';
import { extractAllImageAttributes } from '../metadata/image';
import { resolveImageUrl } from '../metadata/image-url';
import { runConsensusPhase } from '../orchestration/consensus';
import { runExtractionPhase } from '../orchestration/extraction';

const MAX_SAMPLES = 5;

export interface DiagnoseSelectorsParams {
  html: string;
  url: string;
  effectiveConfig: Partial<RetailerConfig> | null;
  storedConfig: RetailerConfig | null;
  result: ScrapedProductWithVoting;
  isOverride?: boolean;
  currencyHint?: string;
  localeHint?: string;
}

export interface EvaluateSingleSelectorParams {
  html: string;
  url: string;
  selector: string;
  effectiveConfig?: Partial<RetailerConfig> | null;
}

export interface EvaluateCachedHtmlParams {
  html: string;
  url: string;
  userId?: number;
  overrideConfig?: Partial<RetailerConfig>;
  isOverride?: boolean;
}

interface StoredSelectorMetadata {
  selectors?: Record<string, SelectorHealthStats>;
}

function cleanUnique(list?: string[] | null): string[] {
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.map(s => s.trim()))).filter(Boolean);
}

function getHealthStats(storedConfig: RetailerConfig | null, selector: string): SelectorHealthStats | undefined {
  const metadata = storedConfig?.selector_metadata as StoredSelectorMetadata | undefined;
  const stats = metadata?.selectors?.[selector.trim().toLowerCase()];
  if (!stats) return undefined;
  return {
    match_count: Number(stats.match_count || 0),
    consecutive_failures: Number(stats.consecutive_failures || 0),
    last_matched_at: stats.last_matched_at || null,
  };
}

function pricesApproximatelyEqual(a?: number | null, b?: number | null): boolean {
  if (typeof a !== 'number' || typeof b !== 'number') return false;
  return Math.abs(a - b) < 0.01;
}

function diagnosePrunedReason($raw: CheerioAPI, selector: string, allExclusions: string[]): string {
  const parsed = parseSelector(selector);
  if (parsed.engine !== 'css' || !parsed.realSelector) {
    return 'Removed during DOM denoising';
  }

  try {
    const rawNodes = $raw(parsed.realSelector);
    for (let i = 0; i < rawNodes.length; i++) {
      const node = rawNodes.eq(i);
      for (const excl of allExclusions) {
        try {
          if (node.is(excl) || node.closest(excl).length > 0) {
            return `Pruned by exclusion selector: ${excl}`;
          }
        } catch {
          // Ignore invalid exclusion selector syntax
        }
      }
      if (node.closest(RECOMMENDATION_CONTAINERS).length > 0) {
        return 'Inside recommendation/sponsored container (blocked from preservation)';
      }
    }
  } catch {
    return 'Removed during DOM denoising';
  }

  return 'Removed by DOM denoiser (noise container or script/style pruning)';
}

function safeRawCount($raw: CheerioAPI, html: string, selector: string): { count: number; error: string | null } {
  const parsed = parseSelector(selector);
  if (!parsed.realSelector) {
    return { count: 0, error: 'Selector is empty after syntax parsing' };
  }
  if (parsed.engine === 'css') {
    try {
      // Validate CSS selector syntax explicitly via Cheerio
      $raw(parsed.realSelector);
    } catch (err) {
      return { count: 0, error: `Invalid CSS selector: ${(err as Error).message}` };
    }
  } else if (parsed.engine === 'regex') {
    try {
      new RegExp(parsed.realSelector, 'g');
    } catch (err) {
      return { count: 0, error: `Invalid regex pattern: ${(err as Error).message}` };
    }
  }

  try {
    const res = evaluateSelector($raw, html, parsed);
    return { count: res.length, error: null };
  } catch (err) {
    return { count: 0, error: (err as Error).message };
  }
}

function evaluateImageNodes(
  $: CheerioAPI,
  html: string,
  selector: string,
  pageUrl: string
): string[] {
  const parsed = parseSelector(selector);
  if (parsed.engine !== 'css' || parsed.method === 'attr' || parsed.method === 'html') {
    return evaluateSelector($, html, parsed)
      .map(r => (r.value ? resolveImageUrl(r.value, pageUrl) || r.value : ''))
      .filter(Boolean);
  }

  const values: string[] = [];
  $(parsed.realSelector).each((_, el) => {
    const urls = extractAllImageAttributes(el, $);
    for (const u of urls) {
      const resolved = resolveImageUrl(u, pageUrl);
      if (resolved) values.push(resolved);
    }
  });
  return Array.from(new Set(values));
}

function isPriceSelectorWinner(
  category: SelectorDiagnosticCategory,
  selector: string,
  parsedPrices: Array<{ price: number; currency: string }>,
  result: ScrapedProductWithVoting
): boolean {
  if (parsedPrices.length === 0) return false;

  if (category === 'member-price') {
    return Boolean(result.memberPrice && parsedPrices.some(p => pricesApproximatelyEqual(p.price, result.memberPrice?.price)));
  }
  if (category === 'original-price') {
    return Boolean(result.originalPrice && parsedPrices.some(p => pricesApproximatelyEqual(p.price, result.originalPrice?.price)));
  }
  if (!result.price) return false;

  const matchesWinningPrice = parsedPrices.some(p => pricesApproximatelyEqual(p.price, result.price?.price));
  if (!matchesWinningPrice) return false;

  if (category === 'deal-price') {
    return result.selectedMethod === 'deal-price';
  }
  if (category === 'pre-order-price') {
    return result.selectedMethod === 'pre-order-price';
  }

  // Standard price: check if selectedMethod is standard-price-like or a matching candidate won
  if (result.selectedMethod === 'deal-price' || result.selectedMethod === 'pre-order-price' || result.selectedMethod === 'json-ld') {
    return false;
  }
  return (result.priceCandidates || []).some(
    c =>
      c.selector === selector &&
      c.method === result.selectedMethod &&
      pricesApproximatelyEqual(c.price, result.price?.price)
  ) || Boolean(result.selectedMethod);
}

/**
 * Audit every selector (retailer/override, global fallback, JSON-LD, and exclusions)
 * against both the raw HTML and the denoised DOM so admins can see exactly which
 * rules won, matched, failed to parse, got pruned, or matched nothing.
 */
export async function diagnoseSelectors(params: DiagnoseSelectorsParams): Promise<SelectorDiagnosticEntry[]> {
  const { html, url, effectiveConfig, storedConfig, result, isOverride } = params;
  const entries: SelectorDiagnosticEntry[] = [];

  if (!html) return entries;

  const [
    priceDefaults,
    dealDefaults,
    memberDefaults,
    originalDefaults,
    preOrderDefaults,
    nameDefaults,
    retailerDefaults,
    imageDefaults,
    stockDefaults,
    exclusionDefaults,
    inStockDefaults,
    outOfStockDefaults,
    preOrderPhraseDefaults,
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
  ]);

  const context = (!params.currencyHint || !params.localeHint)
    ? await resolveScrapeContext(url, undefined, html, effectiveConfig?.currency_hint || undefined)
    : null;
  const currencyHint = params.currencyHint || effectiveConfig?.currency_hint || context?.currency || undefined;
  const localeHint = params.localeHint || context?.locale;

  const $raw = cheerio.load(html);
  const $denoised = cheerio.load(html);
  const globalPreserve = [...priceDefaults, ...stockDefaults, ...nameDefaults, ...imageDefaults];
  denoiseDomForExtraction($denoised, effectiveConfig || undefined, globalPreserve, exclusionDefaults);

  const allExclusions = [...cleanUnique(exclusionDefaults), ...cleanUnique(effectiveConfig?.exclusion_selectors)];
  const activeTier: SelectorTier = isOverride ? 'override' : 'retailer';

  // 1. JSON-LD summary entry
  const jsonLdBlocks = $raw('script[type="application/ld+json"]').length;
  const jsonLdCandidates = (result.priceCandidates || []).filter(c => c.method === 'json-ld');
  if (jsonLdCandidates.length > 0) {
    entries.push({
      category: 'price',
      selector: 'script[type="application/ld+json"]',
      tier: 'json-ld',
      status: result.selectedMethod === 'json-ld' ? 'winner' : 'matched',
      rawMatchCount: jsonLdBlocks,
      denoisedMatchCount: $denoised('script[type="application/ld+json"]').length,
      sampleValues: jsonLdCandidates.slice(0, MAX_SAMPLES).map(c => `${c.currency} ${c.price}`.trim()),
      parsedValues: jsonLdCandidates.slice(0, MAX_SAMPLES).map(c => `${c.currency} ${c.price}`.trim()),
      reason: result.selectedMethod === 'json-ld' ? 'Selected as winning price source' : undefined,
    });
  } else if (jsonLdBlocks > 0) {
    entries.push({
      category: 'price',
      selector: 'script[type="application/ld+json"]',
      tier: 'json-ld',
      status: 'no_match',
      rawMatchCount: jsonLdBlocks,
      denoisedMatchCount: $denoised('script[type="application/ld+json"]').length,
      sampleValues: [],
      reason: `Found ${jsonLdBlocks} JSON-LD block(s), none contained an extractable offer price`,
    });
  }

  // 2. Price passes (exact retailer-over-default parity with prices.ts)
  const pricePasses: Array<{
    category: SelectorDiagnosticCategory;
    custom: string[];
    defaults: string[];
  }> = [
    { category: 'deal-price', custom: cleanUnique(effectiveConfig?.deal_price_selectors), defaults: cleanUnique(dealDefaults) },
    { category: 'member-price', custom: cleanUnique(effectiveConfig?.member_price_selectors), defaults: cleanUnique(memberDefaults) },
    { category: 'pre-order-price', custom: cleanUnique(effectiveConfig?.pre_order_price_selectors), defaults: cleanUnique(preOrderDefaults) },
    { category: 'original-price', custom: cleanUnique(effectiveConfig?.original_price_selectors), defaults: cleanUnique(originalDefaults) },
    { category: 'price', custom: cleanUnique(effectiveConfig?.price_selectors), defaults: cleanUnique(priceDefaults) },
  ];

  for (const pass of pricePasses) {
    const useCustom = pass.custom.length > 0;
    const selectors = useCustom ? pass.custom : pass.defaults;
    const tier: SelectorTier = useCustom ? activeTier : 'default';

    for (const selector of selectors) {
      const health = tier !== 'default' ? getHealthStats(storedConfig, selector) : undefined;
      const rawCheck = safeRawCount($raw, html, selector);
      if (rawCheck.error) {
        entries.push({
          category: pass.category,
          selector,
          tier,
          status: 'invalid',
          rawMatchCount: 0,
          denoisedMatchCount: 0,
          sampleValues: [],
          reason: rawCheck.error,
          health,
        });
        continue;
      }

      if (rawCheck.count === 0) {
        entries.push({
          category: pass.category,
          selector,
          tier,
          status: 'no_match',
          rawMatchCount: 0,
          denoisedMatchCount: 0,
          sampleValues: [],
          health,
        });
        continue;
      }

      const denoisedRes = evaluateSelector($denoised, html, selector);
      if (denoisedRes.length === 0) {
        entries.push({
          category: pass.category,
          selector,
          tier,
          status: 'pruned',
          rawMatchCount: rawCheck.count,
          denoisedMatchCount: 0,
          sampleValues: [],
          reason: diagnosePrunedReason($raw, selector, allExclusions),
          health,
        });
        continue;
      }

      const rawTexts = denoisedRes.map(r => (r.value ?? '').trim()).filter(Boolean);
      const parsedList: Array<{ price: number; currency: string }> = [];
      for (const text of rawTexts) {
        const parsed = parsePrice(text, currencyHint, localeHint);
        if (parsed) {
          parsedList.push({ price: parsed.price, currency: parsed.currency });
        }
      }

      if (parsedList.length === 0) {
        entries.push({
          category: pass.category,
          selector,
          tier,
          status: 'parse_failed',
          rawMatchCount: rawCheck.count,
          denoisedMatchCount: denoisedRes.length,
          sampleValues: rawTexts.slice(0, MAX_SAMPLES),
          reason: 'Matched DOM element(s) but text could not be parsed as a price',
          health,
        });
        continue;
      }

      const winner = isPriceSelectorWinner(pass.category, selector, parsedList, result);
      entries.push({
        category: pass.category,
        selector,
        tier,
        status: winner ? 'winner' : 'matched',
        rawMatchCount: rawCheck.count,
        denoisedMatchCount: denoisedRes.length,
        sampleValues: rawTexts.slice(0, MAX_SAMPLES),
        parsedValues: parsedList.slice(0, MAX_SAMPLES).map(p => `${p.currency} ${p.price}`.trim()),
        health,
      });
    }
  }

  // 3. Metadata categories (name, retailer, image, stock)
  const metadataPasses: Array<{
    category: 'name' | 'retailer' | 'image' | 'stock';
    custom: string[];
    defaults: string[];
  }> = [
    { category: 'name', custom: cleanUnique(effectiveConfig?.name_selectors), defaults: cleanUnique(nameDefaults) },
    { category: 'retailer', custom: cleanUnique(effectiveConfig?.retailer_name_selectors), defaults: cleanUnique(retailerDefaults) },
    { category: 'image', custom: cleanUnique(effectiveConfig?.image_selectors), defaults: cleanUnique(imageDefaults) },
    { category: 'stock', custom: cleanUnique(effectiveConfig?.stock_selectors), defaults: cleanUnique(stockDefaults) },
  ];

  const prePhrases = (effectiveConfig?.pre_order_phrases?.length ? effectiveConfig.pre_order_phrases : preOrderPhraseDefaults) || [];
  const oosPhrases = (effectiveConfig?.out_of_stock_phrases?.length ? effectiveConfig.out_of_stock_phrases : outOfStockDefaults) || [];
  const isPhrases = (effectiveConfig?.in_stock_phrases?.length ? effectiveConfig.in_stock_phrases : inStockDefaults) || [];
  const memberPhrases = effectiveConfig?.member_only_phrases || [];

  for (const pass of metadataPasses) {
    const groups: Array<{ selectors: string[]; tier: SelectorTier }> = [];
    if (pass.custom.length > 0) {
      groups.push({ selectors: pass.custom, tier: activeTier });
    } else if (pass.defaults.length > 0) {
      groups.push({ selectors: pass.defaults, tier: 'default' });
    }

    // If custom selectors exist but yielded nothing in denoised DOM, also show defaults if they would run as fallback
    let customMatchedAny = false;

    for (const group of groups) {
      for (const selector of group.selectors) {
        const health = group.tier !== 'default' ? getHealthStats(storedConfig, selector) : undefined;
        const rawCheck = safeRawCount($raw, html, selector);
        if (rawCheck.error) {
          entries.push({
            category: pass.category,
            selector,
            tier: group.tier,
            status: 'invalid',
            rawMatchCount: 0,
            denoisedMatchCount: 0,
            sampleValues: [],
            reason: rawCheck.error,
            health,
          });
          continue;
        }

        const denoisedValues = pass.category === 'image'
          ? evaluateImageNodes($denoised, html, selector, url)
          : evaluateSelector($denoised, html, selector).map(r => (r.value ?? '').trim()).filter(Boolean);

        const rawMatchCount = pass.category === 'image'
          ? Math.max(rawCheck.count, evaluateImageNodes($raw, html, selector, url).length)
          : rawCheck.count;

        if (rawMatchCount === 0) {
          entries.push({
            category: pass.category,
            selector,
            tier: group.tier,
            status: 'no_match',
            rawMatchCount: 0,
            denoisedMatchCount: 0,
            sampleValues: [],
            health,
          });
          continue;
        }

        if (denoisedValues.length === 0) {
          entries.push({
            category: pass.category,
            selector,
            tier: group.tier,
            status: 'pruned',
            rawMatchCount,
            denoisedMatchCount: 0,
            sampleValues: [],
            reason: diagnosePrunedReason($raw, selector, allExclusions),
            health,
          });
          continue;
        }

        customMatchedAny = true;

        if (pass.category === 'stock') {
          const evalRes = evaluateSelector($denoised, html, selector);
          const resolvedStatuses: StockStatus[] = [];
          for (const item of evalRes) {
            if (item.status) {
              resolvedStatuses.push(item.status as StockStatus);
              continue;
            }
            const lower = (item.value || '').trim().toLowerCase();
            if (!lower) continue;
            if (memberPhrases.some(p => lower.includes(p.toLowerCase()))) resolvedStatuses.push('member_only');
            else if (prePhrases.some(p => lower.includes(p.toLowerCase()))) resolvedStatuses.push('pre_order');
            else if (oosPhrases.some(p => lower.includes(p.toLowerCase()))) resolvedStatuses.push('out_of_stock');
            else if (isPhrases.some(p => lower.includes(p.toLowerCase()))) resolvedStatuses.push('in_stock');
          }

          if (resolvedStatuses.length === 0) {
            entries.push({
              category: 'stock',
              selector,
              tier: group.tier,
              status: 'parse_failed',
              rawMatchCount,
              denoisedMatchCount: evalRes.length,
              sampleValues: denoisedValues.slice(0, MAX_SAMPLES),
              reason: 'Matched text did not match any stock phrase or modifier',
              health,
            });
            continue;
          }

          const isWinner = resolvedStatuses.some(st => st === result.stockStatus);
          entries.push({
            category: 'stock',
            selector,
            tier: group.tier,
            status: isWinner ? 'winner' : 'matched',
            rawMatchCount,
            denoisedMatchCount: evalRes.length,
            sampleValues: denoisedValues.slice(0, MAX_SAMPLES),
            parsedValues: resolvedStatuses.slice(0, MAX_SAMPLES),
            health,
          });
          continue;
        }

        let isWinner = false;
        if (pass.category === 'name' && result.name) {
          isWinner = denoisedValues.some(v => v.toLowerCase() === result.name?.toLowerCase() || result.name?.toLowerCase().includes(v.toLowerCase()));
        } else if (pass.category === 'retailer' && result.retailerName) {
          isWinner = denoisedValues.some(v => v.toLowerCase() === result.retailerName?.toLowerCase());
        } else if (pass.category === 'image' && result.imageUrl) {
          isWinner = denoisedValues.some(v => v === result.imageUrl);
        }

        entries.push({
          category: pass.category,
          selector,
          tier: group.tier,
          status: isWinner ? 'winner' : 'matched',
          rawMatchCount,
          denoisedMatchCount: denoisedValues.length,
          sampleValues: denoisedValues.slice(0, MAX_SAMPLES),
          health,
        });
      }

      if (group.tier !== 'default' && !customMatchedAny && pass.defaults.length > 0 && pass.category !== 'retailer') {
        groups.push({ selectors: pass.defaults, tier: 'default' });
      }
    }
  }

  // 4. Exclusion selectors (retailer/override + global defaults)
  const exclusionGroups: Array<{ selectors: string[]; tier: SelectorTier }> = [
    { selectors: cleanUnique(effectiveConfig?.exclusion_selectors), tier: activeTier },
    { selectors: cleanUnique(exclusionDefaults), tier: 'default' },
  ];

  for (const group of exclusionGroups) {
    for (const selector of group.selectors) {
      const parsed = parseSelector(selector);
      if (!parsed.realSelector) continue;

      try {
        const count = $raw(parsed.realSelector).length;
        const status: SelectorDiagnosticStatus = count > 0 ? 'matched' : 'no_match';
        entries.push({
          category: 'exclusion',
          selector,
          tier: group.tier,
          status,
          rawMatchCount: count,
          denoisedMatchCount: 0,
          sampleValues: [],
          reason: count > 0 ? `Prunes ${count} element(s) before extraction` : undefined,
        });
      } catch (err) {
        entries.push({
          category: 'exclusion',
          selector,
          tier: group.tier,
          status: 'invalid',
          rawMatchCount: 0,
          denoisedMatchCount: 0,
          sampleValues: [],
          reason: `Invalid CSS selector: ${(err as Error).message}`,
        });
      }
    }
  }

  return entries;
}

/**
 * Evaluate a single selector against both the raw HTML and denoised DOM,
 * returning parsed prices and pruning diagnostics without hitting the network.
 */
export async function evaluateSingleSelectorServerSide(
  params: EvaluateSingleSelectorParams
): Promise<SingleSelectorEvalResult> {
  const { html, url, selector, effectiveConfig } = params;
  const trimmed = selector.trim();
  const parsed = parseSelector(trimmed);

  if (!parsed.realSelector) {
    return {
      selector: trimmed,
      engine: parsed.engine,
      method: parsed.method,
      rawMatchCount: 0,
      denoisedMatchCount: 0,
      error: 'The selector is empty once its syntax is stripped.',
      matches: [],
    };
  }

  const [priceS, stockS, nameS, imageS, exclusionS] = await Promise.all([
    settingsCache.getPriceSelectors(),
    settingsCache.getGenericStockSelectors(),
    settingsCache.getNameSelectors(),
    settingsCache.getImageSelectors(),
    settingsCache.getGenericExclusionSelectors(),
  ]);

  const $raw = cheerio.load(html);
  const rawCheck = safeRawCount($raw, html, trimmed);
  if (rawCheck.error) {
    return {
      selector: trimmed,
      engine: parsed.engine,
      method: parsed.method,
      rawMatchCount: 0,
      denoisedMatchCount: 0,
      error: rawCheck.error,
      matches: [],
    };
  }

  const $denoised = cheerio.load(html);
  denoiseDomForExtraction($denoised, effectiveConfig || undefined, [...priceS, ...stockS, ...nameS, ...imageS], exclusionS);

  const context = await resolveScrapeContext(url, undefined, html, effectiveConfig?.currency_hint || undefined);
  const currencyHint = effectiveConfig?.currency_hint || context.currency || undefined;
  const localeHint = context.locale;

  const denoisedResults = evaluateSelector($denoised, html, parsed);
  const allExclusions = [...cleanUnique(exclusionS), ...cleanUnique(effectiveConfig?.exclusion_selectors)];

  let prunedReason: string | undefined;
  if (rawCheck.count > 0 && denoisedResults.length === 0) {
    prunedReason = diagnosePrunedReason($raw, trimmed, allExclusions);
  }

  const matches = denoisedResults.slice(0, 15).map((r) => {
    const val = r.value ? r.value.trim() : null;
    const parsedPrice = val ? parsePrice(val, currencyHint, localeHint) : null;
    return {
      value: val,
      status: r.status ?? null,
      parsedPrice: parsedPrice ? { price: parsedPrice.price, currency: parsedPrice.currency } : null,
    };
  });

  return {
    selector: trimmed,
    engine: parsed.engine,
    method: parsed.method,
    rawMatchCount: rawCheck.count,
    denoisedMatchCount: denoisedResults.length,
    prunedReason,
    error: null,
    matches,
  };
}

/**
 * Re-run extraction, consensus, and selector diagnostics against already-fetched
 * HTML using optional config overrides (zero network requests, no DB writes).
 */
export async function evaluateCachedHtml(params: EvaluateCachedHtmlParams): Promise<
  ScrapedProductWithVoting & {
    selectorDiagnostics: SelectorDiagnosticEntry[];
    resolvedDomain: string;
    storedConfig: RetailerConfig | null;
    fromCache: true;
  }
> {
  const { html, url, userId, overrideConfig, isOverride } = params;
  const urlLookup = getUrlLookup(url);
  const [storedConfig, lookupDomain] = await Promise.all([
    configCache.getConfig(urlLookup),
    regionalMappingCache.getLookupDomain(url),
  ]);

  const effectiveConfig: RetailerConfig | null = overrideConfig
    ? ({ ...(storedConfig || {}), ...overrideConfig } as RetailerConfig)
    : (storedConfig || null);

  const $ = cheerio.load(html);
  const extractionSteps: string[] = [
    `Scraper | Cached Dry-Run | Domain: ${storedConfig?.domain || lookupDomain}`,
    `Retailer | Config | ${effectiveConfig ? 'Using draft/stored config' : 'Using generic defaults'}`,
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

  const ext = await runExtractionPhase(
    {
      url,
      userId,
      html,
      $,
      domainConfig: effectiveConfig,
      currencyHint: effectiveConfig?.currency_hint || null,
      localeHint: 'en-US',
      extractionSteps,
    },
    result
  );

  await runConsensusPhase(
    {
      url,
      html,
      userId,
      finalSkipAiExtraction: true,
      extractionSteps,
    },
    result
  );

  result.extractionSteps = extractionSteps;

  const selectorDiagnostics = await diagnoseSelectors({
    html,
    url,
    effectiveConfig,
    storedConfig: storedConfig || null,
    result,
    isOverride: Boolean(isOverride ?? overrideConfig),
    currencyHint: ext.currencyHint || undefined,
    localeHint: ext.localeHint,
  });

  return {
    ...result,
    selectorDiagnostics,
    resolvedDomain: storedConfig?.domain || lookupDomain,
    storedConfig: storedConfig || null,
    fromCache: true,
  };
}

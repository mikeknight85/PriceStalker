import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { logger } from '../../../utils/system/logger';
import { getLogContext, runWithLogContext } from '../../../utils/system/logging/context';
import { 
  BrowserRenderOutcome,
  ScrapedProduct, 
  ScrapedProductWithVoting, 
  ExtractionMethod 
} from '../../../types/scraper';

import { RetailerConfig, retailerRepository } from '../../../models';
import { PageNotAvailableError, SiteMaintenanceError } from '../transport';
import { acquireHtml, type AcquisitionResult } from '../acquisition';

import { initScrapeSession } from './init';
import { runExtractionPhase } from './extraction';
import { runConsensusPhase } from './consensus';
import { runVerificationPhase } from './verification';
import { applyPriceSourceQuote, startPriceSourceQuote, PRICE_SOURCE_METHOD, type PriceSourceOptions } from './price-source';
import { looksClientRendered, runBrowserStockPass } from './browser-stock';
import { pageAddressVerdict, renderForPrice } from './browser-render';
import { handleRetailerMaintenance, handleAutoMapping, handleHeuristicAutoMapping, handleRestoreStatus } from './maintenance';
import { retailerMutationRepository } from '../../domain/retailer/repositories/retailer-mutation.repository';
import { configCache, settingsCache } from '../../../utils/cache';
import { classifyTransportError } from '../../../types/availability';
import type { BrowserStockRequest } from '../../../types/browser-stock';
import type { VariantTarget } from '../../../types/variants';
import { applyChosenVariant, holdPriceOfOpenChoice } from '../arbitrators/variant-choice';

/**
 * High-level scraper entry point.
 * Returns a simplified product object.
 */
export async function scrapeProduct(url: string, userId?: number): Promise<ScrapedProduct> {
  const res = await scrapeProductWithVoting(url, userId);
  return { 
    name: res.name, 
    retailerName: res.retailerName,
    price: res.price, 
    memberPrice: res.memberPrice,
    originalPrice: res.originalPrice,
    imageUrl: res.imageUrl, 
    url: res.url, 
    stockStatus: res.stockStatus, 
    aiStatus: res.aiStatus,
    isMarketplace: res.isMarketplace,
    isOnlineOnly: res.isOnlineOnly,
  };
}

function emptyResult(url: string): ScrapedProductWithVoting {
  return {
    name: null,
    price: null,
    imageUrl: null,
    url,
    stockStatus: 'unknown',
    aiStatus: null,
    priceCandidates: [],
    needsReview: false
  };
}

/** Whether `renderForPrice` got as far as calling the browser. */
function askedToRender(outcome: BrowserRenderOutcome | undefined): boolean {
  return outcome === 'found' || outcome === 'failed' || outcome === 'blocked' || outcome === 'no_price' || outcome === 'other_page';
}

/** Saves that a retailer's pages have to be read with the browser, once one of them gave up its price. */
async function saveBrowserNeeded(domain: string, config: RetailerConfig | null, extractionSteps: string[]): Promise<void> {
  try {
    await retailerRepository.upsert({
      domain,
      use_browser_scraper: true,
      active: true,
      ...(config ? {} : { status: 'OK', description: 'Auto-created: extraction configuration learned' }),
    });
    configCache.invalidate(domain);
    extractionSteps.push('Retailer | Config | Learned to read this retailer with the Browser Scraper');
  } catch (error) {
    // Saving the product tries again with the learned flag.
    logger.warn(`Retailer ${domain} | Could not save that it needs the Browser Scraper`, 'Scraper', { retailer_domain: domain, error });
  }
}

/** True when the user picked a variant and this page has it. */
function hasChosenVariant(result: ScrapedProductWithVoting): boolean {
  return result.variantChoice?.by === 'user' && result.variantChoice.resolution.status === 'matched';
}

/**
 * A retailer set to the browser scraper whose page HTTP could not read while the
 * master switch is off. HTTP is the wrong way to read that shop, so nothing it
 * said is evidence: not a 404, not "out of stock". Unknown keeps what is stored.
 */
function discardUnreadPage(result: ScrapedProductWithVoting, extractionSteps: string[]): void {
  extractionSteps.push('Scraper | Browser | Switched off for the whole system, and HTTP could not read this shop; keeping the last price and stock');
  Object.assign(result, {
    price: null,
    memberPrice: null,
    originalPrice: null,
    stockStatus: 'unknown',
    stockCandidates: [],
    stockUnknownReason: undefined,
    isMarketplace: undefined,
    isOnlineOnly: undefined,
    needsReview: false,
    failureReason: 'browser_scraper_disabled',
    failureDetail: undefined,
    unavailableReason: 'browser_scraper_disabled',
  } satisfies Partial<ScrapedProductWithVoting>);
}

/**
 * Full-featured scraper orchestration with voting and consensus logic.
 */
export async function scrapeProductWithVoting(
  url: string,
  userId?: number,
  preferredMethod?: ExtractionMethod,
  anchorPrice?: number,
  skipAiVerification?: boolean,
  skipAiExtraction?: boolean,
  overrideConfig?: Partial<RetailerConfig>,
  productId?: number,
  variantTarget?: VariantTarget,
  /** Lets the browser scraper supply a stock status HTTP does not show. Left out by tests and previews. */
  browserStock?: BrowserStockRequest,
  /** A product is being added. Lets the browser scraper find a price HTTP does not show. */
  isAdding = false,
  priceSourceOptions?: PriceSourceOptions
): Promise<ScrapedProductWithVoting> {
  const requestId = getLogContext()?.requestId || `REQ-${randomUUID()}`;
  return runWithLogContext({ requestId }, async () => {
    const result = emptyResult(url);

    let html = '';
    let $: any = null;
    const extractionSteps: string[] = [];
    let scrapedDomain: string | undefined;
    /** This shop needs the browser scraper, and the master switch keeps it from being used. */
    let isBrowserPaused = false;

    try {
    // --- Phase 0: Initialization ---
    const session = await initScrapeSession(url, userId, skipAiExtraction, skipAiVerification, overrideConfig);
    scrapedDomain = session.domain;
    let domainConfig = session.domainConfig;
    let { currencyHint, localeHint } = session;
    if (isAdding && domainConfig && !domainConfig.use_browser_scraper && await retailerRepository.isLeftover(domainConfig.domain)) {
      extractionSteps.push(`Retailer | Config | Ignoring ${domainConfig.domain}: left by an earlier attempt, without products or admin changes`);
      domainConfig = null;
    }
    isBrowserPaused = Boolean(domainConfig?.use_browser_scraper) && await settingsCache.isBrowserScraperOff();
    // Read now: Phase 4 clears the flag.
    const isFirstScrapeOrRemap = !domainConfig || domainConfig.re_auto_map === true;

    extractionSteps.push(`Scraper | Identify | Domain: ${session.domain}`);
    extractionSteps.push(`Scraper | Identify | URL: ${url}`);
    extractionSteps.push(`Retailer | Config | ${domainConfig ? `Found for ${session.domain}` : 'Using generic'}`);

    // Optional price source (issue #352), asked while the page is fetched.
    // Resolves to null for a retailer without one, and never rejects.
    const priceSourcePending = startPriceSourceQuote(url, domainConfig, priceSourceOptions, variantTarget);

    // --- Phase 1: HTML Acquisition ---
    let acqResult: AcquisitionResult;
    // Why the page could not be fetched, when the price source answered and the
    // scrape goes on with its price alone.
    let fetchError: unknown = null;
    try {
      acqResult = await acquireHtml({
        url,
        domain: session.domain,
        domainConfig: domainConfig || undefined,
        productId,
        requestId,
        extractionSteps
      });
    } catch (error) {
      // A page that is gone stays gone, and a shop under maintenance keeps its
      // last price, whatever an API says.
      if (error instanceof PageNotAvailableError || classifyTransportError(error) === 'site_maintenance') throw error;
      if (!(await priceSourcePending)?.quote) {
        extractionSteps.push(...((await priceSourcePending)?.steps ?? []));
        throw error;
      }
      fetchError = error;
      extractionSteps.push(`Scraper | Fetch | Page could not be read: ${error instanceof Error ? error.message : String(error)}`);
      const { load } = await import('cheerio');
      acqResult = { html: '', $: load(''), challengeReason: null, usedRemoteFallback: false, askedBrowser: false, learnedFlags: {} };
    }
    const priceSource = await priceSourcePending;
    extractionSteps.push(...(priceSource?.steps ?? []));

    html = acqResult.html;
    $ = acqResult.$;
    let challenge = acqResult.challengeReason;
    let maintenance = acqResult.maintenanceReason ?? null;

    // Surface acquisition-learned flags on the result so the retailer config
    // is updated on save even when AI auto-mapping is disabled (issue #45).
    const mergedLearnedFlags: {
      use_browser_scraper?: boolean;
      use_impersonated_http?: boolean;
      use_proxy_http?: boolean;
      use_proxy_browser?: boolean;
    } = {
      ...(acqResult.learnedFlags || {}),
      ...(result.learnedFlags || {})
    };
    if (acqResult.learnedFlags?.use_browser_scraper || acqResult.usedRemoteFallback || domainConfig?.use_browser_scraper) {
      mergedLearnedFlags.use_browser_scraper = true;
    }
    result.learnedFlags = mergedLearnedFlags;

    // --- Phase 2: Extraction ---
    if (!fetchError) {
      const extResults = await runExtractionPhase({
        url,
        userId,
        html,
        $,
        domainConfig,
        currencyHint,
        localeHint,
        variantTarget,
        extractionSteps
      }, result);

      currencyHint = extResults.currencyHint;
      localeHint = extResults.localeHint;
    }

    // Whether the browser read a page over HTTP had no price on, so that a price
    // from it proves the retailer needs the browser.
    let isRendered = false;
    const lacksPrice = result.priceCandidates.length === 0 && !hasChosenVariant(result);
    const needsJavaScript = isAdding && !overrideConfig && !fetchError && !challenge && !maintenance && lacksPrice
      && !acqResult.usedRemoteFallback
      && (result.stockStatus === 'unknown' || result.stockStatus === 'in_stock')
      && looksClientRendered(html);
    if (needsJavaScript && acqResult.askedBrowser) {
      result.browserRender = 'failed';
    } else if (needsJavaScript && domainConfig) {
      result.browserRender = 'configured_retailer';
    } else if (needsJavaScript) {
      const { outcome, page } = await renderForPrice({
        url,
        userId,
        requestId,
        domain: session.lookupDomain,
        httpHtml: html,
        currencyHint: session.currencyHint,
        localeHint: session.localeHint,
        variantTarget,
        extractionSteps
      });
      if (page) {
        const { learnedFlags: httpFlags } = result;
        Object.assign(result, page.result, { learnedFlags: httpFlags });
        ({ html, $, currencyHint, localeHint } = page);
        isRendered = true;
      }
      result.browserRender = outcome;
    }

    // The browser was asked only because impit's page showed no structured
    // price. Selectors may still find one there, so extract that page as well:
    // it wins when the browser's page has no price, and it alone decides what
    // is learned when it says the same as the browser's, which keeps a
    // server-rendered retailer from being sent to Chromium on every scrape.
    let learnedFlags = acqResult.learnedFlags;
    if (acqResult.unprovenPage) {
      const { html: impitHtml, learnedFlags: impitFlags } = acqResult.unprovenPage;
      const impit$ = load(impitHtml);
      const impitResult = emptyResult(url);
      const impitSteps: string[] = [];
      const impitHints = await runExtractionPhase({
        url,
        userId,
        html: impitHtml,
        $: impit$,
        domainConfig,
        currencyHint: session.currencyHint,
        localeHint: session.localeHint,
        variantTarget,
        extractionSteps: impitSteps
      }, impitResult);

      if (result.priceCandidates.length > 0 && pageAddressVerdict(url, load(impitHtml), load(html)) === 'other') {
        extractionSteps.push('Scraper | Fallback | Browser ended up on another page; ignoring its prices');
        result.priceCandidates = [];
        result.variantChoice = undefined;
        result.stockStatus = 'unknown';
      }

      const priceKeys = (r: ScrapedProductWithVoting) => (r.priceCandidates || []).map(c => `${c.price}|${c.currency}`);
      const browserPrices = priceKeys(result);
      const impitPrices = new Set(priceKeys(impitResult));

      // The option the user tracks counts like a price: a page without it is no
      // substitute for one that has it.
      const impitHasVariant = hasChosenVariant(impitResult);
      const browserHasVariant = hasChosenVariant(result);

      if ((impitPrices.size > 0 && browserPrices.length === 0) || (impitHasVariant && !browserHasVariant)) {
        extractionSteps.push(
          `Scraper | Fallback | Browser page has no ${browserPrices.length === 0 ? 'price' : 'match for the tracked variant'}; using the Impit page`,
          ...impitSteps
        );
        Object.assign(result, impitResult);
        html = impitHtml;
        $ = impit$;
        currencyHint = impitHints.currencyHint;
        localeHint = impitHints.localeHint;
        learnedFlags = impitFlags;
      } else if (
        impitPrices.size > 0
        && impitHasVariant === browserHasVariant
        && impitResult.stockStatus === result.stockStatus
        && browserPrices.every(price => impitPrices.has(price))
      ) {
        extractionSteps.push('Scraper | Fallback | Impit page has the same prices; no browser needed for this retailer');
        learnedFlags = impitFlags;
      } else if (browserPrices.length === 0 && !browserHasVariant && ['unknown', 'in_stock'].includes(result.stockStatus)) {
        // Neither has a price, so nothing shows that the browser is needed.
        Object.assign(result, impitResult);
        html = impitHtml;
        $ = impit$;
        learnedFlags = {};
        if (isAdding && looksClientRendered(impitHtml)) result.browserRender = 'no_price';
      }
      result.learnedFlags = learnedFlags;
    }

    // --- Phase 3: Validation & Success-First Logic ---
    const hasPriceData = (result.priceCandidates?.length ?? 0) > 0 || hasChosenVariant(result);
    if (hasPriceData && challenge) {
      logger.debug(`Scraper | Success-First | Ignoring ${challenge} because price data was found`, 'Scraper', {
        product_id: productId,
        retailer_domain: session.domain,
        product_url: url,
        requestId,
      });
      extractionSteps.push(`Scraper | Success-First | Ignoring ${challenge}`);
      challenge = null;
    }

    if (hasPriceData && maintenance) {
      logger.info(`Scraper | Success-First | Ignoring ${maintenance} because price data was found`, 'Scraper', { product_id: productId });
      extractionSteps.push(`Scraper | Success-First | Ignoring ${maintenance}`);
      maintenance = null;
    }

    let autoMapAttempted = false;

    if (maintenance) {
      logger.warn(`Scraper | Maintenance | ${maintenance} detected for ${session.domain}`, 'Scraper', { product_id: productId, requestId });
      extractionSteps.push(`Scraper | Maintenance | ${maintenance}`);
      // Discard misleading metadata/stock extracted from a maintenance splash
      // page (e.g. "currently unavailable" -> out_of_stock, or site tagline -> name).
      result.stockStatus = 'unknown';
      result.stockCandidates = [];
      result.name = null;
      result.nameCandidates = [];
      result.imageUrl = null;
      result.imageCandidates = [];
      // Undefined means "not observed", so persistence keeps the stored badges.
      result.isMarketplace = undefined;
      result.isOnlineOnly = undefined;
    } else {
      // Retailer health is judged from the page, so not without one.
      // While its browser is off, a shop's answer to HTTP teaches nothing about it.
      const maintainedConfig = isBrowserPaused || fetchError ? null : await handleRetailerMaintenance(
        domainConfig,
        challenge,
        !!overrideConfig,
        extractionSteps,
        productId,
        { domain: session.lookupDomain, learnedFlags }
      );
      if (maintainedConfig) {
        domainConfig = maintainedConfig;
      }

      if (challenge) {
        // Discard misleading metadata/stock extracted from a bot-challenge
        // wall so phrases like "unavailable" on an interstitial cannot turn a
        // blocked scrape into a fake out_of_stock success.
        result.stockStatus = 'unknown';
        result.stockCandidates = [];
        result.name = null;
        result.nameCandidates = [];
        result.imageUrl = null;
        result.imageCandidates = [];
        // Undefined means "not observed", so persistence keeps the stored badges.
        result.isMarketplace = undefined;
        result.isOnlineOnly = undefined;
      }

      // --- Phase 4: Auto-Mapping ---
      const isShellConfig = domainConfig &&
        (!domainConfig.price_selectors || domainConfig.price_selectors.length === 0) &&
        (!domainConfig.deal_price_selectors || domainConfig.deal_price_selectors.length === 0) &&
        (!domainConfig.member_price_selectors || domainConfig.member_price_selectors.length === 0) &&
        // Pre-order and original price rules count as configuration too (issue
        // #167). Omitting them meant a retailer configured only for those looked
        // like an empty shell, so auto-mapping ran and could overwrite work an
        // admin had done by hand.
        (!domainConfig.pre_order_price_selectors || domainConfig.pre_order_price_selectors.length === 0) &&
        (!domainConfig.original_price_selectors || domainConfig.original_price_selectors.length === 0) &&
        (!domainConfig.name_selectors || domainConfig.name_selectors.length === 0) &&
        (!domainConfig.image_selectors || domainConfig.image_selectors.length === 0) &&
        (!domainConfig.stock_selectors || domainConfig.stock_selectors.length === 0) &&
        !domainConfig.jsonld_price_key &&
        !domainConfig.variant_config;

      const isDefinitivelyUnavailable = result.stockStatus === 'out_of_stock' || result.stockStatus === 'not_available';
      const priceExtracted = result.price !== null;

      // Never auto-map against anti-bot walls or 404/410 unavailable pages (issue #265, #274)
      const canAttemptAutoMap = !challenge && !fetchError && !isDefinitivelyUnavailable && !isBrowserPaused;
      const wantsReAutoMap = canAttemptAutoMap && domainConfig?.re_auto_map === true;
      const isNewRetailerWithoutPrice = canAttemptAutoMap && !priceExtracted && (!domainConfig || isShellConfig);

      if (wantsReAutoMap || (isNewRetailerWithoutPrice && session.globalAiSettings.ai_auto_mapping_enabled)) {
        if (session.globalAiSettings.ai_auto_mapping_enabled) {
          autoMapAttempted = true;
          domainConfig = await handleAutoMapping({
            html,
            url,
            domain: session.lookupDomain,
            currencyHint,
            localeHint,
            productId,
            extractionSteps,
            learnedFlags,
            isRefresh: !!domainConfig
          });
        }

        // If re-mapping was requested and AI was disabled or produced no config, fall back to heuristic discovery
        if (wantsReAutoMap && (!domainConfig || domainConfig.re_auto_map) && typeof handleHeuristicAutoMapping === 'function') {
          autoMapAttempted = true;
          domainConfig = await handleHeuristicAutoMapping({
            html,
            url,
            domain: session.lookupDomain,
            currencyHint,
            localeHint,
            extractionSteps,
            learnedFlags,
            existingConfig: domainConfig
          });
        }

        // If re-mapping was requested and both AI and heuristic auto-mapping failed,
        // clear the flag so subsequent scrapes do not loop forever (issue #265)
        if (wantsReAutoMap && (!domainConfig || domainConfig.re_auto_map)) {
          await retailerMutationRepository.clearReAutoMap(session.lookupDomain);
          if (domainConfig) {
            domainConfig.re_auto_map = false;
          }
          configCache.invalidate(session.lookupDomain);
          extractionSteps.push(`Retailer | Auto-Map | Re-mapping failed; cleared re_auto_map flag`);
        }

        if (domainConfig) {
          extractionSteps.push(`Retailer | Auto-Map | Re-running extraction with new config`);
          const cheerio = await import('cheerio');
          const fresh$ = cheerio.load(html);
          const reExtract = await runExtractionPhase({
            url,
            userId,
            html,
            $: fresh$,
            domainConfig,
            currencyHint,
            localeHint,
            variantTarget,
            extractionSteps
          }, result);
          currencyHint = reExtract.currencyHint;
          localeHint = reExtract.localeHint;
          $ = fresh$;
        }
      }

      // --- Phase 5: Consensus & Arbitration ---
      // A shop whose browser is switched off counts as unread when HTTP found no
      // price, so its stock is not taken from that page either.
      const pageUnread = !!challenge || !!fetchError || (isBrowserPaused && !hasPriceData && !!priceSource?.quote);
      if (!pageUnread) {
        const choice = result.variantChoice ?? { by: 'none' };
        const isResolvedHere = choice.by === 'user' || (choice.by === 'url' && result.variantStrategy !== 'schema');
        const needsPagePrice = !isResolvedHere || applyChosenVariant(choice, result, extractionSteps);

        if (needsPagePrice) {
          applyPriceSourceQuote(priceSource, result, extractionSteps, true);
          const variantStock = isResolvedHere ? result.stockStatus : null;
          await runConsensusPhase({
            url,
            html,
            userId,
            productId,
            finalSkipAiExtraction: session.finalSkipAiExtraction,
            anchorPrice,
            // The caller's saved Troubleshoot Price choice. Declared here since the
            // voting modal shipped and never forwarded, so it decided nothing
            // (issue #159).
            preferredMethod,
            extractionSteps
          }, result);
          if (variantStock) result.stockStatus = variantStock;
          holdPriceOfOpenChoice(choice, result, anchorPrice, extractionSteps);
        }

        // An API price does not show that the page can be read again.
        if (result.selectedMethod !== PRICE_SOURCE_METHOD) {
          await handleRestoreStatus(result, domainConfig, !!overrideConfig, challenge, extractionSteps);
        }

        // --- Phase 6: AI Verification ---
        // Not for a chosen variant: the AI judges the page as a whole and would
        // "correct" the price to the option the page shows first.
        if (!isResolvedHere) {
          await runVerificationPhase({
            url,
            html,
            userId,
            productId,
            finalSkipAiVerification: session.finalSkipAiVerification,
            extractionSteps
          }, result);
        }

        if (isRendered && (result.price || result.variantChoice?.by === 'open')) {
          result.learnedFlags = { ...result.learnedFlags, use_browser_scraper: true };
          await saveBrowserNeeded(session.lookupDomain, domainConfig, extractionSteps);
        }

        // Last, so that the price is settled before the browser is asked.
        if (browserStock && !overrideConfig) {
          await runBrowserStockPass({
            url,
            userId,
            productId,
            requestId,
            lookupDomain: session.lookupDomain,
            domainConfig,
            mayLearn: isFirstScrapeOrRemap,
            html,
            // One browser call per add, so one that failed counts too.
            readByBrowser: acqResult.usedRemoteFallback || (isAdding && acqResult.askedBrowser) || askedToRender(result.browserRender),
            currencyHint,
            localeHint,
            variantTarget,
            request: browserStock,
            extractionSteps
          }, result);
        }
      } else if (priceSource?.quote) {
        // The page gave nothing to vote on or to verify, so no AI here either.
        applyPriceSourceQuote(priceSource, result, extractionSteps, false);
        // Undefined means "not observed", so persistence keeps the stored badges.
        result.isMarketplace = undefined;
        result.isOnlineOnly = undefined;
        await runConsensusPhase({
          url,
          html: '',
          userId,
          productId,
          finalSkipAiExtraction: true,
          anchorPrice,
          preferredMethod,
          extractionSteps
        }, result);
        // The price does not hide that the page failed: a refresh still counts
        // it, and sends no alert for a price or status the page did not show.
        result.unavailableReason = isBrowserPaused ? 'browser_scraper_disabled'
          : challenge ? 'bot_or_challenge'
          : classifyTransportError(fetchError);
      }

      if (
        priceSource?.quote && result.price && result.selectedMethod === PRICE_SOURCE_METHOD
        && (pageUnread || preferredMethod !== PRICE_SOURCE_METHOD)
      ) {
        result.priceSourceOnly = priceSource.provider.id;
      }
    }

    result.html = html;
    result.extractionSteps = extractionSteps;
    if (isBrowserPaused && !result.price) discardUnreadPage(result, extractionSteps);

    const isOosOrPreOrderSuccess = !result.price && 
      (result.stockStatus === 'out_of_stock' || result.stockStatus === 'pre_order' || result.stockStatus === 'not_available');

    // Record why, while the reasons are still in scope. Callers turn this into
    // something a user can act on instead of a flat "could not extract price".
    if (!result.price && !isOosOrPreOrderSuccess && !result.failureReason) {
      if (maintenance) {
        result.failureReason = 'site_maintenance';
        result.failureDetail = maintenance;
        result.unavailableReason = 'site_maintenance';
      } else if (challenge) {
        result.failureReason = 'bot_challenge';
        result.failureDetail = challenge;
        // The refresh path reads `unavailableReason`, not `failureReason`, and
        // nothing ever set this one (issue #67). `unavailableReason` is only
        // assigned in the catch below, and a challenge never reaches it:
        // acquisition converts BotChallengeError into a challenge string and
        // returns normally. So a denied scheduled refresh arrived at
        // ProductRefreshService with no reason at all, took the `else if
        // (!reason)` branch -- the one for "the page was actually read" -- and
        // *cleared* the failure state. A retailer could deny every refresh
        // indefinitely while the failure counter stayed at zero, nothing was
        // notified, and the product page showed nothing.
        //
        // 'bot_or_challenge' is in the transient group, so this counts the
        // failure and notifies on the streak without ever marking the product
        // gone. A bot wall is not evidence the listing was removed.
        result.unavailableReason = 'bot_or_challenge';
      } else if (autoMapAttempted && !domainConfig) {
        result.failureReason = 'auto_map_rejected';
      } else {
        result.failureReason = 'no_price_found';
      }
    }

    const isSuccess = Boolean(result.price) || isOosOrPreOrderSuccess;
    const finalMsg = result.price
      ? `Success | ${session.domain}: ${result.price.currency} ${result.price.price} (${result.selectedMethod})`
      : isOosOrPreOrderSuccess
        ? `Success | ${session.domain}: Out of Stock / Pre-Order (${result.stockStatus})`
        : `Failed | ${session.domain}: No price found (${result.failureReason})`;

    const extractionDetails: Record<string, unknown> = {
      trace: extractionSteps,
      product_url: url,
      retailer_domain: session.domain,
      product_id: productId,
      requestId
    };
    if (!isSuccess) {
      extractionDetails.failure_reason = result.failureReason;
      if (result.failureDetail) {
        extractionDetails.failure_detail = result.failureDetail;
      }
      logger.warn(`Extraction | ${finalMsg}`, 'Extraction', extractionDetails);
    } else {
      logger.info(`Extraction | ${finalMsg}`, 'Extraction', extractionDetails);
    }
  } catch (error) {
    let fallbackDomain = scrapedDomain;
    if (!fallbackDomain) {
      try { fallbackDomain = new URL(url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
    }
    if (error instanceof PageNotAvailableError) {
      extractionSteps.push(`Scraper | Block | Page no longer exists (${error.reason})`);
      result.stockStatus = 'not_available';
      result.failureReason = 'page_unavailable';
      result.unavailableReason = error.reason;
      logger.warn(`Product | Scrape Failed | Page Gone | ${url}`, 'Scraper', {
        product_id: productId,
        retailer_domain: fallbackDomain,
        product_url: url,
        requestId,
      });
    } else if (error instanceof SiteMaintenanceError) {
      extractionSteps.push(`Scraper | Maintenance | ${error.message}`);
      result.failureReason = 'site_maintenance';
      result.failureDetail = error.message;
      result.unavailableReason = 'site_maintenance';
      logger.warn(`Product | Scrape Failed | Site Maintenance | ${url} (${error.message})`, 'Scraper', {
        product_id: productId,
        retailer_domain: fallbackDomain,
        product_url: url,
        requestId,
      });
    } else {
      // A transport failure is not evidence about the product. Classify it so a
      // refresh can count it separately and leave the product's status alone,
      // rather than the previous behaviour of silently returning 'unknown'.
      result.unavailableReason = classifyTransportError(error);
      if (result.unavailableReason === 'remote_scraper_failure' || (error instanceof Error && error.message.includes('Browser Scraper'))) {
        result.failureReason = 'browser_scraper_failed';
        result.failureDetail = error instanceof Error ? error.message : String(error);
      }
      logger.error(`Product | Scrape Failed | ${url} (${result.unavailableReason})`, 'Scraper', {
        product_id: productId,
        retailer_domain: fallbackDomain,
        product_url: url,
        error,
        requestId,
      });
    }
    if (isBrowserPaused) discardUnreadPage(result, extractionSteps);
    result.extractionSteps = extractionSteps;
    } finally {
      // Nullify Cheerio references to ensure garbage collection of DOM elements
      $ = null;
    }
    return result;
  });
}

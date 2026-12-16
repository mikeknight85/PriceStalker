import { randomUUID } from 'node:crypto';
import { logger } from '../../../utils/system/logger';
import { 
  ScrapedProduct, 
  ScrapedProductWithVoting, 
  ExtractionMethod 
} from '../../../types/scraper';

import { RetailerConfig } from '../../../models';
import { PageNotAvailableError } from '../transport';
import { acquireHtml } from '../acquisition';

import { initScrapeSession } from './init';
import { runExtractionPhase } from './extraction';
import { runConsensusPhase } from './consensus';
import { runVerificationPhase } from './verification';
import { handleRetailerMaintenance, handleAutoMapping, handleHeuristicAutoMapping, handleRestoreStatus } from './maintenance';
import { retailerMutationRepository } from '../../domain/retailer/repositories/retailer-mutation.repository';
import { configCache } from '../../../utils/cache';
import { classifyTransportError } from '../../../types/availability';
import { hasVariantTarget, type VariantTarget } from '../../../types/variants';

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
    aiStatus: res.aiStatus 
  };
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
  variantTarget?: VariantTarget
): Promise<ScrapedProductWithVoting> {
  const requestId = `REQ-${randomUUID()}`;
  const result: ScrapedProductWithVoting = { 
    name: null, 
    price: null, 
    imageUrl: null, 
    url, 
    stockStatus: 'unknown', 
    aiStatus: null, 
    priceCandidates: [], 
    needsReview: false 
  };
  
  let html = '';
  let $: any = null;
  const extractionSteps: string[] = [];

  try {
    // --- Phase 0: Initialization ---
    const session = await initScrapeSession(url, userId, skipAiExtraction, skipAiVerification, overrideConfig);
    let domainConfig = session.domainConfig;
    let { currencyHint, localeHint } = session;

    extractionSteps.push(`Scraper | Identify | Domain: ${session.domain}`);
    extractionSteps.push(`Scraper | Identify | URL: ${url}`);
    extractionSteps.push(`Retailer | Config | ${domainConfig ? `Found for ${session.domain}` : 'Using generic'}`);

    // --- Phase 1: HTML Acquisition ---
    const acqResult = await acquireHtml({
      url,
      domain: session.domain,
      domainConfig: domainConfig || undefined,
      productId,
      requestId,
      extractionSteps
    });

    html = acqResult.html;
    $ = acqResult.$;
    let challenge = acqResult.challengeReason;

    // Surface acquisition-learned flags on the result so the retailer config
    // is updated on save even when AI auto-mapping is disabled (issue #45).
    const mergedLearnedFlags: {
      use_browser_scraper?: boolean;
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
    const extResults = await runExtractionPhase({
      url,
      userId,
      html,
      $,
      domainConfig,
      currencyHint,
      localeHint,
      anchorPrice,
      variantTarget,
      extractionSteps
    }, result);
    
    currencyHint = extResults.currencyHint;
    localeHint = extResults.localeHint;

    // --- Phase 3: Validation & Success-First Logic ---
    if (result.priceCandidates && result.priceCandidates.length > 0 && challenge) {
      logger.info(`Scraper | Success-First | Ignoring ${challenge} because price data was found`, 'Scraper', { product_id: productId });
      extractionSteps.push(`Scraper | Success-First | Ignoring ${challenge}`);
      challenge = null;
    }

    const maintainedConfig = await handleRetailerMaintenance(
      domainConfig,
      challenge,
      !!overrideConfig,
      extractionSteps,
      productId,
      { domain: session.lookupDomain, learnedFlags: acqResult.learnedFlags }
    );
    if (maintainedConfig) {
      domainConfig = maintainedConfig;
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
    let autoMapAttempted = false;

    // Never auto-map against anti-bot walls or 404/410 unavailable pages (issue #265, #274)
    const canAttemptAutoMap = !challenge && !isDefinitivelyUnavailable;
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
          learnedFlags: acqResult.learnedFlags,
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
          learnedFlags: acqResult.learnedFlags,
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
          anchorPrice,
          variantTarget,
          extractionSteps
        }, result);
        currencyHint = reExtract.currencyHint;
        localeHint = reExtract.localeHint;
        $ = fresh$;
      }
    }

    // --- Phase 5: Consensus & Arbitration (or Variant Resolution) ---
    const variantRes = hasVariantTarget(variantTarget) ? result.variantResolution : undefined;

    if (variantRes?.status === 'no_variants_found') {
      // No variants found at all: treat scrape as failed (do not record price, alter stock, or fire alerts).
      // If a bot challenge was detected, leave failureReason/unavailableReason for the challenge handler below.
      result.price = null;
      result.memberPrice = null;
      result.originalPrice = null;
      result.stockStatus = 'unknown';
      result.priceCandidates = [];
      result.needsReview = false;
      if (!challenge) {
        result.failureReason = 'no_variants_found';
        result.unavailableReason = 'variant_extraction_failed';
      }
      extractionSteps.push(
        challenge
          ? `Variant | Resolution | No variants found (bot challenge: ${challenge})`
          : 'Variant | Resolution | Failed: no variants found on page'
      );
    } else if (variantRes?.status === 'no_match') {
      // Variants present on page, none match: mark URL out of stock
      result.price = null;
      result.memberPrice = null;
      result.originalPrice = null;
      result.stockStatus = 'out_of_stock';
      result.priceCandidates = [];
      result.needsReview = false;
      extractionSteps.push(`Variant | Resolution | Out of stock: none of ${variantRes.totalVariants} variants matched`);
    } else if (variantRes?.status === 'matched') {
      result.stockStatus = variantRes.stockStatus || 'unknown';
      if (variantRes.price) {
        result.price = variantRes.price;
        result.selectedMethod = 'variant';
        result.needsReview = false;
        result.priceCandidates = variantRes.matchedVariants
          .filter(v => typeof v.price === 'number' && v.price > 0)
          .map(v => ({
            price: v.price as number,
            currency: v.currency || variantRes.price!.currency,
            method: 'variant',
            context: v.label,
            confidence: 0.99,
          }));
        extractionSteps.push(
          `Variant | Resolution | Matched ${variantRes.matchedVariants.length} variant(s): ${result.stockStatus}, ${result.price.currency} ${result.price.price}`
        );
      } else if (variantRes.hasVariantPrice) {
        // Variant strategy carries prices, but matched variants are out of stock
        result.price = null;
        result.needsReview = false;
        extractionSteps.push(
          `Variant | Resolution | Matched ${variantRes.matchedVariants.length} variant(s): ${result.stockStatus}, no in-stock price`
        );
      } else {
        // Strategy tracks stock only (no variant price selector): resolve price via normal consensus
        await runConsensusPhase({
          url,
          html,
          userId,
          productId,
          finalSkipAiExtraction: session.finalSkipAiExtraction,
          anchorPrice,
          preferredMethod,
          extractionSteps
        }, result);
        // Re-assert variant stock status in case consensus / OOS guardrails need it
        result.stockStatus = variantRes.stockStatus || result.stockStatus;
      }
    } else {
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
    }

    await handleRestoreStatus(result, domainConfig, !!overrideConfig, challenge, extractionSteps);

    // --- Phase 6: AI Verification ---
    if (!variantRes) {
      await runVerificationPhase({
        url,
        html,
        userId,
        productId,
        finalSkipAiVerification: session.finalSkipAiVerification,
        extractionSteps
      }, result);
    }

    result.html = html;
    result.extractionSteps = extractionSteps;

    const isOosOrPreOrderSuccess = !result.price && 
      (result.stockStatus === 'out_of_stock' || result.stockStatus === 'pre_order' || result.stockStatus === 'not_available');

    // Record why, while the reasons are still in scope. Callers turn this into
    // something a user can act on instead of a flat "could not extract price".
    if (!result.price && !isOosOrPreOrderSuccess && !result.failureReason) {
      if (challenge) {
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

    const finalMsg = result.price
      ? `Success | ${session.domain}: ${result.price.currency} ${result.price.price} (${result.selectedMethod})`
      : isOosOrPreOrderSuccess
        ? `Success | ${session.domain}: Out of Stock / Pre-Order (${result.stockStatus})`
        : `Failed | ${session.domain}: No price found (${result.failureReason})`;

    logger.info(`Extraction | ${finalMsg}`, 'Extraction', {
      trace: extractionSteps,
      product_url: url,
      retailer_domain: session.domain,
      product_id: productId,
      requestId
    });
  } catch (error) {
    if (error instanceof PageNotAvailableError) {
      extractionSteps.push(`Scraper | Block | Page no longer exists (${error.reason})`);
      result.stockStatus = 'not_available';
      result.failureReason = 'page_unavailable';
      result.unavailableReason = error.reason;
      logger.warn(`Product | Scrape Failed | Page Gone | ${url}`, 'Scraper', { product_id: productId, requestId });
    } else {
      // A transport failure is not evidence about the product. Classify it so a
      // refresh can count it separately and leave the product's status alone,
      // rather than the previous behaviour of silently returning 'unknown'.
      result.unavailableReason = classifyTransportError(error);
      if (result.unavailableReason === 'remote_scraper_failure' || (error instanceof Error && error.message.includes('Browser Scraper'))) {
        result.failureReason = 'browser_scraper_failed';
        result.failureDetail = error instanceof Error ? error.message : String(error);
      }
      logger.error(`Product | Scrape Failed | ${url} (${result.unavailableReason})`, 'Scraper', { product_id: productId, error, requestId });
    }
    result.extractionSteps = extractionSteps;
  } finally {
    // Nullify Cheerio references to ensure garbage collection of DOM elements
    $ = null;
  }
  return result;
}

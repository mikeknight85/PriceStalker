import { log } from '../utils/logger.js';
import { performHumanLikeActions } from '../core/Actions.js';
import type { BrowserSession, ScrapeOptions, ScrapeResult, ScraperPage } from '../types.js';
import { errorMessage } from '../types.js';
import { parseUserAgent, buildUserAgentMetadata, legacyPlatformFor } from '../utils/userAgent.js';
import { applyAdblockerIfEnabled } from '../core/SessionManager.js';
import { buildChallengePattern, isCloudflareTurnstileWall, looksLikeChallenge } from '../utils/challenge.js';
import { cfClearanceJar, normalizeAcceptLanguage } from '../utils/clearanceJar.js';
import { allocateScrapeBudget, createBudgetClock, CHALLENGE_POLL_INTERVAL_MS } from '../utils/budget.js';
import { waitForChallengeToClear } from '../utils/challengeWait.js';
import { isProxyOrTimeoutError, probeProxyTunnel, ProxyTunnelError } from '../utils/proxyProbe.js';

async function readPageContent(
  page: ScraperPage,
  remainingMs: () => number,
  abortSignal?: AbortSignal,
): Promise<string | null> {
  try {
    return await page.content();
  } catch {
    // A challenge auto-redirect can navigate while reading content.
    await page.waitForLoadState('domcontentloaded', {
      timeout: Math.min(5000, Math.max(1000, remainingMs())),
    }).catch(() => null);
    if (abortSignal?.aborted) return null;
    return await page.content().catch(() => '');
  }
}

async function waitForHydration(
  page: ScraperPage,
  options: ScrapeOptions,
  preChallengeRemainingMs: () => number,
  context: { requestId?: string | number; productId?: string | number; forceDebug?: boolean },
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (options.waitForSelector) {
    if (abortSignal?.aborted) return false;
    log(`Waiting for selector: ${options.waitForSelector}`, 'DEBUG', context);
    const selectorTimeout = Math.max(1, Math.min(10000, preChallengeRemainingMs()));
    await page.waitForSelector(options.waitForSelector, { timeout: selectorTimeout });
    await performHumanLikeActions(page, context);
  }

  if (options.delay) {
    if (abortSignal?.aborted) return false;
    const delayMs = Math.max(0, Math.min(options.delay, preChallengeRemainingMs()));
    if (delayMs > 0) {
      log(`Applying delay: ${delayMs}ms (requested ${options.delay}ms)`, 'DEBUG', context);
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  return true;
}

export class ScraperService {
  /**
   * Performs the scraping operation for a given URL using the provided session and options.
   */
  static async scrape(
    url: string,
    session: BrowserSession,
    options: ScrapeOptions = {},
    abortSignal?: AbortSignal,
  ): Promise<ScrapeResult | null> {
    let page: ScraperPage | null = null;
    const context = {
      requestId: options.requestId,
      productId: options.productId,
      forceDebug: (options.debug === true || process.env.DEBUG === 'true') && process.env.DEBUG !== 'false'
    };

    try {
      if (!session.browser) throw new Error('Browser not available in session');
      
      page = await session.browser.newPage();
      await applyAdblockerIfEnabled(page).catch(err =>
        log(`Adblocker attach notice: ${errorMessage(err)}`, 'DEBUG', context)
      );

      // Debugging: Capture console and request events (filtered to reduce noise)
      if (context.forceDebug) {
        page.on('console', msg => {
          const text = msg.text();
          if (!text.includes('New Relic') && !text.includes('ERR_BLOCKED_BY_CLIENT') && !text.includes('WebGL')) {
            log(`Browser Console: ${text}`, 'DEBUG', context);
          }
        });
        page.on('requestfailed', request => {
          const errText = request.failure()?.errorText || '';
          if (!errText.includes('ERR_BLOCKED_BY_CLIENT') && !errText.includes('net::ERR_ABORTED')) {
            log(`Request Failed: ${request.url()} | ${errText}`, 'DEBUG', context);
          }
        });
        page.on('response', response => {
          if (response.status() >= 400 && response.status() !== 404 && response.status() !== 401 && response.status() !== 403) {
            log(`HTTP ${response.status()}: ${response.url()}`, 'DEBUG', context);
          }
        });
      }

      // Setup abortion listener
      const onAbort = async () => {
        if (page) {
          log(`Aborting active page for ${url}`, 'WARN', context);
          await page.close().catch(error => log(`Error closing aborted page: ${errorMessage(error)}`, 'DEBUG', context));
          page = null;
        }
      };
      
      if (abortSignal) {
        abortSignal.addEventListener('abort', onAbort);
      }

      if (options.userAgent) {
        if (context.forceDebug) log(`Applying custom User-Agent: ${options.userAgent}`, 'DEBUG', context);
        const identity = parseUserAgent(options.userAgent);
        const metadata = buildUserAgentMetadata(identity);

        try {
          const client = await page.context().newCDPSession(page);
          await client.send('Network.setUserAgentOverride', {
            userAgent: options.userAgent,
            acceptLanguage: normalizeAcceptLanguage(options.acceptLanguage),
            platform: legacyPlatformFor(identity.platform),
            userAgentMetadata: metadata
          });
        } catch (cdpErr) {
          log(`CDP UserAgentOverride notice: ${errorMessage(cdpErr)}`, 'DEBUG', context);
        }
      }

      if (options.referrer) {
        log(`Setting referrer: ${options.referrer}`, 'DEBUG', context);
        await page.setExtraHTTPHeaders({ 'Referer': options.referrer });
      }

      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.emulateMedia({
        colorScheme: 'light',
        reducedMotion: 'no-preference',
      });

      if (abortSignal?.aborted) return null;

      // `options.timeout` is the budget for the *whole* scrape, divided between
      // navigation, the phases after it and the challenge auto-resolve loop's
      // reserved slice. See `utils/budget.ts` for why the loop gets a reserve.
      const budget = allocateScrapeBudget(options);
      const { totalBudgetMs, navigationBudgetMs, challengeReserveMs } = budget;
      const { remainingMs, preChallengeRemainingMs } = createBudgetClock(budget);

      log(
        `Navigating to ${url}... (nav ${navigationBudgetMs}ms, challenge reserve ${challengeReserveMs}ms, of ${totalBudgetMs}ms total)`,
        'DEBUG',
        context
      );
      const waitUntil =
        options.waitUntil === 'networkidle0' || options.waitUntil === 'networkidle2'
          ? 'networkidle'
          : options.waitUntil || 'domcontentloaded';

      let targetOrigin: string | null = null;
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          targetOrigin = parsed.origin;
        }
      } catch {
        targetOrigin = null;
      }

      if (targetOrigin) {
        const cachedClearance = cfClearanceJar.get(targetOrigin, session.proxyUrl, session.userAgent);
        if (cachedClearance) {
          try {
            const nowMs = Date.now();
            const existing = await page.context().cookies(targetOrigin);
            const hasValidClearance = existing.some(
              c => c.name === 'cf_clearance' && (c.expires <= 0 || c.expires * 1000 > nowMs)
            );
            if (!hasValidClearance) {
              await page.context().addCookies([cachedClearance]);
              log(`Injected cached cf_clearance for ${targetOrigin}`, 'DEBUG', context);
            }
          } catch (cookieErr) {
            log(`Failed to inject cached cf_clearance: ${errorMessage(cookieErr)}`, 'DEBUG', context);
          }
        }
      }

      await page.goto(url, {
        waitUntil,
        timeout: navigationBudgetMs,
      });
      log(`Navigation complete: ${url} (${remainingMs()}ms of budget left)`, 'DEBUG', context);

      if (abortSignal?.aborted) return null;
      await performHumanLikeActions(page, context);

      if (!(await waitForHydration(page, options, preChallengeRemainingMs, context, abortSignal))) {
        return null;
      }

      if (abortSignal?.aborted) return null;
      const initialHtml = await readPageContent(page, remainingMs, abortSignal);
      if (initialHtml === null) return null;
      let html = initialHtml;

      // Some challenge interstitials ("Are you a robot?", "Just a moment...",
      // "Pardon our interruption") auto-resolve once their JS fingerprinting
      // finishes. Give them a few chances before returning the wall page.
      //
      // Recognition is scoped to the title and a size-gated body, and the
      // vendor sensor scripts are deliberately not matched -- see
      // `utils/challenge.ts` for why a false positive here is expensive even
      // though it fails nothing. The wait and the number of attempts are
      // per-request knobs (issue #235) so a retailer that does pay this cost
      // can be tuned down instead of carrying a hardcoded tax.
      //
      // Each attempt *polls* rather than sleeping blind, returning the moment
      // the challenge goes away, and the result records whether it ever did --
      // the route logs that rather than calling every payload a success
      // (issues #256, #255).
      const challengePattern = buildChallengePattern(options.challengePatterns);
      const { interstitialRetries, interstitialWaitMs } = budget;
      const probe = {
        title: () => page?.title() ?? Promise.resolve(''),
        content: () => page?.content() ?? Promise.resolve(html),
      };

      const initialTitle = await page.title().catch(() => '');
      const challengeDetected = looksLikeChallenge(initialTitle, html, challengePattern);
      let challengeUnresolved = challengeDetected;

      // Generic cold-origin warm-up: some retailers (e.g. Kasada + Akamai)
      // reject direct deep-links on a fresh session until the origin has been
      // visited to mint session cookies. Only runs once per origin per session
      // and only when a challenge/wall is actually detected (skip for
      // Cloudflare Turnstile so we don't abort its live handshake).
      if (challengeDetected && interstitialRetries > 0 && !isCloudflareTurnstileWall(initialTitle, html)) {
        const origin = targetOrigin;

        if (origin && !session.warmedOrigins.has(origin) && remainingMs() >= 10000) {
          session.warmedOrigins.add(origin);
          const warmupBudgetMs = Math.min(15000, Math.max(5000, remainingMs() - 5000));
          log(`Cold-origin warm-up triggered for ${origin} (budget ${warmupBudgetMs}ms)...`, 'INFO', context);
          try {
            await page.goto(`${origin}/`, { waitUntil: 'networkidle', timeout: warmupBudgetMs }).catch(() => null);
            if (abortSignal?.aborted) return null;
            const retryNavMs = Math.min(navigationBudgetMs, Math.max(3000, remainingMs() - 2000));
            await page.setExtraHTTPHeaders({ Referer: `${origin}/` });
            await page.goto(url, {
              waitUntil,
              timeout: retryNavMs,
            });
            if (abortSignal?.aborted) return null;
            await performHumanLikeActions(page, context);
            if (!(await waitForHydration(page, options, preChallengeRemainingMs, context, abortSignal))) {
              return null;
            }
            const warmedHtml = await readPageContent(page, remainingMs, abortSignal);
            if (warmedHtml === null) return null;
            html = warmedHtml;
            const warmedTitle = await page.title().catch(() => '');
            challengeUnresolved = looksLikeChallenge(warmedTitle, html, challengePattern);
            if (!challengeUnresolved) {
              log(`Cold-origin warm-up resolved wall for ${url} (${html.length} bytes)`, 'INFO', context);
            }
          } catch (warmupErr) {
            log(`Cold-origin warm-up failed for ${origin}: ${errorMessage(warmupErr)}`, 'WARN', context);
          }
        }
      }

      for (let attempt = 1; challengeUnresolved && attempt <= interstitialRetries; attempt++) {
        const waitMs = Math.min(interstitialWaitMs, remainingMs());
        if (waitMs < CHALLENGE_POLL_INTERVAL_MS) {
          log(`Challenge interstitial detected but the scrape budget is spent; returning the page as-is`, 'WARN', context);
          break;
        }

        log(`Challenge interstitial detected, waiting up to ${waitMs}ms for auto-resolve (${attempt}/${interstitialRetries})...`, 'INFO', context);
        const outcome = await waitForChallengeToClear(probe, {
          budgetMs: waitMs,
          pattern: challengePattern,
          isAborted: () => abortSignal?.aborted === true,
        });
        if (outcome.html !== null) html = outcome.html;
        if (outcome.aborted) return null;

        if (outcome.cleared) {
          challengeUnresolved = false;
          log(`Challenge interstitial cleared after ${outcome.waitedMs}ms (attempt ${attempt}/${interstitialRetries})`, 'INFO', context);
          break;
        }

        // A round of synthetic input between waits: the behavioural vendors
        // score the absence of input, so an idle page can sit on the wall
        // indefinitely. Skipped when there is no budget left to use it in.
        if (remainingMs() <= CHALLENGE_POLL_INTERVAL_MS) break;
        await performHumanLikeActions(page, context);
        if (abortSignal?.aborted) return null;
        const retryTitle = await page.title().catch(() => '');
        // A read across the navigation a resolving challenge performs rejects;
        // that is not a reason to fail a scrape that has HTML already.
        const refreshed = await page.content().catch(() => null);
        if (refreshed !== null) html = refreshed;
        if (!looksLikeChallenge(retryTitle, html, challengePattern)) {
          challengeUnresolved = false;
          log(`Challenge interstitial cleared after synthetic input (attempt ${attempt}/${interstitialRetries})`, 'INFO', context);
        }
      }

      if (challengeUnresolved) {
        if (targetOrigin) {
          cfClearanceJar.delete(targetOrigin, session.proxyUrl, session.userAgent);
        }
        const why =
          interstitialRetries === 0
            ? 'auto-resolve is disabled for this request'
            : `unresolved after ${interstitialRetries} attempt(s)`;
        log(`Challenge interstitial ${why}; returning the wall page (${html.length} bytes)`, 'WARN', context);
      } else if (targetOrigin) {
        try {
          const originsToCheck = new Set<string>([targetOrigin]);
          try {
            const finalParsed = new URL(page.url());
            if (finalParsed.protocol === 'http:' || finalParsed.protocol === 'https:') {
              originsToCheck.add(finalParsed.origin);
            }
          } catch {
            // Keep targetOrigin only if page.url() is non-HTTP (e.g. about:blank).
          }
          const cookies = await page.context().cookies([...originsToCheck]);
          const cfCookie = cookies.find(c => c.name === 'cf_clearance');
          if (cfCookie) {
            for (const origin of originsToCheck) {
              cfClearanceJar.set(origin, session.proxyUrl, session.userAgent, cfCookie);
            }
          }
        } catch (cookieErr) {
          log(`Failed to cache cf_clearance: ${errorMessage(cookieErr)}`, 'DEBUG', context);
        }
      }

      let screenshotBase64 = null;

      if (options.captureScreenshot) {
        log(`Capturing screenshot for ${url}`, 'DEBUG', context);
        const buf = await page.screenshot({ type: 'png', fullPage: false });
        screenshotBase64 = buf.toString('base64');
      }

      return { html, screenshotBase64, challengeDetected, challengeUnresolved };

    } catch (error) {
      if (!abortSignal?.aborted) {
        const errMsg = errorMessage(error);
        if (options.proxyUrl && isProxyOrTimeoutError(errMsg)) {
          let targetHost = 'example.com';
          let targetPort = 443;
          try {
            const parsedTarget = new URL(url);
            targetHost = parsedTarget.hostname || targetHost;
            targetPort = parsedTarget.port
              ? parseInt(parsedTarget.port, 10)
              : parsedTarget.protocol === 'http:'
                ? 80
                : 443;
          } catch {
            // Keep default host/port if URL parsing fails
          }
          const probe = await probeProxyTunnel(options.proxyUrl, targetHost, targetPort, 3000);
          if (!probe.ok) {
            const proxyErrMsg = `${probe.error || 'Proxy tunnel check failed'} (during: ${errMsg})`;
            log(`Proxy Tunnel Error: ${proxyErrMsg}`, 'ERROR', context);
            throw new ProxyTunnelError(proxyErrMsg, probe.code ?? 'PROXY_TIMEOUT', probe.stage);
          }
        }
        log(`Scrape Internal Error: ${errMsg}`, 'ERROR', {
          ...context,
          metadata: { stack: error instanceof Error ? error.stack : undefined },
        });
      }
      throw error;
    } finally {
      if (page) {
        await page.close().catch(error => log(`Failed to close page: ${errorMessage(error)}`, 'DEBUG', context));
      }
    }
  }
}

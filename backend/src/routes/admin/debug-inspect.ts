import { Router, Response } from 'express';
import axios from 'axios';
import { AuthRequest } from '../../middleware/auth';
import { requireScope } from '../../middleware/scope';
import { SCOPE_ADMIN_WRITE } from '../../services/domain/token/scopes';
import { systemService } from '../../services/domain/system';
import { retailerService } from '../../services/domain/retailer';
import {
  diagnoseSelectors,
  evaluateCachedHtml,
  evaluateSingleSelectorServerSide,
  scrapeProductWithVoting,
} from '../../services/scraper';
import { resolveUserAgent } from '../../services/scraper/transport/headers';
import type { RetailerConfig } from '../../models';
import type { SelectorDiagnosticCategory, SelectorDiagnosticEntry } from '../../types/scraper';
import {
  badRequest,
  MAX_SELECTOR_LENGTH,
  readSelectorLists,
  SELECTOR_FIELD_BY_CATEGORY,
} from '../../types/selector-fields';
import { readVariantTarget } from '../../types/variants';
import { regionalMappingCache } from '../../utils/cache';
import { logger } from '../../utils/system/logger';
import { asyncHandler } from '../../utils/system/route-helpers';
import { assertUrlIsSafe } from '../../utils/system/url-safety';

/**
 * The Scrape Inspector (issue #376), the page behind Admin -> Debug.
 *
 * Apart from `/debug/extract`, which the MCP tools use and whose response is
 * theirs. These answers contain the stored retailer config, so a token needs
 * `admin:write`; `mcp:extract` alone is not enough.
 */
const router = Router();
router.use(['/inspect', '/evaluate'], requireScope(SCOPE_ADMIN_WRITE));

const ENGINES = ['standard', 'impersonated', 'browser', 'plain'] as const;
type Engine = (typeof ENGINES)[number];

const PLAIN_MAX_BYTES = 20 * 1024 * 1024;
const PLAIN_MAX_REDIRECTS = 5;

async function assertEnabled(): Promise<void> {
  const { debug_page_enabled: enabled } = await systemService.getSettings() as { debug_page_enabled?: unknown };
  if (enabled !== 'true' && enabled !== true) {
    throw Object.assign(new Error('Debug page is currently disabled in system settings.'), { statusCode: 403 });
  }
}

/** How this one page is to be fetched. Undefined: as the retailer is configured. */
function readFetchOverride(value: unknown): { engine: Engine; config: Partial<RetailerConfig> } | undefined {
  if (value === undefined || value === null) return undefined;
  const { engine: name, use_proxy_http, use_proxy_browser, user_agent } = value as Record<string, unknown>;
  const engine = ENGINES.find(e => e === name);
  if (!engine) throw badRequest('Choose a scrape engine.');
  if (user_agent !== undefined && user_agent !== null && (typeof user_agent !== 'string' || user_agent.length > 1000 || /[\r\n]/.test(user_agent))) {
    throw badRequest('The User-Agent is not valid.');
  }
  return {
    engine,
    config: {
      use_browser_scraper: engine === 'browser',
      use_impersonated_http: engine === 'impersonated',
      use_proxy_http: use_proxy_http === true,
      use_proxy_browser: use_proxy_browser === true,
      use_proxy: use_proxy_http === true || use_proxy_browser === true,
      user_agent: user_agent || undefined,
    },
  };
}

/** One plain request without any fallback, to see what the shop sends to it. Error pages are returned as well. */
async function fetchPlain(url: string, userAgent?: string): Promise<{ html: string; status: number }> {
  let target = url;
  for (let hop = 0; hop <= PLAIN_MAX_REDIRECTS; hop++) {
    await assertUrlIsSafe(target, { policy: 'block-all-private' });
    const response = await axios.get<string>(target, {
      headers: { 'User-Agent': await resolveUserAgent(userAgent) },
      timeout: 15_000,
      maxRedirects: 0,
      maxContentLength: PLAIN_MAX_BYTES,
      responseType: 'text',
      transformResponse: data => data,
      validateStatus: () => true,
    });
    const location: unknown = response.headers.location;
    if (response.status < 300 || response.status >= 400 || typeof location !== 'string') {
      return { html: response.data || '', status: response.status };
    }
    target = new URL(location, target).toString();
  }
  throw badRequest('The page redirects too often.');
}

router.post('/inspect', asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { productId } = body;
  if (!body.url || typeof body.url !== 'string') throw badRequest('URL is required');
  const url = body.url.trim();
  await assertEnabled();
  await assertUrlIsSafe(url, { policy: 'block-all-private' });
  const variantTarget = readVariantTarget(body);
  const override = readFetchOverride(body.fetch);

  let page: Record<string, unknown> & { html?: string };
  let selectorDiagnostics: SelectorDiagnosticEntry[] = [];
  let debugSessionId: string | null = null;
  let storedConfig = await retailerService.getRetailerForUrl(url);

  if (override?.engine === 'plain') {
    let answer: Awaited<ReturnType<typeof fetchPlain>>;
    try {
      answer = await fetchPlain(url, override.config.user_agent ?? undefined);
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode) throw error;
      throw Object.assign(new Error(`The plain request failed: ${(error as Error).message}`), { statusCode: 422 });
    }
    const { html, status } = answer;
    const blocked = status >= 400
      ? { failureReason: 'page_unavailable' as const, failureDetail: `HTTP ${status}` }
      : undefined;
    const evaluated = await evaluateCachedHtml({ html, url, storedConfig, variantTarget, blocked });
    page = {
      ...evaluated,
      html,
      fromCache: undefined,
      extractionSteps: [`Request | Plain HTTP | HTTP ${status}, ${html.length} chars, no fallback`, ...(evaluated.extractionSteps ?? []).slice(1)],
    };
    selectorDiagnostics = evaluated.selectorDiagnostics;
    if (html) debugSessionId = systemService.cacheInspectedPage({ url, html, variantTarget, blocked });
  } else {
    // An override replaces the stored config in the scraper, so it has to carry
    // the retailer's own rules along. A re-map waiting for the next check is not
    // something a test may trigger.
    const config = override && { ...storedConfig, ...override.config, re_auto_map: false };
    const result = await scrapeProductWithVoting(
      url, undefined, undefined, undefined, false, true, config,
      Number.isInteger(productId) ? productId as number : undefined, variantTarget, undefined, undefined,
      // An inspection never spends credits of a price source (issue #352).
      { mode: 'stored' }
    );
    page = { ...result };
    // Read again: the scrape itself may have learned something about the retailer.
    storedConfig = await retailerService.getRetailerForUrl(url);

    if (result.html) {
      // A price API may have answered for a page that was not read. The page
      // itself is still blocked for anything tried on it afterwards.
      const isAnsweredByApi = !!result.priceSourceOnly && !!result.unavailableReason;
      const failureReason = !isAnsweredByApi ? result.failureReason
        : result.unavailableReason === 'browser_scraper_disabled' ? 'browser_scraper_disabled' : 'bot_challenge';
      const isBlocked = (isAnsweredByApi || !result.price)
        && ['bot_challenge', 'site_maintenance', 'browser_scraper_disabled'].includes(failureReason ?? '');
      debugSessionId = systemService.cacheInspectedPage({
        url, html: result.html, variantTarget,
        blocked: isBlocked
          ? { failureReason, failureDetail: result.failureDetail, unavailableReason: result.unavailableReason }
          : undefined,
      });
      try {
        selectorDiagnostics = await diagnoseSelectors({ html: result.html, url, effectiveConfig: storedConfig, storedConfig, result });
      } catch (error) {
        // The scrape result is worth showing without the audit.
        logger.warn('Admin | Debug Inspect | Could not audit the selectors', 'Debug', { error });
      }
    }
  }

  res.json({
    ...page,
    debugFileUrl: page.html ? systemService.saveDebugHtml(url, page.html) : null,
    debugSessionId,
    selectorDiagnostics,
    resolvedDomain: storedConfig?.domain ?? await regionalMappingCache.getLookupDomain(url),
    storedConfig,
  });
}, 'Admin | Debug Inspect', 'Debug', 'Failed to inspect the page'));

/**
 * Tries one selector, or a draft of the retailer's selector lists, on a page
 * `/inspect` fetched. Only that page: no HTML or address from the request.
 */
router.post('/evaluate', asyncHandler(async (req: AuthRequest, res: Response) => {
  const { debugSessionId, selector, category = 'price', config } = (req.body ?? {}) as Record<string, unknown>;
  await assertEnabled();

  const page = typeof debugSessionId === 'string' ? systemService.getInspectedPage(debugSessionId) : null;
  if (!page) throw badRequest('The fetched page is no longer in memory. Inspect it again.');
  const draft = readSelectorLists(config);
  const storedConfig = await retailerService.getRetailerForUrl(page.url);

  if (selector === undefined) {
    res.json(await evaluateCachedHtml({ ...page, storedConfig, draft }));
    return;
  }

  if (typeof selector !== 'string' || !selector.trim()) throw badRequest('Enter a selector to test.');
  if (selector.length > MAX_SELECTOR_LENGTH) throw badRequest(`The selector is longer than ${MAX_SELECTOR_LENGTH} characters.`);
  if (typeof category !== 'string' || !Object.hasOwn(SELECTOR_FIELD_BY_CATEGORY, category)) throw badRequest('Unknown selector category.');
  res.json(await evaluateSingleSelectorServerSide({
    html: page.html,
    url: page.url,
    selector,
    category: category as SelectorDiagnosticCategory,
    effectiveConfig: { ...storedConfig, ...draft },
  }));
}, 'Admin | Debug Evaluate', 'Debug', 'Failed to evaluate the page'));

export default router;

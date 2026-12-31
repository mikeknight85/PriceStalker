import axios from 'axios';
import { load, CheerioAPI } from 'cheerio';
import { ExtractionCandidate } from '../../types/scraper';
import { RetailerConfig } from '../../models';
import { assertUrlIsSafe } from '../../utils/system/url-safety';
import { detectBotChallenge } from './transport';

export interface DebugHtmlResult {
  html: string;
  truncated: boolean;
  originalLength: number;
}

export interface ImageDiagnostic {
  url: string;
  method?: string;
  httpStatus: number | null;
  contentType: string | null;
  ok: boolean;
  error?: string;
}

export interface AppliedConfigSummary {
  domain?: string;
  status?: string | null;
  use_browser_scraper?: boolean;
  use_proxy?: boolean;
  use_proxy_http?: boolean | null;
  use_proxy_browser?: boolean | null;
  price_selectors?: string[];
  deal_price_selectors?: string[];
  original_price_selectors?: string[];
  member_price_selectors?: string[];
  image_selectors?: string[];
  exclusion_selectors?: string[];
  jsonld_price_key?: string | null;
  jsonld_image_key?: string | null;
}

const DEFAULT_HTML_MAX_CHARS = 100_000;
const DEFAULT_IMAGE_PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_MAX_IMAGE_PROBES = 5;

/**
 * Formats HTML for debug_extract responses: optionally strips noisy tags
 * (keeping application/ld+json intact), breaks minified single-line tags
 * onto separate lines, and caps output length.
 */
export function formatDebugHtml(
  rawHtml: string,
  options: { stripNoise?: boolean; maxChars?: number } = {}
): DebugHtmlResult {
  if (!rawHtml) {
    return { html: '', truncated: false, originalLength: 0 };
  }

  const originalLength = rawHtml.length;
  const stripNoise = options.stripNoise !== false;
  const maxChars = options.maxChars === undefined ? DEFAULT_HTML_MAX_CHARS : options.maxChars;

  let formatted = rawHtml;
  if (stripNoise) {
    // Strip <script> tags except application/ld+json (including charset params or unquoted), plus <style>, <svg>, <noscript>
    formatted = formatted
      .replace(/<script\b(?![^>]*type\s*=\s*["']?application\/ld\+json(?:\s*;[^"']*)?["']?)[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
      .replace(/>\s*</g, '>\n<')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  if (maxChars > 0 && formatted.length > maxChars) {
    return {
      html: `${formatted.slice(0, maxChars)}\n<!-- [Truncated at ${maxChars} chars; original ${originalLength} chars] -->`,
      truncated: true,
      originalLength
    };
  }

  return {
    html: formatted,
    truncated: false,
    originalLength
  };
}

/**
 * Probes imageUrl and top imageCandidates with a bounded HEAD (falling back
 * to Range: bytes=0-0 GET on 403/405/501) after SSRF validation.
 * Only intended for /api/admin/debug/extract, never production scrapes.
 */
export async function probeDebugImages(
  imageUrl: string | null | undefined,
  imageCandidates: ExtractionCandidate[] | undefined,
  options: { timeoutMs?: number; maxCandidates?: number; userAgent?: string } = {}
): Promise<ImageDiagnostic[]> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_PROBE_TIMEOUT_MS;
  const maxCandidates = options.maxCandidates ?? DEFAULT_MAX_IMAGE_PROBES;

  const targets: Array<{ url: string; method?: string }> = [];
  const seen = new Set<string>();

  const addTarget = (url: unknown, method?: string) => {
    if (typeof url !== 'string' || !url.trim()) return;
    const normalized = url.trim();
    if (seen.has(normalized)) return;
    seen.add(normalized);
    targets.push({ url: normalized, method });
  };

  addTarget(imageUrl, 'selected');
  if (Array.isArray(imageCandidates)) {
    for (const candidate of imageCandidates) {
      if (targets.length >= maxCandidates) break;
      addTarget(candidate?.value, candidate?.method);
    }
  }

  if (targets.length === 0) return [];

  const headers: Record<string, string> = {
    Accept: 'image/*,*/*;q=0.8'
  };
  if (options.userAgent) {
    headers['User-Agent'] = options.userAgent;
  }

  const MAX_REDIRECT_HOPS = 3;

  const requestWithSafeRedirects = async (
    initialUrl: string,
    method: 'head' | 'get',
    extraHeaders: Record<string, string> = {}
  ) => {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      await assertUrlIsSafe(currentUrl, { policy: 'block-all-private' });

      const resp = method === 'head'
        ? await axios.head(currentUrl, {
            timeout: timeoutMs,
            maxRedirects: 0,
            headers: { ...headers, ...extraHeaders },
            validateStatus: () => true
          })
        : await axios.get(currentUrl, {
            timeout: timeoutMs,
            maxRedirects: 0,
            responseType: 'stream',
            headers: { ...headers, ...extraHeaders },
            validateStatus: () => true
          });

      if (method === 'get' && resp.data && typeof (resp.data as { destroy?: () => void }).destroy === 'function') {
        (resp.data as { destroy: () => void }).destroy();
      }

      const isRedirect = resp.status >= 300 && resp.status < 400;
      const location = resp.headers?.location;
      if (isRedirect && typeof location === 'string' && location.trim() && hop < MAX_REDIRECT_HOPS) {
        currentUrl = new URL(location.trim(), currentUrl).toString();
        continue;
      }

      return resp;
    }
    throw new Error('Too many redirects');
  };

  const settled = await Promise.allSettled(
    targets.slice(0, maxCandidates).map(async (target): Promise<ImageDiagnostic> => {
      try {
        let resp = await requestWithSafeRedirects(target.url, 'head');

        if (resp.status === 403 || resp.status === 405 || resp.status === 501) {
          resp = await requestWithSafeRedirects(target.url, 'get', { Range: 'bytes=0-0' });
        }

        const rawContentType = resp.headers?.['content-type'];
        const contentType = typeof rawContentType === 'string'
          ? rawContentType.split(';')[0].trim().toLowerCase()
          : null;
        const ok = resp.status >= 200 && resp.status < 300 && !!contentType && contentType.startsWith('image/');

        return {
          url: target.url,
          method: target.method,
          httpStatus: resp.status,
          contentType,
          ok
        };
      } catch (err: unknown) {
        return {
          url: target.url,
          method: target.method,
          httpStatus: null,
          contentType: null,
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        };
      }
    })
  );

  return settled.map((entry, idx) => {
    if (entry.status === 'fulfilled') return entry.value;
    return {
      url: targets[idx].url,
      method: targets[idx].method,
      httpStatus: null,
      contentType: null,
      ok: false,
      error: entry.reason instanceof Error ? entry.reason.message : String(entry.reason)
    };
  });
}

/**
 * Extracts structured upstream HTTP status and challenge provider from
 * scraper failure details, extractionSteps, or a raw error response body.
 */
export function extractChallengeDiagnostics(options: {
  failureReason?: string | null;
  failureDetail?: string | null;
  extractionSteps?: string[];
  status?: number | null;
  body?: string;
}): { upstreamStatus: number | null; challengeProvider: string | null } {
  let upstreamStatus: number | null = typeof options.status === 'number' ? options.status : null;
  let challengeProvider: string | null = null;

  if (options.body) {
    try {
      const $: CheerioAPI = load(options.body);
      const detected = detectBotChallenge(options.body, $);
      if (detected) {
        challengeProvider = detected;
      }
    } catch {
      // Ignore parse errors on malformed error bodies
    }
  }

  const lines: string[] = [];
  if (options.failureDetail) lines.push(options.failureDetail);
  if (Array.isArray(options.extractionSteps)) {
    lines.push(...options.extractionSteps);
  }

  for (const line of lines) {
    if (upstreamStatus === null) {
      const statusMatch = line.match(/\bHTTP\s+(\d{3})\b/i) || line.match(/status code\s+(\d{3})\b/i);
      if (statusMatch) {
        upstreamStatus = Number(statusMatch[1]);
      }
    }

    if (!challengeProvider) {
      const stepMatch = line.match(/Request\s*\|\s*Challenge\s*\|\s*(.+?)(?:\s+served as HTTP|\s*\(|$)/i);
      if (stepMatch) {
        const candidate = stepMatch[1].trim();
        if (!/^HTTP\s+\d{3}/i.test(candidate)) {
          challengeProvider = candidate;
        }
      } else if (
        options.failureReason === 'bot_challenge' &&
        options.failureDetail &&
        line === options.failureDetail
      ) {
        const detailMatch = line.match(/^([^(:]+?)(?:\s*\(served as HTTP|\s*\(|$)/i);
        if (detailMatch) {
          const candidate = detailMatch[1].trim();
          if (candidate && !/^HTTP\s+\d{3}/i.test(candidate) && candidate.length <= 80) {
            challengeProvider = candidate;
          }
        }
      }
    }
  }

  return { upstreamStatus, challengeProvider };
}

/**
 * Returns a concise summary of the RetailerConfig used for a scrape.
 */
export function summarizeAppliedConfig(config?: Partial<RetailerConfig> | null): AppliedConfigSummary | null {
  if (!config) return null;
  return {
    domain: config.domain,
    status: config.status ?? null,
    use_browser_scraper: config.use_browser_scraper,
    use_proxy: config.use_proxy,
    use_proxy_http: config.use_proxy_http,
    use_proxy_browser: config.use_proxy_browser,
    price_selectors: config.price_selectors,
    deal_price_selectors: config.deal_price_selectors,
    original_price_selectors: config.original_price_selectors,
    member_price_selectors: config.member_price_selectors,
    image_selectors: config.image_selectors,
    exclusion_selectors: config.exclusion_selectors,
    jsonld_price_key: config.jsonld_price_key ?? null,
    jsonld_image_key: config.jsonld_image_key ?? null
  };
}

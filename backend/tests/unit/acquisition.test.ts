import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { acquireStandardHtml, BotChallengeError } from '../../src/services/scraper/acquisition/standard';
import { acquireHtml } from '../../src/services/scraper/acquisition/index';
import { PageNotAvailableError } from '../../src/services/scraper/transport/errors';
import * as impitTransport from '../../src/services/scraper/transport/impit';
import type { RetailerConfig } from '../../src/models';

vi.mock('../../src/services/scraper/transport/impit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/scraper/transport/impit')>();
  return {
    ...actual,
    isImpitAvailable: vi.fn().mockResolvedValue(false),
    fetchImpitHtml: vi.fn(),
  };
});

// Keep real AxiosError / AxiosHeaders while mocking network methods
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      get: vi.fn(),
      post: vi.fn(),
    },
    get: vi.fn(),
    post: vi.fn(),
  };
});

function httpStatusError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() };
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    config,
    undefined,
    {
      status,
      statusText: status === 410 ? 'Gone' : status === 403 ? 'Forbidden' : 'Not Found',
      data,
      headers: {},
      config,
    }
  );
}
vi.mock('../../src/utils/cache', () => ({
  settingsCache: {
    getScraperProxy: vi.fn().mockResolvedValue('http://proxy.com:8888'),
    getHttpProxyAll: vi.fn().mockResolvedValue(false),
    getRemoteScraperProxy: vi.fn().mockResolvedValue('http://proxy.com:8888'),
    get: vi.fn().mockResolvedValue('45000'),
    getDefaultUserAgent: vi.fn().mockResolvedValue('Mozilla/5.0 Mock UA'),
    isBrowserScraperOff: vi.fn().mockResolvedValue(false),
    getRemoteScraperUrl: vi.fn().mockResolvedValue('http://scraper:5100'),
    getDefaultReferrer: vi.fn().mockResolvedValue(null),
    getGenericChallengePhrases: vi.fn().mockResolvedValue(['pardon our interruption', 'security check']),
    getBrowserDelay: vi.fn().mockResolvedValue(3000),
    getBrowserTimeout: vi.fn().mockResolvedValue(60000),
  }
}));

describe('acquireStandardHtml Unit Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should successfully fetch HTML without proxy', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Test HTML</html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const html = await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(html).toBe('<html>Test HTML</html>');
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(steps).toContain('Request | HTTP | UA: Yes | Proxy: No');
  });

  it('should fall back to no-proxy if proxy request fails with proxy error', async () => {
    // First call (with proxy) fails with ECONNREFUSED/proxy error
    // Second call (without proxy) succeeds
    const error: Error & { code?: string; config?: { httpsAgent: object } } = new Error('Proxy connection refused');
    error.code = 'ECONNREFUSED';
    error.config = { httpsAgent: {} }; // simulate having proxy agent

    vi.mocked(axios.get)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce({
        status: 200,
        data: '<html>Fallback Success</html>',
        request: { res: { responseUrl: 'http://example.com/product' } }
      });

    const steps: string[] = [];
    const domainConfig = { use_proxy: true } as unknown as RetailerConfig;

    const html = await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(html).toBe('<html>Fallback Success</html>');
    expect(axios.get).toHaveBeenCalledTimes(2);
    expect(steps).toContain('Request | Proxy Fallback | Proxy failed (ECONNREFUSED). Retrying without proxy.');
  });

  it('should throw BotChallengeError when axios hits ERR_FR_TOO_MANY_REDIRECTS', async () => {
    const error: Error & { code?: string } = new Error('Maximum number of redirects exceeded');
    error.code = 'ERR_FR_TOO_MANY_REDIRECTS';

    vi.mocked(axios.get).mockRejectedValue(error);

    const steps: string[] = [];
    await expect(acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow('Redirect Loop (Queue-it / Anti-Bot Challenge)');

    expect(steps.some(s => s.includes('Redirect Loop'))).toBe(true);
  });

  it('should use proxy when use_proxy_http is true', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Proxied HTML</html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const domainConfig = { use_proxy_http: true, use_proxy_browser: false } as unknown as RetailerConfig;

    await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(steps.some(s => s.includes('Request | Proxy | Using:'))).toBe(true);
    expect(steps).toContain('Request | HTTP | UA: Yes | Proxy: Yes');
  });

  it('should NOT use proxy when only use_proxy_browser is true', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Direct HTML</html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const domainConfig = { use_proxy_http: false, use_proxy_browser: true } as unknown as RetailerConfig;

    await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(steps.some(s => s.includes('Request | Proxy | Using:'))).toBe(false);
    expect(steps).toContain('Request | HTTP | UA: Yes | Proxy: No');
  });

  it('should use proxy for standard HTTP when http_proxy_all is true and retailer is system default', async () => {
    const { settingsCache } = await import('../../src/utils/cache');
    vi.mocked(settingsCache.getHttpProxyAll).mockResolvedValueOnce(true);

    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Globally Proxied HTML</html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const domainConfig = { use_proxy_http: null, use_proxy_browser: null } as unknown as RetailerConfig;

    await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(steps.some(s => s.includes('Request | Proxy | Using:'))).toBe(true);
    expect(steps).toContain('Request | HTTP | UA: Yes | Proxy: Yes');
  });

  it('should bypass proxy when use_proxy_http is false even if http_proxy_all is true', async () => {
    const { settingsCache } = await import('../../src/utils/cache');
    vi.mocked(settingsCache.getHttpProxyAll).mockResolvedValueOnce(true);

    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Bypassed Proxy HTML</html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const domainConfig = { use_proxy_http: false, use_proxy_browser: false } as unknown as RetailerConfig;

    await acquireStandardHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(steps.some(s => s.includes('Request | Proxy | Using:'))).toBe(false);
    expect(steps).toContain('Request | HTTP | UA: Yes | Proxy: No');
  });
});

describe('acquireHtml Soft-404 Heuristics Unit Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should successfully pass validation on normal product HTML', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>My Product</title></head><body><div class="price">$199</div></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('My Product');
    expect(result.challengeReason).toBeNull();
  });

  it('should throw PageNotAvailableError when page title contains "product not found"', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Error: Product Not Found | My Store</title></head><body></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    await expect(acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow(PageNotAvailableError);

    expect(steps).toContain('Soft-404 | Title match: "error: product not found | my store" contains "product not found"');
  });

  it('should throw PageNotAvailableError when robots meta contains "noindex"', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Some Page</title><meta name="robots" content="noindex, follow"></head><body></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    await expect(acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow(PageNotAvailableError);

    expect(steps).toContain('Soft-404 | Robots meta tag contains noindex: "noindex, follow"');
  });

  it('should not throw PageNotAvailableError when robots meta contains "noindex" but page has product metadata', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Some Page</title><meta name="robots" content="noindex, follow"><meta itemprop="lowPrice" content="199"></head><body></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('Some Page');
    expect(steps).toContain('Soft-404 | Robots meta has noindex but page has valid product/price metadata. Skipping robots check.');
  });

  it('should throw PageNotAvailableError when common error CSS selector is present', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Some Title</title></head><body><div class="product-not-found">This item is no longer available.</div></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    await expect(acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow(PageNotAvailableError);

    expect(steps).toContain('Soft-404 | Found error selector: ".product-not-found"');
  });

  it('should throw PageNotAvailableError when redirected to root page (soft-404)', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Home Page</html>',
      request: { res: { responseUrl: 'http://example.com/' } }
    });

    const steps: string[] = [];
    await expect(acquireHtml({
      url: 'http://example.com/product-really-long-path',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow(PageNotAvailableError);
  });

  it('should throw PageNotAvailableError when redirected to an error/search page (soft-404)', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html>Error Page</html>',
      request: { res: { responseUrl: 'http://example.com/not-found' } }
    });

    const steps: string[] = [];
    await expect(acquireHtml({
      url: 'http://example.com/product-really-long-path',
      domain: 'example.com',
      extractionSteps: steps
    })).rejects.toThrow(PageNotAvailableError);
  });
});

describe('acquireHtml browser scraper fallback prevention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should not fall back to standard HTTP when browser scraper fails for a required retailer', async () => {
    vi.mocked(axios.post).mockRejectedValue(new Error('Browser Scraper failed (500): Navigation timeout of 45000ms exceeded'));

    const steps: string[] = [];
    const domainConfig = { use_browser_scraper: true } as unknown as RetailerConfig;

    await expect(acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    })).rejects.toThrow('Browser Scraper failed');

    // axios.get (plain HTTP) must NEVER have been called
    expect(axios.get).not.toHaveBeenCalled();
    expect(steps.some(s => s.startsWith('Scraper | Remote | Failed:'))).toBe(true);
  });

  // The browser scraper is optional. A retailer flagged `use_browser_scraper`
  // on an install that has no `remote_scraper_url` must still be scraped over
  // HTTP: hard-failing instead pinned such a domain to a path that cannot run,
  // because nothing ever clears the flag. See `acquireRemoteHtml`.
  it('falls back to standard HTTP when no remote scraper URL is configured', async () => {
    const { settingsCache } = await import('../../src/utils/cache');
    vi.mocked(settingsCache.getRemoteScraperUrl).mockResolvedValue(null);

    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Still Scraped</title></head><body><div class="price">$10</div></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const domainConfig = { use_browser_scraper: true } as unknown as RetailerConfig;

    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    expect(result.html).toContain('Still Scraped');
    expect(result.challengeReason).toBeNull();
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
    expect(steps).toContain('Scraper | Remote | URL not configured, falling back to HTTP');

    vi.mocked(settingsCache.getRemoteScraperUrl).mockResolvedValue('http://scraper:5100');
  });
});

describe('acquireHtml does not learn use_browser_scraper from a failed fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A fallback that produced nothing is not evidence that the browser is what
  // the domain needs -- most often it produced nothing because there is no
  // remote scraper to produce it. Persisting the flag on that non-evidence made
  // `maintenance.ts` auto-create a config, after which HTTP was skipped,
  // Attempt 3 was gated off by the now-existing config, and the domain never
  // recovered from a transient 403.
  it('leaves learnedFlags empty when the browser fallback produces nothing', async () => {
    const { settingsCache } = await import('../../src/utils/cache');
    vi.mocked(settingsCache.getRemoteScraperUrl).mockResolvedValue(null);

    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.challengeReason).toBe('Akamai Access Denied');
    expect(result.learnedFlags).toEqual({});
    expect(result.learnedFlags?.use_browser_scraper).toBeUndefined();

    vi.mocked(settingsCache.getRemoteScraperUrl).mockResolvedValue('http://scraper:5100');
  });

  it('still learns use_browser_scraper when the fallback actually succeeds', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: { html: '<html><head><title>Real Product</title></head><body><div class="price">$42</div></body></html>' }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('Real Product');
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
    expect(result.usedRemoteFallback).toBe(true);
  });

  it('updates challengeReason to the browser challenge when remote fallback is also challenged', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: {
        html: '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/x"></script></body></html>'
      }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.challengeReason).toBe('Cloudflare Challenge');
    expect(result.usedRemoteFallback).toBe(true);
  });

  it('leaves learnedFlags empty when the remote fallback throws an error', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Access Denied</title></head><body>Reference #18.abc</body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } }
    });
    vi.mocked(axios.post).mockRejectedValue(new Error('Browser Scraper failed (500)'));

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.challengeReason).toBe('Akamai Access Denied');
    expect(result.learnedFlags).toEqual({});
    expect(result.learnedFlags?.use_browser_scraper).toBeUndefined();
  });
});

describe('acquireHtml decoupled proxy retry and learning loop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('retries standard HTTP with proxy when direct request hits bot challenge and learns use_proxy_http', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'))
      .mockResolvedValueOnce({
        status: 200,
        data: '<html><head><title>Clean Product Page</title></head><body><div class="price">$50</div></body></html>',
        request: { res: { responseUrl: 'http://example.com/product' } }
      });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('Clean Product Page');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_proxy_http: true });
    expect(result.usedRemoteFallback).toBe(false);
    expect(steps.some(s => s.includes('Success via HTTP Proxy. Learned use_proxy_http = true.'))).toBe(true);
  });

  it('does not learn use_proxy_http when the proxy itself failed and the request went direct', async () => {
    /*
     * `strictProxy` exists for exactly this: the proxy retry must not quietly
     * fall back to an unproxied request. Without it, a proxy that is down
     * (ECONNREFUSED, a refused tunnel) sends the retry out direct, and if that
     * direct request happens to come back clean, the engine records
     * `use_proxy_http = true` -- learning "this domain needs the HTTP proxy"
     * from a request that never touched one. Nothing ever clears that flag,
     * so the domain is pinned to a proxy it was never shown to need.
     *
     * Removing `&& !strictProxy` broke no test before this one, which is how
     * it was found: the surviving mutation, not a reading of the diff.
     */
    const proxyDown = new AxiosError('connect ECONNREFUSED 10.0.0.9:8888', 'ECONNREFUSED');
    /*
     * Driven by an implementation rather than a queue of `*Once` values.
     * `vi.clearAllMocks()` in `beforeEach` resets call records but not pending
     * `mockResolvedValueOnce` entries, so a test that queues a response its
     * subject never requests hands it to whichever test runs next. This one
     * cannot know how many times the proxied attempt is retried, so it answers
     * by call index and clears up after itself.
     */
    let call = 0;
    vi.mocked(axios.get).mockImplementation(async () => {
      call += 1;
      // Attempt 2: direct, blocked.
      if (call === 1) throw httpStatusError(403, 'Forbidden');
      // Attempt 2b: via the proxy, which is unreachable, however often it is
      // retried.
      if (call === 2) throw proxyDown;
      // The unproxied retry `strictProxy` exists to prevent. It returns a
      // perfectly good page, which is what makes the false lesson plausible.
      return {
        status: 200,
        data: '<html><head><title>Clean Product Page</title></head><body><div class="price">$50</div></body></html>',
        request: { res: { responseUrl: 'http://example.com/product' } }
      } as any;
    });

    try {
      const steps: string[] = [];
      const result = await acquireHtml({
        url: 'http://example.com/product',
        domain: 'example.com',
        extractionSteps: steps
      });

      expect(result.learnedFlags).not.toHaveProperty('use_proxy_http');
      expect(steps.some(s => s.includes('Success via HTTP Proxy'))).toBe(false);
      // And the original block is still what the caller is told about, so the
      // browser fallback stays reachable.
      expect(result.challengeReason).not.toBeNull();
    } finally {
      vi.mocked(axios.get).mockReset();
    }
  });

  it('escalates to browser fallback when HTTP proxy retry is also challenged', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'))
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));

    vi.mocked(axios.post).mockResolvedValueOnce({
      status: 200,
      data: { html: '<html><head><title>Browser Rendered Product</title></head><body><div class="price">$50</div></body></html>' }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('Browser Rendered Product');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
    expect(result.usedRemoteFallback).toBe(true);
  });

  it('does not attempt HTTP proxy retry when retailer is configured for browser scraper', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({
      status: 200,
      data: {
        html: '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/x"></script></body></html>'
      }
    });

    const steps: string[] = [];
    const domainConfig = { use_browser_scraper: true } as unknown as RetailerConfig;

    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    // Plain Axios HTTP should NEVER have been called
    expect(axios.get).not.toHaveBeenCalled();
    expect(result.challengeReason).toBe('Cloudflare Challenge');
  });

  it('does not attempt HTTP proxy retry when retailer is explicitly configured with use_proxy_http: false (Direct Only)', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));

    const steps: string[] = [];
    const domainConfig = { use_proxy_http: false, use_browser_scraper: false } as unknown as RetailerConfig;

    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: steps
    });

    // Should only have attempted direct HTTP once and NOT retried with proxy
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(steps.some(s => s.includes('Retrying with HTTP Proxy'))).toBe(false);
    expect(result.learnedFlags?.use_proxy_http).toBeUndefined();
  });

  it('retries remote browser scraper with proxy when direct remote scraper hits challenge and learns use_proxy_browser', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'))
      .mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));

    vi.mocked(axios.post)
      .mockResolvedValueOnce({
        status: 200,
        data: {
          html: '<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/x"></script></body></html>'
        }
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          html: '<html><head><title>Proxied Browser Scraper</title></head><body><div class="price">$99</div></body></html>'
        }
      });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps
    });

    expect(result.html).toContain('Proxied Browser Scraper');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true, use_proxy_browser: true });
    expect(result.usedRemoteFallback).toBe(true);
    expect(steps.some(s => s.includes('Learned use_browser_scraper = true, use_proxy_browser = true.'))).toBe(true);
  });
});

describe('bot walls disguised as HTTP 403/404/410 and soft-404s', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws BotChallengeError for HTTP 403 Forbidden', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(403, 'Forbidden'));

    await expect(acquireStandardHtml({
      url: 'https://example.com/product',
      domain: 'example.com',
      extractionSteps: []
    })).rejects.toThrow(new BotChallengeError('HTTP 403 Forbidden'));
  });

  it('throws BotChallengeError for HTTP 429 Too Many Requests so proxy/browser fallback runs', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(429, 'Too Many Requests'));
    const steps: string[] = [];

    await expect(acquireStandardHtml({
      url: 'https://www.costco.com/p/-/4000372320',
      domain: 'costco.com',
      extractionSteps: steps
    })).rejects.toThrow(new BotChallengeError('HTTP 429 Too Many Requests'));
    expect(steps).toContain('Request | Challenge | HTTP 429 Too Many Requests');
  });

  it.each([
    [
      'Akamai Access Denied on 404',
      404,
      '<html><head><title>Access Denied</title></head><body>Reference #18.abc12345</body></html>',
      'Akamai Access Denied (served as HTTP 404)',
    ],
    [
      'Akamai Behavioural Challenge on 404',
      404,
      '<html><body><div id="sec-if-cpt-container" role="main"></div></body></html>',
      'Akamai Behavioural Challenge (served as HTTP 404)',
    ],
    [
      'Cloudflare Challenge on 410',
      410,
      '<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>',
      'Cloudflare Challenge (served as HTTP 410)',
    ],
    [
      'DataDome Challenge on 404',
      404,
      '<html><body><script src="https://geo.captcha-delivery.com/c.js"></script></body></html>',
      'DataDome Challenge (served as HTTP 404)',
    ],
  ])('classifies %s as BotChallengeError rather than PageNotAvailableError', async (_label, status, body, expectedMessage) => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(status, body));

    const steps: string[] = [];
    await expect(acquireStandardHtml({
      url: 'https://www.digitec.ch/en/s1/product/item-123',
      domain: 'digitec.ch',
      extractionSteps: steps
    })).rejects.toThrow(new BotChallengeError(expectedMessage));

    expect(steps.some(s => s.includes('Request | Challenge |'))).toBe(true);
  });

  it('throws PageNotAvailableError with http_404 / http_410 when the body carries no challenge markers', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(
      httpStatusError(404, '<html><head><title>404 Not Found</title></head><body>No such product.</body></html>')
    );

    await expect(acquireStandardHtml({
      url: 'https://example.com/product',
      domain: 'example.com',
      extractionSteps: []
    })).rejects.toMatchObject({
      name: 'PageNotAvailableError',
      reason: 'http_404',
    });

    vi.mocked(axios.get).mockRejectedValueOnce(
      httpStatusError(410, { error: 'Gone' })
    );

    await expect(acquireStandardHtml({
      url: 'https://example.com/product',
      domain: 'example.com',
      extractionSteps: []
    })).rejects.toMatchObject({
      name: 'PageNotAvailableError',
      reason: 'http_410',
    });
  });

  it('routes a 404 carrying a bot wall into the browser fallback instead of declaring the product gone', async () => {
    // End-to-end invariant for commit 98c97da: Digitec's Akamai wall returned
    // HTTP 404, which used to throw PageNotAvailableError straight out of
    // acquireHtml without trying the browser fallback.
    vi.mocked(axios.get).mockRejectedValue(
      httpStatusError(404, '<html><head><title>Access Denied</title></head><body>Reference #18.abc12345</body></html>')
    );
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: { html: '<html><head><title>Sony WH-1000XM5</title></head><body><span class="price">CHF 279</span></body></html>' }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'https://www.digitec.ch/en/s1/product/sony-wh-1000xm5-123',
      domain: 'digitec.ch',
      extractionSteps: steps
    });

    expect(result.html).toContain('Sony WH-1000XM5');
    expect(result.challengeReason).toBeNull();
    expect(result.usedRemoteFallback).toBe(true);
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
    expect(steps).toContain('Scraper | Fallback | Triggered by Akamai Access Denied (served as HTTP 404)');
  });

  it('does not trigger the browser fallback on a genuine 404', async () => {
    vi.mocked(axios.get).mockRejectedValue(
      httpStatusError(404, '<html><head><title>404</title></head><body>Page removed</body></html>')
    );

    await expect(acquireHtml({
      url: 'https://example.com/removed-product',
      domain: 'example.com',
      extractionSteps: []
    })).rejects.toThrow(PageNotAvailableError);

    expect(axios.post).not.toHaveBeenCalled();
  });

  it('classifies a robot-check interstitial carrying robots=noindex as a challenge rather than a soft-404', async () => {
    // Commit e82b05b: Digitec's "Are you a robot?" interstitial ships with
    // <meta name="robots" content="noindex"> and no product metadata, so
    // running checkSoft404 before detectBotChallenge misread it as a dead page.
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><head><title>Are you a robot?</title><meta name="robots" content="noindex, nofollow"></head><body><p>Please complete the security check.</p></body></html>',
      request: { res: { responseUrl: 'https://www.digitec.ch/en/s1/product/item-123' } }
    });
    vi.mocked(axios.post).mockResolvedValue({
      status: 200,
      data: { html: '<html><head><title>Recovered Product</title></head><body><span class="price">CHF 99</span></body></html>' }
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'https://www.digitec.ch/en/s1/product/item-123',
      domain: 'digitec.ch',
      extractionSteps: steps
    });

    expect(result.html).toContain('Recovered Product');
    expect(result.usedRemoteFallback).toBe(true);
    expect(steps).toContain('Scraper | Fallback | Triggered by Robot Check Interstitial');
  });
});

describe('acquireHtml impit escalation and learning', () => {
  // `clearAllMocks` keeps implementations, so put the file-level default
  // (impit unavailable) back for the Axios-only suites that follow.
  afterAll(() => {
    vi.mocked(impitTransport.isImpitAvailable).mockReset().mockResolvedValue(false);
    vi.mocked(impitTransport.fetchImpitHtml).mockReset();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(axios.post).mockReset();
    vi.mocked(impitTransport.isImpitAvailable).mockResolvedValue(true);
  });

  it('escalates from Axios 403 to Impit direct and learns use_impersonated_http without proxy or browser', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: 200,
      body: '<html><head><title>Clean Product Page</title></head><body><div class="price" itemprop="price">$50</div></body></html>',
      finalUrl: 'http://example.com/product',
      browser: 'chrome',
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps,
    });

    expect(result.html).toContain('Clean Product Page');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_impersonated_http: true });
    expect(result.usedRemoteFallback).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
    expect(impitTransport.fetchImpitHtml).toHaveBeenCalledTimes(1);
    expect(steps.some(s => s.includes('Learned use_impersonated_http = true.'))).toBe(true);
  });

  it('escalates from blocked Impit direct to Impit with HTTP proxy and learns both flags', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
    vi.mocked(impitTransport.fetchImpitHtml)
      .mockResolvedValueOnce({
        status: 403,
        body: '<html><body>Forbidden</body></html>',
        finalUrl: 'http://example.com/product',
        browser: 'chrome',
      })
      .mockResolvedValueOnce({
        status: 200,
        body: '<html><head><title>Proxied Impit Product</title></head><body><div class="price" itemprop="price">$75</div></body></html>',
        finalUrl: 'http://example.com/product',
        browser: 'chrome',
      });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps,
    });

    expect(result.html).toContain('Proxied Impit Product');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_impersonated_http: true, use_proxy_http: true });
    expect(result.usedRemoteFallback).toBe(false);
    expect(axios.post).not.toHaveBeenCalled();
    expect(impitTransport.fetchImpitHtml).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ proxyUrl: 'http://proxy.com:8888' })
    );
  });

  it('does not learn use_proxy_http when Impit proxy retry fails with ECONNREFUSED (strictProxy)', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
    const proxyDown = Object.assign(new Error('connect ECONNREFUSED 10.0.0.9:8888'), { code: 'ECONNREFUSED' });
    let impitCall = 0;
    vi.mocked(impitTransport.fetchImpitHtml).mockImplementation(async () => {
      impitCall += 1;
      if (impitCall === 1) {
        return {
          status: 403,
          body: '<html><body>Forbidden</body></html>',
          finalUrl: 'http://example.com/product',
          browser: 'chrome',
        };
      }
      if (impitCall === 2) {
        throw proxyDown;
      }
      return {
        status: 200,
        body: '<html><head><title>Unexpected Direct</title></head></html>',
        finalUrl: 'http://example.com/product',
        browser: 'chrome',
      };
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps,
    });

    expect(result.learnedFlags).not.toHaveProperty('use_proxy_http');
    expect(result.challengeReason).not.toBeNull();
  });

  it('escalates to browser fallback when both Impit direct and Impit proxy are challenged', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
    vi.mocked(impitTransport.fetchImpitHtml)
      .mockResolvedValueOnce({
        status: 403,
        body: '<html><body>Forbidden</body></html>',
        finalUrl: 'http://example.com/product',
        browser: 'chrome',
      })
      .mockResolvedValueOnce({
        status: 403,
        body: '<html><body>Forbidden</body></html>',
        finalUrl: 'http://example.com/product',
        browser: 'chrome',
      });
    vi.mocked(axios.post).mockResolvedValueOnce({
      status: 200,
      data: { html: '<html><head><title>Browser Product</title></head><body><div class="price">$99</div></body></html>' },
    });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: steps,
    });

    expect(result.html).toContain('Browser Product');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_browser_scraper: true });
    expect(result.usedRemoteFallback).toBe(true);
  });

  it('skips Axios and fetches directly with Impit when domainConfig.use_impersonated_http is true', async () => {
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: 200,
      body: '<html><head><title>Direct Impit</title></head><body><div class="price">$30</div></body></html>',
      finalUrl: 'http://example.com/product',
      browser: 'chrome',
    });

    const domainConfig = { use_impersonated_http: true, use_browser_scraper: false } as unknown as RetailerConfig;
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: [],
    });

    expect(result.html).toContain('Direct Impit');
    expect(axios.get).not.toHaveBeenCalled();
    expect(impitTransport.fetchImpitHtml).toHaveBeenCalledTimes(1);
  });

  it('falls back to Axios when the learned Impit transport is blocked, and learns nothing from it', async () => {
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: 403,
      body: 'Forbidden',
      finalUrl: 'http://example.com/product',
      browser: 'chrome',
    });
    vi.mocked(axios.get).mockResolvedValueOnce({
      status: 200,
      data: '<html><head><title>Axios Works</title></head><body><div class="price">$30</div></body></html>',
      request: { res: { responseUrl: 'http://example.com/product' } },
    });

    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig: { use_impersonated_http: true, use_browser_scraper: false } as unknown as RetailerConfig,
      extractionSteps: [],
    });

    expect(result.html).toContain('Axios Works');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({});
    expect(impitTransport.fetchImpitHtml).toHaveBeenCalledTimes(1);
  });

  /**
   * Every path that yields HTML applies challenge, then maintenance, then soft
   * 404. The noindex tag makes order visible: read as a soft 404 first, this
   * page would throw PageNotAvailableError and count towards "listing removed".
   */
  describe('a maintenance page served to impit', () => {
    const maintenancePage = {
      status: 200,
      body: '<html><head><title>Site Maintenance</title><meta name="robots" content="noindex"></head><body>We are down for scheduled maintenance.</body></html>',
      finalUrl: 'http://example.com/product',
      browser: 'chrome' as const,
    };
    const blocked = { ...maintenancePage, status: 403, body: 'Forbidden' };
    const scrape = (domainConfig?: RetailerConfig) =>
      acquireHtml({ url: 'http://example.com/product', domain: 'example.com', domainConfig, extractionSteps: [] });
    const expectMaintenance = (result: Awaited<ReturnType<typeof scrape>>) => {
      expect(result.maintenanceReason).toBe('Site Maintenance Page');
      expect(result.challengeReason).toBeNull();
      expect(result.learnedFlags).toEqual({});
      expect(axios.post).not.toHaveBeenCalled();
    };

    it('is reported, and teaches nothing, on the escalation path', async () => {
      vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
      vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce(maintenancePage);
      expectMaintenance(await scrape());
    });

    it('is reported, and teaches nothing, on the proxy retry path', async () => {
      vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
      vi.mocked(impitTransport.fetchImpitHtml)
        .mockResolvedValueOnce(blocked)
        .mockResolvedValueOnce(maintenancePage);
      expectMaintenance(await scrape());
    });

    it('is reported when impit is the primary transport', async () => {
      vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce(maintenancePage);
      expectMaintenance(await scrape({ use_impersonated_http: true } as unknown as RetailerConfig));
    });
  });

  it('skips both Axios and Impit when domainConfig.use_browser_scraper is true', async () => {
    vi.mocked(axios.post).mockResolvedValueOnce({
      status: 200,
      data: { html: '<html><head><title>Browser Only</title></head></html>' },
    });

    const domainConfig = { use_browser_scraper: true, use_impersonated_http: true } as unknown as RetailerConfig;
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: [],
    });

    expect(result.html).toContain('Browser Only');
    expect(axios.get).not.toHaveBeenCalled();
    expect(impitTransport.fetchImpitHtml).not.toHaveBeenCalled();
  });

  it('allows an existing non-browser domainConfig to recover via Impit on Axios 403', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(403, 'Forbidden'));
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: 200,
      body: '<html><head><title>Recovered Existing Config</title></head></html>',
      finalUrl: 'http://example.com/product',
      browser: 'chrome',
    });

    const domainConfig = { id: 5, domain: 'example.com', use_impersonated_http: false, use_browser_scraper: false } as unknown as RetailerConfig;
    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      domainConfig,
      extractionSteps: [],
    });

    expect(result.html).toContain('Recovered Existing Config');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_impersonated_http: true });
  });

  it('escalates from Axios HTTP 406 Not Acceptable to Impit and learns use_impersonated_http', async () => {
    vi.mocked(axios.get).mockRejectedValueOnce(httpStatusError(406, 'Not Acceptable'));
    vi.mocked(impitTransport.fetchImpitHtml).mockResolvedValueOnce({
      status: 200,
      body: '<html><head><title>Sportsgirl Product</title></head><body><div class="price" itemprop="price">$69.95</div></body></html>',
      finalUrl: 'http://example.com/product',
      browser: 'chrome',
    });

    const result = await acquireHtml({
      url: 'http://example.com/product',
      domain: 'example.com',
      extractionSteps: [],
    });

    expect(result.html).toContain('Sportsgirl Product');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_impersonated_http: true });
  });
});

describe('HTTP 406 escalates as a bot challenge (#394)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /*
   * Fastly and similar WAFs answer a plain HTTP client with a bare 406 and no
   * body (sportsgirl.com.au). Before #394 only 403 and 429 escalated, so a 406
   * fell through `handleAxiosError`'s final `else` and was rethrown as the raw
   * AxiosError -- which the orchestrator records as `unknown_scrape_failure`.
   *
   * That is worse than a plain failure: because nothing classified it as a
   * challenge, neither the proxy retry nor the browser fallback ran, so the
   * domain never learned `use_proxy_http` or `use_browser_scraper` and every
   * subsequent scrape repeated the same dead request.
   */
  it('throws BotChallengeError rather than the raw AxiosError', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(406, ''));

    const steps: string[] = [];
    await expect(
      acquireStandardHtml({
        url: 'https://www.sportsgirl.com.au/product-083800-561',
        domain: 'sportsgirl.com.au',
        extractionSteps: steps,
      })
    ).rejects.toThrow(BotChallengeError);
  });

  it('records the challenge in the extraction trace', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(406, ''));

    const steps: string[] = [];
    await expect(
      acquireStandardHtml({
        url: 'https://www.sportsgirl.com.au/product-083800-561',
        domain: 'sportsgirl.com.au',
        extractionSteps: steps,
      })
    ).rejects.toThrow('HTTP 406 Not Acceptable');

    expect(steps).toContain('Request | Challenge | HTTP 406 Not Acceptable');
    // The generic handler would have written `Request | Error | ...` instead.
    expect(steps.some(s => s.startsWith('Request | Error |'))).toBe(false);
  });

  /*
   * The point of the fix, not just the error type: a 406 has to reach the same
   * recovery path as a 403. Mirrors the 403 case in the proxy-retry suite
   * above so the two cannot drift apart.
   */
  it('retries through the HTTP proxy and learns use_proxy_http', async () => {
    vi.mocked(axios.get)
      .mockRejectedValueOnce(httpStatusError(406, ''))
      .mockResolvedValueOnce({
        status: 200,
        data: '<html><head><title>Clean Product Page</title></head><body><div class="price">$50</div></body></html>',
        request: { res: { responseUrl: 'https://www.sportsgirl.com.au/product-083800-561' } }
      });

    const steps: string[] = [];
    const result = await acquireHtml({
      url: 'https://www.sportsgirl.com.au/product-083800-561',
      domain: 'sportsgirl.com.au',
      extractionSteps: steps
    });

    expect(result.html).toContain('Clean Product Page');
    expect(result.challengeReason).toBeNull();
    expect(result.learnedFlags).toEqual({ use_proxy_http: true });
  });
});

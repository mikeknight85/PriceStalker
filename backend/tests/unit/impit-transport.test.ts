import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';
import {
  clearImpitClientCache,
  fetchImpitHtml,
  isImpitAvailable,
  resolveImpitBrowser,
} from '../../src/services/scraper/transport/impit';
import { acquireImpitHtml } from '../../src/services/scraper/acquisition/impit';
import { BotChallengeError, isProxyConnectionError } from '../../src/services/scraper/acquisition/http-response';
import { PageNotAvailableError } from '../../src/services/scraper/transport/errors';
import type { RetailerConfig } from '../../src/models';

const mockSettings = vi.hoisted(() => ({
  getScraperProxy: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
  getHttpProxyAll: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
  get: vi.fn<(key: string) => Promise<string | null>>().mockResolvedValue('10000'),
  getDefaultUserAgent: vi.fn<() => Promise<string | null>>().mockResolvedValue(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'
  ),
  getDefaultReferrer: vi.fn<() => Promise<string | null>>().mockResolvedValue(null),
}));

vi.mock('../../src/utils/cache', () => ({
  settingsCache: mockSettings,
}));

describe('resolveImpitBrowser', () => {
  it('maps Firefox UAs to firefox and Chromium/other UAs to chrome', () => {
    expect(resolveImpitBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0')).toBe('firefox');
    expect(resolveImpitBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36')).toBe('chrome');
    expect(resolveImpitBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0')).toBe('chrome');
    expect(resolveImpitBrowser('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152.0.0.0 Safari/537.36 OPR/136.0.0.0')).toBe('chrome');
    expect(resolveImpitBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15')).toBe('chrome');
    expect(resolveImpitBrowser('')).toBe('chrome');
    expect(resolveImpitBrowser(null)).toBe('chrome');
  });
});

describe('impit native transport & acquireImpitHtml', () => {
  let server: http.Server;
  let baseUrl: string;
  let lastHeaders: http.IncomingHttpHeaders = {};
  let flakyCalls = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      lastHeaders = req.headers;
      const url = req.url || '/';

      if (url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Product</title></head><body><div class="price">$42.00</div></body></html>');
        return;
      }

      if (url === '/redirect-to-ok') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }

      if (url === '/redirect-to-soft-404') {
        res.writeHead(302, { Location: '/not-found' });
        res.end();
        return;
      }

      if (url === '/not-found') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Nothing here</title></head><body>Missing</body></html>');
        return;
      }

      if (url === '/404') {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Not Found</title></head><body>Missing</body></html>');
        return;
      }

      if (url === '/403') {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('<html><body>Forbidden</body></html>');
        return;
      }

      if (url === '/akamai-404') {
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Access Denied</title></head><body>Reference #18.abc12345</body></html>');
        return;
      }

      if (url === '/flaky-503') {
        flakyCalls += 1;
        if (flakyCalls === 1) {
          res.writeHead(503, { 'Content-Type': 'text/html' });
          res.end('Busy');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Recovered</body></html>');
        return;
      }

      if (url === '/redirect-loop') {
        res.writeHead(302, { Location: '/redirect-loop' });
        res.end();
        return;
      }

      if (url === '/always-429') {
        res.writeHead(429, { 'Content-Type': 'text/html', 'Retry-After': '0' });
        res.end('Too Many Requests');
        return;
      }

      if (url === '/flaky-429') {
        flakyCalls += 1;
        if (flakyCalls === 1) {
          res.writeHead(429, { 'Content-Type': 'text/html', 'Retry-After': '1' });
          res.end('Too Many Requests');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Recovered 429</body></html>');
        return;
      }

      if (url === '/gzip-latin1') {
        const latin1 = Buffer.from('<html><body>Price: £49.99 — Café</body></html>', 'latin1');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=iso-8859-1',
          'Content-Encoding': 'gzip',
        });
        res.end(zlib.gzipSync(latin1));
        return;
      }

      if (url === '/always-503') {
        res.writeHead(503, { 'Content-Type': 'text/html' });
        res.end('Busy');
        return;
      }

      if (url === '/challenge-503') {
        res.writeHead(503, { 'Content-Type': 'text/html' });
        res.end('<html><head><title>Just a moment...</title></head><body></body></html>');
        return;
      }

      if (url === '/406') {
        res.writeHead(406);
        res.end();
        return;
      }

      if (url === '/redirect-to-maintenance') {
        res.writeHead(302, { Location: '/maintenance' });
        res.end();
        return;
      }

      if (url === '/maintenance') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Back later</body></html>');
        return;
      }

      if (url === '/stalled-body') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.write('<html>');
        return;
      }

      if (url.startsWith('/slow-hop/')) {
        const hop = Number(url.slice('/slow-hop/'.length));
        setTimeout(() => {
          res.writeHead(302, { Location: hop >= 10 ? '/ok' : `/slow-hop/${hop + 1}` });
          res.end();
        }, 200);
        return;
      }

      if (url === '/set-cookie-redirect') {
        res.writeHead(302, {
          Location: '/check-cookie',
          'Set-Cookie': 'session=impit_ok; Path=/',
        });
        res.end();
        return;
      }

      if (url === '/check-cookie') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<html><body>cookie:${req.headers['cookie'] || 'none'}</body></html>`);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    clearImpitClientCache();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    clearImpitClientCache();
    lastHeaders = {};
    flakyCalls = 0;
    mockSettings.getScraperProxy.mockResolvedValue(null);
    mockSettings.getHttpProxyAll.mockResolvedValue(false);
    mockSettings.get.mockResolvedValue('10000');
    mockSettings.getDefaultUserAgent.mockResolvedValue(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36'
    );
    mockSettings.getDefaultReferrer.mockResolvedValue(null);
  });

  it('loads the native impit module and reports available', async () => {
    expect(await isImpitAvailable()).toBe(true);
  });

  it('fetches HTML, follows redirects, updates finalUrl, and does not override impit UA headers', async () => {
    const result = await fetchImpitHtml({
      url: `${baseUrl}/redirect-to-ok`,
      browser: 'chrome',
      referrer: 'https://www.google.com/',
      acceptLanguage: 'en-AU,en;q=0.9',
    });

    expect(result.status).toBe(200);
    expect(result.body).toContain('$42.00');
    expect(result.finalUrl).toBe(`${baseUrl}/ok`);
    expect(result.browser).toBe('chrome');
    expect(lastHeaders['referer']).toBe('https://www.google.com/');
    expect(lastHeaders['accept-language']).toBe('en-AU,en;q=0.9');
    expect(String(lastHeaders['user-agent'] || '')).toContain('Chrome/');
  });

  it('acquireImpitHtml returns HTML on 200 and records trace step', async () => {
    const steps: string[] = [];
    const html = await acquireImpitHtml({
      url: `${baseUrl}/ok`,
      domain: '127.0.0.1',
      extractionSteps: steps,
    });

    expect(html).toContain('$42.00');
    expect(steps).toContain('Request | Impit | Profile: chrome | Proxy: No');
  });

  it('classifies HTTP 403 and Akamai 404 as BotChallengeError', async () => {
    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/403`,
        domain: '127.0.0.1',
        extractionSteps: [],
      })
    ).rejects.toThrow(new BotChallengeError('HTTP 403 Forbidden'));

    const steps: string[] = [];
    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/akamai-404`,
        domain: '127.0.0.1',
        extractionSteps: steps,
      })
    ).rejects.toThrow(new BotChallengeError('Akamai Access Denied (served as HTTP 404)'));
    expect(steps.some(s => s.includes('Request | Challenge |'))).toBe(true);
  });

  it('classifies plain 404 and /404 redirect as PageNotAvailableError', async () => {
    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/404`,
        domain: '127.0.0.1',
        extractionSteps: [],
      })
    ).rejects.toMatchObject({
      name: 'PageNotAvailableError',
      reason: 'http_404',
    });

    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/redirect-to-soft-404`,
        domain: '127.0.0.1',
        extractionSteps: [],
      })
    ).rejects.toMatchObject({
      name: 'PageNotAvailableError',
      reason: 'redirected_to_error_page',
    });
  });

  it('retries transient 503 responses and succeeds', async () => {
    const html = await acquireImpitHtml({
      url: `${baseUrl}/flaky-503`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });

    expect(html).toContain('Recovered');
    expect(flakyCalls).toBe(2);
  });

  it('classifies redirect loops as BotChallengeError', async () => {
    const steps: string[] = [];
    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/redirect-loop`,
        domain: '127.0.0.1',
        extractionSteps: steps,
      })
    ).rejects.toThrow('Redirect Loop (Queue-it / Anti-Bot Challenge)');
    expect(steps.some(s => s.includes('Request | Redirect Loop |'))).toBe(true);
  });

  it('scrubs proxy credentials from extractionSteps and falls back on proxy failure when strictProxy is false', async () => {
    const deadProxy = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => deadProxy.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (deadProxy.address() as net.AddressInfo).port;

    try {
      mockSettings.get.mockResolvedValue('2000');
      mockSettings.getScraperProxy.mockResolvedValue(`http://secretuser:secretpass@127.0.0.1:${proxyPort}`);
      const steps: string[] = [];
      const domainConfig = { use_proxy_http: true } as unknown as RetailerConfig;

      const html = await acquireImpitHtml({
        url: `${baseUrl}/ok`,
        domain: '127.0.0.1',
        domainConfig,
        extractionSteps: steps,
      });

      expect(html).toContain('$42.00');
      const joined = steps.join('\n');
      expect(joined).not.toContain('secretuser');
      expect(joined).not.toContain('secretpass');
      expect(steps.some(s => s.includes('Request | Proxy Fallback |'))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => deadProxy.close(() => resolve()));
    }
  });

  // How the test above fails depends on a race: the dying proxy's close reaches
  // impit as a TCP reset or as a clean end of stream. These pin each outcome.
  it.each([
    ['reset', (socket: net.Socket) => socket.resetAndDestroy()],
    ['clean close', (socket: net.Socket) => socket.end()],
  ])('falls back when the proxy drops the request with a %s', async (_label, drop) => {
    const deadProxy = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => drop(socket));
    });
    await new Promise<void>((resolve) => deadProxy.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (deadProxy.address() as net.AddressInfo).port;

    try {
      mockSettings.getScraperProxy.mockResolvedValue(`http://127.0.0.1:${proxyPort}`);
      const steps: string[] = [];
      const html = await acquireImpitHtml({
        url: `${baseUrl}/ok`,
        domain: '127.0.0.1',
        domainConfig: { use_proxy_http: true } as unknown as RetailerConfig,
        extractionSteps: steps,
      });
      expect(html).toContain('$42.00');
      expect(steps.some(s => s.includes('Proxy failed (ECONNRESET)'))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => deadProxy.close(() => resolve()));
    }
  });

  it('does not mistake a product URL containing "proxy" for a proxy failure', () => {
    const err = new Error('Error reading: reqwest::Error { kind: Decode, url: "https://shop.example/proxy-tunnel-kit" }');
    expect(isProxyConnectionError(err, true)).toBe(false);
  });

  it('removes proxy credentials from the error itself, not only from the trace', async () => {
    const failure = await fetchImpitHtml({
      url: `${baseUrl}/ok`,
      proxyUrl: 'http://secretuser:secretpass@:x',
    }).catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('[REDACTED]');
    expect((failure as Error).stack).not.toContain('secretpass');
  });

  it('gives a refused connection the code the transport classifier reads', async () => {
    await expect(fetchImpitHtml({ url: 'http://127.0.0.1:1/' })).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('times out a body that stalls after the headers', async () => {
    await expect(
      fetchImpitHtml({ url: `${baseUrl}/stalled-body`, timeoutMs: 300 })
    ).rejects.toMatchObject({ code: 'ECONNABORTED' });
  });

  it('applies the timeout to a redirect chain as a whole, not to each hop', async () => {
    const start = Date.now();
    await expect(
      fetchImpitHtml({ url: `${baseUrl}/slow-hop/1`, timeoutMs: 500 })
    ).rejects.toMatchObject({ code: 'ECONNABORTED' });
    expect(Date.now() - start).toBeLessThan(1500);
  });

  it('throws rather than falling back to direct when strictProxy is true', async () => {
    const deadProxy = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => deadProxy.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (deadProxy.address() as net.AddressInfo).port;

    try {
      mockSettings.get.mockResolvedValue('2000');
      mockSettings.getScraperProxy.mockResolvedValue(`http://secretuser:secretpass@127.0.0.1:${proxyPort}`);
      const steps: string[] = [];
      const domainConfig = { use_proxy_http: true } as unknown as RetailerConfig;

      await expect(
        acquireImpitHtml({
          url: `${baseUrl}/ok`,
          domain: '127.0.0.1',
          domainConfig,
          extractionSteps: steps,
          strictProxy: true,
        })
      ).rejects.toThrow();

      expect(steps.some(s => s.includes('Request | Proxy Fallback |'))).toBe(false);
      const joined = steps.join('\n');
      expect(joined).not.toContain('secretuser');
      expect(joined).not.toContain('secretpass');
    } finally {
      await new Promise<void>((resolve) => deadProxy.close(() => resolve()));
    }
  });

  it('handles non-numeric scraper_timeout without crashing native impit bindings', async () => {
    mockSettings.get.mockResolvedValue('not-a-number');
    const html = await acquireImpitHtml({
      url: `${baseUrl}/ok`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });

    expect(html).toContain('$42.00');
  });

  it('uses Firefox impersonation profile when domainConfig specifies a Firefox User-Agent', async () => {
    const steps: string[] = [];
    const domainConfig = {
      user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0',
    } as unknown as RetailerConfig;

    const html = await acquireImpitHtml({
      url: `${baseUrl}/ok`,
      domain: '127.0.0.1',
      domainConfig,
      extractionSteps: steps,
    });

    expect(html).toContain('$42.00');
    expect(steps).toContain('Request | Impit | Profile: firefox | Proxy: No');
    expect(String(lastHeaders['user-agent'] || '')).toContain('Firefox/');
  });

  it('retries 429 responses respecting Retry-After and succeeds', async () => {
    const html = await acquireImpitHtml({
      url: `${baseUrl}/flaky-429`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });

    expect(html).toContain('Recovered 429');
    expect(flakyCalls).toBe(2);
  });

  /**
   * #357 escalates a persistent 429 to `BotChallengeError`, which is the only
   * thing `acquireHtml` acts on: it is what triggers the HTTP-proxy retry and
   * then the browser fallback. Nothing else in the chain recognises a raw
   * status error, so without this a rate-limited scrape just fails.
   *
   * 429 is also retryable, so it reaches the shared classifier only after
   * `withRetry` gives up. The domains this transport is turned on for are
   * bot-walled ones, which are precisely the ones that answer 429.
   */
  it('escalates a persistent 429 to BotChallengeError once retries are exhausted', async () => {
    await expect(
      acquireImpitHtml({
        url: `${baseUrl}/always-429`,
        domain: '127.0.0.1',
        extractionSteps: [],
      })
    ).rejects.toThrow(new BotChallengeError('HTTP 429 Too Many Requests'));
  });

  it('records the 429 challenge in the extraction trace', async () => {
    const extractionSteps: string[] = [];

    await expect(
      acquireImpitHtml({ url: `${baseUrl}/always-429`, domain: '127.0.0.1', extractionSteps })
    ).rejects.toThrow(BotChallengeError);

    // The trace is what the Scrape Inspector and the voting modal read, so a
    // challenge that is escalated but not recorded is invisible to an operator.
    expect(extractionSteps.some(step => step.includes('HTTP 429 Too Many Requests'))).toBe(true);
  });

  // The same rules `site-maintenance-detection.test.ts` holds Axios to.
  it.each([
    ['/always-503', 'SiteMaintenanceError', 'HTTP 503 Service Unavailable'],
    ['/challenge-503', 'BotChallengeError', 'Cloudflare Challenge (served as HTTP 503)'],
    ['/406', 'BotChallengeError', 'HTTP 406 Not Acceptable'],
    ['/redirect-to-maintenance', 'SiteMaintenanceError', 'Redirected to maintenance page'],
  ])('classifies %s as %s', async (path, name, message) => {
    const failure = await acquireImpitHtml({
      url: `${baseUrl}${path}`,
      domain: '127.0.0.1',
      extractionSteps: [],
    }).catch((err: unknown) => err);

    expect(failure).toMatchObject({ name, message: expect.stringContaining(message) });
  });

  it('decompresses gzip and decodes iso-8859-1 currency/accented characters', async () => {
    const html = await acquireImpitHtml({
      url: `${baseUrl}/gzip-latin1`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });

    expect(html).toContain('£49.99');
    expect(html).toContain('Café');
  });

  it('follows 302 redirect without storing or leaking cookies across requests', async () => {
    const firstHtml = await acquireImpitHtml({
      url: `${baseUrl}/set-cookie-redirect`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });
    expect(firstHtml).toContain('cookie:none');

    const secondHtml = await acquireImpitHtml({
      url: `${baseUrl}/check-cookie`,
      domain: '127.0.0.1',
      extractionSteps: [],
    });
    expect(secondHtml).toContain('cookie:none');
  });
});

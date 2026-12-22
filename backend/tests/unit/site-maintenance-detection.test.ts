import { describe, it, expect, vi, beforeEach } from 'vitest';
import { load } from 'cheerio';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { detectBotChallenge, detectSiteMaintenance } from '../../src/services/scraper/transport/detection';
import { SiteMaintenanceError } from '../../src/services/scraper/transport/errors';
import { acquireStandardHtml, BotChallengeError } from '../../src/services/scraper/acquisition/standard';
import { acquireHtml } from '../../src/services/scraper/acquisition/index';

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

vi.mock('../../src/utils/cache', () => ({
  settingsCache: {
    getScraperProxy: vi.fn().mockResolvedValue('http://proxy.com:8888'),
    getHttpProxyAll: vi.fn().mockResolvedValue(false),
    getRemoteScraperProxy: vi.fn().mockResolvedValue('http://proxy.com:8888'),
    get: vi.fn().mockResolvedValue('45000'),
    getDefaultUserAgent: vi.fn().mockResolvedValue('Mozilla/5.0 Mock UA'),
    getRemoteScraperUrl: vi.fn().mockResolvedValue('http://scraper:5100'),
    getDefaultReferrer: vi.fn().mockResolvedValue(null),
    getGenericChallengePhrases: vi.fn().mockResolvedValue(['pardon our interruption']),
    getBrowserDelay: vi.fn().mockResolvedValue(3000),
    getBrowserTimeout: vi.fn().mockResolvedValue(60000),
  },
}));

function httpStatusError(status: number, data: unknown): AxiosError {
  const config: InternalAxiosRequestConfig = { headers: new AxiosHeaders() };
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_RESPONSE',
    config,
    undefined,
    {
      status,
      statusText: status === 503 ? 'Service Unavailable' : status === 502 ? 'Bad Gateway' : 'Error',
      data,
      headers: {},
      config,
    }
  );
}

const page = (title: string, body = '') =>
  `<html><head><title>${title}</title></head><body>${body}</body></html>`;

const bulk = (bytes: number) => '<div>product detail</div>'.repeat(Math.ceil(bytes / 25));

const WOOLWORTHS_OUTAGE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Woolworths - The fresh food people</title>
</head>
<body>
  <main>
    <h2>Woolworths stores are open and trading for Christmas</h2>
    <p><strong>Our website and app are temporarily unavailable</strong></p>
    <p>We apologise for the impacts of our difficult but necessary decision to temporarily shut down our online services.</p>
    <p>We are truly sorry for the disruption. We are working hard to fix this as soon as possible.</p>
  </main>
</body>
</html>`;

describe('detectSiteMaintenance', () => {
  it('detects the Woolworths outage HTML notice', () => {
    expect(detectSiteMaintenance(WOOLWORTHS_OUTAGE_HTML, load(WOOLWORTHS_OUTAGE_HTML))).toBe(
      'Site Down Notice'
    );
  });

  it.each([
    ['title: Under Maintenance', page('Site Under Maintenance'), 'Site Maintenance Page'],
    ['title: Scheduled Maintenance', page('Scheduled Maintenance | Store'), 'Site Maintenance Page'],
    ['title: 503 Service Unavailable', page('503 Service Temporarily Unavailable'), 'Site Temporarily Unavailable'],
    ["title: We'll be right back", page("We'll be right back"), 'Site Temporarily Unavailable'],
    ['title: Website Temporarily Unavailable', page('Website Temporarily Unavailable'), 'Site Temporarily Unavailable'],
    ['body: down for maintenance', page('Retailer', '<p>We are currently down for maintenance.</p>'), 'Site Maintenance Notice'],
    ['body: undergoing scheduled maintenance', page('Retailer', '<p>The site is undergoing scheduled maintenance.</p>'), 'Site Maintenance Notice'],
    ['body: online store temporarily unavailable', page('Retailer', '<p>Our online store is temporarily unavailable.</p>'), 'Site Down Notice'],
    ['body: back online soon', page('Retailer', '<p>We will be back online soon.</p>'), 'Site Down Notice'],
  ])('matches %s', (_label, html, expected) => {
    expect(detectSiteMaintenance(html, load(html))).toBe(expected);
  });

  it('ignores large pages (>65KB) that only mention maintenance in body text', () => {
    const big = page('Sony WH-1000XM5', `${bulk(70000)}<p>We are undergoing scheduled maintenance tonight.</p>`);
    expect(big.length).toBeGreaterThan(65000);
    expect(detectSiteMaintenance(big, load(big))).toBeNull();
  });

  it('ignores pages that have product price or JSON-LD product evidence', () => {
    const withMeta = page(
      'Sony WH-1000XM5',
      '<meta itemprop="price" content="19.99"><p>Our website is temporarily unavailable for express delivery.</p>'
    );
    expect(detectSiteMaintenance(withMeta, load(withMeta))).toBeNull();

    const withJsonLd = page(
      'Widget',
      '<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","price":"29.95"}}</script><p>Our website is down for maintenance.</p>'
    );
    expect(detectSiteMaintenance(withJsonLd, load(withJsonLd))).toBeNull();
  });

  it('does not false-positive on out-of-stock pages or product names containing down/maintenance', () => {
    const oos = page('Nintendo Switch', '<p>This item is currently unavailable.</p><p>Temporarily unavailable. Back in stock soon.</p>');
    expect(detectSiteMaintenance(oos, load(oos))).toBeNull();

    const downJacket = page('Patagonia Down Jacket', '<span class="price">$299</span><p>Lightweight down jacket.</p>');
    expect(detectSiteMaintenance(downJacket, load(downJacket))).toBeNull();

    const moto = page('Zen and the Art of Motorcycle Maintenance', '<p>Paperback edition.</p>');
    expect(detectSiteMaintenance(moto, load(moto))).toBeNull();

    const mower = page('Low Maintenance Lawn Mower', '<p>Easy care.</p>');
    expect(detectSiteMaintenance(mower, load(mower))).toBeNull();
  });

  it('does not mutate the passed Cheerio DOM', () => {
    const html = page('Woolworths', '<script>window.__DATA__ = {};</script><p>Our website is temporarily unavailable.</p>');
    const $ = load(html);
    expect($('script').length).toBe(1);
    expect(detectSiteMaintenance(html, $)).toBe('Site Down Notice');
    expect($('script').length).toBe(1);
  });

  it('takes precedence over the weak Akamai sensor pixel on a small outage page', () => {
    const akamaiOutage = `${WOOLWORTHS_OUTAGE_HTML.replace(
      '</head>',
      '<script src="https://www.woolworths.com.au/akam/13/48e2a791" defer></script></head>'
    ).replace(
      '</body>',
      '<noscript><img src="https://www.woolworths.com.au/akam/13/pixel_48e2a791?a=dD0yYjM4OWI4NDdiNTN" alt=""></noscript></body>'
    )}`;
    expect(akamaiOutage.length).toBeLessThan(15000);
    const $ = load(akamaiOutage);
    expect(detectBotChallenge(akamaiOutage, $)).toBeNull();
    expect(detectSiteMaintenance(akamaiOutage, $)).toBe('Site Down Notice');
  });

  it('still flags a tiny Akamai sensor page without maintenance text as a bot challenge', () => {
    const sensorOnly = '<html><head><title>Loading</title></head><body><noscript><img src="/akam/13/pixel_abc123?a=1"></noscript></body></html>';
    const $ = load(sensorOnly);
    expect(detectBotChallenge(sensorOnly, $)).toBe('Akamai Behavioural Challenge');
  });
});

describe('acquireStandardHtml & acquireHtml maintenance handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('throws SiteMaintenanceError on HTTP 503 with maintenance body', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(503, WOOLWORTHS_OUTAGE_HTML));
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
        domain: 'woolworths.com.au',
        extractionSteps: steps,
      })
    ).rejects.toThrow(SiteMaintenanceError);
  });

  it('preserves BotChallengeError precedence on HTTP 503 Cloudflare challenge', async () => {
    vi.mocked(axios.get).mockRejectedValue(
      httpStatusError(503, page('Just a moment...', '<div class="cf-browser-verification"></div>'))
    );
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://example.com/product/123',
        domain: 'example.com',
        extractionSteps: steps,
      })
    ).rejects.toThrow(BotChallengeError);
  });

  it.each([
    [502, 'HTTP 502 Bad Gateway'],
    [504, 'HTTP 504 Gateway Timeout'],
    [522, 'HTTP 522 Origin Server Error'],
  ])('throws SiteMaintenanceError on HTTP %s with accurate label', async (status, expectedMessage) => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(status, 'Error'));
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://example.com/product/123',
        domain: 'example.com',
        extractionSteps: steps,
      })
    ).rejects.toThrow(expectedMessage);
  });

  it('throws SiteMaintenanceError instead of PageNotAvailableError when HTTP 404 serves a maintenance notice', async () => {
    vi.mocked(axios.get).mockRejectedValue(httpStatusError(404, WOOLWORTHS_OUTAGE_HTML));
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
        domain: 'woolworths.com.au',
        extractionSteps: steps,
      })
    ).rejects.toThrow(SiteMaintenanceError);
  });

  it('throws SiteMaintenanceError on redirect to /maintenance', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: '<html><body><p>Be back soon</p></body></html>',
      request: { res: { responseUrl: 'https://example.com/maintenance' } },
    });
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://example.com/product/123',
        domain: 'example.com',
        extractionSteps: steps,
      })
    ).rejects.toThrow(SiteMaintenanceError);
  });

  it('throws SiteMaintenanceError instead of redirected_to_error_page when root redirect serves a down notice', async () => {
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: WOOLWORTHS_OUTAGE_HTML,
      request: { res: { responseUrl: 'https://www.woolworths.com.au/' } },
    });
    const steps: string[] = [];

    await expect(
      acquireStandardHtml({
        url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
        domain: 'woolworths.com.au',
        extractionSteps: steps,
      })
    ).rejects.toThrow(SiteMaintenanceError);
  });

  it('sets maintenanceReason on HTTP 200 maintenance page with robots noindex and skips soft-404 and fallback', async () => {
    const noindexMaintenance = `<!DOCTYPE html><html><head><meta name="robots" content="noindex,nofollow"><title>Woolworths</title></head><body><p>Our website and app are temporarily unavailable</p></body></html>`;
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: noindexMaintenance,
      request: { res: { responseUrl: 'https://www.woolworths.com.au/shop/productdetails/1127340889' } },
    });
    const steps: string[] = [];

    const result = await acquireHtml({
      url: 'https://www.woolworths.com.au/shop/productdetails/1127340889',
      domain: 'woolworths.com.au',
      extractionSteps: steps,
    });

    expect(result.maintenanceReason).toBe('Site Down Notice');
    expect(result.challengeReason).toBeNull();
    expect(result.usedRemoteFallback).toBe(false);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('returns maintenanceReason in a single HTTP request when Akamai sensor pixel is injected on the outage page', async () => {
    const akamaiOutage = WOOLWORTHS_OUTAGE_HTML.replace(
      '</head>',
      '<script src="https://www.woolworths.com.au/akam/13/48e2a791" defer></script></head>'
    ).replace(
      '</body>',
      '<noscript><img src="https://www.woolworths.com.au/akam/13/pixel_48e2a791?a=dD0yYjM4OWI4NDdiNTN" alt=""></noscript></body>'
    );
    vi.mocked(axios.get).mockResolvedValue({
      status: 200,
      data: akamaiOutage,
      request: { res: { responseUrl: 'https://www.woolworths.com.au/shop/productdetails/1127340881' } },
    });
    const steps: string[] = [];

    const result = await acquireHtml({
      url: 'https://www.woolworths.com.au/shop/productdetails/1127340881',
      domain: 'woolworths.com.au',
      extractionSteps: steps,
    });

    expect(result.challengeReason).toBeNull();
    expect(result.maintenanceReason).toBe('Site Down Notice');
    expect(result.usedRemoteFallback).toBe(false);
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(axios.post).not.toHaveBeenCalled();
  });
});

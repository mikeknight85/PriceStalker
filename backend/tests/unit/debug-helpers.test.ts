import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios, { AxiosResponse } from 'axios';
import * as urlSafety from '../../src/utils/system/url-safety';
import {
  formatDebugHtml,
  probeDebugImages,
  extractChallengeDiagnostics,
  summarizeAppliedConfig
} from '../../src/services/scraper/debug-helpers';

vi.mock('axios');
const mockedAxios = vi.mocked(axios, true);

describe('debug-helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('formatDebugHtml', () => {
    it('strips scripts/styles/svgs while preserving application/ld+json and breaking lines', () => {
      const raw = '<html><head><style>body{color:red}</style><script src="/app.js"></script><script type="application/ld+json; charset=utf-8">{"price":"49.95"}</script></head><body><svg><path d="M0 0"/></svg><div class="price">$49.95</div></body></html>';
      const formatted = formatDebugHtml(raw);

      expect(formatted.truncated).toBe(false);
      expect(formatted.originalLength).toBe(raw.length);
      expect(formatted.html).not.toContain('body{color:red}');
      expect(formatted.html).not.toContain('/app.js');
      expect(formatted.html).not.toContain('<svg>');
      expect(formatted.html).toContain('application/ld+json');
      expect(formatted.html).toContain('{"price":"49.95"}');
      expect(formatted.html).toContain('<div class="price">$49.95</div>');
      expect(formatted.html.split('\n').length).toBeGreaterThan(3);
    });

    it('truncates when exceeding maxChars', () => {
      const raw = '<div>' + 'a'.repeat(200) + '</div>';
      const formatted = formatDebugHtml(raw, { maxChars: 50 });

      expect(formatted.truncated).toBe(true);
      expect(formatted.html).toContain('Truncated at 50 chars');
    });
  });

  describe('probeDebugImages', () => {
    it('probes imageUrl and top candidates, detecting 404, text/html, and falling back to Range GET on 405', async () => {
      const ssrfSpy = vi.spyOn(urlSafety, 'assertUrlIsSafe').mockResolvedValue(undefined);
      const makeResp = (status: number, headers: Record<string, string>): AxiosResponse => ({
        data: { destroy: vi.fn() },
        status,
        statusText: String(status),
        headers,
        config: {} as AxiosResponse['config']
      });
      mockedAxios.head
        .mockResolvedValueOnce(makeResp(404, { 'content-type': 'text/html' }))
        .mockResolvedValueOnce(makeResp(200, { 'content-type': 'image/jpeg; charset=utf-8' }))
        .mockResolvedValueOnce(makeResp(405, {}))
        .mockResolvedValueOnce(makeResp(200, { 'content-type': 'text/html' }));

      mockedAxios.get.mockResolvedValueOnce(makeResp(206, { 'content-type': 'image/webp' }));

      const results = await probeDebugImages(
        'https://example.com/broken.jpg',
        [
          { value: 'https://cdn.example.com/good.jpg', method: 'og:image', confidence: 0.8 },
          { value: 'https://cdn.example.com/range-only.webp', method: 'twitter:image', confidence: 0.8 },
          { value: 'https://cdn.example.com/hotlink-wall.png', method: 'link-preload', confidence: 0.7 }
        ]
      );

      expect(results).toHaveLength(4);
      expect(results[0]).toMatchObject({ url: 'https://example.com/broken.jpg', httpStatus: 404, ok: false });
      expect(results[1]).toMatchObject({ url: 'https://cdn.example.com/good.jpg', httpStatus: 200, contentType: 'image/jpeg', ok: true });
      expect(results[2]).toMatchObject({ url: 'https://cdn.example.com/range-only.webp', httpStatus: 206, contentType: 'image/webp', ok: true });
      expect(results[3]).toMatchObject({ url: 'https://cdn.example.com/hotlink-wall.png', httpStatus: 200, contentType: 'text/html', ok: false });
      expect(mockedAxios.get).toHaveBeenCalledWith(
        'https://cdn.example.com/range-only.webp',
        expect.objectContaining({
          headers: expect.objectContaining({ Range: 'bytes=0-0' })
        })
      );
      ssrfSpy.mockRestore();
    });

    it('blocks private/loopback URLs via SSRF guard without making HTTP requests', async () => {
      const results = await probeDebugImages('http://127.0.0.1/secret.png', [
        { value: 'http://169.254.169.254/latest/meta-data/', method: 'json-ld', confidence: 0.9 }
      ]);

      expect(results).toHaveLength(2);
      expect(results[0].ok).toBe(false);
      expect(results[0].httpStatus).toBeNull();
      expect(results[0].error).toBeTruthy();
      expect(results[1].ok).toBe(false);
      expect(results[1].httpStatus).toBeNull();
      expect(mockedAxios.head).not.toHaveBeenCalled();
      expect(mockedAxios.get).not.toHaveBeenCalled();
    });

    it('blocks redirects to private/internal targets on redirect hops', async () => {
      const ssrfSpy = vi.spyOn(urlSafety, 'assertUrlIsSafe').mockImplementation(async (u: string) => {
        if (u.includes('169.254.169.254')) {
          throw new Error('Blocked internal redirect');
        }
      });
      mockedAxios.head.mockResolvedValueOnce({
        data: {},
        status: 302,
        statusText: 'Found',
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        config: {} as AxiosResponse['config']
      });

      const results = await probeDebugImages('https://example.com/redirect.jpg', []);
      expect(results).toHaveLength(1);
      expect(results[0].ok).toBe(false);
      expect(results[0].error).toContain('Blocked internal redirect');
      ssrfSpy.mockRestore();
    });
  });

  describe('extractChallengeDiagnostics', () => {
    it('extracts upstreamStatus and challengeProvider from extractionSteps and failureDetail', () => {
      const diag = extractChallengeDiagnostics({
        failureReason: 'bot_challenge',
        failureDetail: 'DataDome Challenge (served as HTTP 403)',
        extractionSteps: [
          'Request | HTTP | Direct GET https://example.com',
          'Request | Challenge | DataDome Challenge served as HTTP 403'
        ]
      });

      expect(diag).toEqual({
        upstreamStatus: 403,
        challengeProvider: 'DataDome Challenge'
      });
    });

    it('does not misclassify plain HTTP 500 or timeout errors as a challengeProvider', () => {
      const diag = extractChallengeDiagnostics({
        failureReason: 'site_maintenance',
        failureDetail: 'Request failed with status code 500',
        status: 500
      });

      expect(diag).toEqual({
        upstreamStatus: 500,
        challengeProvider: null
      });
    });

    it('detects challenge provider from raw Cloudflare error body', () => {
      const diag = extractChallengeDiagnostics({
        status: 403,
        body: '<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>'
      });

      expect(diag.upstreamStatus).toBe(403);
      expect(diag.challengeProvider).toBeTruthy();
    });
  });

  describe('summarizeAppliedConfig', () => {
    it('returns null when config is absent and summarizes fields when present', () => {
      expect(summarizeAppliedConfig(null)).toBeNull();
      const summary = summarizeAppliedConfig({
        domain: 'example.com',
        status: 'OK',
        use_browser_scraper: true,
        price_selectors: ['.price'],
        image_selectors: ['img.hero']
      });
      expect(summary).toMatchObject({
        domain: 'example.com',
        status: 'OK',
        use_browser_scraper: true,
        price_selectors: ['.price'],
        image_selectors: ['img.hero']
      });
    });
  });
});

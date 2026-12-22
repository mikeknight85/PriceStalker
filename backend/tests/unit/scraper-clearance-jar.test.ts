import { describe, it, expect } from 'vitest';
import { CfClearanceJar, normalizeAcceptLanguage, type ClearanceCookie } from '../../../scraper/src/utils/clearanceJar';
import { isCloudflareTurnstileWall } from '../../../scraper/src/utils/challenge';

const makeCookie = (overrides: Partial<ClearanceCookie> = {}): ClearanceCookie => ({
  name: 'cf_clearance',
  value: 'token-123',
  domain: '.ebgames.com.au',
  path: '/',
  expires: 2_000_000,
  httpOnly: true,
  secure: true,
  sameSite: 'None',
  ...overrides,
});

describe('normalizeAcceptLanguage', () => {
  it('defaults to en-US,en and strips ;q= weights from all tags for CDP', () => {
    expect(normalizeAcceptLanguage(undefined)).toBe('en-US,en');
    expect(normalizeAcceptLanguage('')).toBe('en-US,en');
    expect(normalizeAcceptLanguage('en-US,en;q=0.9')).toBe('en-US,en');
    expect(normalizeAcceptLanguage('en-AU,en;q=0.8')).toBe('en-AU,en');
    expect(normalizeAcceptLanguage('en-AU,en-US;q=0.9,en;q=0.8')).toBe('en-AU,en-US,en');
  });
});

describe('CfClearanceJar', () => {
  it('stores and retrieves cookies keyed by origin, proxyUrl, and userAgent', () => {
    const jar = new CfClearanceJar();
    const cookie = makeCookie({ expires: 2_000 });
    jar.set('https://www.ebgames.com.au', null, null, cookie, 1_000_000);

    expect(jar.get('https://www.ebgames.com.au', null, null, 1_000_000)).toEqual(cookie);
    expect(jar.get('https://www.ebgames.com.au', 'http://proxy:8888', null, 1_000_000)).toBeUndefined();
    expect(jar.get('https://www.ebgames.com.au', null, 'CustomUA', 1_000_000)).toBeUndefined();
  });

  it('evicts expired cookies on read and ignores already-expired cookies on write', () => {
    const jar = new CfClearanceJar();
    jar.set('https://www.ebgames.com.au', null, null, makeCookie({ expires: 100 }), 200_000);
    expect(jar.size).toBe(0);

    jar.set('https://www.ebgames.com.au', null, null, makeCookie({ expires: 500 }), 100_000);
    expect(jar.get('https://www.ebgames.com.au', null, null, 500_000)).toBeUndefined();
    expect(jar.size).toBe(0);
  });

  it('supports deleting a rejected clearance cookie and caps max entries', () => {
    const jar = new CfClearanceJar(2);
    jar.set('https://a.test', null, null, makeCookie({ value: 'a', expires: -1 }), 1000);
    jar.set('https://b.test', null, null, makeCookie({ value: 'b', expires: -1 }), 1000);
    jar.set('https://c.test', null, null, makeCookie({ value: 'c', expires: -1 }), 1000);

    expect(jar.get('https://a.test', null, null, 1000)).toBeUndefined();
    expect(jar.get('https://c.test', null, null, 1000)?.value).toBe('c');

    jar.delete('https://c.test', null, null);
    expect(jar.get('https://c.test', null, null, 1000)).toBeUndefined();
  });
});

describe('isCloudflareTurnstileWall', () => {
  it('detects Cloudflare Turnstile interstitials by title or challenge markers even above 25KB', () => {
    expect(isCloudflareTurnstileWall('Just a moment...', '<html></html>')).toBe(true);
    expect(
      isCloudflareTurnstileWall('', '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>')
    ).toBe(true);

    const largeLocalizedTurnstile =
      '<html><body>' +
      'x'.repeat(45_000) +
      '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
    expect(isCloudflareTurnstileWall('Un instant...', largeLocalizedTurnstile)).toBe(true);

    const productWithTurnstileScript =
      '<html><head><script type="application/ld+json">{"@type":"Product","name":"Camera"}</script></head><body>' +
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script></body></html>';
    expect(isCloudflareTurnstileWall('Nintendo Switch 2 Camera', productWithTurnstileScript)).toBe(false);
    expect(isCloudflareTurnstileWall('Nintendo Switch 2 Camera', '<html><body>$69.00</body></html>')).toBe(false);
  });
});

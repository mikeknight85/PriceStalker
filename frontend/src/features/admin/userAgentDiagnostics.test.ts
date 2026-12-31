import { describe, it, expect } from 'vitest';
import { diagnoseRetailerUserAgent, DEFAULT_CHROME_VERSION, PRESET_USER_AGENTS } from './components/constants';

describe('User-Agent Diagnostics and Presets', () => {
  it('identifies canonical Chrome 154 as clean with no warnings', () => {
    const diag = diagnoseRetailerUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
      true
    );
    expect(diag.isMismatchedEngine).toBe(false);
    expect(diag.isOutdated).toBe(false);
    expect(diag.browserFamily).toBe('chromium');
    expect(diag.majorVersion).toBe(154);
    expect(diag.message).toBeUndefined();
  });

  it('flags Chromium versions older than Chrome 140 as outdated', () => {
    const diag = diagnoseRetailerUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      false
    );
    expect(diag.isOutdated).toBe(true);
    expect(diag.majorVersion).toBe(121);
    expect(diag.message).toContain('older than modern anti-bot baselines');
  });

  it('flags engine mismatch when Browser Scraper is paired with Safari User-Agent', () => {
    const diag = diagnoseRetailerUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15',
      true
    );
    expect(diag.isMismatchedEngine).toBe(true);
    expect(diag.browserFamily).toBe('safari');
    expect(diag.message).toContain('Browser Scraper runs Chromium');
  });

  it('permits Safari User-Agent when Browser Scraper is disabled (plain HTTP)', () => {
    const diag = diagnoseRetailerUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15',
      false
    );
    expect(diag.isMismatchedEngine).toBe(false);
    expect(diag.isOutdated).toBe(false);
    expect(diag.browserFamily).toBe('safari');
    expect(diag.message).toBeUndefined();
  });

  it('handles null, undefined, and empty string without warning (inherits system default)', () => {
    const diag = diagnoseRetailerUserAgent(null, true);
    expect(diag.isMismatchedEngine).toBe(false);
    expect(diag.isOutdated).toBe(false);
    expect(diag.message).toBeUndefined();

    const emptyDiag = diagnoseRetailerUserAgent('   ', true);
    expect(emptyDiag.isMismatchedEngine).toBe(false);
    expect(emptyDiag.isOutdated).toBe(false);
  });

  it('preset user agents include canonical version 154', () => {
    expect(DEFAULT_CHROME_VERSION).toBe('154.0.0.0');
    const canonical = PRESET_USER_AGENTS.find((p) => p.label.includes('Canonical'));
    expect(canonical).toBeDefined();
    expect(canonical?.value).toContain('Chrome/154.0.0.0');
  });

  const mismatched = (useBrowserScraper: boolean, useImpersonatedHttp: boolean) =>
    PRESET_USER_AGENTS
      .filter(p => diagnoseRetailerUserAgent(p.value, useBrowserScraper, useImpersonatedHttp).isMismatchedEngine)
      .map(p => p.label);

  it('fits every preset to standard HTTP, which sends the text as it is', () => {
    expect(mismatched(false, false)).toEqual([]);
  });

  it('fits only presets that really are Chromium to the Browser Scraper', () => {
    const expected = [
      'iPad - Chrome 154',
      'macOS - Safari 18.4',
      'iOS (iPhone) - Safari 18.4',
      'Windows 11 / 10 - Firefox 140',
      'Linux (x86_64) - Firefox 140',
    ];
    expect(mismatched(true, false)).toEqual(expected);
    // The backend ignores the impersonation flag when the Browser Scraper is on.
    expect(mismatched(true, true)).toEqual(expected);
  });

  it('fits Chrome and Firefox, but not Safari, to Impersonated HTTP', () => {
    expect(mismatched(false, true)).toEqual(['macOS - Safari 18.4', 'iOS (iPhone) - Safari 18.4']);
  });

  it('says what each engine does with a User-Agent that does not fit', () => {
    const preset = (label: string) => PRESET_USER_AGENTS.find(p => p.label.startsWith(label))!.value;
    expect(diagnoseRetailerUserAgent(preset('iPad'), true).message).toContain('Chrome on iOS, which runs WebKit');
    expect(diagnoseRetailerUserAgent(preset('macOS - Safari'), false, true).message).toContain('sent as Chrome');
    expect(diagnoseRetailerUserAgent('MyBot/1.0', false, true).message).toContain('sent as Chrome');
  });
});

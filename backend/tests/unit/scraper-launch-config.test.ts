import { describe, it, expect } from 'vitest';
import {
  parseBrowserHeadless,
  buildLaunchOptions,
} from '../../../scraper/src/core/launch';

describe('parseBrowserHeadless (issue #313)', () => {
  it('defaults to headless=false with no warning when unset or blank', () => {
    expect(parseBrowserHeadless(undefined)).toEqual({ headless: false });
    expect(parseBrowserHeadless('')).toEqual({ headless: false });
    expect(parseBrowserHeadless('   ')).toEqual({ headless: false });
  });

  it('accepts true (case-insensitive, trimmed) with no warning', () => {
    expect(parseBrowserHeadless('true')).toEqual({ headless: true });
    expect(parseBrowserHeadless('TRUE')).toEqual({ headless: true });
    expect(parseBrowserHeadless(' True ')).toEqual({ headless: true });
  });

  it('accepts false (case-insensitive, trimmed) with no warning', () => {
    expect(parseBrowserHeadless('false')).toEqual({ headless: false });
    expect(parseBrowserHeadless('FALSE')).toEqual({ headless: false });
    expect(parseBrowserHeadless(' False ')).toEqual({ headless: false });
  });

  it('falls back to headless=false with a warning on invalid values', () => {
    for (const bad of ['0', 'no', 'flase']) {
      const result = parseBrowserHeadless(bad);
      expect(result.headless).toBe(false);
      expect(result.warning).toContain(bad);
    }
  });
});

describe('buildLaunchOptions (issue #313)', () => {
  it('builds headless options without --start-maximized', () => {
    const opts = buildLaunchOptions({
      headless: true,
      userDataDir: '/tmp/scraper-profiles/session_1',
      proxyUrl: null,
      userAgent: 'Mozilla/5.0 TestAgent',
    });

    expect(opts.headless).toBe(true);
    expect(opts.executablePath).toBe('/usr/bin/chromium');
    expect(opts.viewport).toEqual({ width: 1920, height: 1080 });
    expect(opts.userAgent).toBe('Mozilla/5.0 TestAgent');
    expect(opts.proxy).toBeUndefined();
    expect(opts.args).toContain('--window-size=1920,1080');
    expect(opts.args).toContain('--no-sandbox');
    expect(opts.args).toContain('--disable-gpu');
    expect(opts.args).not.toContain('--start-maximized');
  });

  it('builds headful options with --start-maximized and honors executablePath and proxyUrl', () => {
    const opts = buildLaunchOptions({
      executablePath: '/custom/chrome',
      headless: false,
      userDataDir: '/tmp/scraper-profiles/session_2',
      proxyUrl: 'http://user:pass@proxy.local:8080',
      userAgent: 'Mozilla/5.0 CustomAgent',
    });

    expect(opts.headless).toBe(false);
    expect(opts.executablePath).toBe('/custom/chrome');
    expect(opts.viewport).toEqual({ width: 1920, height: 1080 });
    expect(opts.userAgent).toBe('Mozilla/5.0 CustomAgent');
    expect(opts.proxy).toEqual({
      server: 'http://proxy.local:8080',
      username: 'user',
      password: 'pass',
    });
    expect(opts.args).toContain('--window-size=1920,1080');
    expect(opts.args).toContain('--start-maximized');
    expect(opts.args).not.toContain('--disable-gpu');
  });
});

import { describe, it, expect } from 'vitest';
import {
  parseBrowserHeadless,
  buildLaunchOptions,
} from '../../../scraper/src/core/launch';

describe('parseBrowserHeadless (issue #313)', () => {
  it('defaults to headless=true with no warning when unset or blank', () => {
    expect(parseBrowserHeadless(undefined)).toEqual({ headless: true });
    expect(parseBrowserHeadless('')).toEqual({ headless: true });
    expect(parseBrowserHeadless('   ')).toEqual({ headless: true });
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

  it('falls back to headless=true with a warning on invalid values', () => {
    for (const bad of ['0', 'no', 'flase']) {
      const result = parseBrowserHeadless(bad);
      expect(result.headless).toBe(true);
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
    expect(opts.userDataDir).toBe('/tmp/scraper-profiles/session_1');
    expect(opts.args).toContain('--window-size=1920,1080');
    expect(opts.args).toContain('--no-sandbox');
    expect(opts.args).toContain('--user-agent=Mozilla/5.0 TestAgent');
    expect(opts.args).not.toContain('--start-maximized');
    expect(opts.args.some(arg => arg.startsWith('--proxy-server='))).toBe(false);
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
    expect(opts.userDataDir).toBe('/tmp/scraper-profiles/session_2');
    expect(opts.args).toContain('--window-size=1920,1080');
    expect(opts.args).toContain('--start-maximized');
    expect(opts.args).toContain('--proxy-server=http://user:pass@proxy.local:8080');
    expect(opts.args).toContain('--user-agent=Mozilla/5.0 CustomAgent');
  });
});

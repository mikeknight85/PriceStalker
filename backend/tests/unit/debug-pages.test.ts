import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DebugService } from '../../src/services/domain/system/DebugService';
import { pickerScript, SAVED_PAGE_CSP } from '../../src/services/domain/system/templates/pickerScript';

afterEach(() => { vi.useRealTimers(); });

describe('pages kept for the Scrape Inspector', () => {
  const page = (html: string) => ({ url: 'https://example.com/', html });

  it('drops the oldest page beyond 20, and never the new one for its size', () => {
    const service = new DebugService();
    const ids = Array.from({ length: 21 }, (_, i) => service.cacheInspectedPage(page(`p${i}`)));
    expect(service.getInspectedPage(ids[0]!)).toBeNull();
    expect(service.getInspectedPage(ids[20]!)?.html).toBe('p20');

    const small = service.cacheInspectedPage(page('small'));
    const big = service.cacheInspectedPage(page('x'.repeat(60_000_001)));
    expect(service.getInspectedPage(small)).toBeNull();
    expect(service.getInspectedPage(big)).not.toBeNull();
  });

  it('forgets a page after half an hour', () => {
    vi.useFakeTimers();
    const service = new DebugService();
    const id = service.cacheInspectedPage(page('p'));
    vi.advanceTimersByTime(29 * 60_000);
    expect(service.getInspectedPage(id)).not.toBeNull();
    vi.advanceTimersByTime(2 * 60_000);
    expect(service.getInspectedPage(id)).toBeNull();
  });
});

describe('saved pages', () => {
  const code = /<script>([\s\S]*)<\/script>/.exec(pickerScript)![1]!;

  it('lets only the picker run, in an origin of its own', () => {
    const hash = createHash('sha256').update(code).digest('base64');
    expect(SAVED_PAGE_CSP).toContain(`script-src 'sha256-${hash}'`);
    expect(SAVED_PAGE_CSP).toContain('sandbox allow-scripts;');
    expect(SAVED_PAGE_CSP).not.toContain('allow-same-origin');
    expect(() => new vm.Script(code)).not.toThrow();
  });
});

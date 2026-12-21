import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const systemServiceMock = {
  getSettings: vi.fn(),
  saveDebugHtml: vi.fn(),
  cacheDebugHtml: vi.fn(),
  getCachedHtml: vi.fn(),
};

const databaseHealthMonitorMock = {
  getStatus: vi.fn(),
  sendAlertEmail: vi.fn(),
  clearSimulation: vi.fn(),
  setSimulatedState: vi.fn(),
};

const scrapeProductWithVotingMock = vi.fn();
const diagnoseSelectorsMock = vi.fn();
const evaluateSingleSelectorServerSideMock = vi.fn();
const evaluateCachedHtmlMock = vi.fn();
const tryAIExtractionMock = vi.fn();

vi.mock('../../src/services/domain/system', () => ({
  systemService: systemServiceMock,
  databaseHealthMonitor: databaseHealthMonitorMock,
}));

vi.mock('../../src/services/scraper', () => ({
  scrapeProductWithVoting: scrapeProductWithVotingMock,
  diagnoseSelectors: diagnoseSelectorsMock,
  evaluateSingleSelectorServerSide: evaluateSingleSelectorServerSideMock,
  evaluateCachedHtml: evaluateCachedHtmlMock,
}));

vi.mock('../../src/utils/cache', () => ({
  configCache: {
    getConfig: vi.fn().mockResolvedValue(null),
  },
  regionalMappingCache: {
    getLookupDomain: vi.fn().mockResolvedValue('example.com'),
  },
}));

vi.mock('../../src/services/ai', () => ({
  tryAIExtraction: tryAIExtractionMock,
}));

vi.mock('../../src/utils/system/url-safety', () => ({
  assertUrlIsSafe: vi.fn().mockResolvedValue(undefined),
}));

describe('Admin Debug Routes (/api/admin/debug)', () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const router = (await import('../../src/routes/admin/debug')).default;
    const app = express();
    app.use(express.json());
    app.use('/api/admin/debug', router);

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  describe('GET /api/admin/debug/status', () => {
    it('returns enabled: true when debug_page_enabled is set', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'true' });

      const res = await fetch(`${baseUrl}/api/admin/debug/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({ enabled: true });
    });

    it('returns enabled: false when disabled', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'false' });

      const res = await fetch(`${baseUrl}/api/admin/debug/status`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({ enabled: false });
    });
  });

  describe('POST /api/admin/debug/extract', () => {
    it('returns 400 when url is missing', async () => {
      const res = await fetch(`${baseUrl}/api/admin/debug/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBe('URL is required');
    });

    it('returns 403 when debug page is disabled in system settings', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'false' });

      const res = await fetch(`${baseUrl}/api/admin/debug/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/item' }),
      });
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toContain('Debug page is currently disabled');
    });

    it('runs scraper extraction when enabled', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'true' });
      scrapeProductWithVotingMock.mockResolvedValueOnce({
        url: 'https://example.com/item',
        price: { price: 29.99 },
        html: '<html><body>price: 29.99</body></html>',
      });
      systemServiceMock.saveDebugHtml.mockReturnValueOnce('/debug_html/test.html');

      const res = await fetch(`${baseUrl}/api/admin/debug/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/item', returnHtml: false }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.price).toEqual({ price: 29.99 });
      expect(data.debugFileUrl).toBe('/debug_html/test.html');
      // returnHtml is false so html is omitted
      expect(data.html).toBeUndefined();
    });
  });

  describe('GET /api/admin/debug/db-health', () => {
    it('returns database health status', async () => {
      databaseHealthMonitorMock.getStatus.mockReturnValueOnce({
        state: 'HEALTHY',
        lastChecked: '2026-11-23T00:00:00.000Z',
      });

      const res = await fetch(`${baseUrl}/api/admin/debug/db-health`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.state).toBe('HEALTHY');
    });
  });

  describe('POST /api/admin/debug/db-health/test-alert', () => {
    it('returns 200 when alert email succeeds', async () => {
      databaseHealthMonitorMock.sendAlertEmail.mockResolvedValueOnce({ success: true });

      const res = await fetch(`${baseUrl}/api/admin/debug/db-health/test-alert`, {
        method: 'POST',
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.message).toBe('Test alert successfully sent');
    });

    it('returns 500 when alert email fails', async () => {
      databaseHealthMonitorMock.sendAlertEmail.mockResolvedValueOnce({ success: false, error: 'SMTP failed' });

      const res = await fetch(`${baseUrl}/api/admin/debug/db-health/test-alert`, {
        method: 'POST',
      });
      expect(res.status).toBe(500);
      const data = await res.json();
      expect(data.error).toBe('Failed to send alert');
    });
  });

  describe('POST /api/admin/debug/db-health/simulate', () => {
    it('clears simulation on RESET', async () => {
      const res = await fetch(`${baseUrl}/api/admin/debug/db-health/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'RESET' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.message).toContain('Simulation cleared');
      expect(databaseHealthMonitorMock.clearSimulation).toHaveBeenCalled();
    });

    it('returns 400 on invalid simulation state', async () => {
      const res = await fetch(`${baseUrl}/api/admin/debug/db-health/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'INVALID_STATE' }),
      });
      expect(res.status).toBe(400);
    });

    it('sets simulated state on valid state', async () => {
      databaseHealthMonitorMock.getStatus.mockReturnValueOnce({ state: 'DEGRADED' });

      const res = await fetch(`${baseUrl}/api/admin/debug/db-health/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'DEGRADED' }),
      });
      expect(res.status).toBe(200);
      expect(databaseHealthMonitorMock.setSimulatedState).toHaveBeenCalledWith('DEGRADED');
    });
  });

  describe('POST /api/admin/debug/evaluate', () => {
    it('returns 403 when debug page is disabled', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'false' });

      const res = await fetch(`${baseUrl}/api/admin/debug/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/item', selector: '.price' }),
      });
      expect(res.status).toBe(403);
    });

    it('returns 400 when cached HTML session is missing', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'true' });
      systemServiceMock.getCachedHtml.mockReturnValueOnce(null);

      const res = await fetch(`${baseUrl}/api/admin/debug/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com/item', debugSessionId: 'expired' }),
      });
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toContain('Cached HTML session expired');
    });

    it('evaluates a single selector against cached HTML', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'true' });
      systemServiceMock.getCachedHtml.mockReturnValueOnce({
        url: 'https://example.com/item',
        html: '<div class="price">$19.99</div>',
      });
      evaluateSingleSelectorServerSideMock.mockResolvedValueOnce({
        selector: '.price',
        engine: 'css',
        method: 'text',
        rawMatchCount: 1,
        denoisedMatchCount: 1,
        error: null,
        matches: [{ value: '$19.99', status: null, parsedPrice: { price: 19.99, currency: 'USD' } }],
      });

      const res = await fetch(`${baseUrl}/api/admin/debug/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://example.com/item',
          debugSessionId: 'sess-1',
          selector: '.price',
        }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.rawMatchCount).toBe(1);
      expect(data.matches[0].parsedPrice).toEqual({ price: 19.99, currency: 'USD' });
    });

    it('runs full cached-HTML dry-run evaluation when no selector is provided', async () => {
      systemServiceMock.getSettings.mockResolvedValueOnce({ debug_page_enabled: 'true' });
      systemServiceMock.getCachedHtml.mockReturnValueOnce({
        url: 'https://example.com/item',
        html: '<div class="price">$24.99</div>',
      });
      evaluateCachedHtmlMock.mockResolvedValueOnce({
        url: 'https://example.com/item',
        price: { price: 24.99, currency: 'USD' },
        stockStatus: 'in_stock',
        selectorDiagnostics: [],
        fromCache: true,
        html: '<div class="price">$24.99</div>',
      });

      const res = await fetch(`${baseUrl}/api/admin/debug/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://example.com/item',
          debugSessionId: 'sess-1',
          config: { price_selectors: ['.price'] },
        }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.fromCache).toBe(true);
      expect(data.price).toEqual({ price: 24.99, currency: 'USD' });
      expect(data.html).toBeUndefined();
    });
  });
});

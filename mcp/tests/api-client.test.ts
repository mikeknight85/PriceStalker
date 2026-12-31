import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';
import { PriceStalkerApiClient, PriceStalkerApiError } from '../src/client/api.js';
import { buildClientHeaders, buildClientConfig } from '../src/cli/index.js';

vi.mock('axios');

describe('PriceStalkerApiClient', () => {
  let client: PriceStalkerApiClient;
  const mockAxiosInstance: any = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    interceptors: {
      response: {
        use: vi.fn()
      }
    }
  };

  beforeEach(() => {
    vi.resetAllMocks();
    (axios.create as any).mockReturnValue(mockAxiosInstance);
    client = new PriceStalkerApiClient({
      baseUrl: 'http://localhost:3001',
      apiToken: 'ps_test_token_123'
    });
  });

  it('initializes axios with correct baseURL and auth header', () => {
    expect(axios.create).toHaveBeenCalledWith({
      baseURL: 'http://localhost:3001',
      timeout: 30000,
      maxRedirects: 0,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ps_test_token_123'
      }
    });
  });

  it('merges extra headers while preserving Content-Type and Authorization', () => {
    (axios.create as any).mockClear();
    new PriceStalkerApiClient({
      baseUrl: 'https://ps.example.com/',
      apiToken: 'ps_live_token',
      headers: {
        'CF-Access-Client-Id': 'cf-id-123',
        'CF-Access-Client-Secret': 'cf-secret-456',
        'X-Proxy-Secret': 'proxy-secret',
        authorization: 'Basic should-be-ignored',
        'Content-Type': 'text/plain'
      }
    });

    expect(axios.create).toHaveBeenCalledWith({
      baseURL: 'https://ps.example.com',
      timeout: 30000,
      maxRedirects: 0,
      headers: {
        'CF-Access-Client-Id': 'cf-id-123',
        'CF-Access-Client-Secret': 'cf-secret-456',
        'X-Proxy-Secret': 'proxy-secret',
        'Content-Type': 'application/json',
        Authorization: 'Bearer ps_live_token'
      }
    });
  });

  it('clearCaches sends clear-settings-cache to singular /api/admin/command', async () => {
    mockAxiosInstance.post.mockResolvedValueOnce({
      data: { success: true, message: 'System caches cleared successfully' }
    });

    const res = await client.clearCaches();
    // Confirms fix for issue #163 route bug (/api/admin/commands -> /api/admin/command)
    expect(mockAxiosInstance.post).toHaveBeenCalledWith('/api/admin/command', {
      command: 'clear-settings-cache'
    });
    expect(res.success).toBe(true);
  });

  it('getItems fetches /api/products/items', async () => {
    const mockItems = [{ id: 1, name: 'GPU', target_price: 500 }];
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockItems });

    const res = await client.getItems();
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/products/items');
    expect(res).toEqual(mockItems);
  });

  it('getItem fetches /api/products/:id', async () => {
    const mockProduct = { id: 42, name: 'Monitor', current_price: 299 };
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockProduct });

    const res = await client.getItem(42);
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/products/42');
    expect(res).toEqual(mockProduct);
  });

  it('searchItems queries /api/products/search', async () => {
    const mockResults = [{ title: 'Keyboard', url: 'https://store.example/kb' }];
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockResults });

    const res = await client.searchItems('mechanical keyboard');
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/products/search', {
      params: { q: 'mechanical keyboard' }
    });
    expect(res).toEqual(mockResults);
  });

  it('getPriceHistory queries /api/prices/:id/history with optional days', async () => {
    const mockHistory = { history: [] };
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockHistory });

    const res = await client.getPriceHistory(10, 60);
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/prices/10/history', {
      params: { days: 60 }
    });
    expect(res).toEqual(mockHistory);
  });

  it('getStockHistory queries /api/prices/:id/stock-history', async () => {
    const mockStock = { history: [] };
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockStock });

    const res = await client.getStockHistory(10, 30);
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/prices/10/stock-history', {
      params: { days: 30 }
    });
    expect(res).toEqual(mockStock);
  });

  it('refreshProductPrice posts to /api/prices/:id/refresh', async () => {
    mockAxiosInstance.post.mockResolvedValueOnce({ data: { message: 'Refreshed' } });

    const res = await client.refreshProductPrice(5);
    expect(mockAxiosInstance.post).toHaveBeenCalledWith('/api/prices/5/refresh');
    expect(res.message).toBe('Refreshed');
  });

  it('getRetailerByDomain queries /api/admin/retailers/domain/:domain', async () => {
    const mockConfig = { domain: 'amazon.com', name_selectors: ['#title'] };
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockConfig });

    const res = await client.getRetailerByDomain('WWW.Amazon.com ');
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/admin/retailers/domain/amazon.com');
    expect(res).toEqual(mockConfig);
  });

  it('getRetailerByDomain returns null on 404', async () => {
    mockAxiosInstance.get.mockRejectedValueOnce({
      response: { status: 404 }
    });

    const res = await client.getRetailerByDomain('unknown.com');
    expect(res).toBeNull();
  });

  it('getLogs queries /api/admin/logs with uppercased level filter', async () => {
    const mockLogs = { logs: [], total: 0, page: 1, limit: 30 };
    mockAxiosInstance.get.mockResolvedValueOnce({ data: mockLogs });

    const res = await client.getLogs({ level: 'error', limit: 20 });
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/admin/logs', {
      params: { level: 'ERROR', limit: 20 }
    });
    expect(res).toEqual(mockLogs);
  });

  it('getDbHealth and getVersion call correct endpoints', async () => {
    mockAxiosInstance.get
      .mockResolvedValueOnce({ data: { status: 'healthy' } })
      .mockResolvedValueOnce({ data: { version: '2.2.0' } });

    const [health, version] = await Promise.all([
      client.getDbHealth(),
      client.getVersion()
    ]);

    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/admin/debug/db-health');
    expect(mockAxiosInstance.get).toHaveBeenCalledWith('/api/system/version');
    expect(health.status).toBe('healthy');
    expect(version.version).toBe('2.2.0');
  });

  it('debugExtract posts to /api/admin/debug/extract with options', async () => {
    const mockResult = { success: true, price: 49.99, name: 'Sample Item' };
    mockAxiosInstance.post.mockResolvedValueOnce({ data: mockResult });

    const res = await client.debugExtract({
      url: 'https://store.example/item',
      mode: 'standard',
      use_ai: true
    });

    expect(mockAxiosInstance.post).toHaveBeenCalledWith(
      '/api/admin/debug/extract',
      {
        url: 'https://store.example/item',
        mode: 'standard',
        use_ai: true
      },
      { timeout: 90000 }
    );
    expect(res).toEqual(mockResult);
  });

  describe('interceptors and PriceStalkerApiError', () => {
    it('wraps 403 response errors in PriceStalkerApiError with scope details', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const error403 = {
        response: {
          status: 403,
          data: { required: ['mcp:extract', 'admin:system'] }
        }
      };

      await expect(errorHandler(error403)).rejects.toThrow(PriceStalkerApiError);
      try {
        await errorHandler(error403);
      } catch (err) {
        expect(err).toBeInstanceOf(PriceStalkerApiError);
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(403);
        expect(apiErr.response).toBe(error403.response);
        expect(apiErr.message).toContain('mcp:extract, admin:system');
      }
    });

    it('wraps backend response.data.error into PriceStalkerApiError', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const errorResp = {
        response: {
          status: 400,
          data: { error: 'Invalid URL target' }
        }
      };

      try {
        await errorHandler(errorResp);
      } catch (err) {
        expect(err).toBeInstanceOf(PriceStalkerApiError);
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(400);
        expect(apiErr.response).toBe(errorResp.response);
        expect(apiErr.message).toBe('Invalid URL target');
      }
    });

    it('throws PriceStalkerApiError mentioning CF-Access headers on Cloudflare Access 302 redirect', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const error302 = {
        response: {
          status: 302,
          headers: {
            location: 'https://myteam.cloudflareaccess.com/cdn-cgi/access/login/ps.example.com'
          },
          data: ''
        }
      };

      await expect(errorHandler(error302)).rejects.toThrow(PriceStalkerApiError);
      try {
        await errorHandler(error302);
      } catch (err) {
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(302);
        expect(apiErr.message).toContain('CF-Access-Client-Id');
        expect(apiErr.message).toContain('CF-Access-Client-Secret');
      }
    });

    it('throws PriceStalkerApiError mentioning proxy options on generic 302 redirect', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const error302 = {
        response: {
          status: 302,
          headers: { location: 'https://sso.example.com/login' },
          data: ''
        }
      };

      try {
        await errorHandler(error302);
      } catch (err) {
        expect(err).toBeInstanceOf(PriceStalkerApiError);
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(302);
        expect(apiErr.message).toContain('CF-Access-Client-Id');
        expect(apiErr.message).toContain('CF-Access-Client-Secret');
        expect(apiErr.message).toContain('PRICESTALKER_HEADERS');
      }
    });

    it('throws PriceStalkerApiError mentioning Authentik on Authentik 302 redirect', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const error302 = {
        response: {
          status: 302,
          headers: { location: 'https://ps.example.com/outpost.goauthentik.io/start' },
          data: ''
        }
      };

      try {
        await errorHandler(error302);
      } catch (err) {
        expect(err).toBeInstanceOf(PriceStalkerApiError);
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(302);
        expect(apiErr.message).toContain('Authentik');
        expect(apiErr.message).toContain('/api/*');
        expect(apiErr.message).toContain('PRICESTALKER_HEADERS');
      }
    });

    it('throws PriceStalkerApiError mentioning CF-Access headers on non-JSON 403 HTML response', async () => {
      const errorHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][1];
      const error403Html = {
        response: {
          status: 403,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          data: '<!DOCTYPE html><html><title>Cloudflare Access</title><body>Forbidden</body></html>'
        }
      };

      try {
        await errorHandler(error403Html);
      } catch (err) {
        expect(err).toBeInstanceOf(PriceStalkerApiError);
        const apiErr = err as PriceStalkerApiError;
        expect(apiErr.status).toBe(403);
        expect(apiErr.message).toContain('CF-Access-Client-Id');
        expect(apiErr.message).toContain('CF-Access-Client-Secret');
      }
    });

    it('rejects 200 HTML login pages in the response success interceptor', async () => {
      const successHandler = mockAxiosInstance.interceptors.response.use.mock.calls[0][0];
      const html200 = {
        status: 200,
        headers: { 'content-type': 'text/html' },
        data: '<html><body>Sign in with Authentik (goauthentik)</body></html>'
      };

      await expect(successHandler(html200)).rejects.toThrow(PriceStalkerApiError);
    });
  });

  describe('buildClientHeaders and buildClientConfig', () => {
    it('attaches both CF-Access headers when both env vars are set without logging', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const headers = buildClientHeaders({
        PRICESTALKER_CF_ACCESS_CLIENT_ID: 'id-123.access',
        PRICESTALKER_CF_ACCESS_CLIENT_SECRET: 'super-secret-xyz'
      });

      expect(headers).toEqual({
        'CF-Access-Client-Id': 'id-123.access',
        'CF-Access-Client-Secret': 'super-secret-xyz'
      });
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it('omits headers when neither CF-Access env var is set', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const headers = buildClientHeaders({});
      const config = buildClientConfig({ url: 'https://ps.example.com', token: 'tok' }, {});

      expect(headers).toEqual({});
      expect(config).toEqual({ baseUrl: 'https://ps.example.com', apiToken: 'tok' });
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it('skips both headers and warns on stderr (not stdout) when only client ID is set', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const headers = buildClientHeaders({
        PRICESTALKER_CF_ACCESS_CLIENT_ID: 'only-id'
      });

      expect(headers).toEqual({});
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledTimes(1);
    });

    it('skips both headers, warns on stderr, and never logs the secret when only client secret is set', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const secretVal = 'cf-secret-do-not-leak-999';

      const headers = buildClientHeaders({
        PRICESTALKER_CF_ACCESS_CLIENT_SECRET: secretVal
      });

      expect(headers).toEqual({});
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).not.toContain(secretVal);
    });

    it('merges PRICESTALKER_HEADERS with CF-Access headers and strips protected headers', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const config = buildClientConfig(
        {},
        {
          PRICESTALKER_URL: 'https://ps.example.com',
          PRICESTALKER_TOKEN: 'ps_tok',
          PRICESTALKER_HEADERS: JSON.stringify({
            'X-Proxy-Secret': 'authentik-bypass',
            Authorization: 'Basic nope',
            'content-type': 'text/plain'
          }),
          PRICESTALKER_CF_ACCESS_CLIENT_ID: 'cf-id',
          PRICESTALKER_CF_ACCESS_CLIENT_SECRET: 'cf-sec'
        }
      );

      expect(config).toEqual({
        baseUrl: 'https://ps.example.com',
        apiToken: 'ps_tok',
        headers: {
          'X-Proxy-Secret': 'authentik-bypass',
          'CF-Access-Client-Id': 'cf-id',
          'CF-Access-Client-Secret': 'cf-sec'
        }
      });
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    });

    it('warns on stderr without leaking raw value when PRICESTALKER_HEADERS is invalid JSON', () => {
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const badPayload = '{"X-Secret":"leaky-val"';

      const headers = buildClientHeaders({
        PRICESTALKER_HEADERS: badPayload
      });

      expect(headers).toEqual({});
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0][0])).not.toContain('leaky-val');
    });
  });

  describe('debugExtract', () => {
    it('overrides request timeout to at least 90000ms and forwards diagnostic options', async () => {
      mockAxiosInstance.post.mockResolvedValueOnce({
        data: { success: true, price: 49.95, upstreamStatus: 200 }
      });

      const res = await client.debugExtract({
        url: 'https://example.com/item',
        mode: 'standard',
        returnHtml: true,
        stripNoise: true,
        htmlMaxChars: 50000
      });

      expect(mockAxiosInstance.post).toHaveBeenCalledWith(
        '/api/admin/debug/extract',
        {
          url: 'https://example.com/item',
          mode: 'standard',
          returnHtml: true,
          stripNoise: true,
          htmlMaxChars: 50000
        },
        { timeout: 90000 }
      );
      expect(res.success).toBe(true);
    });
  });
});

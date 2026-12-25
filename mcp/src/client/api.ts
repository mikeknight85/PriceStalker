import axios, { AxiosInstance, AxiosResponse } from 'axios';
import {
  PriceStalkerClientConfig,
  Item,
  ProductListing,
  PriceHistoryResult,
  StockHistoryResult,
  RetailerConfig,
  SystemLogsResponse,
  SearXNGSearchResult,
  ExtractionResult
} from './types.js';

export class PriceStalkerApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly response?: AxiosResponse
  ) {
    super(message);
    this.name = 'PriceStalkerApiError';
  }
}

function getResponseHeader(response: AxiosResponse, name: string): string | undefined {
  const headers = response.headers;
  if (!headers || typeof headers !== 'object') return undefined;

  const target = name.toLowerCase();
  if ('get' in headers && typeof headers.get === 'function') {
    const val = headers.get(name) ?? headers.get(target);
    return typeof val === 'string' ? val : undefined;
  }

  for (const [key, val] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target) {
      if (typeof val === 'string') return val;
      if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
    }
  }
  return undefined;
}

function isHtmlResponse(response: AxiosResponse): boolean {
  const contentType = getResponseHeader(response, 'content-type') || '';
  if (contentType.toLowerCase().includes('text/html')) {
    return true;
  }
  return (
    typeof response.data === 'string' &&
    /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(response.data)
  );
}

function buildUpstreamProxyErrorMessage(response: AxiosResponse): string {
  const location = getResponseHeader(response, 'location') || '';
  const cfRay = getResponseHeader(response, 'cf-ray');
  const cfMitigated = getResponseHeader(response, 'cf-mitigated');
  const body = typeof response.data === 'string' ? response.data : '';

  const isCloudflareAccess =
    /cloudflareaccess\.com|\/cdn-cgi\/access\//i.test(location) ||
    Boolean(cfRay || cfMitigated) ||
    /cloudflareaccess\.com|cloudflare\s+access|cf-access/i.test(body);

  if (isCloudflareAccess) {
    return `Blocked by Cloudflare Access (HTTP ${response.status}). Set PRICESTALKER_CF_ACCESS_CLIENT_ID and PRICESTALKER_CF_ACCESS_CLIENT_SECRET (CF-Access-Client-Id / CF-Access-Client-Secret headers).`;
  }

  const isAuthentik =
    /outpost\.goauthentik\.io|authentik/i.test(location) ||
    /outpost\.goauthentik\.io|goauthentik/i.test(body);

  if (isAuthentik) {
    return `Blocked by upstream Authentik proxy (HTTP ${response.status}). Exempt /api/* in Authentik Unauthenticated Paths or configure PRICESTALKER_HEADERS with a reverse-proxy bypass header.`;
  }

  return `Blocked by upstream access proxy (HTTP ${response.status}). If behind Cloudflare Access, set PRICESTALKER_CF_ACCESS_CLIENT_ID and PRICESTALKER_CF_ACCESS_CLIENT_SECRET (CF-Access-Client-Id / CF-Access-Client-Secret headers). If behind Authentik or another auth proxy, exempt /api/* or configure PRICESTALKER_HEADERS.`;
}

export class PriceStalkerApiClient {
  private client: AxiosInstance;
  readonly baseUrl: string;

  constructor(config: PriceStalkerClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    const extraHeaders: Record<string, string> = {};
    if (config.headers) {
      for (const [key, value] of Object.entries(config.headers)) {
        const lower = key.toLowerCase();
        if (lower === 'content-type' || lower === 'authorization') continue;
        extraHeaders[key] = value;
      }
    }

    this.client = axios.create({
      baseURL: this.baseUrl,
      timeout: config.timeout || 30000,
      maxRedirects: 0,
      headers: {
        ...extraHeaders,
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiToken}`
      }
    });

    // Intercept error responses to provide clear messages and token scope guidance
    this.client.interceptors.response.use(
      response => {
        if (response && isHtmlResponse(response)) {
          return Promise.reject(
            new PriceStalkerApiError(
              buildUpstreamProxyErrorMessage(response),
              response.status ?? 200,
              response
            )
          );
        }
        return response;
      },
      error => {
        if (error.response?.status === 302) {
          return Promise.reject(
            new PriceStalkerApiError(
              buildUpstreamProxyErrorMessage(error.response),
              302,
              error.response
            )
          );
        }
        if (error.response?.status === 403) {
          if (isHtmlResponse(error.response) || typeof error.response.data === 'string') {
            return Promise.reject(
              new PriceStalkerApiError(
                buildUpstreamProxyErrorMessage(error.response),
                403,
                error.response
              )
            );
          }
          const data = error.response.data;
          const required = data?.required ? (Array.isArray(data.required) ? data.required.join(', ') : data.required) : undefined;
          const message = required
            ? `Forbidden: System API token lacks required scope [${required}]. Grant this scope in Admin -> API Tokens.`
            : `Forbidden: Access denied (${data?.error || 'insufficient token privileges'}).`;
          return Promise.reject(new PriceStalkerApiError(message, 403, error.response));
        }
        if (error.response?.data?.error) {
          const message = typeof error.response.data.error === 'string'
            ? error.response.data.error
            : JSON.stringify(error.response.data.error);
          return Promise.reject(new PriceStalkerApiError(message, error.response.status, error.response));
        }
        return Promise.reject(error);
      }
    );
  }

  // --- Items & Products ---

  async getItems(): Promise<Item[]> {
    const response = await this.client.get<Item[]>('/api/products/items');
    return Array.isArray(response.data) ? response.data : [];
  }

  async getItem(productId: number): Promise<ProductListing> {
    const response = await this.client.get<ProductListing>(`/api/products/${productId}`);
    return response.data;
  }

  // --- Search ---

  async searchItems(query: string): Promise<SearXNGSearchResult[]> {
    const response = await this.client.get<SearXNGSearchResult[]>('/api/products/search', {
      params: { q: query }
    });
    return Array.isArray(response.data) ? response.data : [];
  }

  // --- Prices & Stock History ---

  async getPriceHistory(productId: number, days?: number): Promise<PriceHistoryResult> {
    const response = await this.client.get<PriceHistoryResult>(`/api/prices/${productId}/history`, {
      params: days ? { days } : undefined
    });
    return response.data;
  }

  async getStockHistory(productId: number, days: number = 30): Promise<StockHistoryResult> {
    const response = await this.client.get<StockHistoryResult>(`/api/prices/${productId}/stock-history`, {
      params: { days }
    });
    return response.data;
  }

  async refreshProductPrice(productId: number): Promise<unknown> {
    const response = await this.client.post(`/api/prices/${productId}/refresh`);
    return response.data;
  }

  // --- Retailers ---

  async getRetailerByDomain(domain: string): Promise<RetailerConfig | null> {
    const normalizedDomain = domain.trim().toLowerCase().replace(/^www\./, '');
    try {
      const response = await this.client.get<RetailerConfig>(`/api/admin/retailers/domain/${encodeURIComponent(normalizedDomain)}`);
      return response.data;
    } catch (e: unknown) {
      if (typeof e === 'object' && e !== null && 'response' in e) {
        const resp = (e as { response?: { status?: number } }).response;
        if (resp?.status === 404) return null;
      }
      throw e;
    }
  }

  // --- Diagnostics & System Operations ---

  async clearCaches(): Promise<{ success: boolean; message: string }> {
    // Note: The backend route is singular '/api/admin/command'
    const response = await this.client.post<{ success: boolean; message: string }>('/api/admin/command', {
      command: 'clear-settings-cache'
    });
    return response.data;
  }

  async getLogs(params: {
    page?: number;
    limit?: number;
    level?: string;
    context?: string;
    search?: string;
  } = {}): Promise<SystemLogsResponse> {
    const normalizedParams = {
      ...params,
      ...(params.level ? { level: params.level.toUpperCase() } : {})
    };
    const response = await this.client.get<SystemLogsResponse>('/api/admin/logs', { params: normalizedParams });
    return response.data;
  }

  async getDbHealth(): Promise<unknown> {
    const response = await this.client.get('/api/admin/debug/db-health');
    return response.data;
  }

  async getVersion(): Promise<{ version: string }> {
    const response = await this.client.get<{ version: string }>('/api/system/version');
    return response.data;
  }

  async debugExtract(options: {
    url: string;
    config?: Partial<RetailerConfig>;
    mode?: 'bypass' | 'standard';
    returnHtml?: boolean;
    stripNoise?: boolean;
    htmlMaxChars?: number;
    use_ai?: boolean;
    force_ai?: boolean;
    productId?: number;
  }): Promise<ExtractionResult> {
    const defaultTimeout = typeof this.client.defaults?.timeout === 'number' ? this.client.defaults.timeout : 0;
    const response = await this.client.post<ExtractionResult>('/api/admin/debug/extract', options, {
      timeout: Math.max(defaultTimeout, 90000)
    });
    return response.data;
  }
}

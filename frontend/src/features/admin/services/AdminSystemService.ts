import { api, type RequestOptions } from '../../../api/client';
import { 
  SystemSettings, 
  SystemApiToken, 
  CreateSystemApiTokenResponse,
  SystemLogsResponse,
  TokenScopeOption,
  TelemetryStatusResponse,
  UrlCanonicalRule,
  TestCanonicalRuleResponse,
  AdminAboutResponse
} from '../../../types/api';

export const AdminSystemService = {
  getDebugStatus: () => api.get<{ enabled: boolean }>('/admin/debug/status'),
  getSystemSettings: (options?: RequestOptions) => api.get<SystemSettings>('/admin/settings', options),
  updateSystemSettings: (settings: Partial<SystemSettings>) => api.put<SystemSettings>('/admin/settings', settings),
  getTelemetryStatus: (options?: RequestOptions) => api.get<TelemetryStatusResponse>('/admin/settings/telemetry', options),
  getAboutInfo: (options?: RequestOptions) => api.get<AdminAboutResponse>('/admin/about', options),
  sendTelemetryPing: () => api.post<{ success: boolean; error?: string }>('/admin/settings/telemetry/ping'),
  resetSystemSettings: (scope: 'all' | 'selectors' | 'phrases' | 'network' = 'all') =>
    api.post<{ success: boolean; settings: SystemSettings; reset_count: number }>('/admin/settings/reset', { scope }),
  testCanonicalRule: (url: string, rules?: UrlCanonicalRule[]) =>
    api.post<TestCanonicalRuleResponse>('/admin/settings/test-canonical-rule', { url, rules }),
  testSearXNG: (url: string, engines?: string) => api.post<{ success: boolean; message: string; error?: string }>('/admin/command', { command: 'test-searxng', params: { url, engines } }),
  testBrowserScraper: (url: string) => api.post<{ success: boolean; message?: string; error?: string }>('/admin/command', { command: 'test-browser-scraper', params: { url } }),
  executeCommand: (command: string, params?: any) => api.post('/admin/command', { command, params }),

  // Logs
  getLogs: (params: {
    page?: number;
    limit?: number;
    level?: string;
    context?: string;
    search?: string;
    requestId?: string;
    domain?: string;
    productId?: number;
    scope?: 'system' | 'scrape' | 'all';
  }) =>
    api.get<SystemLogsResponse>('/admin/logs', { params }),
  deleteLogs: (ids: number[]) => api.delete('/admin/logs', { data: { ids } }),
  clearLogs: (params: {
    level?: string;
    context?: string;
    search?: string;
    requestId?: string;
    domain?: string;
    productId?: number;
    scope?: 'system' | 'scrape' | 'all';
  }) =>
    api.delete('/admin/logs/clear', { params }),

  // System API Tokens
  getSystemApiTokens: (options?: RequestOptions) => api.get<SystemApiToken[]>('/admin/system-tokens', options),
  getSystemApiTokenScopes: (options?: RequestOptions) =>
    api.get<{ scopes: TokenScopeOption[] }>('/admin/system-tokens/scopes', options),
  createSystemApiToken: (data: { label: string; description?: string; expires_at?: string; scopes?: string[] }) =>
    api.post<CreateSystemApiTokenResponse>('/admin/system-tokens', data),
  deleteSystemApiToken: (id: number) => api.delete(`/admin/system-tokens/${id}`),
};

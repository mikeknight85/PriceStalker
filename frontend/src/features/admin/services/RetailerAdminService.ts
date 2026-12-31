import { api, type RequestOptions } from '../../../api/client';
import { DiscoveredVariant, RetailerConfig, RetailerVariantConfig, TestRetailerConfigResult } from '../../../types/api';

export const RetailerAdminService = {
  getRetailers: (options?: RequestOptions) => api.get<RetailerConfig[]>('/admin/retailers', options),
  getRetailerByDomain: (domain: string) => api.get<RetailerConfig>(`/admin/retailers/domain/${domain}`),
  lookupRetailerByUrl: (url: string) => api.get<RetailerConfig>('/admin/retailers/lookup', { params: { url } }),
  testRetailerConfig: (config: Partial<RetailerConfig>, testUrl: string) =>
    api.post<TestRetailerConfigResult>('/admin/retailers/test', { config, url: testUrl }),
  upsertRetailer: (config: Partial<RetailerConfig>) =>
    api.post<RetailerConfig>('/admin/retailers', config),
  deleteRetailer: (id: number) => api.delete(`/admin/retailers/${id}`),

  debugExtract: (url: string, config?: Partial<RetailerConfig>, mode?: string, returnHtml?: boolean, use_ai?: boolean, force_ai?: boolean) => 
    api.post<any>('/admin/debug/extract', { url, config, mode, returnHtml, use_ai, force_ai }),
  debugEvaluate: (payload: { url: string; debugSessionId?: string | null; html?: string; config?: Partial<RetailerConfig> }) =>
    api.post<import('../../../types/api').DebugExtractResponse>('/admin/debug/evaluate', payload),
  debugEvaluateSelector: (payload: { url: string; selector: string; debugSessionId?: string | null; html?: string; config?: Partial<RetailerConfig> }) =>
    api.post<import('../../../types/api').SingleSelectorEvalResult>('/admin/debug/evaluate', payload),
  remapRetailer: (url: string) =>
    api.post<{ success: boolean; retailer: RetailerConfig; trace: string[] }>('/admin/retailers/remap', { url }),
  detectVariantStrategy: (url: string, config?: Partial<RetailerConfig>) =>
    api.post<{ found: boolean; variant_config?: RetailerVariantConfig; variants: DiscoveredVariant[]; error?: string }>(
      '/admin/retailers/detect-variant-strategy',
      { url, config }
    ),
};

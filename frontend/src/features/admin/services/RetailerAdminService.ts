import { api, type RequestOptions } from '../../../api/client';
import {
  DiscoveredVariant,
  InspectFetchOverride,
  InspectResponse,
  RetailerConfig,
  RetailerVariantConfig,
  SelectorDiagnosticCategory,
  SingleSelectorEvalResult,
  TestRetailerConfigResult,
} from '../../../types/api';

export const RetailerAdminService = {
  getRetailers: (options?: RequestOptions) => api.get<RetailerConfig[]>('/admin/retailers', options),
  getRetailerByDomain: (domain: string) => api.get<RetailerConfig>(`/admin/retailers/domain/${domain}`),
  lookupRetailerByUrl: (url: string) => api.get<RetailerConfig>('/admin/retailers/lookup', { params: { url } }),
  testRetailerConfig: (config: Partial<RetailerConfig>, testUrl: string) =>
    api.post<TestRetailerConfigResult>('/admin/retailers/test', { config, url: testUrl }),
  upsertRetailer: (config: Partial<RetailerConfig>) =>
    api.post<RetailerConfig>('/admin/retailers', config),
  deleteRetailer: (id: number) => api.delete(`/admin/retailers/${id}`),

  /** Saves only the given selector lists. Answers 409 when one is no longer what `from` says. */
  saveSelectorChanges: (payload: { domain: string; name?: string | null; changes: Record<string, { from: string[]; to: string[] }> }) =>
    api.post<RetailerConfig>('/admin/retailers/selectors', payload),

  inspectPage: (payload: {
    url: string;
    productId?: number;
    variant_id?: string | null;
    variant_options?: string[] | null;
    variant_label?: string | null;
    fetch?: InspectFetchOverride;
  }) => api.post<InspectResponse>('/admin/debug/inspect', payload),
  evaluateDraft: (debugSessionId: string, config: Partial<RetailerConfig>) =>
    api.post<InspectResponse>('/admin/debug/evaluate', { debugSessionId, config }),
  testSelector: (payload: { debugSessionId: string; selector: string; category: SelectorDiagnosticCategory; config: Partial<RetailerConfig> }) =>
    api.post<SingleSelectorEvalResult>('/admin/debug/evaluate', payload),
  remapRetailer: (url: string) =>
    api.post<{ success: boolean; retailer: RetailerConfig; trace: string[] }>('/admin/retailers/remap', { url }),
  detectVariantStrategy: (url: string, config?: Partial<RetailerConfig>) =>
    api.post<{ found: boolean; variant_config?: RetailerVariantConfig; variants: DiscoveredVariant[]; error?: string }>(
      '/admin/retailers/detect-variant-strategy',
      { url, config }
    ),
};

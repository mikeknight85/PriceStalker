import { api, type RequestOptions } from '../../../api/client';

/** One optional price source. The API key itself never reaches the browser. */
export interface PriceSourceAdminView {
  id: string;
  label: string;
  retailer: string;
  website: string;
  /** What each check sends to the service. */
  data_notice: string;
  has_api_key: boolean;
  last_error: { message: string; at: string; paused_until: string | null } | null;
}

export const PriceSourceAdminService = {
  list: (options?: RequestOptions) => api.get<PriceSourceAdminView[]>('/admin/price-sources', options),
  /**
   * api_key is three-state on the wire: undefined keeps the stored key, null
   * removes it, a string replaces it.
   */
  setApiKey: (id: string, apiKey: string | null) =>
    api.put<PriceSourceAdminView[]>(`/admin/price-sources/${encodeURIComponent(id)}`, { api_key: apiKey }),
};

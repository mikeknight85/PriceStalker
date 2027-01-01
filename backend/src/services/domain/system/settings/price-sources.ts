import { systemSettingsRepository } from '../../../../models';
import { logger } from '../../../../utils/system/logger';
import { settingsCache } from '../../../../utils/cache';
import {
  clearPriceSourceError,
  getPriceSourceError,
  getPriceSourceProvider,
  listPriceSourceProviders,
  priceSourceKeySetting,
  PriceSourceAdminView,
} from '../../../scraper/sources';

/**
 * API keys for the optional price sources (issue #352).
 *
 * Instance-wide, stored in `system_settings` as `price_source_<id>_api_key`,
 * and write-only: every answer carries `has_api_key`, never the key. The same
 * three-state contract as the OIDC client secret:
 *
 *   undefined   -> leave the stored key alone
 *   null or ''  -> remove it
 *   string      -> replace it
 */
export class PriceSourceSettingsService {
  async list(): Promise<PriceSourceAdminView[]> {
    const views: PriceSourceAdminView[] = [];
    for (const provider of listPriceSourceProviders()) {
      const stored = await systemSettingsRepository.get(priceSourceKeySetting(provider.id));
      views.push({
        id: provider.id,
        label: provider.label,
        retailer: provider.retailer,
        website: provider.website,
        data_notice: provider.dataNotice,
        has_api_key: !!stored,
        last_error: getPriceSourceError(provider.id),
      });
    }
    return views;
  }

  async setApiKey(id: string, apiKey: unknown, userId: number): Promise<PriceSourceAdminView[]> {
    const provider = getPriceSourceProvider(id);
    if (!provider) {
      throw Object.assign(new Error(`Unknown price source: ${id}`), { statusCode: 404 });
    }
    if (apiKey !== undefined && apiKey !== null && typeof apiKey !== 'string') {
      throw Object.assign(new Error('api_key must be a string or null'), { statusCode: 400 });
    }

    if (apiKey !== undefined) {
      const key = priceSourceKeySetting(provider.id);
      const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
      if (trimmed) {
        await systemSettingsRepository.set(key, trimmed);
        logger.info(`Settings | Price Source Key Saved | ${provider.id} | ID: ${userId}`, 'Admin');
      } else {
        await systemSettingsRepository.remove(key);
        logger.info(`Settings | Price Source Key Removed | ${provider.id} | ID: ${userId}`, 'Admin');
      }
      // The error, and any pause it caused, belonged to the previous key.
      clearPriceSourceError(provider.id);
      // Scrapes read the key through the settings cache.
      settingsCache.clear();
    }

    return this.list();
  }
}

export const priceSourceSettingsService = new PriceSourceSettingsService();

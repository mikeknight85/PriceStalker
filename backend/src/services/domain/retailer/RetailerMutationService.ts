import { retailerRepository, RetailerConfig } from '../../../models';
import { configCache } from '../../../utils/cache';
import { logger } from '../../../utils/system/logger';
import { BROWSER_STOCK_MODES } from '../../../types/browser-stock';
import { assertValidVariantConfig } from './variant-config-validation';
import { RetailerQueryService } from './RetailerQueryService';
import { getPriceSourceProvider } from '../../scraper/sources';

export class RetailerMutationService {
  constructor(private queryService: RetailerQueryService) {}

  /**
   * Add or update a retailer configuration
   */
  async upsertRetailer(config: any): Promise<RetailerConfig | null> {
    const { domain, forceNameRemoval } = config;
    if (!domain) {
      throw new Error('Domain is required');
    }
    assertValidVariantConfig(config.variant_config);
    const stockMode = config.browser_stock_mode;
    if (stockMode !== undefined && stockMode !== null && !BROWSER_STOCK_MODES.includes(stockMode)) {
      throw Object.assign(new Error('Stock from Browser must be automatic, on or off.'), { statusCode: 400 });
    }

    // A price source must be one the registry knows (issue #352). An unknown id
    // would be stored and then silently ignored by every scrape.
    if (config.price_source !== undefined && config.price_source !== null && config.price_source !== '') {
      if (typeof config.price_source !== 'string' || !getPriceSourceProvider(config.price_source)) {
        throw Object.assign(new Error(`Unknown price source: ${String(config.price_source)}`), { statusCode: 400 });
      }
    }

    const updated = await retailerRepository.upsert({ ...config, forceNameRemoval });

    // Invalidate cache
    configCache.invalidate(domain);
    
    const manualTrace: string[] = [
      `Name: ${updated.name || 'Unknown'}`,
      `Domain: ${updated.domain}`,
      `Active: ${updated.active ? 'Yes' : 'No'}`,
      `Engine: ${updated.use_browser_scraper ? 'Browser Scraper' : (updated.use_impersonated_http ? 'Impersonated HTTP (Impit)' : 'Standard (HTTP)')}`
    ];
    if (updated.name_selectors?.length > 0) manualTrace.push(`Name Selectors: ${JSON.stringify(updated.name_selectors)}`);
    if (updated.price_selectors?.length > 0) manualTrace.push(`Price Selectors: ${JSON.stringify(updated.price_selectors)}`);
    if (updated.deal_price_selectors?.length > 0) manualTrace.push(`Deal Price Selectors: ${JSON.stringify(updated.deal_price_selectors)}`);
    if (updated.member_price_selectors?.length > 0) manualTrace.push(`Member Price Selectors: ${JSON.stringify(updated.member_price_selectors)}`);
    if (updated.original_price_selectors?.length > 0) manualTrace.push(`Original Price Selectors: ${JSON.stringify(updated.original_price_selectors)}`);
    if (updated.image_selectors?.length > 0) manualTrace.push(`Image Selectors: ${JSON.stringify(updated.image_selectors)}`);
    if (updated.stock_selectors?.length > 0) manualTrace.push(`Stock Selectors: ${JSON.stringify(updated.stock_selectors)}`);
    if (updated.exclusion_selectors?.length > 0) manualTrace.push(`Exclusion Selectors: ${JSON.stringify(updated.exclusion_selectors)}`);
    
    const jsonldKeys = [];
    if (updated.jsonld_name_key) jsonldKeys.push(`name: ${updated.jsonld_name_key}`);
    if (updated.jsonld_price_key) jsonldKeys.push(`price: ${updated.jsonld_price_key}`);
    if (updated.jsonld_image_key) jsonldKeys.push(`image: ${updated.jsonld_image_key}`);
    if (jsonldKeys.length > 0) {
      manualTrace.push(`JSON-LD Keys: { ${jsonldKeys.join(', ')} }`);
    }

    if (updated.browser_stock_mode) manualTrace.push(`Stock from Browser: ${updated.browser_stock_mode}`);

    const settingsList = [];
    if (updated.use_proxy_http && updated.use_proxy_browser) {
      settingsList.push('Proxy (HTTP & Browser)');
    } else if (updated.use_proxy_http) {
      settingsList.push('Proxy (HTTP)');
    } else if (updated.use_proxy_browser) {
      settingsList.push('Proxy (Browser)');
    } else if (updated.use_proxy) {
      settingsList.push('Proxy');
    }
    if (updated.price_source) {
      settingsList.push(`Price source: ${updated.price_source}`);
    }
    if (settingsList.length > 0) {
      manualTrace.push(`Settings: ${settingsList.join(', ')}`);
    }

    logger.info(`Retailer ${domain} | Config Saved | Manual update`, 'Retailers', {
      trace: manualTrace
    });

    return updated;
  }

  /**
   * Delete a retailer configuration
   */
  async deleteRetailer(id: number): Promise<boolean> {
    // Get domain before delete for cache invalidation
    const retailers = await this.queryService.getAllRetailers(false);
    const target = retailers.find(r => r.id === id);

    const deleted = await retailerRepository.delete(id);
    if (!deleted) return false;

    if (target) {
      configCache.invalidate(target.domain);
      logger.info(`Retailer ${target.domain} | Config Deleted`, 'Retailers');
    }

    return true;
  }
}

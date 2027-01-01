import { systemSettingsRepository } from '../../../../models';
import { logger } from '../../../../utils/system/logger';
import { settingsCache, CANONICAL_SYSTEM_DEFAULTS } from '../../../../utils/cache';
import {
  DEFAULT_REFRESH_INTERVAL_SETTING_KEY,
  FALLBACK_REFRESH_INTERVAL_SECONDS,
  normaliseDefaultRefreshInterval,
} from '../../../../utils/system/check-interval';
import { PRICE_SOURCE_KEY_SETTING_PATTERN } from '../../../scraper/sources/registry';

/**
 * Removes price-source API keys (issue #352) from a settings map before it
 * leaves the server. They share `system_settings` with everything else, and
 * this map is what `GET /api/admin/settings` returns; the keys are write-only
 * and reported only as `has_api_key` by `/api/admin/price-sources`.
 */
export function withoutPriceSourceKeys(settings: Record<string, string>): Record<string, string> {
  const visible: Record<string, string> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!PRICE_SOURCE_KEY_SETTING_PATTERN.test(key)) visible[key] = value;
  }
  return visible;
}

const FULFILLMENT_NEGATION_KEY = 'generic_fulfillment_negation_phrases';
const MAX_FULFILLMENT_NEGATION_PHRASES = 200;
const MAX_FULFILLMENT_NEGATION_PHRASE_LENGTH = 200;

function invalidSetting(message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: 400 });
}

/**
 * These phrases are compiled into one pattern that runs over every scraped page,
 * and a value that is not a list of strings would throw on each scrape.
 */
function serialiseFulfillmentNegationPhrases(value: unknown): string {
  let candidate: unknown = value;
  if (typeof value === 'string') {
    try {
      candidate = JSON.parse(value);
    } catch {
      throw invalidSetting('Fulfillment negation phrases must be a valid JSON list');
    }
  }
  if (!Array.isArray(candidate) || !candidate.every((p): p is string => typeof p === 'string')) {
    throw invalidSetting('Fulfillment negation phrases must be a list of text phrases');
  }
  const phrases = Array.from(new Set(candidate.map((p) => p.trim()).filter(Boolean)));
  if (phrases.length > MAX_FULFILLMENT_NEGATION_PHRASES) {
    throw invalidSetting(`At most ${MAX_FULFILLMENT_NEGATION_PHRASES} fulfillment negation phrases are allowed`);
  }
  if (phrases.some((p) => p.length > MAX_FULFILLMENT_NEGATION_PHRASE_LENGTH)) {
    throw invalidSetting(
      `A fulfillment negation phrase can be at most ${MAX_FULFILLMENT_NEGATION_PHRASE_LENGTH} characters`
    );
  }
  return JSON.stringify(phrases);
}

export class SystemSettingsService {
  async getSettings(): Promise<Record<string, string>> {
    return withoutPriceSourceKeys(await systemSettingsRepository.getAll());
  }

  async getSetting(key: string): Promise<string | null> {
    return await systemSettingsRepository.get(key);
  }

  async updateSettings(updates: Record<string, any>, userId: number): Promise<Record<string, string>> {
    const updatedKeys: string[] = [];
    // Checked before anything is written, so a bad list cannot leave a half-saved form.
    if (updates[FULFILLMENT_NEGATION_KEY] !== undefined) {
      serialiseFulfillmentNegationPhrases(updates[FULFILLMENT_NEGATION_KEY]);
    }
    const validKeys = [
      'registration_enabled',
      'password_reset_enabled',
      'browser_timeout', 
      'browser_delay', 
      'scraper_proxy', 
      'remote_scraper_proxy',
      'http_proxy_all',
      'remote_scraper_url',
      'browser_scraper_enabled',
      'default_user_agent',
      'default_referrer',
      'generic_price_selectors',
      'generic_deal_price_selectors',
      'generic_member_price_selectors',
      'generic_pre_order_price_selectors',
      'generic_retailer_name_selectors',
      'generic_original_price_selectors',
      'generic_name_selectors',
      'generic_image_selectors',
      'generic_stock_selectors',
      'generic_exclusion_selectors',
      'generic_in_stock_phrases',
      'generic_out_of_stock_phrases',
      'generic_pre_order_phrases',
      'generic_fulfillment_negation_phrases',
      'generic_challenge_phrases',
      'debug_page_enabled',
      'retailer_updates_disabled',
      'scheduler_disabled',
      'prefer_jsonld_image',
      'searxng_url',
      'searxng_enabled',
      'searxng_engines',
      'telemetry_enabled',
      'telemetry_instance_id',
      'telemetry_last_ping_at',
      'url_canonical_rules',
      DEFAULT_REFRESH_INTERVAL_SETTING_KEY
    ];

    for (const key of validKeys) {
      if (updates[key] !== undefined) {
        await systemSettingsRepository.set(key, this.serialiseSetting(key, updates[key]));
        updatedKeys.push(key);
      }
    }

    if (updatedKeys.length > 0) {
      logger.info(`Settings | System Updated | ID: ${userId} | Keys: ${updatedKeys.join(', ')}`, 'Admin');
      settingsCache.clear();
    }

    return withoutPriceSourceKeys(await systemSettingsRepository.getAll());
  }

  /**
   * Resets specified settings categories to their canonical factory defaults (issue #264).
   */
  async resetToDefaults(
    scope: 'all' | 'selectors' | 'phrases' | 'network' = 'all',
    userId: number
  ): Promise<{ settings: Record<string, string>; reset_count: number }> {
    const selectorKeys = [
      'generic_price_selectors',
      'generic_deal_price_selectors',
      'generic_member_price_selectors',
      'generic_pre_order_price_selectors',
      'generic_retailer_name_selectors',
      'generic_original_price_selectors',
      'generic_name_selectors',
      'generic_image_selectors',
      'generic_stock_selectors',
      'generic_exclusion_selectors',
      // The AI selector lists are selector defaults like any other, and were
      // missing here: `CANONICAL_SYSTEM_DEFAULTS` is derived from
      // `CANONICAL_SELECTOR_ARRAYS`, so they were published as defaults while no
      // reset scope could restore them. Reset to Defaults silently skipped two
      // of the sixteen lists it appears to cover.
      'generic_ai_price_selectors',
      'generic_ai_image_selectors',
      'jsonld_image_key',
      'jsonld_name_key',
      'jsonld_price_key',
      'prefer_jsonld_image',
    ];

    const phraseKeys = [
      'generic_in_stock_phrases',
      'generic_out_of_stock_phrases',
      'generic_pre_order_phrases',
      'generic_fulfillment_negation_phrases',
      'generic_challenge_phrases',
    ];

    const networkKeys = [
      'default_user_agent',
      'default_referrer',
      'browser_timeout',
      'browser_delay',
      DEFAULT_REFRESH_INTERVAL_SETTING_KEY,
    ];

    /*
     * Settings that belong to none of the three narrow scopes. They are still
     * published as factory defaults, so `all` has to reach them or Reset to
     * Defaults silently leaves them alone -- the invariant #264 asserts.
     *
     * URL canonicalization rules are not selectors, not phrases and not
     * request tuning: they decide which URLs are the same product. A narrow
     * scope of their own can be added when the admin UI groups them, rather
     * than filing them under a heading they do not belong to.
     */
    const otherKeys = [
      'url_canonical_rules',
    ];

    let targetKeys: string[] = [];
    if (scope === 'selectors') targetKeys = selectorKeys;
    else if (scope === 'phrases') targetKeys = phraseKeys;
    else if (scope === 'network') targetKeys = networkKeys;
    else targetKeys = [...selectorKeys, ...phraseKeys, ...networkKeys, ...otherKeys];

    const currentSettings = await systemSettingsRepository.getAll();
    const resetKeys: string[] = [];
    for (const key of targetKeys) {
      const val = CANONICAL_SYSTEM_DEFAULTS[key];
      if (val !== undefined) {
        const serialised = this.serialiseSetting(key, val);
        if (currentSettings[key] !== serialised) {
          await systemSettingsRepository.set(key, serialised);
          resetKeys.push(key);
        }
      }
    }

    if (resetKeys.length > 0) {
      logger.info(`Settings | Reset to Defaults | ID: ${userId} | Scope: ${scope} | Keys: ${resetKeys.join(', ')}`, 'Admin');
      settingsCache.clear();
    }

    return {
      settings: withoutPriceSourceKeys(await systemSettingsRepository.getAll()),
      reset_count: resetKeys.length,
    };
  }

  /**
   * Everything in `system_settings` is stored as text, and for all but one key
   * that is just `String(value)`.
   *
   * The instance default check interval is held to a floor and a ceiling first
   * (issue #239). It is the one setting here that is applied to every product
   * somebody adds, so a five-minute value entered by hand -- or sent straight
   * to the API -- would multiply into traffic against every retailer on the
   * instance. An unusable value falls back to the 12 hours the form used to
   * hardcode rather than being stored as 'NaN' for the next reader to puzzle
   * over.
   */
  private serialiseSetting(key: string, value: any): string {
    if (key === DEFAULT_REFRESH_INTERVAL_SETTING_KEY) {
      return String(normaliseDefaultRefreshInterval(value) ?? FALLBACK_REFRESH_INTERVAL_SECONDS);
    }
    if (key === FULFILLMENT_NEGATION_KEY) {
      return serialiseFulfillmentNegationPhrases(value);
    }
    if (key === 'searxng_engines') {
      if (value === null || value === undefined) return '';
      return String(value)
        .split(',')
        .map(e => e.trim().toLowerCase())
        .filter(Boolean)
        .join(',');
    }

    if (key === 'url_canonical_rules') {
      let candidate: any = value;
      if (typeof value === 'string') {
        try {
          candidate = JSON.parse(value);
        } catch {
          throw new Error('Invalid URL canonicalization rules: payload must be valid JSON');
        }
      }
      if (!Array.isArray(candidate)) {
        throw new Error('Invalid URL canonicalization rules: rules must be an array');
      }

      const validated = candidate.map((rule, idx) => {
        if (!rule || typeof rule !== 'object') {
          throw new Error(`Invalid URL canonicalization rule at index ${idx}: expected an object`);
        }
        const { domain_pattern, path_match, path_replacement, description } = rule;
        if (!domain_pattern || typeof domain_pattern !== 'string') {
          throw new Error(`Invalid URL canonicalization rule at index ${idx}: domain_pattern is required`);
        }
        if (!path_match || typeof path_match !== 'string') {
          throw new Error(`Invalid URL canonicalization rule at index ${idx}: path_match is required`);
        }
        if (typeof path_replacement !== 'string') {
          throw new Error(`Invalid URL canonicalization rule at index ${idx}: path_replacement is required`);
        }

        try {
          new RegExp(domain_pattern);
        } catch (e: any) {
          throw new Error(`Invalid domain pattern regex at index ${idx}: ${e.message}`);
        }
        try {
          new RegExp(path_match);
        } catch (e: any) {
          throw new Error(`Invalid path match regex at index ${idx}: ${e.message}`);
        }

        return {
          domain_pattern: domain_pattern.trim(),
          path_match: path_match.trim(),
          path_replacement: path_replacement.trim(),
          description: typeof description === 'string' ? description.trim() : undefined,
        };
      });

      return JSON.stringify(validated);
    }
    return String(value);
  }
}

export const systemSettingsService = new SystemSettingsService();

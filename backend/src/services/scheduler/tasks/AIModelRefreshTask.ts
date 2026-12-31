import { logger } from '../../../utils/system/logger';
import { settingsCache } from '../../../utils/cache';
import { aiSettingsService } from '../../domain/system/settings/ai';
import type { AISettings } from '../../../models/types';

type AIProviderName = NonNullable<AISettings['ai_provider']>;

/**
 * Refreshes the cached model list daily for the active AI provider, so the admin UI's
 * model dropdown and verification actions stay up to date without a manual sync (issues #46, #200).
 *
 * Only the active provider is polled (issue #398). Credentials saved for a provider that is no
 * longer in use may be expired or point at a machine that is switched off, and the admin UI
 * refreshes any provider on demand when it is configured.
 */
export async function refreshAIModels(): Promise<void> {
  try {
    const settings = await settingsCache.getAISettings();
    const provider = settings?.ai_provider;
    if (!provider) return;

    // Vertex is absent because its model list is static: there is nothing to poll.
    const credentials: Partial<Record<AIProviderName, { key?: string | null; baseUrl?: string | null }>> = {
      gemini: { key: settings.gemini_api_key },
      openai: { key: settings.openai_api_key },
      anthropic: { key: settings.anthropic_api_key },
      groq: { key: settings.groq_api_key },
      mistral: { key: settings.mistral_api_key },
      deepseek: { key: settings.deepseek_api_key },
      openrouter: { key: settings.openrouter_api_key },
      ollama: { baseUrl: settings.ollama_base_url },
      openai_compatible: { baseUrl: settings.openai_compatible_base_url, key: settings.openai_compatible_api_key },
    };

    const active = credentials[provider];
    if (!active?.key && !active?.baseUrl) return;

    try {
      const result = await aiSettingsService.refreshProviderModels(provider, {
        apiKey: active.key || undefined,
        baseUrl: active.baseUrl || undefined,
      });
      logger.info(`Scheduler | AI Models | Refreshed ${result.models.length} ${provider} models`, 'Scheduler');
    } catch (err) {
      logger.warn(`Scheduler | AI Models | ${provider} refresh skipped or failed`, 'Scheduler', err);
    }
  } catch (error) {
    logger.error('Scheduler | AI Models | Refresh task failed', 'Scheduler', error);
  }
}

import axios from 'axios';
import {
  APP_VERSION,
  APP_CHANNEL,
  GIT_SHA,
  BUILD_DATE,
} from '../../../utils/system/app-version';
import { isSystemMailerConfigured } from '../../../utils/system/mailer';
import { systemSettingsRepository } from './repositories/system-settings.repository';
import { aboutRepository } from './repositories/about.repository';

export interface ScraperVersionPayload {
  status?: string;
  version?: string;
  channel?: string;
  commitSha?: string | null;
  buildDate?: string | null;
  nodeVersion?: string | null;
  chromiumVersion?: string | null;
  pool?: {
    active?: number;
    max?: number;
    activeSessions?: number;
    maxBrowsers?: number;
  } | null;
}

export interface AdminAboutInfo {
  backend: {
    version: string;
    channel: string;
    commitSha: string | null;
    buildDate: string | null;
    nodeVersion: string;
    platform: string;
    arch: string;
    timezone: string;
    uptimeSeconds: number;
  };
  database: {
    version: string | null;
    latestMigration: string | null;
  };
  scraper: {
    configured: boolean;
    reachable: boolean;
    version: string | null;
    channel: string | null;
    commitSha: string | null;
    buildDate: string | null;
    nodeVersion: string | null;
    chromiumVersion: string | null;
    pool: { active: number; max: number } | null;
    error: string | null;
  };
  integrations: {
    ssoEnabled: boolean;
    aiConfigured: boolean;
    aiProvider: string | null;
    aiModel: string | null;
    fallbackSmtpConfigured: boolean;
    proxyConfigured: boolean;
    searxngEnabled: boolean;
  };
}

const PROVIDER_CREDENTIAL_CHECKERS: Record<string, (s: Record<string, string>) => boolean> = {
  anthropic: (s) => Boolean(s.anthropic_api_key),
  openai: (s) => Boolean(s.openai_api_key),
  deepseek: (s) => Boolean(s.deepseek_api_key),
  groq: (s) => Boolean(s.groq_api_key),
  mistral: (s) => Boolean(s.mistral_api_key),
  openrouter: (s) => Boolean(s.openrouter_api_key),
  openai_compatible: (s) => Boolean(s.openai_compatible_base_url && s.openai_compatible_api_key),
  ollama: (s) => Boolean(s.ollama_base_url),
  gemini: (s) => Boolean(s.gemini_api_key),
  vertex: (s) => Boolean(s.vertex_api_key || s.vertex_project_id),
};

function sanitizeScraperError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    if (err.response?.status) {
      return `HTTP ${err.response.status}`;
    }
    const code = err.code || '';
    if (code === 'ECONNREFUSED') return 'connection refused';
    if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') return 'request timed out';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'host unreachable';
    if (code === 'ECONNRESET') return 'connection reset';
  }
  return 'unreachable';
}

/**
 * Aggregates runtime, build, database, scraper, and integration status
 * for the Admin -> About diagnostics view.
 */
export class AboutService {
  /**
   * Collects non-secret system, build, database, and remote scraper diagnostics.
   */
  async getAboutInfo(): Promise<AdminAboutInfo> {
    const [settings, database] = await Promise.all([
      systemSettingsRepository.getAll(),
      aboutRepository.getDatabaseMetadata(),
    ]);

    const remoteScraperUrl = settings.remote_scraper_url?.trim() || '';
    const scraper = await this.probeScraper(remoteScraperUrl);

    const aiProvider = settings.ai_provider?.trim() || null;
    const aiModel = aiProvider ? settings[`${aiProvider}_model`]?.trim() || null : null;
    const hasProviderCreds = aiProvider
      ? Boolean(PROVIDER_CREDENTIAL_CHECKERS[aiProvider]?.(settings))
      : Object.values(PROVIDER_CREDENTIAL_CHECKERS).some((check) => check(settings));
    const aiConfigured = settings.ai_enabled === 'true' && hasProviderCreds;

    const proxyConfigured = Boolean(
      settings.http_proxy_all === 'true' ||
      settings.scraper_proxy?.trim() ||
      settings.remote_scraper_proxy?.trim() ||
      process.env.HTTP_PROXY ||
      process.env.HTTPS_PROXY
    );

    return {
      backend: {
        version: APP_VERSION,
        channel: APP_CHANNEL,
        commitSha: GIT_SHA,
        buildDate: BUILD_DATE,
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        timezone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
        uptimeSeconds: Math.floor(process.uptime()),
      },
      database,
      scraper,
      integrations: {
        ssoEnabled: process.env.ENABLE_SSO === 'true',
        aiConfigured,
        aiProvider,
        aiModel,
        fallbackSmtpConfigured: isSystemMailerConfigured(),
        proxyConfigured,
        searxngEnabled: settings.searxng_enabled === 'true',
      },
    };
  }

  private async probeScraper(remoteScraperUrl: string): Promise<AdminAboutInfo['scraper']> {
    if (!remoteScraperUrl) {
      return {
        configured: false,
        reachable: false,
        version: null,
        channel: null,
        commitSha: null,
        buildDate: null,
        nodeVersion: null,
        chromiumVersion: null,
        pool: null,
        error: null,
      };
    }

    const baseUrl = remoteScraperUrl.replace(/\/+$/, '');
    try {
      let response;
      try {
        response = await axios.get<ScraperVersionPayload>(`${baseUrl}/version`, { timeout: 2500 });
      } catch (err) {
        // Older scraper containers only expose /health without /version
        if (axios.isAxiosError(err) && err.response?.status === 404) {
          response = await axios.get<ScraperVersionPayload>(`${baseUrl}/health`, { timeout: 2500 });
        } else {
          throw err;
        }
      }

      const data = response.data || {};
      const active =
        typeof data.pool?.activeSessions === 'number'
          ? data.pool.activeSessions
          : typeof data.pool?.active === 'number'
            ? data.pool.active
            : null;
      const max =
        typeof data.pool?.maxBrowsers === 'number'
          ? data.pool.maxBrowsers
          : typeof data.pool?.max === 'number'
            ? data.pool.max
            : null;
      const pool = active !== null && max !== null ? { active, max } : null;

      return {
        configured: true,
        reachable: true,
        version: typeof data.version === 'string' ? data.version : null,
        channel: typeof data.channel === 'string' ? data.channel : null,
        commitSha: typeof data.commitSha === 'string' ? data.commitSha : null,
        buildDate: typeof data.buildDate === 'string' ? data.buildDate : null,
        nodeVersion: typeof data.nodeVersion === 'string' ? data.nodeVersion : null,
        chromiumVersion: typeof data.chromiumVersion === 'string' ? data.chromiumVersion : null,
        pool,
        error: null,
      };
    } catch (err) {
      return {
        configured: true,
        reachable: false,
        version: null,
        channel: null,
        commitSha: null,
        buildDate: null,
        nodeVersion: null,
        chromiumVersion: null,
        pool: null,
        error: sanitizeScraperError(err),
      };
    }
  }
}

export const aboutService = new AboutService();

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios from 'axios';

vi.mock('../../src/services/domain/system/repositories/system-settings.repository', () => ({
  systemSettingsRepository: {
    getAll: vi.fn(),
  },
}));

vi.mock('../../src/services/domain/system/repositories/about.repository', () => ({
  aboutRepository: {
    getDatabaseMetadata: vi.fn(),
  },
}));

import { aboutService } from '../../src/services/domain/system/AboutService';
import { systemSettingsRepository } from '../../src/services/domain/system/repositories/system-settings.repository';
import { aboutRepository } from '../../src/services/domain/system/repositories/about.repository';

describe('AboutService', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    vi.mocked(aboutRepository.getDatabaseMetadata).mockResolvedValue({
      version: 'PostgreSQL 16.4 on x86_64-pc-linux-musl',
      latestMigration: '033_coming_soon_is_not_out_of_stock',
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('returns backend, database, integration flags, and probes reachable remote scraper /version', async () => {
    process.env.ENABLE_SSO = 'true';
    process.env.SMTP_FALLBACK_HOST = 'smtp.example.com';

    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({
      remote_scraper_url: 'http://scraper:5100/',
      ai_enabled: 'true',
      ai_provider: 'openai',
      openai_model: 'gpt-4o-mini',
      openai_api_key: 'sk-secret',
      http_proxy_all: 'true',
      searxng_enabled: 'true',
    });

    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({
      data: {
        status: 'ok',
        version: '2.2.0-beta+abc1234',
        channel: 'beta',
        commitSha: 'abc1234def5678',
        buildDate: '2026-12-03T10:00:00Z',
        nodeVersion: 'v24.18.0',
        chromiumVersion: 'Chromium 131.0.6778.85',
        pool: { activeSessions: 1, maxBrowsers: 5 },
      },
    });

    const result = await aboutService.getAboutInfo();

    expect(getSpy).toHaveBeenCalledWith('http://scraper:5100/version', { timeout: 2500 });
    expect(result.backend.version).toBeTruthy();
    expect(result.database.latestMigration).toBe('033_coming_soon_is_not_out_of_stock');
    expect(result.scraper).toEqual({
      configured: true,
      enabled: true,
      reachable: true,
      version: '2.2.0-beta+abc1234',
      channel: 'beta',
      commitSha: 'abc1234def5678',
      buildDate: '2026-12-03T10:00:00Z',
      nodeVersion: 'v24.18.0',
      chromiumVersion: 'Chromium 131.0.6778.85',
      pool: { active: 1, max: 5 },
      error: null,
    });
    expect(result.integrations).toEqual({
      ssoEnabled: true,
      aiConfigured: true,
      aiProvider: 'openai',
      aiModel: 'gpt-4o-mini',
      fallbackSmtpConfigured: true,
      proxyConfigured: true,
      searxngEnabled: true,
    });
  });

  it('recognises additional AI providers such as deepseek and respects ai_enabled=false', async () => {
    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({
      ai_enabled: 'false',
      ai_provider: 'deepseek',
      deepseek_api_key: 'ds-key',
      deepseek_model: 'deepseek-chat',
    });

    const disabledResult = await aboutService.getAboutInfo();
    expect(disabledResult.integrations.aiConfigured).toBe(false);
    expect(disabledResult.integrations.aiProvider).toBe('deepseek');
    expect(disabledResult.integrations.aiModel).toBe('deepseek-chat');
  });

  it('sanitizes unreachable remote scraper errors so internal host/IP is not leaked', async () => {
    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({
      remote_scraper_url: 'http://10.0.0.5:5100',
    });
    const err = new axios.AxiosError('connect ECONNREFUSED 10.0.0.5:5100', 'ECONNREFUSED');
    vi.spyOn(axios, 'get').mockRejectedValue(err);

    const result = await aboutService.getAboutInfo();

    expect(result.scraper.configured).toBe(true);
    expect(result.scraper.reachable).toBe(false);
    expect(result.scraper.error).toBe('connection refused');
  });

  it('finds the service behind the documented /scrape URL', async () => {
    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({ remote_scraper_url: 'http://scraper:5100/scrape' });
    const getSpy = vi.spyOn(axios, 'get').mockResolvedValue({ data: {} });
    await aboutService.getAboutInfo();
    expect(getSpy).toHaveBeenCalledWith('http://scraper:5100/version', { timeout: 2500 });
  });

  it('does not contact a scraper that is switched off', async () => {
    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({
      remote_scraper_url: 'http://scraper:5100', browser_scraper_enabled: 'false',
    });
    const getSpy = vi.spyOn(axios, 'get');
    const { scraper } = await aboutService.getAboutInfo();
    expect(scraper).toMatchObject({ configured: true, enabled: false, reachable: false, error: null });
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('reports scraper as unconfigured when remote_scraper_url is blank', async () => {
    delete process.env.ENABLE_SSO;
    delete process.env.SMTP_FALLBACK_HOST;
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;

    vi.mocked(systemSettingsRepository.getAll).mockResolvedValue({});
    const getSpy = vi.spyOn(axios, 'get');

    const result = await aboutService.getAboutInfo();

    expect(getSpy).not.toHaveBeenCalled();
    expect(result.scraper.configured).toBe(false);
    expect(result.scraper.reachable).toBe(false);
    expect(result.integrations.ssoEnabled).toBe(false);
    expect(result.integrations.fallbackSmtpConfigured).toBe(false);
  });
});

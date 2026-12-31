import { describe, it, expect, vi, beforeEach } from 'vitest';

const system = {
  cleanupLogs: vi.fn(),
};

const notification = {
  cleanup: vi.fn(),
};

const exchangeRateRepo = {
  getAll: vi.fn(),
  getFreshness: vi.fn(),
};

const currencyConversion = {
  updateRates: vi.fn(),
};

const telemetry = {
  sendPing: vi.fn(),
  sendBootPing: vi.fn(),
};

const settingsCacheMock = {
  getAISettings: vi.fn(),
};

const aiSettingsMock = {
  refreshProviderModels: vi.fn(),
};

vi.mock('../../src/utils/cache', () => ({
  settingsCache: settingsCacheMock,
}));

vi.mock('../../src/services/domain/system/settings/ai', () => ({
  aiSettingsService: aiSettingsMock,
}));

vi.mock('../../src/models', () => ({
  exchangeRateRepository: exchangeRateRepo,
}));

vi.mock('../../src/services/domain/system', () => ({
  systemService: system,
}));

vi.mock('../../src/services/domain/notification', () => ({
  notificationService: notification,
}));

vi.mock('../../src/services/currency-conversion', () => ({
  currencyConversionService: currencyConversion,
}));

vi.mock('../../src/services/domain/system/telemetry.service', () => ({
  telemetryService: telemetry,
}));

const loggerMock = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

vi.mock('../../src/utils/system/logger', () => ({
  logger: loggerMock,
}));

describe('Scheduler Tasks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('CleanupTask', () => {
    it('cleans up old logs and notifications without throwing', async () => {
      system.cleanupLogs.mockResolvedValue(15);
      notification.cleanup.mockResolvedValue(5);

      const { runCleanup } = await import(
        '../../src/services/scheduler/tasks/CleanupTask'
      );
      await runCleanup();

      expect(system.cleanupLogs).toHaveBeenCalledWith(14);
      expect(notification.cleanup).toHaveBeenCalledWith(30);
    });

    it('catches and logs errors gracefully when cleanup fails', async () => {
      system.cleanupLogs.mockRejectedValue(new Error('DB disconnect'));

      const { runCleanup } = await import(
        '../../src/services/scheduler/tasks/CleanupTask'
      );
      await expect(runCleanup()).resolves.not.toThrow();
    });
  });

  describe('ExchangeRateTask', () => {
    it('updateExchangeRates calls currencyConversionService.updateRates', async () => {
      currencyConversion.updateRates.mockResolvedValue(undefined);

      const { updateExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await updateExchangeRates();

      expect(currencyConversion.updateRates).toHaveBeenCalledTimes(1);
    });

    it('checkInitialExchangeRates triggers initial fetch when rate table is empty', async () => {
      exchangeRateRepo.getFreshness
        .mockResolvedValueOnce({ total: 0, newestUpdatedAt: null, staleCount: 0 })
        .mockResolvedValueOnce({ total: 1, newestUpdatedAt: new Date(), staleCount: 0 });
      currencyConversion.updateRates.mockResolvedValue(undefined);

      const { checkInitialExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await checkInitialExchangeRates();

      expect(currencyConversion.updateRates).toHaveBeenCalled();
    });

    it('checkInitialExchangeRates detects fresh rates under 36 hours', async () => {
      exchangeRateRepo.getFreshness.mockResolvedValue({
        total: 1,
        newestUpdatedAt: new Date(),
        staleCount: 0,
      });

      const { checkInitialExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await checkInitialExchangeRates();

      expect(currencyConversion.updateRates).not.toHaveBeenCalled();
      expect(loggerMock.warn).not.toHaveBeenCalled();
    });

    it('checkInitialExchangeRates detects stale rates older than 36 hours', async () => {
      exchangeRateRepo.getFreshness.mockResolvedValue({
        total: 1,
        newestUpdatedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        staleCount: 1,
      });

      const { checkInitialExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await checkInitialExchangeRates();

      expect(currencyConversion.updateRates).not.toHaveBeenCalled();
      expect(loggerMock.warn).toHaveBeenCalledWith(
        expect.stringContaining('Exchange rates are stale'),
        'Currency'
      );
    });

    /**
     * The #379 regression.
     *
     * `MRO` was retired in favour of `MRU` in 2018 and is no longer published,
     * so the upstream feed never returns it and its row is never touched
     * again. The check reduced to the *oldest* `updated_at`, so that one dead
     * row pinned the result permanently in the past and produced
     * `WARN Exchange rates are stale` on every single boot -- while every
     * active currency was hours old.
     *
     * The old tests passed throughout, because all four only asserted whether
     * `updateRates` was called and never looked at what was logged. That is
     * what let this run in production for as long as it did, so the assertion
     * here is on the log level.
     */
    it('does not warn when only defunct currencies are behind (#379)', async () => {
      exchangeRateRepo.getFreshness.mockResolvedValue({
        // The last sync was two hours ago and covered 167 of 168 rows; the
        // odd one out is EUR -> MRO, last seen in 2018.
        total: 168,
        newestUpdatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        staleCount: 1,
      });

      const { checkInitialExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await checkInitialExchangeRates();

      expect(loggerMock.warn).not.toHaveBeenCalled();

      // The fact is not lost, only demoted: a currency that no longer exists
      // cannot be refreshed, so it is reported rather than warned about.
      expect(loggerMock.info).toHaveBeenCalledWith(
        expect.stringContaining('1 of 168 rates were not included in recent syncs'),
        'Scheduler'
      );
    });

    it('warns when rows carry no update timestamp at all', async () => {
      exchangeRateRepo.getFreshness.mockResolvedValue({
        total: 3,
        newestUpdatedAt: null,
        staleCount: 0,
      });

      const { checkInitialExchangeRates } = await import(
        '../../src/services/scheduler/tasks/ExchangeRateTask'
      );
      await checkInitialExchangeRates();

      // Rows exist but nothing says when they were written, which means
      // something wrote the table without going through `upsert`.
      expect(loggerMock.warn).toHaveBeenCalledWith(
        expect.stringContaining('no update timestamp'),
        'Currency'
      );
    });
  });

  describe('TelemetryTask', () => {
    it('runTelemetryPing invokes telemetryService.sendPing safely', async () => {
      telemetry.sendPing.mockResolvedValue(undefined);

      const { runTelemetryPing } = await import(
        '../../src/services/scheduler/tasks/TelemetryTask'
      );
      await expect(runTelemetryPing()).resolves.not.toThrow();
      expect(telemetry.sendPing).toHaveBeenCalledTimes(1);
    });

    it('runTelemetryBootPing invokes telemetryService.sendBootPing safely', async () => {
      telemetry.sendBootPing.mockRejectedValue(new Error('Network offline'));

      const { runTelemetryBootPing } = await import(
        '../../src/services/scheduler/tasks/TelemetryTask'
      );
      await expect(runTelemetryBootPing()).resolves.not.toThrow();
      expect(telemetry.sendBootPing).toHaveBeenCalledTimes(1);
    });
  });

  describe('AIModelRefreshTask', () => {
    it('returns cleanly when AI settings are null', async () => {
      settingsCacheMock.getAISettings.mockResolvedValue(null);

      const { refreshAIModels } = await import(
        '../../src/services/scheduler/tasks/AIModelRefreshTask'
      );
      await expect(refreshAIModels()).resolves.not.toThrow();
      expect(aiSettingsMock.refreshProviderModels).not.toHaveBeenCalled();
    });

    it('polls only the active provider when others are also configured (#398)', async () => {
      settingsCacheMock.getAISettings.mockResolvedValue({
        ai_provider: 'gemini',
        gemini_api_key: 'gemini-key',
        openai_api_key: 'old-openai-key',
        ollama_base_url: 'http://localhost:11434',
      });
      aiSettingsMock.refreshProviderModels.mockResolvedValue({ models: ['gemini-1.5-flash'] });

      const { refreshAIModels } = await import(
        '../../src/services/scheduler/tasks/AIModelRefreshTask'
      );
      await refreshAIModels();

      expect(aiSettingsMock.refreshProviderModels).toHaveBeenCalledTimes(1);
      expect(aiSettingsMock.refreshProviderModels).toHaveBeenCalledWith('gemini', {
        apiKey: 'gemini-key',
        baseUrl: undefined,
      });
      expect(loggerMock.warn).not.toHaveBeenCalled();
    });

    it('passes both the base URL and key of an active OpenAI-compatible provider', async () => {
      settingsCacheMock.getAISettings.mockResolvedValue({
        ai_provider: 'openai_compatible',
        openai_compatible_base_url: 'http://localhost:1234',
        openai_compatible_api_key: 'local-key',
      });
      aiSettingsMock.refreshProviderModels.mockResolvedValue({ models: [] });

      const { refreshAIModels } = await import(
        '../../src/services/scheduler/tasks/AIModelRefreshTask'
      );
      await refreshAIModels();

      expect(aiSettingsMock.refreshProviderModels).toHaveBeenCalledWith('openai_compatible', {
        apiKey: 'local-key',
        baseUrl: 'http://localhost:1234',
      });
    });

    it.each([
      ['no provider is selected', { ai_provider: null, openai_api_key: 'saved-key' }],
      // updateAISettings stores a cleared provider as String(null).
      ['the stored provider is the string "null"', { ai_provider: 'null', openai_api_key: 'saved-key' }],
      ['the active provider has no credentials', { ai_provider: 'anthropic', openai_api_key: 'saved-key' }],
      ['the active provider is Vertex, whose list is static', { ai_provider: 'vertex', vertex_api_key: 'saved-key' }],
    ])('exits early when %s', async (_case, settings) => {
      settingsCacheMock.getAISettings.mockResolvedValue(settings);

      const { refreshAIModels } = await import(
        '../../src/services/scheduler/tasks/AIModelRefreshTask'
      );
      await refreshAIModels();

      expect(aiSettingsMock.refreshProviderModels).not.toHaveBeenCalled();
      expect(loggerMock.warn).not.toHaveBeenCalled();
      expect(loggerMock.error).not.toHaveBeenCalled();
    });

    it('warns with the error when the active provider cannot be reached', async () => {
      const failure = new Error('Ollama offline');
      settingsCacheMock.getAISettings.mockResolvedValue({
        ai_provider: 'ollama',
        ollama_base_url: 'http://localhost:11434',
      });
      aiSettingsMock.refreshProviderModels.mockRejectedValue(failure);

      const { refreshAIModels } = await import(
        '../../src/services/scheduler/tasks/AIModelRefreshTask'
      );
      await expect(refreshAIModels()).resolves.not.toThrow();

      expect(loggerMock.warn).toHaveBeenCalledWith(
        expect.stringContaining('ollama refresh skipped or failed'),
        'Scheduler',
        failure
      );
    });
  });
});

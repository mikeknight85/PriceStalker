import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/*
 * Issue #392: `make dev` against a restored production backup ran the
 * every-minute price sweep over the developer's entire real catalogue,
 * alongside their live instance.
 *
 * These tests assert the gate at the only place it can be observed without
 * waiting a minute for a cron tick: which schedules `startScheduler` registers.
 */

const scheduleMock = vi.fn();

vi.mock('node-cron', () => ({
  default: { schedule: (...args: unknown[]) => scheduleMock(...args) },
}));

const loggerMock = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};
vi.mock('../../src/utils/system/logger', () => ({ logger: loggerMock }));

const checkPrices = vi.fn().mockResolvedValue(undefined);
vi.mock('../../src/services/scheduler/tasks/PriceCheckTask', () => ({ checkPrices }));
vi.mock('../../src/services/scheduler/tasks/CleanupTask', () => ({ runCleanup: vi.fn() }));
vi.mock('../../src/services/scheduler/tasks/ExchangeRateTask', () => ({
  updateExchangeRates: vi.fn(),
  checkInitialExchangeRates: vi.fn(),
}));
vi.mock('../../src/services/scheduler/tasks/AIModelRefreshTask', () => ({ refreshAIModels: vi.fn() }));
vi.mock('../../src/services/scheduler/tasks/TelemetryTask', () => ({
  runTelemetryPing: vi.fn(),
  runTelemetryBootPing: vi.fn(),
}));

/** The every-minute expression is the price sweep; nothing else uses it. */
const PRICE_CHECK_CRON = '* * * * *';

async function startWith(flag: string | undefined): Promise<void> {
  if (flag === undefined) {
    delete process.env.DISABLE_PRICE_CHECK_SCHEDULER;
  } else {
    process.env.DISABLE_PRICE_CHECK_SCHEDULER = flag;
  }
  vi.resetModules();
  const { startScheduler } = await import('../../src/services/scheduler');
  startScheduler();
}

function registeredCrons(): string[] {
  return scheduleMock.mock.calls.map((call) => String(call[0]));
}

describe('price-check scheduler opt-out (#392)', () => {
  const original = process.env.DISABLE_PRICE_CHECK_SCHEDULER;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (original === undefined) {
      delete process.env.DISABLE_PRICE_CHECK_SCHEDULER;
    } else {
      process.env.DISABLE_PRICE_CHECK_SCHEDULER = original;
    }
  });

  it('registers the every-minute sweep by default', async () => {
    await startWith(undefined);
    expect(registeredCrons()).toContain(PRICE_CHECK_CRON);
  });

  it('does not register it when the flag is set', async () => {
    await startWith('true');
    expect(registeredCrons()).not.toContain(PRICE_CHECK_CRON);
  });

  /*
   * The other four jobs touch no retailer -- cleanup, exchange rates and the AI
   * model refresh are wanted in development, and telemetry has its own opt-out.
   * This is why the flag is named for the price check rather than the
   * scheduler: turning it on must not quietly stop everything else.
   */
  it('leaves the other scheduled jobs running', async () => {
    await startWith('true');
    const crons = registeredCrons();
    expect(crons).toContain('0 3 * * *');
    expect(crons).toContain('0 4 * * *');
    expect(crons).toContain('0 5 * * *');
    expect(crons.some((c) => c.endsWith(' 6 * * *'))).toBe(true);
  });

  it('warns rather than logging the usual started line, so the state is visible', async () => {
    await startWith('true');
    expect(loggerMock.warn).toHaveBeenCalledWith(
      expect.stringContaining('DISABLE_PRICE_CHECK_SCHEDULER'),
      'Scheduler'
    );
    expect(loggerMock.info).not.toHaveBeenCalledWith(
      'System | Scheduler | Started | Price check (1m)',
      'Scheduler'
    );
  });

  it.each(['true', 'TRUE', ' true ', '1', 'yes'])('accepts %o as a disable value', async (value) => {
    await startWith(value);
    expect(registeredCrons()).not.toContain(PRICE_CHECK_CRON);
  });

  it.each(['false', '0', 'no', ''])('treats %o as enabled', async (value) => {
    await startWith(value);
    expect(registeredCrons()).toContain(PRICE_CHECK_CRON);
  });
});

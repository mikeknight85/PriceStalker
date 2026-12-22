import cron from 'node-cron';
import { logger } from '../../utils/system/logger';
import { checkPrices } from './tasks/PriceCheckTask';
import { runCleanup } from './tasks/CleanupTask';
import { updateExchangeRates, checkInitialExchangeRates } from './tasks/ExchangeRateTask';
import { refreshAIModels } from './tasks/AIModelRefreshTask';
import { runTelemetryPing, runTelemetryBootPing } from './tasks/TelemetryTask';

export * from './tasks/PriceCheckTask';
export * from './tasks/CleanupTask';
export * from './tasks/ExchangeRateTask';
export * from './tasks/AIModelRefreshTask';
export * from './tasks/TelemetryTask';

/**
 * Whether the recurring price check is switched off for this process (#392).
 *
 * Named for the one job it stops rather than `DISABLE_SCHEDULER`, because the
 * other four are wanted even in development: cleanup, exchange rates and the AI
 * model refresh touch no retailer, and telemetry has its own opt-out. Disabling
 * all five under one flag would be a wider promise than the problem needs.
 *
 * Only the recurring sweep is gated. A manual add or rescan from the UI calls
 * `checkPrices`' underlying services directly and keeps working -- which is the
 * point: the flag exists so a developer can scrape the one URL they are
 * debugging without the other several hundred going out behind them.
 *
 * Accepts the same vocabulary as `DISABLE_TELEMETRY` (`true`, `1`, `yes`) so a
 * developer does not have to remember which of the two spellings each honours.
 */
function isPriceCheckDisabled(): boolean {
  const normalized = process.env.DISABLE_PRICE_CHECK_SCHEDULER?.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/**
 * Starts all scheduled background tasks.
 */
export function startScheduler(): void {
  // 1. Price checks every minute
  const priceCheckDisabled = isPriceCheckDisabled();
  if (!priceCheckDisabled) {
    cron.schedule('* * * * *', () => {
      checkPrices().catch((err) => logger.error('Scheduler | Price Check | Unhandled error', 'Scheduler', err));
    });
  }

  // 2. Log and notification cleanup every day at 3 AM
  cron.schedule('0 3 * * *', () => {
    runCleanup().catch((err) => logger.error('Scheduler | Cleanup | Unhandled error', 'Scheduler', err));
  });

  // 3. Exchange rate updates every day at 4 AM
  cron.schedule('0 4 * * *', () => {
    updateExchangeRates().catch((err) => logger.error('Scheduler | Exchange Rates | Unhandled error', 'Scheduler', err));
  });

  // 4. Model list refresh for every configured AI provider, daily at 5 AM
  cron.schedule('0 5 * * *', () => {
    refreshAIModels().catch((err) => logger.error('Scheduler | AI Models | Unhandled error', 'Scheduler', err));
  });

  // 5. Daily anonymous telemetry heartbeat (with random jitter to prevent load spikes)
  const telemetryJitterMinute = Math.floor(Math.random() * 60);
  cron.schedule(`${telemetryJitterMinute} 6 * * *`, () => {
    runTelemetryPing().catch((err) => logger.debug('Scheduler | Telemetry | Unhandled error', 'Scheduler', err));
  });

  // 6. Initial startup checks
  checkInitialExchangeRates();
  // Gated on the last successful ping, so frequent restarts do not each ping.
  // unref() so a short-lived process is never held open by this timer.
  setTimeout(() => {
    runTelemetryBootPing().catch((err) => logger.debug('Scheduler | Telemetry | Initial ping unhandled error', 'Scheduler', err));
  }, 120_000).unref();

  if (priceCheckDisabled) {
    // Logged at warn, not info: a running instance that silently never checks
    // prices is the single most confusing state this application can be in.
    logger.warn(
      'System | Scheduler | Disabled | Price check (DISABLE_PRICE_CHECK_SCHEDULER) -- manual rescans still work',
      'Scheduler'
    );
  } else {
    logger.info('System | Scheduler | Started | Price check (1m)', 'Scheduler');
  }
  logger.info('System | Scheduler | Started | Log cleanup (3am)', 'Scheduler');
  logger.info('System | Scheduler | Started | Exchange rates (4am)', 'Scheduler');
  logger.info('System | Scheduler | Started | AI model refresh (5am)', 'Scheduler');
  logger.info(`System | Scheduler | Started | Telemetry ping (6:${telemetryJitterMinute.toString().padStart(2, '0')}am)`, 'Scheduler');
}

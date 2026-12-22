import { exchangeRateRepository } from '../../../models';
import { logger } from '../../../utils/system/logger';
import { currencyConversionService } from '../../currency-conversion';
import type { ExchangeRateFreshness } from '../../domain/system/repositories/currency.repository';

/**
 * Hours after which the rate table is considered stale.
 *
 * The feed publishes daily, and the scheduler refreshes well inside that, so
 * 36h means "more than one refresh has been missed" rather than "the feed is
 * a little behind".
 */
const STALE_AFTER_HOURS = 36;

export async function updateExchangeRates(): Promise<void> {
  try {
    await currencyConversionService.updateRates();
  } catch (error) {
    logger.error('Scheduler | Exchange Rates | Failed to update rates', 'Scheduler', error);
  }
}

export async function checkInitialExchangeRates(): Promise<void> {
  try {
    // Counted rather than fetched: this used to read every row via `getAll()`
    // to answer "is the table empty", and the freshness check below needs an
    // aggregate anyway.
    const freshness = await exchangeRateRepository.getFreshness(STALE_AFTER_HOURS);
    if (freshness.total === 0) {
      logger.info('System | Scheduler | Initial exchange rate fetch triggered', 'Scheduler');
      // An empty table means every conversion is unavailable until the next
      // scheduled run, so retry the boot fetch instead of giving up on one failure.
      for (let attempt = 1; attempt <= 3; attempt++) {
        await currencyConversionService.updateRates().catch(() => null);
        if ((await exchangeRateRepository.getFreshness(STALE_AFTER_HOURS)).total > 0) return;
        logger.warn(`Currency | Initial rate fetch attempt ${attempt}/3 left the table empty${attempt < 3 ? ', retrying in 30s' : ''}.`, 'Currency');
        if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 30_000));
      }
    } else {
      reportExchangeRateFreshness(freshness);
    }
  } catch (error) {
    logger.error('Scheduler | Initial Exchange Rates | Check failed', 'Scheduler', error);
  }
}

/**
 * Logs whether exchange rates are actually stale, and says so only when
 * something can be done about it.
 *
 * Freshness is judged by the *newest* `updated_at`, not the oldest. A sync
 * writes every currency the upstream feed returned, so a currency the feed has
 * dropped is never touched again: `MRO` was replaced by `MRU` in 2018, is no
 * longer published, and kept the oldest row permanently in the past. The check
 * therefore warned on every single boot no matter how healthy the sync was --
 * a warning that is always on is one nobody reads, which is the real cost here
 * (issue #379).
 *
 * Rows the feed has stopped returning are still reported, at INFO, because the
 * fact is worth knowing and is not actionable: a defunct currency cannot be
 * refreshed, only pruned.
 */
function reportExchangeRateFreshness(
  { total, newestUpdatedAt, staleCount }: ExchangeRateFreshness
): void {
  if (!newestUpdatedAt) {
    // Rows exist but none carries a timestamp, so freshness is unknowable.
    // Worth a warning: it means something wrote the table without going
    // through `upsert`, which always sets `updated_at`.
    logger.warn(`Currency | ${total} exchange rates are stored with no update timestamp. Cannot judge freshness.`, 'Currency');
    return;
  }

  const ageHours = (Date.now() - newestUpdatedAt.getTime()) / (1000 * 60 * 60);

  if (ageHours > STALE_AFTER_HOURS) {
    logger.warn(`Currency | Exchange rates are stale. The last successful sync was ${ageHours.toFixed(1)} hours ago (threshold: ${STALE_AFTER_HOURS}h).`, 'Currency');
    return;
  }

  logger.info(`System | Scheduler | Exchange rates check completed. Last sync ${ageHours.toFixed(1)} hours ago, ${total} rates stored.`, 'Scheduler');

  if (staleCount > 0) {
    logger.info(`System | Scheduler | ${staleCount} of ${total} rates were not included in recent syncs -- most likely currencies the upstream feed no longer publishes.`, 'Scheduler');
  }
}

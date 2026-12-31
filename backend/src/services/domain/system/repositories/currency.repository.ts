import pool from '../../../../config/database';
import { RegionalCurrencyMapping, GlobalCurrency, ExchangeRate } from '../../../../models/types';

export const regionalCurrencyRepository = {
  getAll: async (): Promise<RegionalCurrencyMapping[]> => {
    const result = await pool.query(
      'SELECT * FROM regional_currency_mappings WHERE active = true ORDER BY match_type DESC, length(pattern) DESC'
    );
    return result.rows;
  },

  upsert: async (mapping: Partial<RegionalCurrencyMapping>): Promise<RegionalCurrencyMapping> => {
    const result = await pool.query(
      `INSERT INTO regional_currency_mappings (pattern, currency, match_type, active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (pattern) DO UPDATE SET
         currency = EXCLUDED.currency,
         match_type = EXCLUDED.match_type,
         active = EXCLUDED.active
       RETURNING *`,
      [mapping.pattern, mapping.currency, mapping.match_type, mapping.active ?? true]
    );
    return result.rows[0];
  }
};


export const globalCurrencyRepository = {
  getAll: async (): Promise<GlobalCurrency[]> => {
    const result = await pool.query('SELECT * FROM global_currencies');
    return result.rows;
  },

  findByLocale: async (locale: string): Promise<GlobalCurrency | null> => {
    const result = await pool.query('SELECT * FROM global_currencies WHERE locale = $1 LIMIT 1', [locale]);
    return result.rows[0] || null;
  },

  findByIso: async (iso: string): Promise<GlobalCurrency | null> => {
    const result = await pool.query('SELECT * FROM global_currencies WHERE iso = $1 LIMIT 1', [iso]);
    return result.rows[0] || null;
  }
};


/** How fresh the stored exchange rates are. See `getFreshness`. */
export interface ExchangeRateFreshness {
  /** Rows in `exchange_rates`. */
  total: number;
  /** When a sync last wrote the table, or null if no row carries a timestamp. */
  newestUpdatedAt: Date | null;
  /** Rows older than the threshold -- typically currencies the feed has dropped. */
  staleCount: number;
}

export const exchangeRateRepository = {
  upsert: async (from: string, to: string, rate: number, rateDate: string, source: string): Promise<void> => {
    await pool.query(
      `INSERT INTO exchange_rates (from_currency, to_currency, rate, rate_date, source, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (from_currency, to_currency) DO UPDATE SET
         rate = EXCLUDED.rate,
         rate_date = EXCLUDED.rate_date,
         source = EXCLUDED.source,
         updated_at = NOW()`,
      [from.toUpperCase(), to.toUpperCase(), rate, rateDate, source]
    );
  },

  getRate: async (from: string, to: string): Promise<number | null> => {
    if (from.toUpperCase() === to.toUpperCase()) return 1.0;
    const result = await pool.query(
      'SELECT rate FROM exchange_rates WHERE from_currency = $1 AND to_currency = $2',
      [from.toUpperCase(), to.toUpperCase()]
    );
    return result.rows[0]?.rate ? parseFloat(result.rows[0].rate) : null;
  },

  getAll: async (): Promise<ExchangeRate[]> => {
    const result = await pool.query('SELECT * FROM exchange_rates');
    return result.rows;
  },

  /**
   * When the table was last written, and how much of it the last write missed.
   *
   * The staleness check used to reduce `getAll()` to the single oldest
   * `updated_at`, which answers the wrong question. A sync writes every
   * currency the upstream feed returned, so a currency the feed has *dropped*
   * -- `MRO`, retired in favour of `MRU` in 2018 -- is never touched again and
   * pins the oldest row to its last appearance forever (issue #379).
   *
   * `newest_updated_at` is the honest signal: it is when a sync last succeeded,
   * regardless of which currencies that sync happened to cover. `stale_count`
   * is kept beside it so the information the old check was reaching for is not
   * lost -- rows the feed has stopped returning are reported, just not as a
   * warning, because nothing can be done about a currency that no longer
   * exists.
   *
   * Aggregated in SQL rather than over `getAll()` so the whole table does not
   * have to be read to answer a boot-time health question.
   */
  getFreshness: async (staleAfterHours: number): Promise<ExchangeRateFreshness> => {
    const result = await pool.query(
      `SELECT COUNT(*)::int AS total,
              MAX(updated_at) AS newest_updated_at,
              COUNT(*) FILTER (
                WHERE updated_at < NOW() - ($1::numeric * INTERVAL '1 hour')
              )::int AS stale_count
         FROM exchange_rates`,
      [staleAfterHours]
    );
    const row = result.rows[0];
    return {
      total: row?.total ?? 0,
      newestUpdatedAt: row?.newest_updated_at ? new Date(row.newest_updated_at) : null,
      staleCount: row?.stale_count ?? 0,
    };
  }
};

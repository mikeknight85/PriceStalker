import pool from '../../../../config/database';
import { asExecutor, type Executor } from './executor';
import { 
  PriceHistory,
  AIStatus
} from '../../../../models/types';

export const priceHistoryRepository = {
  /**
   * A product's price history, optionally limited to the last `days`.
   *
   * The window carries a `prior_anchor`: the newest recording from *before* the
   * cutoff, one per `price_type`. `recordPrices` only writes a row when the
   * price actually changes, so a product whose price has held steady since it
   * was added has exactly one row -- and a strict `recorded_at >= cutoff`
   * returned nothing at all for it, so the History tab said "No price history
   * available yet" and "0 recordings" for a product being tracked correctly
   * (issue #373). The same filter also truncated the starting price of any
   * window whose only change happened inside it, so a drop was drawn as a flat
   * line at the new price.
   *
   * This is the shape `product-dashboard.repository.ts` already uses for the
   * dashboard sparkline, for the same reason.
   *
   * Anchored per `price_type` rather than overall, because the types are
   * independent series: taking a single newest row would let a `member` price
   * stand in as the opening point of the `standard` line.
   */
  findByProductId: async (
    productId: number,
    days?: number,
    executor?: Executor
  ): Promise<PriceHistory[]> => {
    const db = asExecutor(executor);

    if (!days) {
      const result = await db.query(
        'SELECT * FROM price_history WHERE product_id = $1 ORDER BY recorded_at ASC',
        [productId]
      );
      return result.rows;
    }

    const result = await db.query(
      `WITH recent_history AS (
         SELECT * FROM price_history
         WHERE product_id = $1
           AND recorded_at >= CURRENT_TIMESTAMP - ($2 || ' days')::interval
       ),
       prior_anchor AS (
         SELECT DISTINCT ON (price_type) *
         FROM price_history
         WHERE product_id = $1
           AND recorded_at < CURRENT_TIMESTAMP - ($2 || ' days')::interval
         ORDER BY price_type, recorded_at DESC
       )
       SELECT * FROM prior_anchor
       UNION ALL
       SELECT * FROM recent_history
       ORDER BY recorded_at ASC`,
      [productId, days.toString()]
    );
    return result.rows;
  },

  create: async (
    productId: number,
    price: number,
    currency: string = 'USD',
    aiStatus: AIStatus = null,
    details: any = null,
    priceType: string = 'standard',
    executor?: Executor
  ): Promise<PriceHistory> => {
    const result = await asExecutor(executor).query(
      `INSERT INTO price_history (product_id, price, currency, ai_status, details, price_type)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [productId, price, currency, aiStatus, details, priceType]
    );
    return result.rows[0];
  },

  getLatest: async (productId: number, priceType: string = 'standard', executor?: Executor): Promise<PriceHistory | null> => {
    const result = await asExecutor(executor).query(
      `SELECT * FROM price_history
       WHERE product_id = $1 AND price_type = $2
       ORDER BY recorded_at DESC
       LIMIT 1`,
      [productId, priceType]
    );
    return result.rows[0] || null;
  },

  /**
   * The newest standard price of one kind: read from the page or confirmed by
   * the user, or taken from a price API alone (issue #352, recorded with
   * `details.price_source`). The two are not comparable with each other.
   */
  getLatestOfKind: async (productId: number, fromPriceSource: boolean): Promise<PriceHistory | null> => {
    const result = await pool.query(
      `SELECT * FROM price_history
       WHERE product_id = $1 AND price_type = 'standard'
         AND (details->>'price_source' IS NOT NULL) = $2::boolean
       ORDER BY recorded_at DESC
       LIMIT 1`,
      [productId, fromPriceSource]
    );
    return result.rows[0] || null;
  },

  /**
   * Statistics for one price type. Defaults to 'standard'.
   *
   * This used to aggregate every row for the product regardless of type, so a
   * member-only or a struck-through original price could become the product's
   * all-time low.
   */
  getStats: async (productId: number, priceType: string = 'standard'): Promise<{
    min_price: number;
    max_price: number;
    avg_price: number;
    price_count: number;
  } | null> => {
    const result = await pool.query(
      `SELECT
         MIN(price) as min_price,
         MAX(price) as max_price,
         AVG(price)::decimal(10,2) as avg_price,
         COUNT(*) as price_count
       FROM price_history
       WHERE product_id = $1 AND price_type = $2`,
      [productId, priceType]
    );
    return result.rows[0] || null;
  },
};

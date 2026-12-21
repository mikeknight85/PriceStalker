import pool from '../../../../config/database';
import { SystemLog } from '../../../../models/types';

export type LogScope = 'system' | 'scrape' | 'all';

export const SCRAPE_LOG_CONTEXTS = ['Scraper', 'Extraction', 'AI', 'Products', 'Retailers'] as const;

function parseLevels(level?: string): string[] {
  if (!level) return [];
  const trimmed = level.trim().toUpperCase();
  if (!trimmed) return [];
  if (trimmed === 'PROBLEMS') return ['ERROR', 'WARN'];
  return trimmed
    .split(',')
    .map(l => l.trim())
    .filter(Boolean);
}

function applyScopeFilter(
  scope: LogScope | undefined,
  where: string[],
  values: unknown[],
  paramIndex: number
): number {
  if (scope === 'scrape') {
    where.push(`context = ANY($${paramIndex++}::text[])`);
    values.push([...SCRAPE_LOG_CONTEXTS]);
  } else if (scope === 'system') {
    where.push(`NOT (context = ANY($${paramIndex++}::text[]))`);
    values.push([...SCRAPE_LOG_CONTEXTS]);
  }
  return paramIndex;
}

export const systemLogRepository = {
  findAll: async (options: {
    page?: number;
    limit?: number;
    level?: string;
    context?: string;
    search?: string;
    requestId?: string;
    domain?: string;
    productId?: number;
    scope?: LogScope;
  }): Promise<{ logs: SystemLog[]; total: number; pages: number; contexts: string[] }> => {
    const page = Math.max(1, options.page || 1);
    const limit = Math.max(1, options.limit || 30);
    const offset = (page - 1) * limit;

    const where: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    paramIndex = applyScopeFilter(options.scope, where, values, paramIndex);

    const levels = parseLevels(options.level);
    if (levels.length === 1) {
      where.push(`level = $${paramIndex++}`);
      values.push(levels[0]);
    } else if (levels.length > 1) {
      where.push(`level = ANY($${paramIndex++}::text[])`);
      values.push(levels);
    }

    if (options.context) {
      where.push(`context = $${paramIndex++}`);
      values.push(options.context);
    }
    if (options.search) {
      where.push(`(message ILIKE $${paramIndex} OR COALESCE(details::text, '') ILIKE $${paramIndex})`);
      paramIndex++;
      values.push(`%${options.search}%`);
    }
    if (options.requestId) {
      where.push(`details->>'requestId' = $${paramIndex++}`);
      values.push(options.requestId);
    }
    if (options.domain) {
      where.push(`(details->>'retailer_domain' = $${paramIndex} OR details->>'domain' = $${paramIndex})`);
      paramIndex++;
      values.push(options.domain);
    }
    if (options.productId !== undefined && Number.isFinite(options.productId)) {
      where.push(`details->>'product_id' = $${paramIndex++}`);
      values.push(String(options.productId));
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    
    // Get logs
    const logsResult = await pool.query(
      `SELECT * FROM system_logs ${whereClause} ORDER BY created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`,
      [...values, limit, offset]
    );

    // Get total count for pagination
    const countResult = await pool.query(`SELECT COUNT(*) FROM system_logs ${whereClause}`, values);
    const total = parseInt(countResult.rows[0].count, 10);

    // Get unique contexts for filters, scoped to the active tab
    let contextsResult;
    if (options.scope === 'scrape') {
      contextsResult = await pool.query(
        'SELECT DISTINCT context FROM system_logs WHERE context = ANY($1::text[]) ORDER BY context ASC',
        [[...SCRAPE_LOG_CONTEXTS]]
      );
    } else if (options.scope === 'system') {
      contextsResult = await pool.query(
        'SELECT DISTINCT context FROM system_logs WHERE NOT (context = ANY($1::text[])) ORDER BY context ASC',
        [[...SCRAPE_LOG_CONTEXTS]]
      );
    } else {
      contextsResult = await pool.query('SELECT DISTINCT context FROM system_logs ORDER BY context ASC');
    }
    const contexts = contextsResult.rows.map(r => r.context);

    return {
      logs: logsResult.rows,
      total,
      pages: Math.ceil(total / limit),
      contexts
    };
  },

  deleteByIds: async (ids: number[]): Promise<number> => {
    if (ids.length === 0) return 0;
    const result = await pool.query('DELETE FROM system_logs WHERE id = ANY($1)', [ids]);
    return result.rowCount || 0;
  },

  clearAll: async (options?: { level?: string; context?: string; scope?: LogScope }): Promise<number> => {
    const where: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    paramIndex = applyScopeFilter(options?.scope, where, values, paramIndex);

    const levels = parseLevels(options?.level);
    if (levels.length === 1) {
      where.push(`level = $${paramIndex++}`);
      values.push(levels[0]);
    } else if (levels.length > 1) {
      where.push(`level = ANY($${paramIndex++}::text[])`);
      values.push(levels);
    }

    if (options?.context) {
      where.push(`context = $${paramIndex++}`);
      values.push(options.context);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const result = await pool.query(`DELETE FROM system_logs ${whereClause}`, values);
    return result.rowCount || 0;
  },

  cleanup: async (days: number = 14): Promise<number> => {
    const result = await pool.query(`DELETE FROM system_logs WHERE created_at < NOW() - ($1 * INTERVAL '1 day')`, [days]);
    return result.rowCount || 0;
  }
};

import pool from '../../../../config/database';
import { RetailerConfig } from '../../../../models/types';

/** The pool, or a client inside a transaction. */
export type Queryable = Pick<typeof pool, 'query'>;

// Fields whose updates are gated on presence in the payload: a field that is
// absent (undefined) keeps its stored value, while a field that is present
// updates the row even when it is empty. This is what lets an admin CLEAR a
// selector list or text field — the old empty-means-keep SQL made deletion
// impossible (issue #32). Callers that must not clobber existing data (e.g.
// AI auto-mapping) simply omit fields they have no values for.
const PRESENCE_FIELDS = [
  'name_selectors',
  'retailer_name_selectors',
  'price_selectors',
  'deal_price_selectors',
  'member_price_selectors',
  'image_selectors',
  'stock_selectors',
  'in_stock_phrases',
  'out_of_stock_phrases',
  'pre_order_phrases',
  'pre_order_price_selectors',
  'original_price_selectors',
  'exclusion_selectors',
  'custom_selectors',
  'selector_metadata',
  'ai_selectors',
  'user_agent',
  'description',
  'currency_hint',
  'jsonld_image_key',
  'jsonld_price_key',
  'jsonld_name_key',
] as const;

export const retailerMutationRepository = {
  delete: async (id: number): Promise<boolean> => {
    const result = await pool.query('DELETE FROM retailer_configs WHERE id = $1', [id]);
    return (result.rowCount || 0) > 0;
  },

  upsert: async (config: Partial<RetailerConfig> & { forceNameRemoval?: boolean }, client?: any): Promise<RetailerConfig> => {
    const executor = client || pool;
    const domain = config.domain?.toLowerCase();
    // $31..$52 — presence flags for PRESENCE_FIELDS, in that order.
    // $53/$54 — prefer_jsonld_image value and its presence flag, appended so
    // adding it did not renumber everything above.
    // $55/$56 — use_proxy_http and its presence flag.
    // $57/$58 — use_proxy_browser and its presence flag.
    // $59/$60 — re_auto_map value and presence flag (issue #265).
    // $61 — presence flag for `name` (issue #337). The value is $2.
    // $62/$63 — use_impersonated_http value and its presence flag (issue #363).
    // $64/$65 — variant_config value and its presence flag (issue #277).
    // $66/$67 — browser_stock_mode value and its presence flag (issue #391).
    // $68/$69 — price_source value and its presence flag (issue #352).
    //
    // These slots are claimed in merge order, not in any meaningful order, and
    // two branches that both append "the next two free" collide silently: the
    // query is a template string and the bindings are a positional array, so
    // nothing but a real query notices. #298 and #265 both took $55/$56 while
    // apart. See `upsert binds every hand-numbered parameter to the column it
    // names` in tests/integration — it fails on exactly that mistake.
    const presence = PRESENCE_FIELDS.map(field => config[field] !== undefined);

    const hasProxyHttp = config.use_proxy_http !== undefined || config.use_proxy !== undefined;
    const effectiveProxyHttp = config.use_proxy_http !== undefined
      ? config.use_proxy_http
      : (config.use_proxy !== undefined ? (config.use_proxy ? true : null) : null);

    const hasProxyBrowser = config.use_proxy_browser !== undefined || config.use_proxy !== undefined;
    const effectiveProxyBrowser = config.use_proxy_browser !== undefined
      ? config.use_proxy_browser
      : (config.use_proxy !== undefined ? (config.use_proxy ? true : null) : null);

    const effectiveLegacyProxy = config.use_proxy !== undefined
      ? config.use_proxy
      : Boolean(config.use_proxy_http === true || config.use_proxy_browser === true);

    const result = await executor.query(
      `INSERT INTO retailer_configs (
         domain, name, status, status_history, use_proxy, use_browser_scraper, currency_hint,
         name_selectors, price_selectors, deal_price_selectors, member_price_selectors, image_selectors, stock_selectors,
         in_stock_phrases, out_of_stock_phrases, pre_order_phrases, pre_order_price_selectors, user_agent, custom_selectors, active, description,
         retailer_name_selectors, jsonld_image_key, jsonld_price_key, jsonld_name_key, original_price_selectors, ai_selectors, exclusion_selectors,
         selector_metadata, prefer_jsonld_image, use_proxy_http, use_proxy_browser, re_auto_map, use_impersonated_http, variant_config,
         browser_stock_mode, price_source
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $53, $55, $57, $59, $62, $64, $66, $68)
       ON CONFLICT (domain) DO UPDATE SET
         -- The name column follows the presence convention like every other
         -- editable column: supplied means set it, absent means leave it
         -- (issue #337).
         --
         -- It used to accept a new name only while the stored one still equalled
         -- INITCAP(SPLIT_PART(domain, '.', 1)), the generated fallback, so an
         -- auto-created retailer could be renamed exactly once and a hand-named
         -- one not at all. The RETURNING row then handed the caller the name it
         -- had kept, so the save looked like it had worked.
         --
         -- That guard existed to stop auto-mapping clobbering a human-chosen
         -- name, and it was a second copy of a check the callers already do:
         -- resolveRetailerName and handleHeuristicAutoMapping both resolve an
         -- existing name first. Presence does the same job without discarding
         -- deliberate writes. An empty name is still not a rename; clearing one
         -- requires $30 (forceNameRemoval).
         name = CASE
           WHEN $30 = true THEN EXCLUDED.name
           WHEN $61 = true THEN COALESCE(NULLIF(EXCLUDED.name, ''), retailer_configs.name)
           ELSE retailer_configs.name
         END,
         status_history = CASE
           WHEN EXCLUDED.status IS NOT NULL AND (retailer_configs.status IS NULL OR EXCLUDED.status != retailer_configs.status)
           THEN jsonb_path_query_array(
                  jsonb_insert(
                    COALESCE(retailer_configs.status_history, '[]'::jsonb),
                    '{0}',
                    jsonb_build_object('status', EXCLUDED.status, 'timestamp', CURRENT_TIMESTAMP)
                  ),
                  '$[0 to 9]'
                )
           ELSE retailer_configs.status_history
         END,
         status = COALESCE(EXCLUDED.status, retailer_configs.status),
         use_proxy = CASE
           WHEN $56 = true OR $58 = true THEN (
             COALESCE(
               CASE WHEN $56 = true THEN EXCLUDED.use_proxy_http ELSE retailer_configs.use_proxy_http END,
               false
             ) OR COALESCE(
               CASE WHEN $58 = true THEN EXCLUDED.use_proxy_browser ELSE retailer_configs.use_proxy_browser END,
               false
             )
           )
           ELSE retailer_configs.use_proxy
         END,
         use_proxy_http = CASE WHEN $56 = true THEN EXCLUDED.use_proxy_http ELSE retailer_configs.use_proxy_http END,
         use_proxy_browser = CASE WHEN $58 = true THEN EXCLUDED.use_proxy_browser ELSE retailer_configs.use_proxy_browser END,
         use_browser_scraper = COALESCE(EXCLUDED.use_browser_scraper, retailer_configs.use_browser_scraper),
         use_impersonated_http = CASE WHEN $63 = true THEN EXCLUDED.use_impersonated_http ELSE retailer_configs.use_impersonated_http END,
         name_selectors = CASE WHEN $31 = true THEN EXCLUDED.name_selectors ELSE retailer_configs.name_selectors END,
         retailer_name_selectors = CASE WHEN $32 = true THEN EXCLUDED.retailer_name_selectors ELSE retailer_configs.retailer_name_selectors END,
         price_selectors = CASE WHEN $33 = true THEN EXCLUDED.price_selectors ELSE retailer_configs.price_selectors END,
         deal_price_selectors = CASE WHEN $34 = true THEN EXCLUDED.deal_price_selectors ELSE retailer_configs.deal_price_selectors END,
         member_price_selectors = CASE WHEN $35 = true THEN EXCLUDED.member_price_selectors ELSE retailer_configs.member_price_selectors END,
         image_selectors = CASE WHEN $36 = true THEN EXCLUDED.image_selectors ELSE retailer_configs.image_selectors END,
         stock_selectors = CASE WHEN $37 = true THEN EXCLUDED.stock_selectors ELSE retailer_configs.stock_selectors END,
         in_stock_phrases = CASE WHEN $38 = true THEN EXCLUDED.in_stock_phrases ELSE retailer_configs.in_stock_phrases END,
         out_of_stock_phrases = CASE WHEN $39 = true THEN EXCLUDED.out_of_stock_phrases ELSE retailer_configs.out_of_stock_phrases END,
         pre_order_phrases = CASE WHEN $40 = true THEN EXCLUDED.pre_order_phrases ELSE retailer_configs.pre_order_phrases END,
         pre_order_price_selectors = CASE WHEN $41 = true THEN EXCLUDED.pre_order_price_selectors ELSE retailer_configs.pre_order_price_selectors END,
         original_price_selectors = CASE WHEN $42 = true THEN EXCLUDED.original_price_selectors ELSE retailer_configs.original_price_selectors END,
         exclusion_selectors = CASE WHEN $43 = true THEN EXCLUDED.exclusion_selectors ELSE retailer_configs.exclusion_selectors END,
         custom_selectors = CASE WHEN $44 = true THEN EXCLUDED.custom_selectors ELSE retailer_configs.custom_selectors END,
         selector_metadata = CASE WHEN $45 = true THEN EXCLUDED.selector_metadata ELSE retailer_configs.selector_metadata END,
         ai_selectors = CASE WHEN $46 = true THEN EXCLUDED.ai_selectors ELSE retailer_configs.ai_selectors END,
         user_agent = CASE WHEN $47 = true THEN EXCLUDED.user_agent ELSE retailer_configs.user_agent END,
         description = CASE WHEN $48 = true THEN EXCLUDED.description ELSE retailer_configs.description END,
         currency_hint = CASE WHEN $49 = true THEN EXCLUDED.currency_hint ELSE retailer_configs.currency_hint END,
         jsonld_image_key = CASE WHEN $50 = true THEN EXCLUDED.jsonld_image_key ELSE retailer_configs.jsonld_image_key END,
         jsonld_price_key = CASE WHEN $51 = true THEN EXCLUDED.jsonld_price_key ELSE retailer_configs.jsonld_price_key END,
         jsonld_name_key = CASE WHEN $52 = true THEN EXCLUDED.jsonld_name_key ELSE retailer_configs.jsonld_name_key END,
         prefer_jsonld_image = CASE WHEN $54 = true THEN EXCLUDED.prefer_jsonld_image ELSE retailer_configs.prefer_jsonld_image END,
         re_auto_map = CASE WHEN $60 = true THEN EXCLUDED.re_auto_map ELSE retailer_configs.re_auto_map END,
         variant_config = CASE WHEN $65 = true THEN EXCLUDED.variant_config ELSE retailer_configs.variant_config END,
         browser_stock_mode = CASE WHEN $67 = true THEN EXCLUDED.browser_stock_mode ELSE retailer_configs.browser_stock_mode END,
         -- Presence-gated like the other editable columns: auto-mapping and
         -- the learning paths never mention it, so they cannot switch a price
         -- source on or off. NULL is a meaningful value (no source).
         price_source = CASE WHEN $69 = true THEN EXCLUDED.price_source ELSE retailer_configs.price_source END,
         active = COALESCE(EXCLUDED.active, retailer_configs.active),
         updated_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [
        domain,
        config.name || null,
        config.status || null,
        JSON.stringify(config.status_history || (config.status ? [{ status: config.status, timestamp: new Date().toISOString() }] : [])),
        effectiveLegacyProxy,
        config.use_browser_scraper !== undefined ? config.use_browser_scraper : null,
        config.currency_hint || null,
        JSON.stringify(config.name_selectors || []),
        JSON.stringify(config.price_selectors || []),
        JSON.stringify(config.deal_price_selectors || []),
        JSON.stringify(config.member_price_selectors || []),
        JSON.stringify(config.image_selectors || []),
        JSON.stringify(config.stock_selectors || []),
        JSON.stringify(config.in_stock_phrases || []),
        JSON.stringify(config.out_of_stock_phrases || []),
        JSON.stringify(config.pre_order_phrases || []),
        JSON.stringify(config.pre_order_price_selectors || []),
        config.user_agent || null,
        JSON.stringify(config.custom_selectors || {}),
        config.active !== undefined ? config.active : null,
        config.description || null,
        JSON.stringify(config.retailer_name_selectors || []),
        config.jsonld_image_key || null,
        config.jsonld_price_key || null,
        config.jsonld_name_key || null,
        JSON.stringify(config.original_price_selectors || []),
        config.ai_selectors ? JSON.stringify(config.ai_selectors) : null,
        JSON.stringify(config.exclusion_selectors || []),
        JSON.stringify(config.selector_metadata || {}),
        config.forceNameRemoval ?? false,
        ...presence,
        // $53/$54 are appended after the presence flags so the existing
        // hand-numbered parameters keep their positions. A value of null here
        // is meaningful -- it means "inherit the global setting" -- so it is
        // passed through rather than collapsed with ||.
        config.prefer_jsonld_image ?? null,
        config.prefer_jsonld_image !== undefined,
        // $55..$58: use_proxy_http and use_proxy_browser with their presence flags.
        effectiveProxyHttp,
        hasProxyHttp,
        effectiveProxyBrowser,
        hasProxyBrowser,
        // $59/$60: re_auto_map and its presence flag. Renumbered from $55/$56
        // on merge -- the proxy columns took those while this branch was apart.
        config.re_auto_map ?? false,
        config.re_auto_map !== undefined,
        // $61: presence flag for `name` (issue #337). `name` is the one
        // user-editable text column that was not presence-gated; see the note
        // on the CASE expression above for what that cost.
        config.name !== undefined,
        // $62/$63: use_impersonated_http and its presence flag (issue #363).
        config.use_impersonated_http ?? false,
        config.use_impersonated_http !== undefined,
        // $64/$65: variant_config and its presence flag (issue #277).
        config.variant_config ? JSON.stringify(config.variant_config) : null,
        config.variant_config !== undefined,
        // $66/$67: browser_stock_mode and its presence flag (issue #391).
        config.browser_stock_mode ?? null,
        config.browser_stock_mode !== undefined,
        // $68/$69: price_source (issue #352). '' from a cleared select means
        // "none", stored as NULL.
        config.price_source ? config.price_source : null,
        config.price_source !== undefined,
      ]
    );
    return result.rows[0];
  },

  /**
   * Locks a retailer's row, creating it first if there is none. Finds inactive
   * retailers too. Needs a client inside a transaction.
   */
  lockOrCreate: async (domain: string, client: Queryable): Promise<{ retailer: RetailerConfig; created: boolean }> => {
    const inserted = await client.query(
      `INSERT INTO retailer_configs (domain, active) VALUES ($1, true) ON CONFLICT (domain) DO NOTHING RETURNING id`,
      [domain]
    );
    const { rows } = await client.query('SELECT * FROM retailer_configs WHERE domain = $1 FOR UPDATE', [domain]);
    return { retailer: rows[0], created: (inserted.rowCount || 0) > 0 };
  },

  /** Records that an admin saved this retailer, so it is no longer the scraper's own creation. */
  markAdminManaged: async (domain: string, client?: Queryable): Promise<void> => {
    await (client ?? pool).query(`UPDATE retailer_configs SET admin_managed = true WHERE domain = $1`, [domain.toLowerCase()]);
  },

  /**
   * Resets the re_auto_map flag to false after an auto-mapping attempt
   * finishes or fails, preventing infinite auto-mapping loops (issue #265).
   */
  clearReAutoMap: async (domain: string, client?: any): Promise<void> => {
    const executor = client || pool;
    await executor.query(
      `UPDATE retailer_configs SET re_auto_map = false, updated_at = CURRENT_TIMESTAMP WHERE domain = $1`,
      [domain.toLowerCase()]
    );
  },

  /**
   * Turns on browser passes for stock, unless an admin has decided about them.
   * Creates the retailer if this is its first scrape, without a name, so that
   * the save that follows still fills in the one on the page. False: no change.
   */
  learnBrowserStock: async (domain: string): Promise<boolean> => {
    const result = await pool.query(
      `INSERT INTO retailer_configs (domain, status, active, description, browser_stock_mode)
       VALUES ($1, 'OK', true, 'Auto-created: extraction configuration learned', 'learned')
       ON CONFLICT (domain) DO UPDATE
         SET browser_stock_mode = 'learned', browser_stock_misses = 0, updated_at = CURRENT_TIMESTAMP
         WHERE retailer_configs.browser_stock_mode IS NULL`,
      [domain.toLowerCase()]
    );
    return (result.rowCount || 0) > 0;
  },

  resetBrowserStockMisses: async (domain: string): Promise<void> => {
    await pool.query(
      `UPDATE retailer_configs SET browser_stock_misses = 0 WHERE domain = $1 AND browser_stock_misses > 0`,
      [domain.toLowerCase()]
    );
  },

  /**
   * Counts a pass that found no stock, and turns a learned mode off at the
   * limit. True when it did. An admin's own setting is never counted or changed.
   */
  recordBrowserStockMiss: async (domain: string, limit: number): Promise<boolean> => {
    const result = await pool.query(
      `UPDATE retailer_configs SET
         browser_stock_mode = CASE WHEN browser_stock_misses + 1 >= $2 THEN NULL ELSE browser_stock_mode END,
         browser_stock_misses = CASE WHEN browser_stock_misses + 1 >= $2 THEN 0 ELSE browser_stock_misses + 1 END,
         updated_at = CURRENT_TIMESTAMP
       WHERE domain = $1 AND browser_stock_mode = 'learned'
       RETURNING browser_stock_mode`,
      [domain.toLowerCase(), limit]
    );
    return result.rows[0]?.browser_stock_mode === null;
  },
};

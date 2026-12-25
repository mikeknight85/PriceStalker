import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PriceStalkerApiClient } from '../client/api.js';
import { formatScrubbedJson, scrubSensitiveData } from '../utils/scrubber.js';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function registerTools(server: McpServer, client: PriceStalkerApiClient) {
  // 1. get_system_health
  server.tool(
    'get_system_health',
    'Get system health metrics including database connection status and application version',
    {},
    {
      title: 'Get System Health',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async () => {
      try {
        const [dbHealth, version] = await Promise.all([
          client.getDbHealth().catch((e: unknown) => ({ status: 'unknown', error: getErrorMessage(e) })),
          client.getVersion().catch((e: unknown) => ({ version: 'unknown', error: getErrorMessage(e) }))
        ]);

        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson({
              status: 'running',
              version: version.version,
              database: dbHealth
            })
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to get system health: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 2. query_system_logs
  server.tool(
    'query_system_logs',
    'Query and filter PriceStalker system logs for errors, scraper traces, and activity (capped and redacted)',
    {
      level: z.string().transform(v => v.trim().toLowerCase()).pipe(z.enum(['info', 'warn', 'error', 'debug'])).optional().describe('Filter by log level (case-insensitive: info, warn, error, debug)'),
      context: z.string().optional().describe('Filter by log context (e.g. Scraper, Products, Admin, System)'),
      search: z.string().optional().describe('Free text search query within log messages'),
      limit: z.number().optional().describe('Number of logs to retrieve (capped at 50, default: 30)')
    },
    {
      title: 'Query System Logs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async ({ level, context, search, limit }) => {
      try {
        // Enforce server-side limit to prevent blowing model context
        const effectiveLimit = Math.min(Math.max(1, limit ?? 30), 50);
        const result = await client.getLogs({ level, context, search, limit: effectiveLimit });

        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson({
              total: result.total,
              retrieved: result.logs.length,
              logs: result.logs
            })
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to query system logs: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 3. list_items
  server.tool(
    'list_items',
    'List all tracked items with their best prices and store listings',
    {},
    {
      title: 'List Tracked Items',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async () => {
      try {
        const items = await client.getItems();
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(items)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to list items: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 4. get_item
  server.tool(
    'get_item',
    'Get full details for a tracked product or store listing by its ID',
    {
      id: z.number().describe('Product or store listing ID')
    },
    {
      title: 'Get Item Details',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async ({ id }) => {
      try {
        const product = await client.getItem(id);
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(product)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to get item #${id}: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 5. search_items
  server.tool(
    'search_items',
    'Perform a product search via SearXNG',
    {
      query: z.string().describe('Search query string')
    },
    {
      title: 'Search Items',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true
    },
    async ({ query }) => {
      try {
        const results = await client.searchItems(query);
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(results)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Search failed for "${query}": ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 6. get_price_history
  server.tool(
    'get_price_history',
    'Get recorded price and stock history for a tracked product',
    {
      productId: z.number().describe('Product ID'),
      days: z.number().optional().describe('Number of days of history (optional)')
    },
    {
      title: 'Get Price History',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async ({ productId, days }) => {
      try {
        const [priceHistory, stockHistory] = await Promise.all([
          client.getPriceHistory(productId, days),
          client.getStockHistory(productId, days ?? 30).catch(() => ({ history: [] }))
        ]);

        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson({
              priceHistory,
              stockHistory: stockHistory.history
            })
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to get price history for product #${productId}: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 7. get_retailer_config
  server.tool(
    'get_retailer_config',
    'Fetch the scraping selector configuration and DSL rules for a retailer domain',
    {
      domain: z.string().describe('The retailer domain (e.g. bestbuy.com, amazon.com)')
    },
    {
      title: 'Get Retailer Config',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async ({ domain }) => {
      try {
        const config = await client.getRetailerByDomain(domain);
        if (!config) {
          return {
            content: [{
              type: 'text',
              text: `No retailer configuration found for domain "${domain}".`
            }]
          };
        }
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(config)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to get retailer config for "${domain}": ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 8. refresh_product_price
  server.tool(
    'refresh_product_price',
    'Trigger an immediate live price scrape for a specific tracked product (requires mcp:write scope)',
    {
      productId: z.number().describe('Product ID to refresh')
    },
    {
      title: 'Refresh Product Price',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    },
    async ({ productId }) => {
      try {
        const result = await client.refreshProductPrice(productId);
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(result)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to refresh product #${productId}: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 9. flush_system_caches
  server.tool(
    'flush_system_caches',
    'Invalidate all PriceStalker internal caches: retailer configs, regional mappings, system settings (requires admin:system scope)',
    {},
    {
      title: 'Flush System Caches',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    async () => {
      try {
        const result = await client.clearCaches();
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(result)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Failed to flush system caches: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );

  // 10. debug_extract
  server.tool(
    'debug_extract',
    'Run live debug extraction against a product URL to test selectors, discover candidate prices/images, inspect HTTP image probes, and view challenge/extraction traces (requires mcp:extract scope and debug page enabled in Admin). Set return_html=true only when DOM inspection is needed; by default it strips scripts/styles/SVGs (preserving JSON-LD) and breaks tags onto lines. If strip_noise=false, raw HTML may be minified on a single long line.',
    {
      url: z.string().url().describe('The product URL to test and extract'),
      mode: z.string().transform(v => v.trim().toLowerCase()).pipe(z.enum(['standard', 'bypass'])).optional().describe('Extraction mode (case-insensitive): "standard" uses full scraper with voting; "bypass" uses raw HTTP fetch'),
      use_ai: z.boolean().optional().describe('Attempt AI extraction if standard rules fail'),
      force_ai: z.boolean().optional().describe('Force AI visual extraction regardless of selector matches'),
      return_html: z.boolean().optional().describe('Include formatted HTML in the response (default false). Keeps JSON-LD and breaks minified tags onto lines.'),
      strip_noise: z.boolean().optional().describe('When return_html=true, strip <script>/<style>/<svg>/<noscript> (preserving application/ld+json) and format lines (default true).'),
      html_max_chars: z.number().int().min(0).optional().describe('Max characters of HTML to return when return_html=true (default 100000; 0 for untruncated).'),
      config: z.record(z.unknown()).optional().describe('Optional in-memory RetailerConfig override for this single diagnostic run (replaces the stored config for this run; not persisted to DB).')
    },
    {
      title: 'Debug Extract',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    },
    async ({ url, mode, use_ai, force_ai, return_html, strip_noise, html_max_chars, config }) => {
      try {
        const result = await client.debugExtract({
          url,
          mode,
          use_ai,
          force_ai,
          returnHtml: return_html ?? false,
          stripNoise: strip_noise,
          htmlMaxChars: html_max_chars,
          config
        });
        return {
          content: [{
            type: 'text',
            text: formatScrubbedJson(result)
          }]
        };
      } catch (error: unknown) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Debug extraction failed: ${String(scrubSensitiveData(getErrorMessage(error)))}` }]
        };
      }
    }
  );
}

# PriceStalker MCP Server & CLI (`pricestalker-mcp`)

Model Context Protocol (MCP) server and developer/admin tooling interface for [PriceStalker](https://github.com/mikeknight85/PriceStalker).

Connects PriceStalker to AI assistant hosts (**Claude Desktop**, **Cursor**, **Goose**, **Cline**, **Home Assistant**) over `stdio`, enabling operators to debug scraper configurations, inspect system health, search error logs, and inspect price trends directly within model context.

Architecture and design constraints are documented in [ADR 001](docs/developer/adr/001-mcp-server.md).

---

## Authentication & Token Scopes

The MCP server authenticates via a **System API Token** configured with the appropriate scopes in the PriceStalker Admin Panel (**Admin -> API Tokens**):

- `mcp:read`: Required for all read-only diagnostic tools, items, logs, retailer configurations, and context resources.
- `mcp:write`: Required if using `refresh_product_price` to force a price re-scrape.
- `mcp:extract`: Required if using `debug_extract` to run live scraper extractions on URLs.
- `admin:system`: Required if using `flush_system_caches` to invalidate in-memory settings and config caches.

All tool results and resource outputs pass through boundary redaction (`scrubber.ts`) to redact API keys, credentials, and user email addresses before entering model context. All target URLs are validated server-side by backend `assertUrlIsSafe` against loopback, private, and cloud metadata addresses.

---

## Quick Start (Terminal CLI)

```bash
# Build the workspace
pnpm --filter pricestalker-mcp run build

# Check system and database health
pnpm --filter pricestalker-mcp start health

# Search and list tracked items
pnpm --filter pricestalker-mcp start items -q "headphones"

# Live debug extraction on a URL (requires mcp:extract scope)
pnpm --filter pricestalker-mcp start extract https://example.com/product/123

# Flush system caches (requires admin:system scope)
pnpm --filter pricestalker-mcp start flush
```

---

## AI Assistant Configuration (MCP Server)

Configure your host with `PRICESTALKER_URL` and `PRICESTALKER_TOKEN`.

### 1. Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "pricestalker": {
      "command": "node",
      "args": ["/path/to/pricestalker/mcp/dist/index.js", "mcp"],
      "env": {
        "PRICESTALKER_URL": "http://localhost:3001",
        "PRICESTALKER_TOKEN": "ps_your_token_here"
      }
    }
  }
}
```

### 2. Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "pricestalker": {
      "command": "node",
      "args": ["/path/to/pricestalker/mcp/dist/index.js", "mcp"],
      "env": {
        "PRICESTALKER_URL": "http://localhost:3001",
        "PRICESTALKER_TOKEN": "ps_your_token_here"
      }
    }
  }
}
```

### 3. Instances Behind Cloudflare Access, Authentik, or Custom Reverse Proxies

If your PriceStalker instance sits behind an access proxy:

- **Cloudflare Access (Service Tokens)**: Set both `PRICESTALKER_CF_ACCESS_CLIENT_ID` and `PRICESTALKER_CF_ACCESS_CLIENT_SECRET`. Both must be non-empty; when set, `pricestalker-mcp` sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` on every API request:

```json
"env": {
  "PRICESTALKER_URL": "https://pricestalker.example.com",
  "PRICESTALKER_TOKEN": "ps_your_token_here",
  "PRICESTALKER_CF_ACCESS_CLIENT_ID": "your-client-id.access",
  "PRICESTALKER_CF_ACCESS_CLIENT_SECRET": "your-client-secret"
}
```

- **Authentik / Authelia / Reverse Proxies**: Exempt `/api/*` in your proxy provider (for example, Authentik's *Unauthenticated Paths*) since `/api/*` already enforces PriceStalker's scoped Bearer tokens, **or** pass a custom reverse-proxy bypass header via `PRICESTALKER_HEADERS` (a JSON object string, e.g. `'{"X-Proxy-Secret":"your-secret"}'`). `Content-Type` and `Authorization` are always preserved.
- **Private / Self-Signed Homelab CAs**: Set Node's built-in `NODE_EXTRA_CA_CERTS=/path/to/ca.crt` in `env` if your reverse proxy uses a private Certificate Authority.

---

## Capabilities (v1 Scope)

### Tools (10)
All tools declare standard MCP `ToolAnnotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`).
- `get_system_health`: Inspect database connection status and application version.
- `query_system_logs`: Query and filter system logs (case-insensitive `level`/`context`/`search`) with server-side limit capping and email/credential redaction.
- `list_items`: List tracked items with their best current prices and store counts.
- `get_item`: Retrieve details for a specific tracked product or store listing.
- `search_items`: Perform a name-based product search via SearXNG.
- `get_price_history`: Retrieve recorded price and stock history time series for a product.
- `get_retailer_config`: Fetch scraping selector rules and configuration flags for a retailer domain (case-insensitive, strips leading `www.`).
- `refresh_product_price`: Trigger an immediate live price re-scrape for an existing product.
- `flush_system_caches`: Invalidate all in-memory system, retailer, and regional caches.
- `debug_extract`: Run live debug extraction (90s timeout) against a product URL with candidate prices/images, SSRF-safe `imageDiagnostics` HTTP probes, structured `upstreamStatus`/`challengeProvider`/`extractionSteps`, `appliedConfig`, `htmlLength`, optional in-memory `config` override, and opt-in `return_html` (noise-stripped & line-broken by default). Requires `mcp:extract` scope and debug page enabled in Admin.

### Resources (3)
- `pricestalker://retailers/{domain}`: Active selector configuration for a store domain.
- `pricestalker://scrapes/recent-errors`: Last 20 scrape errors and failure logs.
- `pricestalker://system/health`: Live system and database health status.

### Prompts (1)
- `debug-retailer`: Guided interactive workflow to diagnose store scraping failures and hand the operator a configuration diff to apply in the Admin UI.

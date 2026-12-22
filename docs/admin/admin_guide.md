# PriceStalker Admin Guide

This guide describes how to navigate and manage the administrative features of the PriceStalker Admin Panel (`/admin`). 

---

## Sidebar Navigation Tabs

The System Administration screen is organized into nine specialized tabs:

### 1. System
Configure network proxy routing, remote Patchright scraper links, instance-wide default product check intervals, browser timeouts/referrers, product discovery via SearXNG, security controls (registrations, password reset, scheduler/update circuit breakers), and system cache flushing.
* *For details, see [system.md](system.md).*

### 2. Extraction Rules
Default system-wide extraction rules, used as fallbacks when a retailer has no
site-specific configuration of its own.

Rule priority: **retailer rules -> these default rules -> built-in fallbacks.**

The screen is grouped by the job each rule does:

* **Product information**: product title, retailer identity, product image, and
  the default **Prefer JSON-LD Images** toggle. Retailer identity is the shop, not the manufacturer.
* **Pricing**: current, sale/deal, member, pre-order, and original/RRP. Only the
  current price becomes the tracked price; the rest are recorded alongside it.
* **Availability**: stock evidence selectors, then the status phrases read inside
  them. Detection order is member only -> pre-order -> out of stock -> in stock.
* **Challenge mitigation**: generic challenge phrases matched against page titles
  and small DOM bodies to identify bot interstitials (Cloudflare, DataDome, etc.).
* **False-positive prevention**: exclusion selectors, removed from the page
  before extraction runs.

Saved changes reach a running scraper within 30 minutes, because settings are
cached. The **Apply now** button on this screen clears that cache immediately.

### 3. Retailers
Manage configurations on a domain-by-domain basis. The editor is grouped the same
way as Extraction Rules:

* **Retailer identity**: friendly name, domain, notes, and the selectors that
  identify the shop.
* **Page acquisition**: browser scraper, proxy, currency hint, user agent,
  referrer.
* **Product information**: title and image selectors, and their JSON-LD keys.
* **Pricing**: the five price types, the JSON-LD price key, and the per-retailer
  **Prefer JSON-LD Images** override.
* **False-positive prevention**: exclusion selectors and the raw selector JSON.
* **Availability**: stock evidence and status phrases.
* **Validation**: the live tester and AI preprocessor selectors.

**Re-run auto-map** in the sticky header regenerates a retailer's selectors from a
product page you supply, without deleting the retailer first. A product URL is
required: mapping works by reading a real product page, and a home page has no
price to learn from. The generated configuration replaces what is saved, and the
scraper's config cache is cleared so the next scrape uses it.
* *For selector syntax rules and eviction mechanics, see [selectors.md](selectors.md).*

### 4. Users
Administrate the user accounts and metadata:
* Create new accounts or edit existing profile settings.
* Toggle the **Is Admin** flag to grant/revoke access to administrative panels.
* Toggle account active / disabled state without deleting user records.
* View SSO provider linkage and last-active timestamps (updated on sign-in and user activity).
* Inspect tracked products owned by any user directly from the admin interface.
* Set default regional preferences (currency, timezone, and locale).

### 5. API Tokens
Generate and manage database-backed access tokens used by external integrations (like Discord bots, MCP servers, or scripting webhooks) to safely query endpoints. Tokens carry granular scopes (`mcp:read`, `mcp:write`, `mcp:extract`, `admin:read`, `admin:write`, `admin:system`), support optional expiry, and are prefixed with `ps_`.
* *For terminal command scripts and authentication syntax, see [tokens.md](tokens.md).*

### 6. Authentication
Configure instance-wide authentication and login security:
* Set up Single Sign-On (SSO) with OpenID Connect (OIDC) identity providers (like Google, Keycloak, or Authentik).
* Configure sign-in policies determining if login is restricted to local credentials, OIDC, or supports both (with local admin break-glass recovery).
* Enable self-service password reset via email when SMTP is configured.
* *For architecture details and parameters, see [authentication.md](authentication.md).*

### 7. AI Engine
Configure the active AI provider (Gemini, OpenAI, Anthropic, Ollama, Vertex, Groq, DeepSeek, Mistral, OpenRouter), input credentials, test provider connections, and toggle switches for **AI Fallback**, **AI Verification**, and **Auto-Mapping**.
* *For supported models and configuration guidelines, see [ai_features.md](ai_features.md).*

### 8. Logs
View, search, and troubleshoot using the structured `system_logs` database table:
* Filter logs by level (`info`, `warn`, `error`) and source context (`Scraper`, `Auth`, `API`, `Database`, `Scheduler`).
* Search log message content and metadata payloads.
* Trace slow database queries (`SLOW_QUERY_MS`) and detailed scraper voting decisions.
* Clear logs on demand to prune database storage.

### 9. About
Inspect live build and runtime diagnostics across the deployment:
* View running **version**, **release channel** (`stable`, `beta`, `dev`), **commit SHA**, and **build date** for Frontend, Backend, and Scraper (when `remote_scraper_url` is configured).
* View PostgreSQL version/migration status and non-secret integration flags (SSO, telemetry, proxy, remote scraper, AI).
* Use **Copy Diagnostic Summary** to copy a pre-formatted, secret-free Markdown summary to paste into GitHub bug reports.

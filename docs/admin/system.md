# PriceStalker Admin: System Settings

The **System** tab in the Admin Panel provides the core configurations for network connections, scraper browsers, product discovery, structured data, and security.

---

## 1. Network & Integration
* **Proxy URL/Port (`scraper_proxy`)**: Specify the HTTP/HTTPS proxy address used to route outgoing PDP requests (e.g. `http://user:pass@proxyhost:port`).
* **Enable Browser Scraper (`browser_scraper_enabled`)**: Turns the Browser Scraper
  off for the whole system and keeps its URL. On by default. See
  [Switching It Off](browser_scraper.md#switching-it-off) for what changes.
* **Browser Scraper URL (`remote_scraper_url`)**: Sets the address of your
  containerized stealth Patchright scraping service (`scraper`, e.g.
  `http://scraper:5100/scrape`, running headful under Xvfb by default). Retailers
  set to **Browser Scraper (Chromium)** are fetched through it. The stored setting key keeps its original
  name so existing configurations are unaffected. The scraper service also
  exposes `GET /health` on port `5100` (e.g. `http://scraper:5100/health`) for
  container health checks and browser pool status. **Test** calls it for the URL
  in the field and shows **Connected** or **Unreachable** with the reason.

---

## 2. Product Tracking
Configures default scheduled check behavior for tracked products across the instance:
* **Default Check Interval (`default_refresh_interval`)**: Sets the baseline interval (from 1 hour to 1 week; default: 12 hours) assigned to newly added products for any user account that has not set their own preference under **Settings → Tracking**. Products already being tracked retain their existing individual intervals.

---

## 3. Product Discovery (SearXNG)
PriceStalker integrates with SearXNG to search for products across search engine providers:
* **SearXNG API URL (`searxng_url`)**: Connection URL to your SearXNG instance. You can click the **Test** button next to it to verify connection health.
* **Enable Product Search (`searxng_enabled`)**: Switch toggle. If enabled, users can find products by search query directly in the *Add Product* modal instead of pasting URLs.
* **Search Result Ranking**: Search results are scored and ranked so that supported retailers and product pages appear above forum threads, video links, or articles, while retaining all results.
* **Quick-Track Action**: Users can click **Track** to immediately begin tracking a search result with default settings, or click **Configure** to customize intervals and alert thresholds.

---

## 4. Browser Configuration
Adjusts how the remote Patchright browser behaves when resolving anti-bot protections:
* **Default User-Agent (`default_user_agent`)**: The User-Agent string sent during standard Axios HTTP calls (and used to select the Chrome/Firefox profile for `impit`, which emits its own TLS/HTTP2-consistent headers).
* **Default Referrer (`default_referrer`)**: The referrer headers set on requests (default: `https://www.google.com/`).
* **Browser Timeout (`browser_timeout`)**: Time in milliseconds (e.g. `60000`) for the **whole** browser scrape, not just the page load. The scraper divides it between navigation (60%) and the phases after it, reserving a slice of up to 40% for waiting out an anti-bot challenge interstitial so a slow navigation cannot starve it.
* **Browser Delay (`browser_delay`)**: Time in milliseconds (e.g. `3000`) to wait after page load before taking the DOM screenshot and extracting the HTML (helps wait for lazy-loaded content).

*(Note: The **Prefer JSON-LD for Images** toggle lives under **Extraction Rules**, beside the global image selectors).*

---

## 5. Security & Access
* **Allow User Registration (`registration_enabled`)**: Toggles whether users can register a new account on the login page.
* **Allow Password Reset via Email (`password_reset_enabled`)**: Toggles whether users can request password-reset links via SMTP. Requires fallback SMTP to be configured.
* **Enable Admin Debug Page (`debug_page_enabled`)**: Toggle to enable or disable the [Scrape Inspector](scrape_inspector.md) (`/admin/debug`) and the debug API behind it.
* **Disable Global Scheduler (`scheduler_disabled`)**: Circuit-breaker toggle. When enabled, pauses all automated background price checks instance-wide while still permitting manual scrapes.
* **Disable Auto Retailer Updates (`retailer_updates_disabled`)**: Prevents background heuristics and AI auto-mapping from persisting automatic modifications to retailer rules.

---

## 6. Maintenance
* **Refresh Database Cache**: Forces the backend to immediately invalidate its 30-minute `SettingsCache` and reload all system settings, selectors, and retailer configs from PostgreSQL without restarting the server.
* **Database Maintenance**: PriceStalker stores all configurations, historical prices, and credentials in PostgreSQL. To perform manual backups, review migrations, or look up schema layouts, see the database guide: [DATABASE.md](../developer/DATABASE.md).
* **About & Diagnostics (`Admin → About`)**: Displays running versions, release channels, commit SHAs, and build dates for Frontend, Backend, and Scraper (when `remote_scraper_url` is configured and the Browser Scraper is switched on, via its `/version` endpoint), along with PostgreSQL/migration metadata, non-secret integration flags, and a **Copy Diagnostic Summary** button for bug reports.

# Changelog

All notable changes to PriceStalker will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Optional price source per retailer (#352): Admin -> Retailers -> Page
  acquisition can ask a price API alongside the page, Asin for Amazon stores,
  through a small `PriceSourceProvider` registry. Off by default and inert
  without an API key. The answer is one weighted `price-source` candidate in
  consensus (2.0, below a retailer's own rules) and never bypasses the
  out-of-stock guardrails. When the page cannot be read it is used alone: the
  price is recorded without alerts, the failed page is still counted, and the
  known stock status is kept. A page price is only ever compared with another
  page price. Tests, the Scrape Inspector and `debug_extract` spend no credits. Keys are instance-wide and write-only, and
  `GET /api/admin/price-sources` reports `has_api_key` and the last failed call.
  Adds migration 040 (`retailer_configs.price_source`).
- Toast notifications now pause their auto-dismiss timer when the browser tab is hidden or hovered, keep error toasts around longer (with an inline `Details` toggle for error messages and payloads), and truncate long product names.
- Removed the session activity log from the notification bell drawer and `/notifications` so both focus on persisted Alerts and Alert History.

### Fixed

- Fixed missing `'error'` toast types in password and user creation handlers, surfaced API error details across settings/admin/product actions, passed product names when deleting from the dashboard, reported partial failures when refreshing all stores on an item, and aligned Alert History styling with the rest of the app.

## [2.3.0-beta.2] - 2026-12-31

Two fixes for wrong prices. There is no new migration.

### Fixed

- **Prices whose cents have their own element were stored 10 or 100 times too
  high.** Some shops, bonprix among them, show `20` and `95` in two elements
  without a point between them. The scraper read that as 2095. It now puts the
  point back, from a price the element publishes itself (such as `content`) or
  from the way the two parts are marked up. This covers default and retailer
  selectors, deal, member, pre-order and original prices, variant buttons, the
  Scrape Inspector and the page sent to an AI provider.
  - The next check stores the right price without a review if the product is in
    stock. That looks like a large price drop, so a price-drop or target-price
    alert can be sent once. The wrong prices already in the history stay there.
- **The old price of a reduced product could be stored as its current price.**
  The built-in price selectors, such as `.price`, also match a former price
  (`class="price former-price"`, `<s>`, `<del>`) and a bare discount (`-60%`).
  They now leave both out, unless nothing else is left on the page. Retailer
  selectors, and default selectors you added yourself, work as before.

## [2.3.0-beta.1] - 2026-12-31

The first beta of 2.3.0. It adds the Scrape Inspector, tracking one option of a
product page, stock read by the browser alone, a switch for the Browser Scraper,
and one page that compares a product across all its stores.

### Upgrading

- **Back up your database first.** Migrations run when the backend starts.
  Going back means restoring the backup and starting the old image. The
  [Docker Swarm guide](docs/admin/swarm.md#back-up-update-and-go-back) has tested
  commands for both.
- **Migrations:** from 2.2.0, fourteen run: 028-030, 032-035, 037-039 and
  041-044. From a `beta` image of late December 2026, only 039 and 041-044 are
  left. 040 is missing on purpose; it is reserved for a later change.
- **Stop the old backend before the new one starts.** If both run for a moment,
  each checks the same products and alerts can be sent twice. Docker Compose and
  the stack file in this repository already stop it first. A service set to
  `start-first` does not: scale the backend to 0 before you update it.
- **Docker Swarm, compare the database first.** `deploy/swarm-stack.yml` starts
  `postgres:16-alpine` with the volume `postgres`. If your stack already runs a
  newer PostgreSQL version or another volume, do not deploy the file unchanged:
  the database would not start, or would come up old or empty.
  [How to check](docs/admin/swarm.md#check-the-database-before-you-deploy-the-file).
- **Docker Swarm, set your own values** (#349). `deploy/swarm-stack.yml` needs
  eight variables: `PRICESTALKER_DOMAIN`, `ENABLE_SSO`, `POSTGRES_NODE`,
  `POSTGRES_PASSWORD_SECRET`, `JWT_SECRET_NAME`, `TRAEFIK_NETWORK`,
  `TRAEFIK_ENTRYPOINT` and `TRAEFIK_CERTRESOLVER`. The deploy stops and names the
  first one that is missing.
  - Use the values your running stack has now. `POSTGRES_NODE` must be the node
    that already holds the database, and the secret names must be the existing
    ones. Set `ENABLE_SSO=true` if you sign in through SSO.
  - Set `PRICESTALKER_TAG=2.3.0-beta.1` for this beta. The default, `stable`,
    stays on 2.2.0.
  - `docker stack deploy` does not read `.env` files. `deploy/.env.example`
    explains every variable, and the [Docker Swarm guide](docs/admin/swarm.md)
    has the steps for the command line and Portainer.
- **Some products may ask you to choose an option** (#277). This affects pages
  that sell several options at different prices. When no option costs about what
  was last recorded any more, the last price is kept until you choose one with
  **Troubleshoot Price**.
- **Saved debug pages could read the sign-in before this version** (#376). Pages
  saved on the debug page ran the shop's scripts on PriceStalker's own address.
  If you opened one from a shop you do not trust, replace the JWT secret after
  the update. That signs everyone out.
- **SearXNG product search** now uses the engines your SearXNG instance enables,
  instead of always Google, Bing and DuckDuckGo (#287). You can set a list under
  **Admin → System → Product Discovery**.

### Security

- Saved debug pages could run the retailer's scripts on PriceStalker's own address,
  where they could read the sign-in. Their scripts no longer run, and the pages are
  kept apart from the app (#376).

- The log scrubber now redacts every notification credential, not just the ones
  whose field name happens to contain `password`, `token` or `secret`. It
  matched key names by substring, so `smtp_pass`, `pushover_user_key`,
  `apprise_config_key`, `apprise_urls`, `webhook_url`, `discord_webhook_url` and
  `webhook_headers` were written verbatim -- six of the ten fields the API
  already refuses to return. A test now fails if a field is added to
  `NOTIFICATION_CREDENTIALS` and not to the scrubber.

- Request logs no longer store sign-in codes, tokens or keys from query strings.
  Email addresses, SMTP and ntfy usernames, Telegram chat IDs and ntfy topics are
  redacted from the logged request body; the field names stay visible.

- The log scrubber redacts URL credentials that contain an `@` or have no
  password, such as `http://apikey@proxy`. Part or all of them was logged.

### Added

- **Scrape Inspector** (#376): **Debug** in the user menu now opens a new page that
  shows what was read from a product page and why each selector won, matched, was
  removed or found nothing.
  - Selectors can be tried on the fetched page without fetching it again.
  - Saving writes only the lists you changed, and never over a change made in the
    meantime.
  - The ID of a tracked product also uses the option it tracks.

- **Switch for the Browser Scraper** (#306): **Admin → System → Network &
  Integration** has an **Enable Browser Scraper** switch and a **Test** button
  that shows whether the service answers. The switch is on after the update, so
  nothing changes until you turn it off.
  - While it is off, nothing uses the Browser Scraper, and its URL is kept.
    Retailers set to it are read over plain HTTP. If that finds no price, the
    last price and stock stay, and the product says why.
  - **Admin → Retailers** marks the retailers this affects.

- **Adding products from shops that need JavaScript** (#306): when a page from a
  new retailer has no price and looks like a JavaScript app, the Browser Scraper
  now opens it once. If it finds the price on that product's page, the product is
  added and the retailer is set to **Browser Scraper (Chromium)**. Retailers you
  already have are not changed.

- **Stock from Browser** (#391): for shops that show the price without JavaScript
  but not the stock, the Browser Scraper can now read the stock alone. HTTP is
  still used for the price, name and image.
  - It turns itself on when a new or re-mapped retailer needs it and the browser
    finds a clear stock status. For retailers you already have, set it under
    **Admin → Retailers → Page acquisition** or re-run Auto-Map.
  - It runs at most every 6 hours per store, plus whenever you refresh a product
    yourself. If the Browser Scraper is down or blocked, the last known stock
    stays.
  - If it was turned on automatically and three runs in a row find no stock, it
    turns itself off and the stores show "Stock unknown" again.

- **Track one option of a product page** (#277). A page that sells several sizes,
  colours or configurations can now be tracked per option, and one URL can be
  tracked once for each option.
  - Adding such a page asks which option you want. The one you pick is stored, so
    a check follows it by its ID when prices change, options are reordered or
    renamed, and reports its price and its stock rather than the page's.
  - An option is never swapped for another. If yours is no longer listed, the
    last price and stock are kept, the product page says so, and **Troubleshoot
    Price** lets you choose again.
  - Changing the option starts a new comparison: no price-drop or back-in-stock
    alert compares two different options. The price history is kept.
  - Admin -> Retailers has a **Variant tracking** section for shops whose options
    are not in their Schema.org data, with **Detect Strategy** for WooCommerce,
    Shopify and Next.js.
  - Adds migration 041.

- Combined Product View (`/items/$itemId`): dedicated canonical product page
  showing side-by-side price aggregates, dashboard-styled store listing cards
  with per-store sparklines and status badges, a multi-store price history
  comparison chart with store toggling, a synchronized multi-store stock
  availability swimlane timeline, a live store stock comparison matrix, and
  item-level alert settings.

- Direct "Track New Store" and "Link Existing Store" actions on the Combined
  Product View to attach multiple retailer URLs to a canonical product.

- Navigation from the dashboard's "By product" view directly to the Combined
  Product View, preserving view state when returning to the dashboard, and
  cross-links from single-store listing pages.

- Bi-directional category/tag synchronization between parent items and child
  product listings on merge, attach, and product update.

- A "Stock unknown" badge on the dashboard, product pages and store lists when
  a check read the page but could not tell whether the item is available (#391).
  Selecting it explains why: either the page had no stock information, or it
  stated a status PriceStalker does not recognise. Administrators also see what
  to do about it. Stores that are paused, failing or not checked yet are not
  marked, and a product is no longer called "Not in stock" or "Out of Stock
  Everywhere" while a store's stock is unknown.

- Browser-impersonating HTTP transport (`impit`) as an automatic middle tier in Phase 1 acquisition between standard Axios and the remote Chromium browser scraper (#363). Standard HTTP requests that hit a TLS/HTTP2 fingerprint block or HTTP 403/406/429 automatically retry via `impit` (and `impit` + HTTP proxy if configured) before escalating to Chromium, persisting `use_impersonated_http` on `retailer_configs` (migration 039) and exposing a 3-tier **Scrape Engine** selector (`Standard HTTP (Auto)`, `Impersonated HTTP (Impit)`, `Browser Scraper (Chromium)`) in Admin -> Retailers and the Scrape Inspector. A retailer that later starts refusing `impit` falls back to standard HTTP on each scrape. For a retailer without a config, an `impit` page with no structured price still goes on to the browser scraper, so shops that need JavaScript are not mistaken for a success.

- The Browser Scraper now runs a normal, visible Chromium window on an internal
  virtual display (`Xvfb`) by default, because shops flag headless browsers more
  often (#313). Set `BROWSER_HEADLESS=true` (`SCRAPER_BROWSER_HEADLESS` in Compose
  and Swarm) to go back to headless mode, which uses less memory and CPU.

- Website-down and scheduled-maintenance detection (`site_maintenance`) across HTML acquisition and orchestration:
  - Detects HTTP 200 maintenance and outage splash pages (with product-evidence and page-size guards so live product pages and out-of-stock notices are unaffected), maintenance redirects (`/maintenance`, `/site-maintenance`, `/under-maintenance`, `/downtime`, `/service-unavailable`), and HTTP 502/503/504/520–526 server outage responses (preserving bot-challenge precedence on 503 WAF walls).
  - Classifies `site_maintenance` as a **transient** unavailable reason so scheduled refreshes count the failure without overwriting product stock status, triggering AI auto-mapping, or pausing monitoring, and product discovery surfaces an actionable maintenance message.

- Kasada bot-challenge detection (`Kasada Challenge`) in backend challenge classification and browser scraper interstitial recognition, size-gated so passive Kasada SDK scripts on loaded product pages do not false-positive.

- Configurable `generic_fulfillment_negation_phrases` system setting under
  Admin -> Extraction Rules -> Status phrases, plus `'Online Only'` and
  `'Marketplace'` badges on product cards, item store cards, and product detail
  pages when marketplace seller or online-only fulfillment signals are detected
  (#261). Adds migration 042.

- Configurable, data-driven URL canonicalization rules for retailers under
  Admin -> Extraction Rules (#289, generalizing #282). Normalizes product URLs
  to canonical formats (rewriting Amazon ASINs, eBay item IDs, AliExpress item
  IDs, and Shopify collection hierarchies) and strips non-essential path slugs
  and tracking parameters while preserving product variation parameters like `th=1`.
  Includes migration 029 with default rules, backend path rewrite execution,
  and an interactive URL testing playground in the Admin interface.

- Decoupled proxy routing for standard Axios HTTP fetches and remote browser
  scraper sessions (#284). Retailers now configure proxy behavior via a clean
  tri-state selector (`System Default`, `Always Proxy`, `Direct Only`) with
  independent `use_proxy_http` and `use_proxy_browser` backend controls, allowing
  local homelab backends to keep Axios egress on residential IPs while routing
  remote cloud scrapers through proxies, and allowing cloud backends to route raw
  HTTP fetches through residential tunnels without spinning up heavy Chromium
  sessions. Adds migration 028, unified system proxy configuration with an optional
  browser scraper proxy override, and intelligent proxy retry/fallback in
  the auto-learning loop before escalating to browser rendering.

- Configurable SearXNG search engines in Admin -> Core System Settings. Defaults to inheriting the SearXNG instance's own `settings.yml` active engines without overriding query parameters. Administrators can optionally switch to custom engine selection with interactive tag chips, dynamic quick-add presets (`brave`, `startpage`, `duckduckgo_web`, `google`, `bing`, `qwant`, `mojeek`), and custom engine inputs (#287). Adds migration 030.
  **This changes search behaviour on upgrade**: queries previously forced
  `engines=google,bing,duckduckgo` regardless of the instance's own configuration,
  which also meant no results at all from an instance where none of those three is
  enabled. Existing installs will now see whatever their SearXNG enables until an
  administrator sets an explicit list.

- Event-aware HTML + plain-text email notifications with new template variables
  (`{{app_url}}`, `{{title}}`, `{{headline}}`, `{{detail}}`, `{{savings}}`,
  `{{discount_percent}}`), always including a direct link to the product page in
  PriceStalker alongside the retailer link.

- Per-user email event filters (migration `034_email_notification_filters.ts`)
  so transient scrape failures ("Still retrying", e.g. bot checks) stay in the
  in-app feed by default without spamming the user's inbox.

- Per-user SMTP authentication and TLS settings in Notification Channels
  (`smtp_user`, write-only `smtp_pass`, `smtp_tls_mode`, `smtp_reject_unauthorized`,
  migration `035_email_smtp_tls_auth.ts`), plus `smtp_host`, `smtp_port`, and
  `email_from` inputs with automatic fallback to `SMTP_FALLBACK_*` env vars
  (including `SMTP_FALLBACK_TLS_MODE` and `SMTP_FALLBACK_REJECT_UNAUTHORIZED`).

- The User-Agent dropdown in the retailer settings now offers only presets that fit the selected scrape engine, and says why the
  others are disabled (#399). The Browser Scraper accepts Chromium presets.
  Impersonated HTTP accepts Chrome and Firefox: it has no Safari profile, so a
  Safari preset was sent as Chrome without saying so. A saved User-Agent that
  does not fit is kept and shown with a warning, and custom text still works.

- Application-wide mobile layout override support: the User Settings
  Appearance layout mode (`auto`, `desktop`, `mobile`) now applies across the
  entire application, including the Products Dashboard, Product Cards, Product
  Detail, and Combined Item Detail.

- Retail stepped sparkline for dashboard product cards. Prices are drawn as
  discrete step-after curves scaled across the 7-day window with high/low
  micro-bounds, interactive mouse scrubber with price/date hover pill, and
  endpoint halo indicators.

- Detailed schedule tooltip on dashboard cards showing exact next scheduled check
  timestamp and relative time since last check, relocated to the card's
  bottom-left for improved balance beside the sparkline.

- 2px primary cadence bar replacing the bottom rainbow gradient.

- **Admin -> About** tab (`GET /api/admin/about`) displaying running versions, channels, commit SHAs, and build dates for Frontend, Backend, and Scraper (with version-mismatch alerts), runtime and PostgreSQL/migration metadata, active integration flags, and a one-click sanitized **Copy Diagnostic Summary** button for bug reports.

- Accurate `APP_VERSION`, `APP_CHANNEL`, `GIT_SHA`, and `BUILD_DATE` build metadata injection across CI and Dockerfiles (`backend`, `frontend`, `scraper`), so `:beta` images report `<version>-beta+<sha>` while `:stable` release tags remain `<version>`.

- Model Context Protocol (MCP) server workspace (`pricestalker-mcp`) providing diagnostic and operational tools (including live URL debug extraction), 3 context resources, and a `debug-retailer` prompt over `stdio`, authenticated with scoped system API tokens and egress output scrubbing (#163, ADR 001).

- Optional Cloudflare Access Service Token (`PRICESTALKER_CF_ACCESS_CLIENT_ID` / `PRICESTALKER_CF_ACCESS_CLIENT_SECRET`), custom proxy header (`PRICESTALKER_HEADERS`), and proxy-aware `302`/HTML error detection in `pricestalker-mcp` for instances behind Cloudflare Access, Authentik, or custom reverse proxies.

- Documentation highlighting PriceStalker's architecture, lightweight HTTP extraction engine, on-demand browser offloading, and low-resource homelab footprint in `README.md` and user guides.

### Changed

- The Scrape Inspector replaces the Scraper Workstation at `/admin/debug` (#376).
  The scrape engine and proxies are saved under **Admin → Retailers**, forced AI
  extraction is tested under **Admin → AI**, and the review dialog opens from
  **Troubleshoot Price** on a product. The page is now fetched exactly as pasted,
  including tracking parameters.

- **Products on pages with several options and no chosen one** (#277): a check no
  longer moves to a different option when prices change. The price is followed
  while one option still costs about what was last recorded (within 5%). After
  that the last price is kept and the product page asks you to choose an option once, with
  **Troubleshoot Price**.
  Pages with one price, and pages that only state a price range, are unaffected.

- **Docker Swarm: `deploy/swarm-stack.yml` no longer contains the settings of one
  particular server** (#349). It now needs eight variables of your own, see
  **Upgrading** above.

- Migrated the remote browser scraper from `puppeteer` + `puppeteer-extra-plugin-stealth` to `patchright-core` + `@ghostery/adblocker-playwright`, and stopped sending a spoofed system-default `User-Agent` override when no retailer-specific `user_agent` is configured so Chromium uses its native identity.

- Added automatic per-session cold-origin warm-up in the browser scraper when a challenge or soft-block wall is encountered.

- **Logging signal-to-noise, correlation, and Log Viewer UX:**
  - HTTP `4xx`/`5xx` logs now carry structured error context (`error`, `requestId`,
    `retailer_domain`, `product_id`, scrubbed `body`, and `stack` on `5xx`) in
    `details` and append a concise error summary to the message; `5xx` responses
    are logged at `ERROR`, and expected unauthenticated/disabled OIDC probes are
    logged at `DEBUG`.
  - Requests and scrapes now propagate a shared `requestId` via
    `AsyncLocalStorage`, automatically attached to correlated log entries.
  - High-volume operational chatter (`Settings Listener` cache clears, unchanged
    `auto-config` upserts, routine `Axios`/`Remote` fetch successes, `HTML Prep`
    stats, and intermediate `withRetry` attempts) was demoted to `DEBUG` or skipped
    when nothing changed, and repeated transient product-availability `WARN` logs
    are throttled to milestone streaks.
  - Slow-query `WARN` logs now keep a short query label in `message` while placing
    the full parameterized SQL and latency in `details`.
  - Admin -> Logs now separates **System Events** from **Scrape & Extraction**
    logs (with an **All Logs** view), supports searching inside `details`, a
    **Problems (Errors & Warnings)** filter, **Related Events** (`requestId`)
    correlation, in-place domain/product filters, clean Process Flow rendering
    without raw HTML tags, dedicated SQL display, hiding empty `View` actions,
    and fixed-layout responsive table wrapping without horizontal overflow.

- Improved `PriceSelectionModal` clarity: enriched JSON-LD and Schema.org Microdata candidates with human-readable context (variant name, SKU fallback, seller, price type, and availability), updated extraction method labels (`JSON-LD (Schema.org)`, `Microdata (Schema.org)`, `Retailer Rule`, `Pattern Match`, `CSS Selector`), added `pre-order-price` to the summary banner, deduplicated price-only CSS context lines, and removed the redundant filter tab bar.

### Fixed

- A regex selector that can match nothing, such as `[0-9]*`, no longer makes a price
  check hang (#376).

- **Errors when adding a product** (#306): the page now shows why it failed and
  what to change, instead of only "Failed to add product". Administrators get a
  link to the setting, other users are told what to ask for. The message no
  longer refers to a retailer that does not exist.

- A failed attempt to add a product could leave a retailer behind that changed how
  the next attempt worked. Such a retailer is now ignored while adding, unless an
  administrator has edited it (#306).

- **Admin → About** shows the Browser Scraper's version when its URL ends in
  `/scrape`, as the documentation recommends (#306).

- Marketplace and online-only products displaying store-level unavailability
  notices (such as `"Not available in store"`, `"Not available for pickup"`, or
  `"Unavailable for click & collect"`) alongside an active `"Add to cart"`
  button are no longer misclassified as `out_of_stock` (#261). Generic and
  global stock phrase matching now masks configured fulfillment-negation
  phrases before checking out-of-stock strings, and recognizes
  `schema.org/onlineonly` in generic token matching. A store notice alone never
  makes a product in stock: that takes an enabled buy button or an explicit
  in-stock status.

- The buy-button check now recognizes German, French, Spanish and Italian cart
  buttons as well as `"Buy it now"`, `"Purchase now"` and `"Order now"`, and
  ignores instalment-plan links, back-order buttons, and buttons in
  recommendation or carousel sections (#261).

- Persistent bot challenges, failed extractions, browser-scraper failures,
  non-Chromium UA mismatch warnings, and AI failures now log at appropriate
  severities with `retailer_domain` and `product_url` context.

- Purging logs in Admin -> Logs now deletes only the entries matching every
  active filter. The search text was ignored, so a purge removed more than the
  list showed.

- Retailers behind a WAF that answers plain HTTP with a bare `HTTP 406 Not
  Acceptable` are now retried through the proxy and the browser scraper (#394).
  Only `403` and `429` escalated as a bot challenge, so a `406` surfaced as
  `unknown_scrape_failure`: no proxy retry, no browser fallback, and nothing
  learned, so every later scrape repeated the same dead request.

- Products on pages without structured image data get an image again. Six
  gallery and media fallbacks in `CANONICAL_SELECTOR_ARRAYS.generic_image_selectors`
  were never seeded into `system_settings`, and a seeded key never consults the
  TypeScript default, so they were dead on every install (#361, a regression
  from #263). Repaired for both the extraction and the AI evidence list, which
  has to stay at least as broad.

- Lazy-load placeholder images are no longer stored as the product image
  (#389). Salesforce Commerce Cloud / Demandware serves `images/empty.gif`
  as the `src` until its script swaps it, and `isPlaceholderImageUrl` did not
  recognise it, so extraction stopped at the placeholder instead of falling
  through to the next candidate. `empty`, `shim`, `clear`, `gray` and the
  remaining format variants are now matched as whole filenames rather than as
  substrings of the path -- a substring test would have rejected real product
  shots such as `sofa-3-seater-grey.png`, which was already the case for
  `grey.gif`. This also accepts Logitech images, whose URLs all contain a
  `/d_transparent.gif/` segment and were rejected for it.

- Recognised soft-block challenge pages (`"sorry, we couldn't load this page right now"`) in challenge/block detection (migration `037_seed_soft_block_challenge_phrase`) and raised the challenge body size guard from `15000` to `25000` bytes to account for adblocker `<style>` injection.

- Stripped `header`, `footer`, and `nav` elements in `checkGenericStockPhrases` so navigation links (such as `"Pre-Order"` category links) do not falsely mark in-stock products as `pre_order`.

- False-positive bot challenge detection on full-size loaded product pages that embed Imperva/Incapsula resource scripts (`_Incapsula_Resource`) or Product/Offer JSON-LD structured data (#345). Size-gating `_Incapsula_Resource` and skipping challenge waits when Product/Offer JSON-LD is already present avoids ~24s of wasted auto-resolve retries and misleading `Unresolved challenge wall returned` warnings.

- The daily AI model refresh polls only the active AI provider (#398). It polled
  every provider with a saved key or base URL, so an old key or a switched-off
  Ollama host logged a warning each day. Other providers can still be refreshed
  from the admin UI.

- Warnings logged with an error keep its message and stack, instead of only
  `{"name":"AxiosError"}` (#398).

- Member and struck-through prices published as HTML microdata are classified
  instead of competing with the real price (#377). The microdata extractor
  walked from `[itemprop="price"]` straight to the enclosing offer without
  reading the `priceSpecification` in between, so a loyalty price and an RRP
  were both emitted as standard-price candidates -- on a page advertising
  "$179.99, $89.99 for members" three standard candidates entered consensus for
  one product. JSON-LD gained the same treatment for pages that use
  `priceType: "Member Price"` or `TierBenefitLoyaltyPrice` without a
  `validForMemberTier`.

- Products whose price has never changed show their price history again (#373).
  A price is only recorded when it changes, so a steadily priced product has a
  single recording -- and the history query filtered it out as soon as it fell
  outside the selected window, leaving the History tab reporting "No price
  history available yet" and "0 recordings" for a product that was being
  scraped successfully. The query now carries a prior anchor, as the dashboard
  sparkline already did, which also restores the opening price of any window
  whose only change happened inside it. A single-point history is drawn as a
  flat line across the window rather than a lone dot, and a store with one
  recorded price is no longer invisible on the multi-store chart.

- Visiting the login or register page with SSO disabled no longer logs a
  `WARN HTTP GET /api/auth/oidc/config/public 404` or a browser console error
  (#378). The capability-discovery endpoint sat behind the SSO feature-flag
  gate, so the default local-auth configuration produced a 404 on every
  unauthenticated page load; it now answers `200` with a disabled view, while
  the SSO flow routes still return `404`. The register page no longer requests
  it at all, since only the login screen renders anything from it.

- The startup exchange-rate check no longer warns on every boot because of a
  currency that no longer exists (#379). It judged freshness by the *oldest*
  stored rate, and a sync only writes the currencies the upstream feed
  returns -- so `MRO`, retired in favour of `MRU` in 2018 and no longer
  published, pinned the result permanently in the past and logged
  `Exchange rates are stale` however healthy the sync was. Freshness is now
  the time of the last successful sync; rows the feed has stopped returning
  are reported at INFO instead, since a defunct currency cannot be refreshed.

- Unresolved bot-challenge pages now discard misleading stock/metadata extracted from the block page (preventing `"unavailable"` text on a challenge interstitial from saving as `out_of_stock`) and skip consensus/AI verification phases.

- Hardened Schema.org and JSON-LD extraction across price, stock, title, image, retailer name, and soft-404 checks:
  - Tolerate `<script type="application/ld+json; charset=utf-8">`, mixed-case type attributes, UTF-8 BOMs, CDATA wrappers, and trailing commas across extraction and DOM denoising.
  - Ignore non-product Schema.org containers (`isRelatedTo`, `isSimilarTo`, `isAccessoryOrSparePartFor`, `addOn`, `ItemList`, `BreadcrumbList`, `Review`, `shippingDetails`, `hasMerchantReturnPolicy`) so carousel or accessory offers do not leak into product prices or stock.
  - Resolve dot/bracket-path `jsonld_price_key` and `jsonld_name_key` configs, filter non-unit-purchase `priceSpecification` entries (unit-rate, installment, bulk-tier, and delivery charges), and map `SRP`/`MSRP` `priceType` values to `original-price`.
  - Support `PreSale`, `InStoreOnly`, `BackOrder`, `Reserved`, and `MadeToOrder` Schema.org availability values, `AggregateOffer.offerCount === 0` out-of-stock signals, scoped `[itemprop="availability"]`, array `@type` on `Offer`, and shared path-only variant URL matching across stock and price extraction.
  - Resolve `@graph` `@id` references across JSON-LD price, stock, retailer, image, and auto-mapping extractors with cycle protection.
  - Support time-bounded `SalePrice` `priceSpecification` entries (`validFrom` / `validThrough`), emit superseded regular prices as `original-price`, and extract scoped Schema.org Microdata (`schema-microdata`) prices paired with `priceCurrency`.
  - Fix `extractRetailerFromJsonLd` crashes on array `@type`, recognize `OnlineStore`/`Store`/`LocalBusiness` and `AggregateOffer` sellers, and stop falling back to `Product.brand` as the retailer name.
  - Support `ProductGroup` and multi-entry `image[]` arrays in JSON-LD image extraction, decode HTML entities in JSON-LD product titles, detect `ProductGroup` / `AggregateOffer` in heuristic auto-mapping, and recognize `ProductGroup` in soft-404 `noindex` guards.

- Items view image propagation, mobile store-linking readability, standard
  product view layout, and product title cleanup (#351):
  - Merging, attaching, or adding a store listing to an item now propagates a
    missing or corrupted `image_url` to the parent item, and item grouping falls
    back across empty strings and sibling listings.
  - Store-linking modals (`AttachStoreModal`, `LinkToItemModal`) stack and wrap
    product names cleanly on mobile instead of truncating them beside prices
    and action buttons, and the standard product overview layout is simplified.
  - Scraper title extraction strips trailing `|`, `—`, `–`, and `: <retailer>`
    store/category suffixes, preserves spaces between adjacent child elements,
    rejects generic section headings (`Overview`, `Specifications`, etc.), and
    guides AI retailer generation away from `<title>`/`og:title` suffixes.

- Product refreshes no longer block waiting for notification delivery,
  preventing the product page action buttons from hanging when an SMTP server
  or external notification channel is slow or unreachable. Email and HTTP
  notification providers (including the system mailer) now also enforce bounded
  connection and request timeouts instead of relying on multi-minute defaults.

- Scrape failures during product discovery (`bot_challenge`, `page_unavailable`,
  `auto_map_rejected`, `browser_scraper_failed`, `no_price_found`) now return
  HTTP `400` with their actionable error message instead of falling through to
  `500 Failed to add product` with a full stack trace, and the backend container
  enables `--enable-source-maps` so unexpected error stack traces map back to
  TypeScript source locations.

- Active Add to Cart / Buy Now buttons in generic stock phrase detection now
  take precedence over stray body-text out-of-stock phrases (such as
  `"discontinued"` in press quotes), while ignoring disabled, sold-out, or
  hidden buy buttons and stripping closed `<dialog>` / `[hidden]` containers
  during phrase scanning (#346).

- Plain HTTP `429 Too Many Requests` responses during scraping now escalate as
  a `BotChallengeError` instead of aborting immediately, allowing the HTTP proxy
  retry and Browser Scraper fallback to run automatically.

- A retailer's own price rule now outranks the page's JSON-LD price (#308,
  finding 1). The weighted fallback is documented as "Custom CSS > JSON-LD >
  Generic" but scored `json-ld` above `custom-css`, and because a configured
  retailer's generic pass is skipped there was never a second source to make up
  the difference -- so an uncorroborated JSON-LD figure beat a configured rule
  every time, worst on the sites whose JSON-LD carries an ex-VAT price, an RRP,
  or the wrong variant. `custom-css` was raised above `json-ld` rather than
  lowering `json-ld`, so no method loses its ability to reach consensus alone.

- Renaming a retailer from Admin -> Retailers now saves (#337). The friendly
  name was only writable while it still matched the auto-generated form, so a
  retailer created by adding a product could be renamed exactly once and one
  created by hand not at all; the save reported success because the response
  carried the name that had been kept. The name column now follows the same
  presence rule as every other editable field -- supplied means set it, absent
  means leave it -- and clearing a name still requires "Allow name removal".

- Email `email_to` now falls back to the user's profile email when left blank,
  and Test Email previews the real `price_drop` alert template.

- Fixed `.form-group input` CSS stretching checkboxes across settings forms.

- Multiple JSON-LD offers now respect primary/buybox offer precedence for stock
  availability (#169). Secondary marketplace sellers, back-orders, or add-ons
  marked in-stock no longer falsely mark an out-of-stock retail item as
  available, while variant listings match the tracked variant URL or preserve
  in-stock availability across available product options.

- **Reset to Defaults** now restores the two AI selector lists
  (`generic_ai_price_selectors`, `generic_ai_image_selectors`) as well (#264).
  Both are published as factory defaults, but neither appeared in any reset
  scope, so resetting selectors silently skipped two of the sixteen lists it
  appears to cover. A test now asserts that every published default is
  reachable from the **all** scope, because the defaults dictionary is derived
  automatically while the scopes are hand-written -- so the next list added
  would have gone the same way.

- A heuristic (non-AI) re-map no longer deletes the parts of a retailer's
  configuration it did not rediscover (#318). `retailer_configs` updates are
  gated on presence rather than emptiness -- a field in the payload replaces the
  stored value even when empty, which is how an admin clears a list (#32) -- and
  this path named every field unconditionally. A sweep that recognised no
  gallery markup, product heading, add-to-cart button or JSON-LD therefore wiped
  the domain's learned image, name and stock selectors, its JSON-LD keys, its
  currency hint and its **Prefer JSON-LD image** choice, the last of which was
  pinned to off against the global default. The AI path has always omitted what
  it has no values for; this one now does too.

- A heuristic re-map no longer stores the global default price selectors as a
  retailer's own rules (#318). Extraction runs a retailer's price selectors *or*
  the global list, never both, so doing that switched the global pass off and
  froze the domain on whichever defaults matched the one page that was re-mapped.
  It also reclassified those matches from `generic-css` to `custom-css`,
  raising their consensus weight from 0.2 to 1.5, which let a single loose
  match such as `.price` decide a price on its own where five independent ones
  were previously needed. The trace now names what matched and says why it was
  not stored.

- The dashboard no longer re-renders without stopping when the address names a
  tag no product carries, such as `/products?tag=Kitchen` after the last Kitchen
  product was deleted or retagged (#259). Two effects added at different times
  disagreed: one cleared a tag nothing matched, the other restored it from the
  address, and neither won. Nothing was thrown, so there was no error to notice
  -- the filter bar simply flickered between the stale tag and **All** at around
  5,000 DOM updates a second for as long as the page stayed open. The stale tag
  is now also dropped from the address bar, so a reload or a shared link cannot
  feed it back in.

- The Swarm stack now sets `TZ` on all four services, matching
  `docker-compose.yaml` (#312). The backend caches its log formatter against
  `process.env.TZ`, so an unset `TZ` is not "use the host timezone" -- it is
  "use UTC". Every Swarm deployment therefore timestamped its logs in UTC
  regardless of the operator's setting, which is the deployment half of the
  formatter fix in #311.

- A winning pre-order price selector is now learned as a pre-order selector
  instead of a standard one (#308). `auto-config.ts` compared the winning method
  against `'preorder-price'` while the type spells it `'pre-order-price'`, so the
  branch was dead and the selector fell through to `price_selectors`. A selector
  there is a standard price rule that outranks the global defaults, so the next
  scrape of that retailer read the pre-order price as the product's normal price,
  for every product on the domain.

- The out-of-stock price guardrail now judges the price that actually won
  arbitration rather than the consensus group that lost it (#308). When consensus
  failed and AI or the anchor price chose a candidate, the corroboration test
  still used the pre-arbitration group's sources: an uncorroborated json-ld price
  inherited another group's corroboration and survived the guardrail that exists
  to stop exactly that, while a well-corroborated price could be nullified for
  inheriting a single-source group. Arbitration runs precisely when consensus
  failed, which is when the test matters most.

- Best price calculation across stores now prioritizes in-stock and purchasable
  listings over cheaper out-of-stock stores, avoiding misleading lowest price badges
  and phantom savings callouts. Grouped dashboard cards now qualify comparisons as
  "best of X in stock" when stores are unavailable, list out-of-stock stores with
  muted "(OOS)" indicators at the bottom, and separate stock status with a middle dot.

- Modal overlay solid background styling in Combined Product View modals to
  prevent transparent backdrop bleed-through.

- Item detail overview mobile hierarchy: promoted product title and full-width
  action buttons to the top on mobile viewports for immediate context.

- Dashboard sparkline query now joins a `prior_anchor` CTE to fetch the most
  recent price recorded prior to the 7-day window. Products whose price changed
  during the week previously showed a flat single-point line and missing trend
  badge because their prior baseline was outside the 7-day boundary.

- Unchanged/steady products in the 7-day window now accurately calculate 0%
  change rather than `null` and render a subtle dotted baseline.

- Discounted Steam products are extracted correctly instead of appearing as
  unpriced pre-orders (#291). Three defects stacked up:
  - The denoiser treated `[aria-hidden="true"]` as structural noise and deleted
    the visible sale price. aria-hidden means "hide from assistive technology",
    not "invisible" -- Steam sets it on the price block precisely because the
    screen-reader equivalent sits beside it. A DLC on sale was left with no
    price at all; a game was left with the "Add all DLC to Cart" total standing
    in as its price, which is worse because it looks like a successful scrape.
    Genuinely invisible content (`[hidden]`, `.d-none`) and carousels are still
    pruned.
  - `'release date'` was treated as a pre-order phrase. It is a label printed on
    released products everywhere, and the phrase scan returns before the
    add-to-cart check, so every Steam page was reported as a pre-order whether
    it was on sale, released and buyable or not.
  - With the price block restored, the standard-price selectors reached the
    wrapper element, whose text concatenates both children
    ("CHF 27.99CHF 16.79") and parses to the struck-through price, outvoting the
    sale price two to one. Steam's discount class is now recognised as a deal
    price, which takes strict priority.

  Migration 032 applies the two settings changes to existing installs,
  preserving any phrases or selectors an admin has added.

- ntfy username and password authentication can now be configured from the
  notification settings (#317). The provider has supported both modes since
  2.2.0 -- a username plus password sends Basic, a password alone sends Bearer
  -- but the form offered only an access-token field, so the Basic mode was
  reachable only by writing to the database. Anyone whose ntfy server wants an
  account rather than a token filled their password into "Access Token", got
  `Authorization: Bearer <password>`, and saw it rejected with nothing to
  explain why. The field is now labelled "Access Token or Password" and sits
  beside a new optional username. The username is ordinary data rather than a
  withheld secret, so it is shown as stored.

- Indian lakh and crore grouped prices are no longer read as a thousandth of
  their value (#323). The price patterns assumed every grouping separator is
  followed by exactly three digits, so `1,29,999` was captured as `1,29` and
  parsed as 1.29 -- in the direction that fires a price-drop alert and writes a
  near-zero figure into price history. The old answer also depended on the
  surrounding text, which is how it went unnoticed: the same figure parsed as
  1.29, 29999, 30 or 34.57 depending on whether a symbol, a currency code or
  trailing copy followed it. Western, Swiss and French grouping are unaffected,
  verified by differential over 5,936 inputs.

- A product marked "coming soon" is no longer reported out of stock for a
  retailer that has narrowed its own pre-order phrases (#316). The phrase sat in
  both the pre-order and out-of-stock lists; because the two fall back to the
  global lists independently, such a retailer had its own pre-order list
  consulted and missed, then the global out-of-stock list consulted and matched
  at higher confidence. Out-of-stock nullifies the price, so the shop lost both
  the price point and the pre-order state. "coming soon" describes a release,
  not an absence of stock, and now appears only in the pre-order list.
  Migration 033 removes it from existing installs, matching the exact phrase so
  a longer admin-written one that merely contains it is kept.

- "Coming soon" is recognised as a pre-order on every install. The phrase had
  never been added to the stored pre-order list, so a page whose only signal was
  "Coming soon" resolved to unknown.

- Backend route tests no longer fail at random with a `404` on macOS. The test
  servers listened on all interfaces but were called on `127.0.0.1`, where macOS
  lets another process hold the same port and answer instead. They now listen on
  `127.0.0.1` through a shared helper.

- The Playwright route suite is far less likely to time out on clicks when the
  machine is busy (#402). A click waits for the browser to deliver animation
  frames, and recording a screencast of every test took most of the capacity
  that produces them. Traces no longer include it, and the suite runs one worker
  by default. A failed test still keeps its trace, with DOM snapshots, and a
  screenshot of the final state.

- `make dev` no longer runs the every-minute price sweep against the whole
  catalogue (#392). A local database is frequently a restored production
  backup, so a development session scraped every due product alongside the
  developer's live instance -- doubling the request rate a retailer sees from
  one IP, and burying the URL being debugged in background scrapes. `make
  dev-env` now writes `DISABLE_PRICE_CHECK_SCHEDULER=true`, which stops only
  the scheduled sweep: manual adds and rescans, and the other scheduled jobs,
  are unaffected.

- `make dev` no longer reports local development instances to the production
  telemetry collector (#374). The scheduler sends a boot ping 120 seconds after
  startup and a daily ping thereafter, and nothing at runtime tells a dev
  session apart from a real install, so every local workspace was counted as a
  deployment. `make dev-env` now writes `DISABLE_TELEMETRY=true` into `.env`,
  and leaves an existing value alone.

- CI now runs the backend suite against a real Postgres 16 and applies every
  migration to a fresh database on each pull request. Some invariants are
  invisible without one: the retailer upsert numbers its query parameters by
  hand, so two branches that each append a field to the next free slot collide
  silently -- the query is a template string and the bindings are a positional
  array, so the typecheck passes and every unit test mocks the repository. That
  collision reached a merge once already. The integration tests still skip
  cleanly for anyone running the suite without a database.

- The notification provider test suite no longer fails roughly one run in a
  thousand. The check that an unavailable alert does not report a bogus `404`
  matched the substring anywhere on the wire, and Discord's payload embeds an
  ISO timestamp -- so a clock landing on `.404Z` failed it. The assertion is
  now word-bounded, which still catches a real `404` in the rendered reason.

## [2.2.0] - 2026-11-30

The first release on the `stable` channel since 2.0.0. It consolidates the
whole 2.1.0 and 2.2.0 beta lines -- 2.1.0 was never released as stable -- so
upgrading from 2.0.0 brings everything in the `2.1.0-beta.*` and
`2.2.0-beta.*` sections below as well as the entries here.

Thirteen schema migrations (016-027 and 031) run on first boot when upgrading
from 2.0.0, and they are not reversible. **Back up your database before
upgrading.**

### Fixed

- Alert settings lost on upgrade for grouped products are now recovered.
  Migration 020 renamed `product_groups` to `items` and then added
  `target_price`, `price_drop_threshold` and `notify_back_in_stock` to it as
  empty columns, so any install that used product groups silently lost those
  values and stopped receiving price-drop and back-in-stock notifications for
  them. Migration 031 restores each from the item's own listings, preferring the
  primary listing for the two prices and treating the restock flag as set if any
  listing had it. Items configured since are left untouched (#320).
- Prices with a one-digit or three-digit fraction are no longer multiplied.
  `normalizePrice` read a lone comma as a decimal point only when exactly two
  digits followed it, so `1299,5` became 12995 and `1299,500` became 1299500 --
  a wrong figure written to price history, a false "price increased"
  notification, and a large fake drop on the next normal scrape. The separator's
  role is now decided by whether the string can be grouped at all (groups run in
  threes), which is locale-independent (#294).
- Comma-decimal prices are no longer truncated under locales that group with
  neither a comma nor a period. Switzerland groups with an apostrophe, so the
  format checks could never fire and the comma reached `parseFloat`
  unconverted: `de-CH` read `1'299,50` as 1299 and `0,50` as 0. The grouping
  separator is no longer consulted at all; anything that is not a digit, a
  comma or a period is discarded up front.
- A repeated separator is now read as grouping rather than passed to
  `parseFloat`, which stopped at the second one and read `1.234.567` as 1.23.
- `currency_hint` now takes part in thousands/decimal disambiguation when no
  usable locale hint is available, and the JSON-LD extractor passes the
  retailer's locale through instead of hardcoding `undefined`. A German feed
  emitting `1.299` was always read as 1.30 -- a 1000x error in the direction
  that fires a price-drop alert. An explicit locale hint still wins (#293).

## [2.2.0-beta.4] - 2026-11-30

### Added

- User-Agent presets matrix across Windows, macOS, Linux, Android, iOS, and iPadOS updated to Chrome 154, Edge 154, Safari 18.4, and Firefox 140, including an explicit "Use System Default (Inherit)" option in retailer configuration and admin debug controls (#262).
- User-Agent diagnostic warnings on retailer configs: flags engine mismatches when Chromium Browser Scraper is paired with Safari/Firefox User-Agents, or when an outdated Chromium version (< v140) is configured.
- Reset to System Defaults endpoint (`POST /api/admin/settings/system/reset`) and admin UI buttons on Global Selectors and System Settings, supporting `all`, `selectors`, `phrases`, and `network` scopes (#264).
- Retailer `re_auto_map` toggle ("Re-map on next scrape") allowing users and admins to schedule auto-retailer rediscovery on the next scheduled scrape without manual URL testing (#265).
- Heuristic non-AI auto-mapping fallback (`handleHeuristicAutoMapping`) for re-mapping runs when AI auto-mapping is disabled or produces no valid selectors (#265).
- Scrapy `@attribute` syntax support outside brackets in CSS selector parsing and normalization (e.g. `meta[name="..."]@content`, `img@src`).
- Auto-append `::attr(content)` for `<meta>` elements in selector normalization and AI auto-mapping to prevent empty text extractions (#262, #263).
- Migration `026_repair_selectors_user_agent_and_remap.ts` to add `re_auto_map` to `retailer_configs`, update `default_user_agent` to canonical Chrome 154, repair Scrapy `@attr` and bare `<meta>` tags, strip corrupted image URLs (`/c_fill`, placeholder SVGs, trailing slashes), and backfill missing `items.image_url`. The migration snapshots every row it mutates into `_backup_026_*` tables first, so `down` restores the original selector arrays and image URLs rather than leaving the rewrite in place.

### Changed

- Synchronised scraper lifecycle documentation and visual Graphviz flowcharts
  with the current v2.2 codebase: clarified secondary price separation
  (member and original prices never compete as standard price), added saved
  extraction preference evaluation, updated bidirectional anchor drift guardrail
  (<50% or >250%), documented per-domain scheduler pacing (30s gap + jitter),
  added product restoration and unreachable site notifications, and added
  a cross-release pipeline evolution history (#221, #159, #167, #67).

### Fixed

- Hidden modal, dialog, and shopping cart alert text ("Cart limit reached", "Account limit reached") extracted as product titles instead of canonical catalog metadata on storefronts using Adobe Experience Manager and similar CMS platforms (#279).
- Initial product discovery and manual confirmation writing un-sanitized generic noise into product and item records (#279).
- AI auto-mapping validator rejecting Scrapy `::attr(...)` syntax due to Cheerio `css-select` pseudo-element syntax limitations (#262, #279).
- AI auto-mapping and generic extraction picking up dialog/modal elements and cross-sell prices (`h2.explore-modal-title`, `.cross-sell-cell .product-price`, `.toc-menu-toggle`) as product titles and prices (#279).
- Retailer configuration user-agent blank string overrides normalized to NULL to correctly inherit the system default User-Agent without losing custom user settings.
- Canonical items `items.image_url` left blank or corrupted when product listings have valid image assets (#263).
- Support Bearer token authentication in `NtfyProvider` when only an access token
  is configured without a username (#258).
- Backend console and disk log timestamps now correctly honour `TZ` configured in
  `.env`. Previously, static ES module imports in `backend/src/index.ts` evaluated
  before `dotenv` loaded the environment, permanently freezing the formatter to
  UTC and logging a false-positive warning that the timezone was unrecognised.
  The timestamp formatter now resolves dynamically against `process.env.TZ` in
  the backend, and the scraper's mirrored timestamp utility is kept in step (#310).
- Scraper price extraction: Prevent recommendation carousels and accessory containers from hijacking primary product prices on Amazon and multi-seller marketplace pages. The DOM denoiser guarantees recommendation and sponsored widgets are never preserved when broad selectors match inside them while preserving product gallery carousels and bundle products, preference arbitration enforces a deterministic total order prioritizing candidate groups within plausible anchor drift, and auto-mapping rejects bare un-scoped utility classes like `.a-offscreen`. Migration 027 seeds recommendation container exclusions, marketplace out-of-stock buying options phrases, and repairs Amazon price selectors with rollback snapshotting (#236, #283).

## [2.2.0-beta.3] - 2026-11-15

### Added

- Anonymous heartbeat telemetry service via Cloudflare Worker and D1 database
  (`ps-telemetry.enuff.com`). Transmits minimal technical health metrics
  (version, OS, architecture, and coarse item/store/user buckets) once a day.
  Every value is either a fixed identifier or a bucket -- no counts, personal
  data, store names or URLs are collected or stored. Opt out with
  `DISABLE_TELEMETRY`, `DO_NOT_TRACK` (either accepts `true`, `1` or `yes`),
  `TELEMETRY_ENABLED=false`, or the Admin -> System Settings toggle, which also
  shows the exact payload that would be sent. The heartbeat is genuinely daily:
  the ping sent shortly after startup is suppressed if one was already delivered
  in the last 20 hours, so an instance that restarts often still reports once a
  day rather than once per restart. Adds migration 025, and the collector Worker
  and D1 schema are open source in `telemetry-collector/`.

### Fixed

- The telemetry collector's public dashboard now escapes version and platform
  strings before writing them into its inline `<script>`, closing a stored
  cross-site scripting hole that affected anyone running their own collector:
  `JSON.stringify` does not escape `<`, and an HTML parser ends a `<script>`
  element at the first `</script` sequence whatever the JavaScript string
  context, so a single crafted ping could run arbitrary script for every
  visitor to the dashboard. Ingestion now also constrains `version`,
  `build_commit`, platform, architecture, feature keys and usage buckets to
  allowlists, so such a value cannot be stored in the first place (#266).
- Scraper price extraction no longer truncates prices. Any price whose
  currency symbol or code was immediately followed by four or more digits with
  no thousands separator lost its last digit -- `$5799.00` read as 579,
  `AUD $3799` as 379, `CHF 1299` as 129, `$10000` as 100 -- because the pattern
  matched greedily and then stopped. Separately, every ambiguous
  separator case resolved to a single digit on a page with no currency symbol:
  `1,299`, `1 299` and `12.999` all parsed as `1` or `12` regardless of locale.
  Both are fixed, and the thousands/decimal decision is now driven by the
  retailer's locale hint, so `1.299` reads as 1299 for a German retailer and
  1.30 for a US one. Prices with three or more decimal places (`$1.4599`,
  `$1,299.9900`) now keep their full fractional part instead of being floored.
  Also corrects the `Fr.` currency symbol, which persisted a non-ISO `FR.`
  currency code on Swiss listings instead of `CHF` (#285).
- The image URL resolver no longer accepts loading spinners and placeholder
  graphics as product images, so a lazy-loading indicator such as
  `/static/loading.svg` can no longer overwrite a genuine product photo.
- Dashboard search text, active tags, tracking and stock filters and view
  preference are now cleared on logout. They were kept in browser storage and
  reapplied for whoever logged in next on the same machine, so a second user
  arrived at a filtered dashboard that did not match the controls shown (#260).
- Returning from a product's detail page to the dashboard no longer shows
  "No stores found" when the active tag has since been removed from every
  product. Both list views also gained a **Reset filters** button, so an empty
  result caused by a stale filter can be cleared without hunting for it (#259).
- The Add Product form no longer accepts a second submission while the first
  extraction is still in flight. Pressing Enter repeatedly, or double-clicking
  Add, produced 409 unique-constraint collisions and abandoned the navigation
  that should have followed the successful request (#276).

## [2.2.0-beta.2] - 2026-11-02

### Added

- Native Apprise notification channel. Settings -> Notifications -> Apprise sends alerts through an apprise-api server, either to a stored configuration (config key) or statelessly to a list of Apprise URLs, with an optional tag and message template. Events are sent with an Apprise `type` (`success`, `info` or `warning`), so receiving services can style them. Adds migration 024 (#270).

### Fixed

- Notification channel credentials are no longer returned by the API.
  `GET /settings/notifications` used to answer with every channel's bot token,
  webhook URL, app token, password and header document in plaintext, so they
  appeared in the response body, browser devtools, HAR exports and anywhere the
  response was logged or proxied. Each is now returned as `null` with a
  `has_<field>` flag beside it, the way the auth-config endpoint answers
  `has_client_secret`. In Settings -> Notifications a configured credential shows
  as **(set)** with an empty field: leave it empty to keep the stored value, type
  a new one to replace it, or use **Clear** to remove it. Saving can no longer
  overwrite a credential with the blank the form was handed. The Apprise config
  key is covered too, because apprise-api has no authentication of its own and
  that key also reads the stored configuration back. The test buttons use the
  saved credentials and are unaffected (#272).
- The Generic Webhook's Payload Template is no longer reported as broken JSON
  when the webhook sends plain text. Its headers are a credential and are not
  returned to the browser, so the page could not tell which format to check the
  template against -- and because Settings -> Notifications has one Save for
  every channel, this also blocked saving unrelated channels (#272).
- The Generic Webhook no longer writes its endpoint URL to the log, and a
  malformed headers or payload template is reported by name rather than by
  quoting the text, which could include part of an `Authorization` header or a
  scraped product name (#272).
- Browser scraper: a session wedged by an aborted scrape or a CDP protocol error
  is now retired instead of returned to the warm pool, where the next request
  for the same proxy and User-Agent inherited it and failed with
  `Network.enable timed out` until the idle timer expired (#254).
- Browser scraper: the anti-bot challenge auto-resolve loop now has a reserved
  slice of the scrape budget that the hydration delay and selector wait cannot
  spend, polls the page instead of sleeping blind so it returns the moment a
  challenge clears, and makes three attempts by default instead of two (#256).
- Browser scraper: a scrape that returns an unresolved challenge wall is logged
  as such instead of as a success, and the result carries the flag so the backend
  sees the same thing (#255).
- Webhook payload templates are now valid JSON for any product name. Values containing `"`, `\` or a newline used to break the JSON, and the broken body was sent anyway; each value is now escaped, and a template that still is not valid JSON is logged and not sent. Template variables containing `$&`, `$1` or `$$` are also inserted as written on every channel instead of being expanded. A variable's value is also never expanded again, so a product name containing `{{reason}}` stays as written. The webhook's headers must be a JSON object, and are no longer dropped silently when they are not. To send plain text, set a non-JSON `Content-Type` header (#268).
- Restored the Headers and Payload Template fields on the Generic Webhook card in Settings -> Notifications. They were missing after the v2 import, so the template could only be set through the API. The settings page checks both as you type and will not save JSON the backend cannot send (#268).
- Forward `SMTP_FALLBACK_USER` and `SMTP_FALLBACK_PASS` to the backend container in `docker-compose.yaml` so authenticated fallback SMTP functions properly under Docker Compose.
- Synchronized documentation across admin, developer, and user guides, corrected migration references, and regenerated product lifecycle diagrams.

### Changed

- Browser scraper: the proxy URL is no longer written to the log with its inline
  credentials.

## [2.2.0-beta.1] - 2026-10-11

### Added

- Configurable default check interval for newly added products. Administrators set
  an instance-wide default under Admin -> System -> Product Tracking, and each user
  can override it for their own products under Settings -> Tracking. The Add Product
  form pre-fills from it instead of always starting at 12 hours; products already
  being tracked keep the interval they have, and the per-store override is
  unchanged. Stored defaults are held to a minimum of one hour (#239)
- System API tokens now carry scopes, chosen when the token is generated and shown
  in Admin -> API Tokens, so a token can be limited to the endpoints its integration
  actually needs instead of reaching the whole admin surface (#217)
- System API tokens can be given an expiry of 30 days, 90 days, a year, or never.
  An expired token is refused before its permissions are considered (#217)
- A separate stock-status filter on the dashboard, and the former "All Status"
  filter is now clearly labelled as tracking status. Both apply in the All stores
  and By Product views and combine with search and tag filters (#246)
- Toast notifications for product actions (such as price refreshes, tracking pause/resume, deletion, and property updates) now identify the product by name (#232).
- A dedicated Appearance section in User Settings (`/settings/appearance`) housing
  Theme (Light, Dark, Auto), Layout Mode (Auto, Desktop, Mobile), and an option
  to toggle floating background particle animations (#237).
- An option to disable ambient background particle animations to save resources
  and improve accessibility and automated testing stability (#237).
- Configurable scraper pool limits via environment variables (`MAX_BROWSERS`,
  `MAX_PAGES_PER_BROWSER`, `MAX_SCRAPES_PER_BROWSER`, `IDLE_TIMEOUT_MS`,
  `ENABLE_ADBLOCKER`, `PROFILE_BASE_DIR`) to fine-tune memory footprint and
  concurrency, settable from `.env`, `docker-compose.yaml` and the Swarm stack
  and documented with their defaults in `docs/developer/ENVIRONMENT_VARIABLES.md`.
  A limit that is not a positive integer is refused with a warning rather than
  taken at face value (#235).
- Admin UI and database setting (`generic_challenge_phrases`) for customizing
  anti-bot challenge interstitial detection phrases without container rebuilds
  (migration 021) (#234).
- Added DataDome and PerimeterX / HUMAN signals to the browser scraper's
  challenge-interstitial recognition (#234). The seeded phrase list gains
  `access is temporarily restricted`, `unusual activity`, `access to this page
  has been denied`, `press & hold` and `press and hold`, and is matched against
  the document title plus a size-gated body rather than the whole DOM. The
  challenge-only markers `px-captcha`, `geo.captcha-delivery` and `dd-captcha`
  are matched at any page size and live in code; the bare vendor names
  `datadome` and `perimeterx` are deliberately not matched, because those are
  the vendors' own sensor scripts and ship on every protected page rather than
  only on challenges.
- Scraper options support for configurable DOM hydration delay (`options.delay`)
  forwarded to Puppeteer for JavaScript-heavy and single-page application pages (#234).
- Per-request `interstitialWaitMs` and `interstitialRetries` scraper options, so
  the challenge auto-resolve loop can be tuned or switched off for a retailer
  instead of costing a fixed wait on every scrape (#235).

### Fixed

- Sorting now applies in the dashboard's by-product view, where every option
  previously had no effect. Price sorts use the item's best price across its stores
  in your own currency, date added uses the earliest store and last checked the most
  recent, and items with no comparable price sort last rather than leading the
  list (#241)
- The tracking filter had no effect in the by-product view, and the result count
  reported retailer listings even when the view showed one card per product (#248)
- A system API token that was not linked to a user account is now rejected instead
  of silently acting as the first user on the installation. Tokens generated by the
  command-line script are linked to an administrator (#217)
- The token creation response no longer includes the stored hash of the token (#217)
- Dashboard filter preferences stored in the browser are now read defensively, so a
  browser that refuses local storage shows the dashboard instead of a blank
  page (#246)
- Added solid surface styling, borders, padding, and elevation to the "Which product is this the same as?" modal (`LinkToItemModal`), resolving see-through background issues across light and dark themes (#233).
- Stabilized Playwright route and layout acceptance tests against animation
  actionability timeouts, and added resilience test coverage for null user locales (#237).
- Auto-create retailer config shell with `use_browser_scraper` enabled when an
  unknown domain encounters bot blocks or requires fallback, ensuring the retailer
  appears under Admin -> Retailers for proxy and selector configuration (#234).
  Only ever when a `Browser Scraper URL` is configured, and only from a fallback
  that actually produced a page: the browser scraper is optional, and recording
  the flag on an install that has none would route the domain to a path that
  cannot run while taking plain HTTP away from it permanently (#234).
- Clarified product discovery failure message when the browser scraper was
  already used during fallback rather than misleadingly prompting to enable it.
- Trigger automatic browser fallback when standard HTTP encounters redirect
  loops caused by anti-bot challenge queues such as Queue-it (#234).
- Propagate `use_browser_scraper = true` flag to scrape requests whenever
  configured on the retailer config or when remote transport is invoked (#234).
- Expanded AI auto-mapping quality gate to accept deal, member, and pre-order
  price selectors in addition to standard price selectors.
- Scraper navigation default switched from `networkidle2` to `domcontentloaded`
  to prevent timeouts on retailers streaming telemetry and ad beacons (#234).
- Scraper interstitial auto-resolve recognition expanded to include Imperva's
  "pardon our interruption" and modern security verification screens (#234).
- Prevented flawed fallback to plain HTTP (Axios) when a retailer explicitly
  has the Browser Scraper enabled, avoiding false-positive `BLOCKED` status flags
  and misleading advice to enable the browser scraper (#234). A retailer flagged
  for the browser scraper on an install with no `Browser Scraper URL` still falls
  through to plain HTTP, because the service is optional and hard-failing would
  leave such a domain permanently unscrapable (#234).
- The `Browser Timeout` setting is now the budget for the whole browser scrape
  rather than for `page.goto` alone (#234, #235). The scraper splits it across
  navigation and the post-navigation phase (hydration delay, challenge
  auto-resolve, screenshot) and stops when it is spent, and the backend sizes its
  own request timeout to cover that budget plus the response. Previously the
  whole number went to `page.goto` while the post-navigation phase ran outside
  it, so a navigation that succeeded late in the window was aborted by the
  backend before the scrape could return -- losing a scrape that had worked.
  The scraper's own default, used when the backend sends no timeout, is 45s.
- Stealth browser hardening: Added `--disable-blink-features=AutomationControlled`
  flag, modern headless mode, and subreaper registration for zombie reaping (#67).
- Full CDP emulation: Emulated `Network.setUserAgentOverride` with legacy
  `navigator.platform` (`Win32`), `acceptLanguage`, and complete high-entropy
  client hints (`fullVersionList`, `bitness`, `wow64`) preventing Linux host and
  patch version leaks (#67).
- Prevented anti-bot verification failure by ensuring adblocker does not suppress
  challenge telemetry scripts, with support for `ENABLE_ADBLOCKER` toggling.
- Updated default fallback User-Agent baseline to Chrome 154.

### Changed

- Tokens issued before scopes existed keep full access and keep working, and are now
  flagged in Admin as deprecated with a prompt to regenerate them. Support for
  unscoped tokens will be removed in a future release (#217)
- Token verification resolves a token through an indexed prefix instead of comparing
  it against every token in the database, removing a per-request cost that grew with
  the number of tokens (#217)
- Standardised save and cancel action bars across all user and admin settings
  sections (#183). Primary buttons now consistently read `Save` (`Saving...`
  while pending) and remain disabled until inputs are modified (`!isDirty`).
  Secondary actions now consistently read `Cancel`, sit on the left within
  `.settings-actions`, and revert form state to the last-saved values.

## [2.1.0-beta.12] - 2026-09-27

### Fixed

- Opera reports its own full version in `Sec-CH-UA-Full-Version` again, rather
  than the Chromium version it is built on (#229). A regression in
  2.1.0-beta.11: taking the version from the `Chrome/` token is right for the
  `"Chromium"` brand entry but wrong for the full-version hint, which carries
  the browser's own number. Measured against Opera GX 136 on Chromium 152,
  which sends `136.0.6008.67`. Chrome and Edge were unaffected, because for
  them the two numbers are the same.

## [2.1.0-beta.11] - 2026-09-26

### Added

- Dynamic AI model discovery, with per-provider model dropdowns and custom model
  entry across OpenAI, Anthropic, OpenRouter, Ollama, Groq, Mistral, DeepSeek,
  Vertex AI and OpenAI-compatible endpoints, plus a daily background refresh of
  the cached lists (#200).
- A layout override in Settings > Profile, with Auto, Desktop and Mobile
  options (#123). Tablets that report a narrow CSS viewport were stuck on the
  mobile layout even with the browser set to request the desktop site. Desktop
  now forces the desktop layout at any width, scrolling sideways where it does
  not fit, and Auto behaves exactly as before.

### Fixed

- `Sec-Ch-Ua` now carries the GREASE brand and the brand order Chromium uses
  for the major version in the User-Agent. Both were fixed, as
  `"Not)A;Brand";v="8"` in first place, so the seeded Chrome 146 identity sent a
  list Chrome 146 never sends. Opera also gets the Chromium version from its
  `Chrome/` token instead of reusing the `OPR/` number for both. Edge on iOS,
  which sends no client hints at all, is no longer given invented ones (#223).
- Akamai's behavioural-challenge interstitial is recognised as a bot challenge
  instead of being scraped as a product page with no price (#67). It arrives as
  HTTP 200 with no title, so nothing matched it: the browser-scraper fallback
  never fired and AI auto-mapping ran against the challenge page.
- A retailer serving a bot check during a scheduled refresh is now recorded and
  counted, rather than silently clearing the product's failure state (#67). The
  "served a bot check" explanation existed but could never be shown, because
  nothing ever set it.
- Scheduled refreshes are ordered and spaced per retailer, so several listings at
  one shop are no longer checked at the same moment (#67).
- The browser scraper is always sent a User-Agent, not only when a retailer has
  an override, so the browser attempt presents the same identity as the HTTP
  attempt (#67).
- Connection tests and model syncs resolve the stored credential when the admin
  UI posts back a masked key, instead of failing with `REDACT_API_KEYS=true`
  (#198, #196). One helper now recognises both mask shapes, so a key short
  enough to be masked wholesale is no longer sent to the provider verbatim.
- URLs are now validated before the server fetches them, closing a server-side
  request forgery hole (#165). Admin tools -- retailer configuration test, debug
  extraction and retailer remap -- refuse any address inside the deployment.
  Adding, rescanning and refreshing a product refuse loopback and link-local
  addresses, including the cloud instance metadata endpoint, while continuing to
  allow shops on a private LAN. Only `http` and `https` URLs are accepted
  anywhere. Set `ALLOW_INTERNAL_SCRAPING=true` to allow internal targets in
  development.
- Terminated Chromium helper processes no longer accumulate as zombies until the
  scraper container exhausts the host's PID table (#206). The image runs under
  `tini` as PID 1, and `init: true` is set on the scraper service in the Compose
  and Swarm stacks. Temporary browser profiles are now removed only after the
  browser process has actually exited, with retries, ending the repeated
  `ENOTEMPTY` cleanup warnings.
- A price selected in Troubleshoot Price now survives later refreshes (#159).
  The saved extraction method was recorded but never consulted by the scraper,
  so the next refresh re-derived the price and could pick the same wrong
  candidate again. A saved choice is honoured whenever that method finds a
  price, and quietly ignored when it does not, so a stale preference can never
  leave a product without a price.
- Retailer extraction rules now take priority over the default rules, as the
  Extraction Rules page has always stated (#159). A seeded default Sale selector
  could produce a deal price that outranked a retailer's own standard-price rule,
  and because the selector was a default rather than the retailer's, editing the
  retailer could not remove it.
- The price selection modal no longer squeezes its header, price summary and
  filter row when the candidate list is long (#162). The filter pills were being
  sliced in half and the modal grew a second scrollbar.
- Price History and Stock Availability now show the new reading straight after
  "Refresh Price Now" or a confirmed "Troubleshoot Price", instead of cached rows
  until the page was reloaded (#195). The chart also keeps the range you selected
  across refreshes and tab switches, and "All time" no longer loads only the last
  30 days.
- The Live Selector Lab is shown again in the Debug Workstation (#168). The panel
  existed but was never rendered, so there was no way to try a selector without
  first saving it to a retailer.
- Selectors using PriceStalker syntax -- `::attr(name)`, `!selector`, `xpath://`,
  `~regex~` and stock-status modifiers -- are evaluated in the Live Selector Lab
  instead of reporting "no elements found" (#168). A selector the browser cannot
  parse now says it is invalid.
- The Debug Workstation requests extracted HTML by default, and the "Include raw
  HTML payload" checkbox now controls the request it previously ignored (#168).
- Each match in the Live Selector Lab leads with the value the scraper would
  extract and highlights the attribute it came from, rather than showing
  "Text: (empty)" for a working meta-tag or offscreen-price selector (#168).
- A CSS attribute selector containing a pipe, such as `[lang|="en"]`, is no
  longer corrupted into `[lang::attr(="en"])` when saved in the admin UI or when
  parsed by the scrape engine (#168).

- The Authentication section is now accessible on mobile screens in the Admin panel (#182). The mobile `<select>` and desktop `<nav>` are now driven from a single source of truth in both Admin and Settings pages.
- The notification channel "Send Test Notification" button is now disabled when unsaved changes exist on the channel card, with a tooltip explaining that changes must be saved first (#186).
- Google Cloud Vertex AI provider now supports IAM / Service Account JSON credentials and Application Default Credentials (ADC), uses bearer token authentication, resolves global vs regional endpoint URLs correctly without 404s, provides UI validation feedback on incomplete configurations, and masks stored credentials when `REDACT_API_KEYS=true` (#199).
- The debug page shows a "did not load" marker for an image candidate that
  resolves to nothing, instead of the browser's broken-image icon (#180). The
  page deliberately lists candidates the extractor rejected, and a broken icon
  read as the page malfunctioning rather than as the candidate being bad.
- Unified the save model in the Admin System section so all toggles update local draft state and save via the bottom action bar, removing mixed immediate/deferred toggles (#187).
- Wrapped plain-text settings forms in `<form onSubmit={...}>` to support Enter key submission (#192).
- Wrapped all user and administration settings tab sections in `ErrorBoundary` to prevent unhandled render errors from blanking the entire page (#181).

### Changed

- Renamed "Categories" to "Tags" throughout the interface (#147): filter bar,
  sort options, product form, product detail and the insights chart. Tags now
  show as chips on dashboard product cards, and the tags on a product's detail
  page link to the dashboard filtered by that tag. The database columns and API
  fields keep their existing `category` / `categories` names, so existing system
  API token integrations are unaffected.
- Refined the light mode palette (#178). The page canvas is now an off-white that
  sits below white cards, panels and the navbar, giving real surface elevation
  instead of hairline borders on a flat white field. Card shadows are softer, and
  the indigo accent, success green, danger red and muted text were deepened so
  button labels, links and status text meet WCAG AA contrast. Dark mode is
  unchanged.
- Moved the "Prefer JSON-LD for Images" toggle from Admin > System to
  Admin > Extraction Rules > Product image, beside the image selectors it
  overrides (#177).
- Corrected the `xpath://` prefix rule and the `!selector` raw-HTML example in
  the admin selector guide, which did not match the extraction engine (#168).

- Moved `ToggleSwitch` into shared components and extracted `useExpandedSections` hook to standardize collapsible sections and eliminate cross-feature import violations (#188, #189, #190).
- Standardised form input styling (`form-control`) across admin section components and eliminated loose `any` types in AI/retailer settings (#185, #191).
- Extracted a shared `SettingsPageHeader` component, added `.settings-card-description` typography class, and removed inline card title margin overrides across settings and admin pages (#184).
- Standardised inline add/edit panel styling across admin sections with `.settings-card--active` and `.settings-panel-title` (#193).
- Standardised save/cancel action bars and dirty-state tracking across all settings and admin sections (#183).

## [2.1.0-beta.10] - 2026-09-10

### Fixed

- A product no longer shows a broken image when every image a retailer offers
  is a folder rather than a file (#164). Suspicious URLs are now checked before
  being stored, and one that is not an image is discarded — the product shows a
  placeholder instead of a broken picture.
- Every store tied for the lowest price is highlighted, rather than none of
  them (#161). The highlight means "this store has the lowest price", and when
  stores tie they all do.

### Fixed

- A product no longer shows a broken image when a retailer's structured data
  points at an image folder rather than an image file (#164). A candidate that
  names a real file is now preferred; a folder or extension-less URL is used
  only when nothing better is available.

### Changed

- The Extraction Rules settings page distinguishes two things that were
  presented as one (#159): which rule is consulted (retailer, then defaults,
  then built-ins) and which kind of price wins once several are found (a
  deal or sale price beats a standard one, whichever rule found it). Reading
  the first as covering both made a retailer's own standard-price rule look
  like it was being ignored.
- Troubleshoot Price now says when a deal or pre-order price won by rule
  rather than by score, and what it beat.

### Fixed

- Saving an auto-mapped retailer configuration no longer discards the cached
  configuration for every other retailer (#169), which made the next scheduled
  batch re-read all of them from the database at once.
- Flagging a retailer as blocked, or restoring it, now takes effect
  immediately instead of after the cache expires. The scraper was carrying on
  as though a retailer it had just flagged were healthy.
- A broad custom price selector can no longer flood the candidate pool. Custom
  rules were unbounded while the generic ones were capped.
- The same price appearing several times in one structured-data document is
  counted once. Repeats read as independent sources agreeing, which is the
  corroboration the out-of-stock safeguards depend on being real.

### Fixed

- A members-only or was-before price can no longer be chosen as a product's
  main price by AI arbitration (#167). Every other path already excluded them.
- Two prices that differ by more than a few pounds are no longer treated as the
  same price. A percentage-only rule meant 1000 and 1051 counted as identical,
  so the price shown could be either.
- The out-of-stock price guardrail is applied when a price has no corroborating
  source, instead of being skipped. It also now catches prices that spike
  upward, not only ones that collapse.
- A retailer configured only with pre-order or was-before price rules is no
  longer mistaken for an unconfigured one, which was triggering AI
  auto-mapping over hand-written rules.
- Stock selectors that match text the system does not recognise no longer
  clutter the candidate list shown when reviewing a scrape; the detail is
  logged instead. A selector that fails outright is logged rather than
  silently ignored.

## [2.1.0-beta.9] - 2026-09-09

### Fixed

- AI auto-mapping can no longer make extraction worse (#166). When it generated
  a retailer configuration it re-ran extraction and discarded everything the
  first pass had found, so if the generated selectors matched less, the price
  was decided from a smaller pool than before the AI was consulted. The two
  passes are now combined.
- Structured product data is read once rather than twice. Cleaning the page
  duplicated every JSON-LD block instead of only restoring ones it had removed.
- A page with an unusually deep JSON-LD graph no longer loses its stock
  information entirely. The reader hit an internal limit and gave up silently;
  it now stops descending at a depth no real product page reaches and keeps
  what it found above.
- Retailer selectors using CSS attribute operators such as `[lang|="en"]` work.
  They were being corrupted into invalid CSS and quietly matched nothing.

### Fixed

- A proxy configured with a username and password no longer has them recorded
  in the extraction trace (#165). The trace is returned in the admin retailer
  test response, so the credentials left the server in an HTTP response body.
  Logging was never affected -- it scrubs credentials already -- but the trace
  does not go through the logger.

### Fixed

- The By product view compares stores again when your currency is set to
  Automatic, which is the default every account starts on (#160). Prices are
  compared in the currency the stores share, so two shops both selling in AUD
  are compared in AUD. Previously every store was reported as impossible to
  compare, so the feature did nothing on a fresh install.
- Stores that tie for the lowest price are all marked as best, instead of one
  being picked arbitrarily (#161). When every store is at the same price the
  card says so rather than claiming one is cheapest.

### Added

- Model Context Protocol (MCP) server and interactive CLI workspace (`@pricestalker/mcp`) (#163):
  exposes tools, dynamic resources, and guided prompts for AI assistants (Claude Desktop,
  Cursor, Goose, Cline, Home Assistant) and terminal users.
- Developer and scraper workbench MCP tools: `inspect_url_prices` (discover all candidate prices
  across DOM, JSON-LD, and meta tags), `generate_retailer_selectors` (derive full `RetailerConfig`
  proposals), `test_retailer_config` (dry-run custom selectors), `save_retailer_config`,
  `remap_retailer`, `benchmark_retailer` (multi-URL regression testing), and `debug_extract`.
- Shopping intelligence and price analysis tools: `search_items`, `search_web_for_products`
  (SearXNG web discovery), `compare_stores`, `list_deals_and_drops`, `get_price_history`,
  `analyze_price_trend` (Buy Now vs. Wait advisory), and `optimize_shopping_basket` (split-order
  vs single-store optimizer).
- Product management tools: `track_product`, `meta_extract_url` (non-persisted extraction),
  `update_item_alerts`, `delete_item`, `bulk_toggle_tracking`, `rescan_product`, and
  `confirm_product_selection`.
- System operations tools: `test_notification_channel` (live verification for all channels),
  `test_ai_provider` (credential and model tests for all 10 AI providers), `flush_system_caches`,
  and `query_system_logs`.
- Alerts say which store they are about, when a product is tracked at more than
  one (#143). "Price dropped from CHF 299.00 to CHF 249.50 at Digitec" tells you
  where to go; without it a drop across four stores is not actionable. A
  `{{store}}` variable is available for custom templates.
- Products tracked at a single store are unaffected: their alerts read exactly
  as they did before, because naming the only possible store adds nothing.

### Fixed

- Corrected Docker image tag references across documentation, `.env.example`, and
  deployment stacks: published GHCR image tags follow semver without a leading `v`
  (e.g. `2.1.0-beta.8`).
- Corrected check interval documentation in `README.md` to match the UI and
  backend (1 h to 24 h, default 12 h, ±15% jitter) and removed reference to a
  legacy 5 min aggressive interval warning.
- Updated multi-currency documentation: `README.md` now highlights the top 10
  currencies and links to a comprehensive regional table of all 37 supported
  currencies in `docs/user/README.md`.
- Updated release channel documentation in `README.md` and `.env.example` to
  reflect that `latest` / `stable` points to 2.0.0+ while `beta` tracks active
  development on `main`.

### Changed

- Replaced design document `SSO_DESIGN.md` with an official administrator and
  technical setup guide in `docs/admin/authentication.md`.
- Expanded `docs/admin/ai_features.md` into a comprehensive guide covering setup,
  registration portals, model recommendations, and network/Docker configuration
  for all 10 supported AI providers and custom OpenAI-compatible endpoints.

## [2.1.0-beta.8] - 2026-09-05

### Added

- You can mark a store as selling a product you already track (#143). On a
  product's page, **Same As Another Product** links the two, and from then on
  they appear as one entry in the By product view with their prices compared
  against each other. **Separate From Product** undoes it.
- Linking tells you when it replaces alert settings, rather than leaving you to
  discover it when an alert stops arriving: the product you link *to* owns the
  target price and notification settings for both.

### Fixed

- The `beta` image tag can no longer end up pointing at an older commit than the
  tip of `main`. Two pushes building at the same time raced for the tag, and the
  one that finished last won regardless of which commit it was built from --
  which put a frontend one version behind its own backend into production.

## [2.1.0-beta.7] - 2026-09-05

### Added

- The running version is shown in the user menu, under Logout. If the frontend
  and backend are somehow on different versions -- which is what a half-finished
  deploy looks like -- both are shown rather than one being picked.

## [2.1.0-beta.6] - 2026-09-05

### Added

- A **By product** view on the dashboard, alongside the existing **All stores**
  list (#143). It shows one card per product with the best price across the
  stores selling it, how many stores were compared, and the gap between the
  cheapest and dearest. Your choice of view is remembered.
- The best price is worked out in your own currency. A store whose currency
  could not be converted is left out of the comparison and the card says so,
  rather than ranking amounts in different currencies against each other.

## [2.1.0-beta.5] - 2026-09-05

### Added

- **Admin User Management Single Password UX & Utilities**: Replaced the dual-password input in the Admin user creation and editing forms with a single password input, an integrated cryptographically secure password generator, and a clipboard copy button (#76, #80).
- **CLI Password Reset Tool**: Added `pnpm run reset-password <email-or-id> [password]` utility (`backend/src/scripts/reset-password.ts`) to recover or assign user passwords from the terminal. Runs the compiled script, so it works inside the production container, which is where a locked-out administrator needs it. Use `reset-password:dev` to run from source. It refuses to set a password on an SSO account unless `--force` is given, because doing so enables local sign-in for an account the identity provider owns.
- **Optional Display Name on User Creation**: Added an optional Display Name field to the Admin Create User form and backend API route.
- Groundwork for tracking one product across several retailers (#143). Every
  product now belongs to a canonical *item* — the thing you want to buy, as
  opposed to one shop's listing of it. A product tracked at a single retailer
  is an item with one listing, so nothing looks or behaves differently yet.
- Price target, drop threshold and back-in-stock alerts are now properties of
  the item rather than of an individual listing, so that a future product with
  several stores has one set of alert settings rather than one per store. Your
  existing settings are carried over on upgrade.

### Changed

- **Relocated Theme / Appearance Settings**: Moved the Appearance (Auto / Light / Dark theme) selector from Regional Settings (`/settings/regional`) to the main Profile page (`/settings/profile`) above the profile action buttons.

### Fixed

- Retailer bot-challenge pages are recognised instead of being scraped as
  though they were products. Detection matched case-sensitively, so a
  PerimeterX page (which spells the vendor `PerimeterX`), Amazon's
  `/errors_page/validateCaptcha`, Amazon's "Server Busy" title and any
  "Access Denied" title carrying a suffix all went unnoticed. A missed
  challenge meant no price was found, auto-mapping rejected a config built
  from challenge HTML, the add failed with an unexplained error, and the
  browser-scraper fallback never fired.
- A challenge page whose title names a captcha is now detected regardless of
  page size. The size limit that stops the word appearing on a genuine product
  page from triggering a false positive was also being applied to the title,
  which is far more specific and cheap to check.

- Log timestamps now follow the `TZ` you configure. The backend always printed
  UTC regardless, and the scraper was hardcoded to `Australia/Perth`, so every
  install in the world read its scraper logs in Perth time -- while the
  documentation said `TZ` controlled both. Unset or `UTC` is unchanged
  (`2026-09-04T17:18:02.834Z`); any other zone renders the same ISO 8601 format
  with a local offset (`2026-09-05T01:18:02.834+08:00`). Database rows and API
  payloads stay UTC. A zone your runtime does not recognise falls back to UTC
  and says so once at startup rather than failing silently.
- Scraper log timestamps include milliseconds and are no longer written in an
  ambiguous day/month format.
- Explicit Light mode now renders cleanly on Desktop Chrome when Windows Dark Mode
  and Chrome Auto-Dark/Forced-Dark are active. Added `<meta name="color-scheme" content="light dark" />`
  and set `color-scheme: only light` / `only dark` to explicitly opt out of browser-level
  algorithmic color inversion when a theme is selected.

## [2.1.0-beta.4] - 2026-08-31

### Fixed

- Products already scheduled further out than their interval are corrected on
  upgrade. Bounding the timing randomisers in beta.3 stopped new schedules
  running long, but every check time already stored kept its old value until
  the product's next check -- so a product set to check every 6 hours could
  still be sitting on a 13-hour countdown, and one set to 12 hours on a
  39-hour one. Only schedules that exceed the bound are touched.

## [2.1.0-beta.3] - 2026-08-31

### Fixed

**Notifications**

- Notifications now describe the event that actually happened, on every channel.
  A product becoming reachable again was announced as "Back in Stock!" on
  Discord, Pushover, Gotify and ntfy, and was never delivered to Telegram at
  all -- the message came out empty and the API rejected it. Every channel now
  renders from one shared description, so all six event types are covered
  everywhere.
- An "unavailable" alert says why the product could not be read, and no longer
  claims monitoring has been paused when it has not. Every channel reported
  "Page no longer exists (404/410). Monitoring has been paused" regardless of
  the real cause, including on the retry path that deliberately keeps checking.
- Telegram alerts arrive for products whose names contain `&`, `<` or `>`.
  These were sent in HTML mode without escaping and were rejected outright.
- Prices in notifications no longer render an unresolved currency as dollars,
  and a price of zero is shown as a price rather than treated as missing.
- The email templates in Notification Channels are no longer prefilled with a
  price-drop sentence. Saving that page without editing them stored
  "{{product_name}} has dropped to {{current_price}}!" for every event; the
  prefilled text is now a placeholder, and a template that was stored without
  being chosen is cleared on upgrade. Templates you wrote are untouched.
- A product moving from members-only to in stock now sends a back-in-stock
  alert.
- Notification history records every alert, whether or not a channel delivered
  it. Previously nothing was recorded unless an external channel succeeded, so
  an install with no channels configured had no history at all, and a total
  delivery failure erased the one record that would have explained the silence.
  Channels that failed are shown struck through beside those that worked.
- Concurrent refreshes of the same product can no longer send two back-in-stock
  alerts for one event.
- Notification history rows now show why something happened. The reason a
  product could not be read, what was done about it, how many attempts had
  failed and which way the stock status moved were all recorded and none of
  them were displayed, so an unavailable product showed a generic label while
  the row's own data held the explanation.
- A notification with no price says "Not available" rather than leaving the
  column blank, which left it ambiguous whether the event had no price or the
  price had failed to load.
- Notifications that fail to load now say so, on both the drawer and the
  history page, instead of rendering "No alerts yet" as though nothing had
  happened. Both offer a retry.
- Individual notifications can be marked read on the history page. The API
  always supported it and only the drawer used it, so the sole option here was
  to mark everything read at once.
- Unavailable alerts record how many consecutive attempts had failed.

**Scraping**

- The scraper no longer announces two different browsers in the same request.
  The `User-Agent` came from the Default User-Agent setting (seeded as Chrome
  146) while the `Sec-CH-UA` client hints were hardcoded to Chrome 121 on
  Windows, so every request from every install described a browser that cannot
  exist. Client hints are now derived from whichever User-Agent is in play,
  including a per-retailer override, and are omitted entirely for Firefox and
  Safari, which do not send them.
- The browser scraper now presents the same identity as the HTTP scraper. Both
  remote calls passed no User-Agent at all, so a retailer that had just been
  shown the configured browser saw headless Chromium on the fallback.
- Overriding the User-Agent in the browser scraper now sets matching client-hint
  metadata, instead of leaving Chrome reporting its own build in the hints.

**Scheduling**

- Changing a product's check frequency now takes effect immediately. The new
  interval was saved but the next check was not rescheduled, so shortening
  24 hours to 6 left the product quiet for up to another 24 hours while the
  card counted down to the old time.
- A product's countdown no longer runs far past the interval you chose. Three
  independent timing randomisers compounded, so a product set to check every
  6 hours could be scheduled more than 20 hours out. The randomness is kept --
  it is what stops requests forming a detectable rhythm -- but the total is now
  capped at 1.5x your setting.

### Added

- `{{price}}` (amount with its currency) and `{{reason}}` template variables
  for notification templates.
- Webhook payloads carry the stock transition, target price, product id and
  failure reason, and report an unresolved currency as `null` instead of `USD`.

## [2.1.0-beta.2] - 2026-08-31

### Added

- Notification history filters by **All**, **Unread**, **Price** and
  **Availability**, and shows how many notifications match.
- **Resume Monitoring** on a paused product, and **Retry Now** to check an
  unavailable product once without resuming its schedule.
- A notification when a product that had gone unavailable becomes reachable
  again. Previously the lifecycle only ever reported bad news: you were told
  monitoring had stopped and never told it had started again.
- Products now record **why** they could not be reached, and the product page
  shows it alongside whether monitoring is still running. A page that is
  genuinely gone, a retailer that is temporarily unreachable, and a product you
  paused yourself are now three visibly different things.

### Fixed

- Email alerts now describe the event that happened. Every email used the same
  price-shaped default, so a back-in-stock alert arrived as a bare price line
  saying nothing about stock, and an unavailable alert reported a price for a
  product that could not be reached. A template you have configured yourself is
  still used exactly as written.
- Product search results are ordered by how likely each is to be a trackable
  product page, so retailer listings come before videos, forum threads and
  buying guides. Nothing is removed from the results.
- Notifications now say what actually happened. A product going missing, a
  retailer being unreachable and a product coming back were all stored as
  "Tracking Issue"; back-in-stock and price-announced were similarly collapsed.
  Existing notifications are relabelled automatically on upgrade.
- Notification filters now search your whole history rather than the page
  already on screen, so a filter no longer reports "none" when it means "none
  in the most recent twenty".
- A retailer being unreachable no longer passes silently. Timeouts, DNS failures
  and refused connections were producing "unknown", which kept the old status,
  counted nothing and recorded nothing -- a retailer could be down for a week
  leaving no trace on the product. They are now counted separately, never mark a
  product as gone, and notify once if they persist.
- Unavailable notifications state the real cause instead of always saying
  "404/410 Page Not Found", and say whether monitoring actually stopped.
- A product you paused yourself is no longer silently resumed by the system when
  its page comes back. Only an automatic pause is automatically undone.

## [2.1.0-beta.1] - 2026-08-31

### Fixed

- AI extraction can now be diagnosed: at debug level each provider records the
  prompt it sent and the raw text it returned, capped by `AI_TRACE_CHARS`.
  Previously only token counts were logged, so there was no way to tell whether
  the model was asked the wrong question or answered the right one badly.
- The price extraction cascade writes its progress to the log as it runs, rather
  than only into the trace attached to a finished scrape -- so a scrape that
  hangs or dies partway no longer takes its progress with it.
- Failed OIDC sign-ins record why. An expired token, a clock skew and a bad
  signature previously all produced the same empty log.
- The baseline schema generator no longer corrupts JSON seed values. Seed SQL is
  now escaped for the TypeScript template literal it gets embedded in, and the
  generator warns if any settings value would not survive as valid JSON.

## [2.0.0] - 2026-08-31

### Changed

- **The Docker Compose / Swarm deployment now tracks `stable` instead of
  `beta`.** `beta` follows every merge to `main`, and because schema migrations
  run automatically when the backend starts and are not reversible, tracking it
  meant an unreviewed migration could run against your database on any restart.
  `stable` moves only on a versioned release. Set `PRICESTALKER_TAG=beta` to
  keep the old behaviour, or pin an exact version such as `v2.0.0`.
- The **Remote Scraper URL** system setting is now labelled **Browser Scraper
  URL**, matching the per-retailer "Use Browser Scraper" toggle it feeds, and its
  placeholder shows the documented `http://scraper:5100/scrape` rather than a
  developer's LAN address. Scraper errors name the same thing. The stored setting
  key is unchanged, so existing configurations keep working.
- **Global Selectors** is now **Extraction Rules**, grouped by the job each rule
  does -- product information, pricing, availability, false-positive prevention
  -- rather than listed in storage order, and it states the rule priority
  (retailer rules, then these, then built-in fallbacks) and the stock detection
  order.
- The retailer editor is grouped the same way. Its single "Extraction
  Parameters" card, which held the title, image, five price types, both JSON-LD
  keys, exclusions and the raw selector JSON, is now three focused cards, and a
  sticky header keeps the retailer name and the save action in reach.
- **Breaking:** the three per-retailer scraper toggles (`use_browser`,
  `is_js_heavy`, `use_remote_scraper`) are consolidated into a single
  "Browser Scraper" flag; existing configurations migrate automatically.
- **Breaking:** the scraper service, container, and image are renamed from
  `remotescraper` to `scraper` (image `pricestalker-scraper`, compose profile
  `--profile scraper`). A network alias keeps a stored
  `http://remotescraper:5100/scrape` Remote Scraper URL working, but new
  installs should use `http://scraper:5100/scrape`.

- New accounts now start with automatic browser locale formatting and no
  conversion-currency preference; existing regional settings are unchanged.
- Exchange-rate refreshes now use Frankfurter v2's EUR-based daily reference
  rates and retain the rate date/source for conversion metadata.
- Replaced the frontend Axios client with native Fetch and TanStack Query-backed server-state caching.
- Removed legacy dashboard, product-detail, settings, admin, and debug URL
  redirects. Use the canonical nested frontend routes instead.

### Added

- **Re-run auto-map** on the retailer editor regenerates a retailer's selectors
  from a product page you supply, without having to delete the retailer and
  re-scrape a product through it first.
- Both extraction screens now say that saved changes reach a running scraper
  within 30 minutes, with an **Apply now** button that clears the cache
  immediately.
- Product search results now offer both **Track** and **Configure**. Track adds
  the product straight away with the default settings; Configure opens the usual
  form for setting an interval or categories first. Repeated clicks while a
  track is in flight no longer add the product twice.
- Admin Retailers, Users and API Tokens now refresh in the background, so
  retailers the scraper auto-creates, accounts SSO provisions on first sign-in,
  and tokens managed outside the UI appear without reloading the page. Search
  filters are untouched by a background refresh, and polling stops when the tab
  is hidden.
- Administrators can now open, edit and delete any tracked product by following
  a direct link to it, instead of getting a "not found" for products belonging
  to other accounts. Their own dashboard still lists only their own products,
  and reaching into another account's product is recorded in the event log.
- Admin user management shows when each account last signed in, when it joined,
  and how many products it tracks, with a search box for installations with many
  accounts.
- Administrators can now change a local account's email address from the user
  editor. The backend always supported it; there was no field.
- Original Price (RRP) selectors can now be edited from the admin interface,
  both per retailer under Extraction Parameters and globally under Extraction
  Rules. The database always supported them; there was no way to set them
  without direct SQL.
- Notification templates gain `{{old_stock_status}}`, `{{new_stock_status}}` and
  `{{type}}`, so a custom template can tell a stock event from a price drop.
- Per-retailer "Prefer JSON-LD Images" override under Admin -> Retailers ->
  Extraction Parameters. Retailers whose structured data points at a thumbnail
  or a directory can now prefer CSS selectors while JSON-LD preference stays on
  globally. Existing retailers inherit the global setting and are unchanged.
- SQL query tracing: every statement, its duration and its parameter count are
  logged under the `Database` context, with a `WARN` for anything slower than
  `SLOW_QUERY_MS` (default 500ms) and the failing statement attached to query
  errors. Parameter values are never logged. Set `LOG_LEVEL=debug` to see
  successful queries; slow-query and failure entries appear regardless.
- `DB_LOG_LEVEL` sets the log level for the Admin System Event Log
  independently of the console and file logs, so the table can be kept quiet
  while debugging on the console, or capture debug traces without flooding it.
- The products dashboard and product detail page now refresh in the background
  while you are looking at them, so scraper results, price changes and status
  updates appear without a manual reload. Polling stops automatically when the
  tab is hidden, and your search, filters and category selection are untouched
  by a background refresh.
- Newly generated system API tokens now use a `ps_` prefix to make leaked
  PriceStalker tokens easier for secret-scanning tools to identify.
- Password reset via email: a "Forgot password?" link on the login page sends
  a single-use, one-hour reset link using the system SMTP settings
  (`SMTP_FALLBACK_*`). Admins can disable the feature under Admin -> System ->
  Security & Access; it is hidden automatically when SMTP is not configured.
- Theme can now be set to Auto (follow the operating system), Light, or Dark
  under Settings -> Regional -> Appearance; previously a single manual toggle
  permanently overrode the OS preference with no way back to automatic.
- Restored the OpenRouter AI provider, configured under Admin -> AI Engine
  with its own API key, model, and connection test.
- New "OpenAI-Compatible" AI provider with a user-set base URL, covering vLLM,
  LM Studio, LocalAI, and any other server speaking the OpenAI
  chat-completions protocol; the API key is optional for unauthenticated
  local servers.
- Added Icelandic króna support and targeted regional locale formats for
  PriceStalker's existing shopping markets.
- Prices whose currency cannot be determined now go through a manual currency
  confirmation step instead of being silently recorded as USD; scheduled
  refreshes flag such products for review rather than freezing their history.
- Makefile commands for native hot-reload development with a host-accessible
  Docker PostgreSQL database and no application image builds.
- `make dev-env` to generate secure local database and application credentials,
  filling only missing values in an existing `.env` file.
- `make dev` now invokes the local environment bootstrap automatically.

### Fixed

- Admin user management now records "Last Active" on sign-in. It was only being
  recorded at registration, so the column read "Never" for everyone.
- Removed an hourglass emoji from the admin Extraction Rules panel and closed
  the gap in the emoji check that let it through, so the icon set stays the only
  thing rendering symbols in the UI.
- The product card's price and status no longer overlap the sparkline in the
  two-column layout on tablets. The stacked layout now responds to the width of
  the card rather than the width of the window, so it applies whenever a card is
  narrow instead of only on a narrow screen.
- Price selection dialog filter pills no longer squash their labels; the row
  scrolls as intended when the filters do not fit.
- SSO accounts can no longer have a local password set or their email changed
  from the admin user editor. Setting a password on an account provisioned for
  external sign-in enabled local authentication on it, and a locally changed
  email either breaks the match at next sign-in or is silently overwritten by
  the identity provider. Both are refused by the API, not just hidden in the UI.
- Custom regex selectors now match against the denoised page instead of the raw
  response, so a pattern written for the product area no longer picks up prices
  from sidebars, related-product carousels or tracking payloads. Scripts holding
  product data are preserved through denoising, so rules targeting a JavaScript
  state blob keep working.
- Back-in-stock notifications no longer read "back in stock at undefined USD"
  when a product becomes available before a price is extracted, and no longer
  present an unknown currency as USD.
- ntfy no longer announces an unavailable product as "Back in Stock!" -- product
  unavailable and price announced now have their own notification wording.
- Adding a product that cannot be scraped now explains why -- retailer blocked
  the request, page not found, AI auto-mapping found no usable price, or no
  price on the page -- with the setting to change, instead of a generic
  "Could not extract price from the provided URL".
- Price history is now written inside the same transaction as the product
  update it belongs to, so a rollback can no longer leave behind history for a
  state the product never reached.
- A price change that is only a currency change (100 USD to 100 AUD) is now
  recorded, instead of leaving the product reporting the old currency forever.
- A scraped price still awaiting manual review no longer becomes the product's
  current price and drift anchor before anyone has confirmed it.
- Dashboard sparklines and the all-time-low price now use standard prices only.
  A member-only or struck-through original price could previously appear as a
  price drop, or become the product's all-time low.
- Member and original prices with no resolvable currency are now reported in the
  logs like standard prices are, rather than being skipped silently.
- Product images no longer break when a retailer expresses the image as a
  relative or protocol-relative URL: candidates are now resolved against the
  page they were scraped from. Placeholder and spacer images are recognised
  under many more spellings, and an unusable candidate can no longer replace a
  working stored image. Dynamic image endpoints, including ones ending in a
  slash, are kept rather than discarded.
- Generic stock, AI price and AI image selector settings were stored as invalid
  JSON by the baseline schema, so the scraper silently fell back to a smaller
  built-in list instead of the seeded one. Stock detection in particular was
  running on 5 generic selectors rather than 12. Existing installs are repaired
  automatically on upgrade; a customised list is left untouched.
- AI retailer auto-mapping is now shown the same breadth of image candidates
  that normal extraction uses, so it stops learning over-specific image
  selectors that then outrank the generic selector which would have worked.
- The Admin System Event Log now honours the configured log level. Setting
  `LOG_LEVEL=error` previously still filled the table with INFO entries, and
  `DEBUG` messages could never be stored at all no matter how the level was set.
- Browsers no longer offer to save API keys, provider tokens and webhook URLs as
  passwords, and no longer offer to overwrite the administrator's own saved
  login when creating or editing another user. These fields are now masked
  without being real password inputs, so password-manager heuristics ignore
  them. Sign-in and "change my own password" are unchanged and still work with
  a password manager.
- The admin System Event Log no longer blanks the whole admin page when the
  logs response omits its context list; the filter falls back to empty instead
  of throwing during render.
- Dates and times across the app now follow the user's saved locale instead of
  always rendering US month/day/year. This covers the product detail page, price
  and stock history, the notification list and drawer, and the admin system log,
  API token and authentication panels.
- The theme toggle icon is no longer invisible when the app is set to Light on a
  device whose system theme is Dark. Choosing Light now pins the browser colour
  scheme to light, so buttons, select popups, date pickers and autofill stop
  rendering with dark system colours on the app's light surfaces.
- Scraper debug previews no longer execute arbitrary scripts from fetched pages,
  preventing anti-bot scripts from triggering Chrome Private Network Access
  prompts; the API also acknowledges Private Network Access preflight requests.
- The Admin System Event Log now populates the Context Filter from the API's
  `contexts` response field and keeps pagination on the requested page.
- Retailer configurations that define only a JSON-LD price key are no longer
  treated as empty shell configurations, so their saved extraction settings are
  used instead of being discarded in favour of the generic selectors.
- Exchange-rate refreshes now time out after 10 seconds instead of hanging
  indefinitely when the Frankfurter API is unreachable.
- Scraper HTTP retries are logged under the `Scraper` context rather than `AI`,
  so the admin event log no longer files transport failures as AI failures.
- Scrape request IDs now use a UUID instead of a timestamp plus a
  three-digit random number, which could collide between concurrent scrapes.
- The simplified scraper result now preserves the retailer name resolved during
  extraction, so callers can use it for store identification and configuration.
- Retailer display names are no longer learned from a product's brand: the
  seeded generic retailer-name selectors included two [itemprop="brand"]
  selectors, which made shops without an og:site_name take the first scraped
  product's brand as their name (digitec.ch showed as "Lian-Li").
- Product images now self-heal: a scraped image URL that differs from the
  stored one replaces it, so images survive retailers rotating their CDN
  asset URLs (stored URLs previously went dead permanently).
- Retailer robot-check interstitials (e.g. digitec's "Are you a robot?") are
  now recognized as bot challenges instead of dead pages, a scrape that
  cannot determine stock no longer overwrites a known stock status with
  "unknown", and the browser scraper waits out auto-resolving challenge
  pages before returning them.
- A bot-protection wall served with a 404 status (e.g. Akamai "Access
  Denied") is no longer mistaken for a deleted product page: the response
  body is checked against the bot-challenge detector, and a product is only
  marked unavailable, paused, and notified after three consecutive page-gone
  scrapes instead of one.
- Original Price (RRP) values below the resolved standard price (or absurdly
  above it) are now discarded as stray selector matches instead of being
  recorded, so the RRP history stops jumping to unrelated page numbers.
- Confirming a price in the troubleshoot/re-scan flow now always records a
  fresh price-history entry — including when the confirmed price is unchanged
  — so stale products are repopulated by a manual confirmation.
- Price selection dialog layout on small screens: candidate rows now wrap
  instead of colliding with the selection check, the manual-entry currency
  dropdown is wide enough for full currency names, and the dialog uses the
  viewport fully on phones.
- The browser scraper no longer leaks Chromium profile directories in /tmp:
  profiles are pinned per session and removed when the browser closes,
  crashes, or the container stops, stale profiles are swept at startup, and
  the container's /tmp is backed by a capped tmpfs so nothing accumulates in
  the writable layer.
- Retailer selector lists and text fields (description, user agent, currency
  hint, JSON-LD keys) can now be cleared from the admin UI: a submitted empty
  value deletes the stored one instead of being silently ignored, and AI
  auto-mapping no longer overwrites learned selector metadata with an empty
  object.
- Retailer configs created or updated without AI auto-mapping now record the
  learned "Browser Scraper" flag when acquisition had to fall back to the
  browser scraper; previously only the AI auto-mapping path persisted it.
- Scrapes no longer send a random fabricated referrer (search engines, social
  sites) on discovery. The referrer is now the retailer config's value, then
  the system default, then none — matching how a user refreshing an open tab
  looks to the site.
- The AI Engine admin page now explains when no Gemini model list is cached,
  blocks Verify and saving until a model is selected, and the cached model
  list refreshes automatically every day.
- Currency conversion now triangulates via the EUR reference base, so
  conversions between two non-EUR currencies keep working after the switch to
  EUR-based reference rates.
- Conversion tooltips now show the rate date in the user's locale instead of a
  raw timestamp, and the price chart follows the user's saved locale.
- Restored a persistent Add Product action on the products dashboard.
- Added the standard mobile web app capability metadata alongside Apple's
  platform-specific PWA metadata.
- Native hot-reload development now serves the frontend on port 8080 by
  default, matching the Docker stack and avoiding API connection failures from
  opening the wrong local URL.
- Native backend development now loads the repository `.env` when pnpm starts
  the backend from its workspace directory.

- Malformed frontend route parameters now fall back safely to the relevant default view.

### Changed

- Product, settings, administration, and debug screens now have canonical nested frontend routes; legacy dashboard URLs redirect safely.

## [2.0.0-beta.1] - 2026-07-21

2.0 rebuilds the application on a heavily-reworked branch of the same upstream,
contributed by a collaborator, keeping the PriceStalker name, identity layer and
release engineering. It is a breaking release: **the schema migrates
automatically on first boot and there is no down path.** Back up your database
before upgrading.

### Upgrading

- Schema migrations now run at backend startup. The server waits for the
  database, applies what is pending, and only then listens. A first boot on a
  large database takes noticeably longer.
- Products, price history and stock history carry over unchanged.
- `notification_history` is converted into the new in-app notification model and
  then dropped. Notifications you had already cleared arrive read; the rest
  arrive unread. Original payloads are preserved in each notification's `data`
  column.
- Each user's preferred currency is derived from the currency they have recorded
  most often, rather than defaulting every install to one value.
- Per-user AI credentials are not migrated. AI is configured centrally in 2.0;
  an admin re-enters the key once under Admin -> AI Engine.
- `users.password_hash` becomes nullable so SSO accounts, which have no
  password, are representable.
- `POSTGRES_PASSWORD` and `JWT_SECRET` are now required. The stack refuses to
  start without them instead of falling back to a built-in default.
- **Log out and back in after upgrading.** The frontend caches the user object
  in localStorage at sign-in, so a session that spans the upgrade keeps the one
  1.x issued. The visible symptom is a missing Admin entry in the user dropdown
  even for an admin account. Signing out and in refetches it.

### Added

- Rebuilt scraping engine: acquisition, transport and extraction are separate
  stages, with consensus arbitration between extractors and DOM denoising.
- Per-retailer configuration UI (Admin -> Retailers): selector sets, stock
  phrase lists, JSON-LD key mapping, custom user-agent and referrer, engine
  choice, retailer status history, and a visual selector picker.
- Optional remote scraper service: a stealth browser in its own container with
  a pooled, recycled Chromium instance, for sites that block ordinary scraping.
  Off by default (`docker compose --profile remotescraper up -d`).
- Live currency conversion with daily FX rates and a per-user preferred
  currency.
- Product categories with sidebar filtering, dashboard tabs, pagination and
  sorting.
- Multiple price types per product: standard, deal, member and pre-order.
- Email/SMTP notification channel, and customisable message templates per
  channel.
- Product search by name via SearXNG.
- Persisted system logs with an admin viewer, and system API tokens for
  machine access.
- Database health monitoring with optional SMTP alerting.
- Admin -> Authentication panel for OIDC/SSO, including a discovery test that
  validates an issuer URL before saving it.
- AI providers: Google Vertex AI, DeepSeek and Mistral.
- Backend and remote scraper images now run as an unprivileged user.

### Changed

- AI configuration moved from per-user to instance-wide, managed by an admin.
- SSO settings moved from Settings to Admin -> Authentication.
- Container images are now built entirely in CI from a clean checkout. They
  previously required a locally pre-built `dist/` to be copied in.
- `docker-compose.yaml` pulls published images instead of building locally, no
  longer publishes PostgreSQL to the host, and uses a named volume.

### Fixed

- Unversioned assets (`icon.svg`, `manifest.json`, `sw.js`) were served with
  `Cache-Control: immutable` and a one-year expiry. Because their paths never
  change, a new logo or service worker could not reach anyone who had already
  loaded the site. They now revalidate.
- `Cache-Control` was sent twice on every static response.
- SSO accounts could reach the password-login path, where a null password hash
  produced a confusing failure instead of a clear "use SSO" message. The same
  applied to changing a password.
- Disabled users were rejected on local login but not on SSO.

### Removed

- OpenRouter AI provider. Use Groq, which also has a free tier, or stay on
  1.4.x.
- The daily GitHub update check and its in-app banner. `DISABLE_UPDATE_CHECK`
  currently has no effect.
- Per-product currency override and the "notify on any price change" option.
- Demo mode.

### Known issues

- The OIDC sign-in flow has been exercised up to the provider redirect, but a
  full token exchange against a live provider has not been verified in this
  release.
- Migrations have been tested against a 1.4.x database. Older 1.x schemas
  should converge, since 1.x reapplies its own migrations at every boot, but
  this is untested.

## [1.4.0] - 2026-06-29

### Added

- **Edit a price watcher's selection after creation** (#21). New "Edit
  Price Selection" button on the product detail page re-scrapes the page
  and reopens the price picker, so you can correct a wrong price (e.g. a
  bad CSS match) without deleting the watcher or losing its price
  history. The corrected price is recorded as a new point.

### Fixed

- **Broken product images from relative URLs** (#22). Image URLs returned
  as site-relative paths (e.g. `/i/abc123`) are now resolved to absolute
  URLs against the source page, so they render correctly. Existing broken
  images self-heal on the next price check.

## [1.3.1] - 2026-06-05

### Documentation

- README "What's new" table caught up to the 1.3.x line (was stale at
  1.1.x).
- New Notifications → Custom Webhook config section with the full
  placeholder reference table.
- Notifications feature blurb now mentions the Custom Webhook provider
  and the any-change alert added in 1.2.8.

No code changes — pure docs/version-bump release so `:latest` users on
prod see the most recent README on the GitHub release page.

## [1.3.0] - 2026-06-05

### Added

- **Configurable generic webhook notification provider** (#4). New
  "Custom Webhook" provider alongside the existing 5 (Telegram,
  Discord, Pushover, ntfy, Gotify). Configure URL, method (GET / POST
  / PUT / PATCH / DELETE), optional headers (JSON object), and a body
  template with placeholders — `{title}`, `{type}`, `{url}`,
  `{currency}`, `{price}`, `{new_price}`, `{old_price}`, `{threshold}`,
  `{target_price}`, `{timestamp}`. Routes notifications to anything
  that speaks HTTP: Apprise, Home Assistant, n8n, Zapier, custom
  backends.
- **Beta channel** (`:beta` Docker tag). Tracks every merge to `main`.
  `:latest` now only updates on tagged releases. Demo / staging stacks
  pin to `:beta` for auto-rolling pre-release deployments; prod stacks
  stay on `:latest` until the next tag.
- **BETA pill** next to the running-version display in Settings when
  the image was built from `main`. Makes pre-release deployments
  visually distinguishable from prod without checking the image tag.
- **Themed textareas** — global form-group CSS now styles textareas
  the same as inputs (was missing the selector, every textarea fell
  through to browser defaults). Plus a `.code-input` modifier class
  for monospace JSON/code-shaped fields.

### Fixed

- **Webhook save/test feedback uses toast** instead of the top-of-page
  alert bar. The webhook form sits at the bottom of a long Settings
  page; feedback was previously invisible to anyone scrolled there.
- **Product card alert badges respect product currency.** Price-drop
  and target-price badges in the dashboard's product card hardcoded a
  `$` prefix and ignored the product's actual currency. Now use the
  same `formatPrice` helper as the displayed price next to them.

## [1.2.11] - 2026-06-02

### Fixed

- **Wrong product images on SPA pages with recommendation widgets**
  (digitec.ch, etc.). `scrapeProductWithVoting` read JSON-LD for price
  and stock but ignored the `image` field, so the cascade fell to the
  generic image scan which picked the first matching element — often
  a recommendation card on React-rendered pages, not the actual hero
  image. The stored URL pointed at a *different product's* image.
  Same class of bug as the JSON-LD stock-signal drop fixed in v1.2.6.
  The voting path now applies the type-aware JSON-LD `Product.image`
  whenever the page exposes it.
- **Stored bogus image URLs were permanent.** The image self-heal added
  in v1.2.9/1.2.10 only triggered when `image_url` was NULL, so once
  a bad URL was in the DB it stayed forever. Self-heal now also fires
  when the scrape returns a different non-null URL — broken products
  recover on their next check or the next manual refresh.

## [1.2.10] - 2026-06-02

### Fixed

- **Manual "Refresh Price now" now also backfills missing `image_url`.**
  Parity with the scheduler's image self-heal added in v1.2.9 — the
  manual refresh route was a separate code path that wasn't updated.
  Clicking refresh on a product missing a picture now rescues it
  immediately instead of waiting up to a full refresh interval.

## [1.2.9] - 2026-06-02

### Fixed

- **Missing product images that never recovered.** `image_url` was
  only written at create-time, so a first-scrape miss became permanent
  even when later scrapes would have succeeded. JS-heavy SPAs
  (digitec.ch via Puppeteer) hit this when render timing varied.
  Scheduler now backfills `image_url` whenever the current value is
  null and the scrape produced one — existing broken products
  self-heal on their next scheduled check.
- **Lazy-load attribute coverage.** `extractGenericImage` now also
  reads `data-original`, `data-lazy`, `data-lazy-src`, `data-srcset`
  and `srcset` (picking the first URL out of srcset descriptor lists).
  Reduces first-scrape misses on lazy-loaded image elements.

## [1.2.8] - 2026-06-01

### Added

- **In-app update notification.** The backend queries the GitHub
  releases API once a day. When a newer PriceStalker release is
  available, logged-in users see a dismissible banner with a link to
  the release notes. Dismissals are per-version (localStorage), so
  a future release re-surfaces it. No telemetry — the only outbound
  request is a single HTTPS GET to api.github.com from the backend
  (never from the user's browser), with `User-Agent: PriceStalker/<v>`.
  Opt-out entirely with `DISABLE_UPDATE_CHECK=true`.

## [1.2.7] - 2026-06-01

### Fixed

- **Wrong currency in the price-selection modal** on stores that emit
  canonical schema.org markup (`<meta itemprop="price" content="X">`
  plus `<meta itemprop="priceCurrency" content="EUR">`). The generic
  CSS candidate extractor read the numeric `content` attribute, found
  no symbol, and `parsePrice()` defaulted to USD — so the modal
  preview showed `$` even on EUR/GBP/etc. stores. The post-confirm
  scrape used a different code path that did find the symbol, so the
  saved row was correct, but the modal was misleading. The extractor
  now falls back to the companion `[itemprop="priceCurrency"]`, then
  OpenGraph `product:price:currency` / `og:price:currency`, before
  accepting the USD default.

## [1.2.6] - 2026-06-01

### Fixed

- **Shopify restock detection** (#2) — three compounding bugs made the
  voting scraper mislabel in-stock Shopify products as out-of-stock and
  hide the (correctly extracted) price for any OOS product:
  - `scrapeProductWithVoting` silently dropped JSON-LD's
    `offers.availability` signal because it called the price-only
    candidate extractor but not the full extractor that reads stock.
  - The generic CSS detector matched Shopify Dawn-family themes' hidden
    `.price__badge-sold-out` element on in-stock products (Dawn renders
    both badge states in the DOM and toggles visibility via CSS rules
    Cheerio can't evaluate).
  - The UI suppressed the price entirely when stock was OOS, leaving
    affected users looking at an empty card and concluding detection
    itself was broken.
- **Wrong currency on generic CSS extractions** (#6) — the generic
  scraper defaults to USD when it can't detect a symbol or code in the
  text. Added a per-product currency override that wins across writes,
  notifications and SELECTs (via `COALESCE`), so users can correct it
  without waiting for a code fix.

### Added

- **Shopify-aware extraction.** New scraper path that detects a Shopify
  storefront by its `cdn.shopify.com` / `Shopify.theme` signature and
  fetches `/products/<handle>.js` for canonical per-variant `available`
  and price. Bypasses theme/localization variation entirely and covers
  the full Shopify long tail, not just the reported store.
- **Localised in-stock phrases** in the generic stock detector
  (Dutch / German / French / Spanish / Italian / Portuguese), so
  non-English Shopify pages produce a positive in-stock signal instead
  of falling through to OOS by default.
- **"Notify on any price change" toggle** per product (#5). When
  enabled, the scheduler fires a `price_change` notification on every
  movement ≥ 0.01 in either direction, replacing the threshold-based
  drop notification while it's on (no double-firing). Implemented for
  Telegram, Discord (green/red embed by direction), Pushover, ntfy
  (up/down trend tags) and Gotify.
- **`notify_back_in_stock` accepted on `POST /products`** and defaulted
  to `true` when adding an OOS product — the typical reason someone
  tracks something unbuyable is to know when it returns.
- **Price now shown alongside the OOS badge** on the product card and
  detail page (no more "Price unavailable" hiding the last-known price).
- **"Detected via: <method> (<context>)" hint** under the price on the
  product detail page (#6). Generic CSS surfaces the actual selector
  that matched, so wrong-currency / wrong-price calls are diagnosable.
- **GitHub Actions runner bump** to Node 24-compatible majors
  (`actions/checkout` v6, `dorny/paths-filter` v4, `docker/*` v4/v6/v7),
  ahead of the June 2026 deprecation.

## [1.2.5] - 2026-04-27

### Fixed

- **Puppeteer "Failed to launch the browser process"** — the `nodejs`
  user in the backend image was created with `useradd -r` (no `-m`),
  leaving `$HOME` unset at runtime. Chromium's crash handler
  (`chrome_crashpad_handler`) derives its `--database` path from
  `$HOME` / `$XDG_CONFIG_HOME`, so it crashed on launch with
  `--database is required`, breaking the browser-fallback branch of
  the voting scraper. Static-HTML sites (Amazon JSON-LD, Digitec
  JSON-LD, etc.) were unaffected because they never reach Puppeteer.
  Fix: create a real home directory for the `nodejs` user and set
  `HOME=/home/nodejs`.

### Added

- **`DEMO_MODE` env flag** that disables identity-mutating profile
  operations. With `DEMO_MODE=true`, `PUT /api/profile` and
  `PUT /api/profile/password` return 403. Useful for any deployment
  where the operator wants to keep a shared or test account stable —
  public demos, multi-tenant sandboxes, QA environments. Per-user-scoped
  operations stay open (adding products, configuring your own AI
  provider, configuring your own notification webhooks). Off by default;
  existing deployments see no change.

## [1.2.4] - 2026-04-22

### Fixed

- **"Failed to load product details" transient error on the product page**
  — same class of race that `Dashboard.fetchProducts` got a retry for in
  v1.1.3. Opening a product could occasionally render the error banner
  and require a manual refresh. `ProductDetail.fetchData` now retries
  once after 500ms, and the real error is logged to `console.error` for
  easier diagnosis if it recurs.

## [1.2.3] - 2026-04-21

### Changed

- **Multi-arch Docker images (amd64 + arm64)** — CI now publishes
  `ghcr.io/mikeknight85/pricestalker-{backend,frontend}` as manifest lists
  covering both `linux/amd64` and `linux/arm64`. Docker clients pick the
  right variant automatically; no change for existing x86 deployments.
  Unlocks native runs on Apple Silicon, Raspberry Pi, AWS Graviton, etc.
  Merged from upstream [clucraft/PriceGhost#34](https://github.com/clucraft/PriceGhost/pull/34)
  by [@soile1991](https://github.com/soile1991).

## [1.2.2] - 2026-04-21

### Changed

- **Biggest Drops (7d) dashboard card items are now clickable** — each entry
  navigates to its product detail page. Same UX principle as the main product
  cards got in 1.2.1: the card is the link, not just a named button.

## [1.2.1] - 2026-04-21

### Changed

- **Clickable product image and name on the dashboard** — both now
  navigate to the product details page, matching the behavior of the
  "View" button. Hover cursor + subtle highlight on the name signal
  they're interactive. The View button is kept for discoverability.

## [1.2.0] - 2026-04-21

### Added

- **Single Sign-On via OIDC (BETA)** — PriceStalker can now act as an OIDC
  Relying Party against any compliant provider (Authentik, Keycloak,
  Google, Okta, Auth0, …) using the Authorization Code + PKCE flow. Full
  design doc at [`docs/design/SSO_DESIGN.md`](docs/design/SSO_DESIGN.md).

  **Feature-flagged off by default** — set `ENABLE_SSO=true` on the
  backend + configure a provider in Settings → Authentication before any
  user-visible change. Existing deployments upgrading from 1.1.x see no
  difference until they opt in.

  **Admin policy options** (Settings → Authentication):
  - `local` — current behavior, OIDC UI hidden
  - `both` — local form + "Sign in with X" button, user picks
  - `oidc` — SSO-only with auto-redirect; break-glass admin fallback via
    `/login?local=1` so a misconfigured IdP can never lock you out

  **Admin toggles**:
  - JIT provisioning — auto-create PriceStalker accounts from first OIDC
    sign-in (default on)
  - Require verified email — enforce `email_verified=true` in ID token or
    userinfo (default on; admins running self-hosted IdPs like Authentik
    can disable it so they don't have to customize their scope mappings)
  - Test discovery — one-click validation of an issuer URL before saving

  **Identity resolution**: matches by stable `(oidc_issuer, oidc_subject)`
  first, falls back to email-linking against existing local accounts, JIT-
  creates if neither matches. First user in the DB is auto-promoted to
  admin (same rule as local registration).

  **Known limitation** (BETA): logging out of the IdP does not log you
  out of PriceStalker. Single Logout (SLO) is on the v1.3.0 roadmap. Use
  PriceStalker's own logout button for now.

### Changed

- Refactored `adminMiddleware` from `routes/admin.ts` into its own
  `middleware/admin.ts` so it can be reused by the new admin-auth routes.
- `users.password_hash` is now nullable (OIDC-provisioned users never had
  one). Attempting to change a password on an SSO account returns a
  clear error directing you to your IdP instead.

## [1.1.3] - 2026-04-21

### Fixed

- **"Failed to load products" banner right after login** — the Dashboard's
  initial product fetch occasionally raced with React committing the auth
  state update, causing a failed request that a page refresh would then
  succeed on. `fetchProducts` now retries once after 500 ms, which
  reliably catches the race. The real error is also logged to
  `console.error` so any remaining case can be diagnosed from the
  browser console.

## [1.1.2] - 2026-04-21

### Changed

- **New logo** — ghost with binoculars. Replaces the upstream price-tag-wielding
  ghost. Each lens has a tiny `$` inside, keeping the price-tracking metaphor
  but putting the stalker identity front and center. Affects
  `frontend/public/icon.svg` (PWA/favicon/navbar) and `assets/header.svg`
  (README wordmark).

### Fixed

- **Harden /version.json against browser/SW caching** so a release is visible
  on a normal reload instead of needing a hard-refresh or SW unregister:
  - `frontend/src/pages/Settings.tsx` fetch now uses `{cache: 'no-store'}`
    and a cache-busting timestamp query.
  - `frontend/nginx.conf` serves `/version.json` with explicit
    `Cache-Control: no-store, no-cache, must-revalidate` headers.

## [1.1.1] - 2026-04-21

### Fixed

- **Version display in UI** stuck at `v1.0.6` after the 1.1.0 release. Two
  `version.json` files existed in the repo: the one at repo root (unused)
  was bumped, the one actually read at runtime
  (`frontend/public/version.json`) was not. The unused root file has been
  removed; `frontend/public/version.json` is now the single source of truth
  for the UI-displayed version.

## [1.1.0] - 2026-04-20

First PriceStalker release — a friendly fork of
[clucraft/PriceGhost](https://github.com/clucraft/PriceGhost) (upstream last
released 1.0.6 on 2026-01-26, now inactive). Rebranded, picks up pending
upstream PRs, adds new AI providers, improves multi-currency handling, and
tightens default security.

### Added

- **OpenRouter AI provider** — aggregator access to hundreds of models (free
  tier included) via one API key. Freeform model ID, defaults to
  `meta-llama/llama-3.1-8b-instruct:free`. Full support for extraction,
  verification, stock status, and arbitration. Closes upstream #23.
- **Groq AI provider** — merged from upstream [PR #27](https://github.com/clucraft/PriceGhost/pull/27)
  by @f-liva. Supports Llama 3.3 70B, Llama 3.1 8B Instant, Mixtral 8x7B,
  Gemma 2 9B. Closes upstream #26.
- **Migration path from clucraft/PriceGhost** — env-overridable
  `docker-compose.yml` (`POSTGRES_DB`, `DATABASE_URL`, `POSTGRES_VOLUME_NAME`,
  `FRONTEND_PORT`, `POSTGRES_USER`, `POSTGRES_PASSWORD`). Existing users can
  attach to their `priceghost` database and volume without data movement.
  See `.env.example` for the override block.
- **LICENSE file** (MIT) with attribution to the original author (clucraft)
  and the fork (Michael Kessler). Upstream declared MIT in README only.

### Changed

- **Rebranded** from PriceGhost to PriceStalker across UI, docker
  identifiers, package names, and assets.
- **Base images** bumped from Node 20 to Node 22 LTS (fewer CVEs in base
  layers, addresses part of upstream #31). Postgres stays on 16 to avoid
  forcing `pg_upgrade` on existing volumes.
- **Multi-currency parser** (`backend/src/utils/priceParser.ts`):
  - Fixes the bug reported in upstream #24 where Brazilian Real format
    `R$2.720,00` was parsed as `$2.72`.
  - Added BRL (R$), PLN (zł), KRW (₩), RUB (₽), SEK, NOK, DKK, CNY
    recognition.
  - Swiss apostrophe thousands separator (`CHF 1'234.56`) is now handled.
  - Number-format detection is currency-aware: `2.720` is 2720 for
    comma-decimal currencies (EUR/BRL/PLN/…), 2.72 for others.
- **Frontend price formatting** consolidated into
  `frontend/src/utils/formatPrice.ts`. Replaced six duplicate implementations
  across ProductCard, PriceChart, PriceSelectionModal, ProductDetail,
  NotificationBell (which previously fell back to `$` for CHF), and
  NotificationHistory.

### Fixed

- **Product-name truncation** for rows where the scraper returns titles
  longer than 255 characters. Prevents Postgres `VARCHAR(255)` overflow on
  insert. Merged from upstream [PR #18](https://github.com/clucraft/PriceGhost/pull/18)
  by @ericdaugherty, closes upstream #17.

### Security

- **Removed default host port mappings** for postgres (5432) and backend
  (3001). Nginx in the frontend container proxies `/api` internally via
  docker networking, so there's no reason to expose these to the host.
  Closes upstream #20.

## [1.0.6] - 2026-01-26

### Added

- **Google Gemini AI Support** - New AI provider option alongside Anthropic, OpenAI, and Ollama
  - Supported models: Gemini 2.5 Flash Lite (default), Gemini 2.5 Flash, Gemini 2.5 Pro, Gemini 3 Flash Preview
  - Test API key button to verify connection before saving
  - Full support for AI extraction, verification, stock status checking, and price arbitration
  - Get API key from [Google AI Studio](https://aistudio.google.com/apikey)
- **Self-Hosted ntfy Support** - Use your own ntfy server instead of ntfy.sh
  - Server URL field (defaults to ntfy.sh if left blank)
  - Optional username/password authentication for protected servers
  - Auth fields only shown when a custom server URL is entered

---

## [1.0.5] - 2026-01-25

### Added

- **AI Model Selector** - Choose your preferred AI model in settings
  - Anthropic: Claude Haiku 4.5, Sonnet 4.5, Opus 4.5
  - OpenAI: GPT-4.1 Nano, Mini, and Full
  - Ollama: Any locally installed model
- **Per-Product AI Controls** - Disable AI extraction and/or verification on individual products
  - Useful for products where AI interferes with manual price selection
  - Separate toggles for extraction (fallback) and verification
- **Gotify Notification Support** - Self-hosted push notifications via Gotify
  - Test connection before saving to verify server URL and app token
  - Full notification support for price drops, target prices, and stock changes
- **AI Stock Status Verification** - Separate AI call to verify stock status for variant products
  - When tracking a specific variant price, AI now verifies if that exact variant is in stock
  - Fixes false "in stock" status when other variants are available but tracked variant is not
- **Pause/Resume Checking** - Temporarily pause price checking on individual products or in bulk
  - Pause and Resume actions in the bulk Actions menu
  - Filter dropdown to show All / Active / Paused products
  - Paused products are greyed out with pause icon indicator
  - Scheduler automatically skips paused products

### Fixed

- **Ollama Thinking Mode** - Fixed Qwen3 and DeepSeek models outputting `<think>` tags instead of JSON
  - Added `/nothink` message before prompts to disable thinking mode
  - Added `num_ctx: 16384` for proper context window (was truncating HTML at 4K)
  - Added fallback to strip `<think>` tags from responses
- **AI Stock Status "Unknown"** - AI now correctly returns "out_of_stock" for pre-order/coming soon products
  - Previously returned "unknown" even when reasoning stated product was unavailable
  - Prompt now explicitly requires "out_of_stock" when product cannot be purchased

### Changed

- **Recommended AI Models** - Based on testing:
  - **Cloud**: Claude Haiku 4.5 (best accuracy for the cost)
  - **Local/Free**: Qwen3 (any size, with thinking mode disabled)

---

## [1.0.4] - 2026-01-24

### Added

- **Multi-Strategy Price Voting System** - More robust price extraction using multiple methods
  - Runs all extraction methods (JSON-LD, site-specific, generic CSS, AI) in parallel
  - Uses consensus voting to select the correct price when methods agree
  - AI arbitration when extraction methods disagree
  - User price selection dialog when price is ambiguous (multiple prices found)
  - Remembers the winning extraction method for future checks of the same product
- **Price Selection Modal** - When multiple prices are found for a product, users can now select the correct one
  - Shows all price candidates with confidence levels
  - Displays extraction method and context for each candidate
  - Sorted by confidence (highest first)

### Changed

- **Improved scheduler** - Now uses preferred extraction method when available for faster, more accurate re-checks

---

## [1.0.3] - 2026-01-24

### Added

- **Notification History** - Complete log of all triggered notifications accessible via bell icon in navbar
  - Bell icon with badge showing recent notification count (last 24 hours)
  - Dropdown preview showing 5 most recent notifications
  - Full history page at `/notifications` with filtering by type
  - Tracks price drops, target price alerts, and back-in-stock notifications
  - Shows which channels (Telegram, Discord, Pushover, ntfy) received each notification
  - Links to product detail pages from notification entries
  - **Clear button** to dismiss notifications from dropdown without deleting history
- **Particle background effect** - Subtle animated particles floating behind all content
  - Theme-aware: white particles on dark mode, indigo on light mode
  - Multiple layers with varying speeds for depth effect
- **Star History chart** in README to track repository stars over time

### Fixed

- **Notification crash with string prices** - Fixed TypeError when notification prices were returned as strings from PostgreSQL

### Changed

- **Settings page layout** - Moved version info, changelog, and GitHub links to sidebar under navigation

---

## [1.0.2] - 2026-01-23

### Fixed

- **Stock status false positives** - Fixed overly aggressive pre-order detection that incorrectly marked in-stock items as out of stock. Pages with "in stock", "add to cart", or "add to basket" text now correctly prioritize these indicators
- **Magento 2 stock detection** - Added proper stock status detection for Magento 2 sites, checking for stock classes and add-to-cart buttons

---

## [1.0.1] - 2026-01-23

### Added

- **Puppeteer fallback for JavaScript-rendered prices** - Automatically uses headless browser when no price found in static HTML, fixing extraction for Magento, React, Vue, and other JS-heavy sites
- **Pre-order/coming soon detection** - Products with future release dates, pre-order buttons, or "notify me" messaging are now correctly marked as out of stock
- **AI availability verification** - AI now checks if products are actually purchasable, not just if the price is correct
- **Official PriceStalker branding** - Custom ghost icon in navbar and login page
- **Ghostly text effect** - "Ghost" text in navbar has ethereal fade effect

### Fixed

- **Fresh install registration error** - Backend now creates all required database tables on startup, fixing 500 errors on fresh Docker installs without init.sql
- **Stock status for unreleased products** - Products showing "Coming Soon", "Available [future date]", or "Pre-order" are now correctly detected as out of stock

### Changed

- **CI/CD optimization** - Docker images only rebuild when relevant code changes (backend/** or frontend/**), not for README or documentation updates

---

## [1.0.0] - 2026-01-23

### Added

#### Core Features
- Universal price scraping with site-specific extractors for Amazon, Walmart, Best Buy, Target, eBay, Newegg, Home Depot, Costco, and AliExpress
- JSON-LD structured data extraction for broad site compatibility
- Puppeteer headless browser fallback with stealth plugin for JavaScript-rendered pages
- Price history tracking with interactive charts (7d, 30d, 90d, all time)
- 7-day sparkline graphs on dashboard for quick trend overview
- Configurable check intervals (5 minutes to 24 hours)
- Live countdown timers and progress bars showing time until next check
- Staggered checking with jitter to prevent rate limiting

#### AI Features
- AI-powered price extraction fallback (Anthropic Claude, OpenAI GPT, Ollama local)
- AI price verification to catch scraping errors (e.g., scraping savings amounts instead of actual prices)
- AI status badges showing verification status (✓ verified, ⚡ corrected)

#### Notifications
- Telegram bot notifications
- Discord webhook notifications
- Pushover push notifications
- ntfy.sh notifications (no account required)
- Price drop alerts with configurable thresholds
- Target price alerts
- Back-in-stock alerts
- Per-channel enable/disable toggles
- Test notification buttons for each channel

#### Stock Tracking
- Out-of-stock detection with visual indicators
- Stock status history tracking
- Stock timeline visualization
- Back-in-stock notification alerts

#### User Interface
- Dark/Light mode with system theme auto-detection
- Responsive design for desktop and mobile
- Toast notifications for user feedback
- Dashboard with list layout, search, and sorting
- Bulk actions (select multiple products, bulk delete)
- Historical low price indicators
- Product notification badges showing configured alerts

#### User Management
- Multi-user support with JWT authentication
- Admin panel for user management
- Registration enable/disable control
- Profile management (name, password)
- Password visibility toggle for sensitive fields

#### PWA & Mobile
- Progressive Web App support
- Add to Home Screen capability
- Service worker for offline caching
- Custom ghost icon

#### Currency Support
- USD, EUR, GBP, CHF, CAD, AUD, JPY, INR support
- Automatic currency detection from scraped pages

#### Deployment
- Docker and Docker Compose support
- GitHub Container Registry images
- GitHub Actions CI/CD workflow

### Security
- JWT-based authentication
- bcrypt password hashing
- Input validation throughout
- Secure API design

---

## Version History

| Version | Date | Description |
|---------|------|-------------|
| 2.0.0-beta.1 | 2026-07-21 | Rebuilt scraping engine, per-retailer configuration UI, remote browser scraper, live currency conversion, SearXNG search integration, system logs & tokens |
| 1.4.0 | 2026-06-29 | Allow editing watcher price selections after creation, fix relative image URLs |
| 1.3.1 | 2026-06-05 | Security updates and dependency fixes |
| 1.3.0 | 2026-06-05 | Custom Webhook notification channel, Shopify-aware extraction, per-product currency override |
| 1.2.11 | 2026-06-02 | Bug fixes for SSO/OIDC user invitation model |
| 1.2.0 | 2026-04-21 | SSO / OIDC authentication integration with Google, Keycloak, Authentik, etc. |
| 1.1.0 | 2026-04-20 | Rebrand to PriceStalker, Groq/OpenRouter AI integration, BRL currency parser |
| 1.0.6 | 2026-01-26 | Google Gemini AI support, self-hosted ntfy support |
| 1.0.5 | 2026-01-25 | AI model selector, per-product AI controls, Gotify support, Ollama fixes |
| 1.0.4 | 2026-01-24 | Multi-strategy price voting system with user selection for ambiguous prices |
| 1.0.3 | 2026-01-24 | Notification history with bell icon, clear button, and full history page |
| 1.0.2 | 2026-01-23 | Fixed stock status false positives for in-stock items |
| 1.0.1 | 2026-01-23 | Bug fixes, JS-rendered price support, pre-order detection |
| 1.0.0 | 2026-01-23 | Initial public release |

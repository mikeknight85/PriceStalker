# PriceStalker Product Scraper Lifecycle

This document is the canonical reference for the scrape engine and its hand-off into product monitoring. For the complete chronological history of changes to the scraping and monitoring pipeline, see [Version History & Pipeline Evolution](#version-history--pipeline-evolution) below and the project [CHANGELOG.md](../../CHANGELOG.md). Product onboarding, scheduled monitoring, selector learning, and notifications are described as separate concerns below because they do not follow one linear path.

> For the visual end-to-end diagram, see [product_lifecycle_slides.md](product_lifecycle_slides.md). 

> For the extraction system internals, see [SELECTORS.md](SELECTORS.md). 
> For the consensus weighting details and known issues, see the [upstream audit register](../audit/upstream_scraping_consensus_audit.md). The audit contains inherited findings from multiple upstream forks, so its status is checked against the current source below.

---

## Pipeline Overview

`scrapeProductWithVoting()` in `orchestration/index.ts` executes **seven stages, numbered 0–6**:

```
Phase 0: initScrapeSession → Load domain config, AI settings, currency/locale hints
Phase 1: acquireHtml → configured browser/remote attempt → primary HTTP (Axios or Impit) → Impit & proxy escalation → conditional browser fallback
Phase 2: runExtractionPhase → DOM denoise → metadata (stock/title/image) → price candidates
Phase 3: Validation → success-first challenge handling → retailer maintenance state
Phase 4: handleAutoMapping → active AI provider may generate a retailer config
Phase 5: runConsensusPhase → findPriceConsensus → saved preference → weighted arbitration → OOS guardrails
Phase 6: runVerificationPhase → Optional AI cross-verification of selected price
         runBrowserStockPass → Optional browser run for the stock alone, if it is still unknown
 → Result returned to caller (ProductRefreshService / ProductDiscoveryService)
```

---

## Phase 0 — Session Initialisation

**File:** `backend/src/services/scraper/orchestration/init.ts`

- Loads the `retailer_configs` row by canonical lookup domain (normalised URL/domain lookup, including `www.` and trailing-slash normalisation).
- Loads global AI settings, proxy configuration, and currency/locale hints from `settingsCache`.
- Sets `finalSkipAiExtraction` flag based on config and global settings.

---

## Phase 1 — HTML Acquisition

**Files:** `backend/src/services/scraper/acquisition/`, `backend/src/services/scraper/transport/`

1. **Configured browser attempt** — If `use_browser_scraper=true`, request the remote browser/scraper service first (routing through `use_proxy_browser` if enabled). A retailer configured this way is **not** served over plain HTTP if the request fails: the browser scraper raising an error is a hard failure for that scrape, because quietly serving HTTP to a retailer flagged as needing a browser is how a challenge page gets mistaken for a product page with no price. The one exception is a missing `Browser Scraper URL` — the service is optional, so a retailer flagged for it on an install that has none falls through to step 2 rather than failing every scrape forever. The master switch `browser_scraper_enabled` has the same effect: `getRemoteScraperUrl()` returns nothing while it is off. See [Browser Scraper Switched Off](#browser-scraper-switched-off).
2. **Primary HTTP fetch (Impit or Axios)** — Run when the retailer is *not* configured for the browser scraper (or is, but no `Browser Scraper URL` is set). If `use_impersonated_http=true` and `impit` is available, fetch directly via `impit` (browser TLS/HTTP2/header-order impersonation); otherwise fetch via standard Axios using configured headers, proxy routing (`use_proxy_http` or global `http_proxy_all`), and the retry policy.
3. **Challenge detection, Impit escalation & Smart HTTP Proxy retry** — Detect known bot/challenge pages in returned HTML and selected HTTP errors (including `403`/`406`/`429` responses, escalated as `BotChallengeError` on both transports). If standard Axios is challenged, the scraper automatically retries with `impit` (in the same direct/proxy mode); if `impit` succeeds, it learns `use_impersonated_http = true` so subsequent scrapes skip Axios. That flag is never cleared automatically, so when a learned `impit` transport is itself challenged the scraper retries with Axios in the same mode, learning nothing from it. If direct HTTP (including `impit`) is still challenged and an instance proxy is configured, the scraper retries with `impit` + HTTP Proxy (or Axios + HTTP Proxy if `impit` is unavailable) before escalating to browser rendering; if this succeeds, it learns `use_proxy_http = true` (and `use_impersonated_http = true`) and avoids spawning Chromium.
   For a retailer with no configuration, `impit` counts as a success only when its page has a structured price with a value (JSON-LD, microdata or price meta tags), because `impit` runs no JavaScript and may have been served an empty shell. Without one it learns nothing and step 4 runs. Retailers that already have a configuration are not held to this.
4. **Conditional browser fallback** — If HTTP (including `impit` and proxy retry) encounters a challenge, or `impit` returned a page without a structured price, and there is no existing retailer configuration, use the configured remote scraper or local browser fallback (retrying with `use_proxy_browser` if direct browser is challenged and a proxy is configured). A fallback that **succeeds** teaches the domain `use_browser_scraper` (and optionally `use_proxy_browser`) and `orchestration/maintenance.ts` persists a retailer config; a fallback that produces nothing teaches nothing, so a transient 403 still self-heals on the next scrape. Neither is written on an install with no `Browser Scraper URL`, where there is no browser path to learn. When the trigger was a page without a structured price, `orchestration/index.ts` also extracts that `impit` page: it is used if the browser page has no price, and if both pages give the same prices and stock status the domain learns `use_impersonated_http` instead of the browser. If the browser is missing, fails or is challenged, the `impit` page is returned and nothing is learned.
5. **Page-unavailable & site-maintenance detection** — HTTP 404/410, error/root redirects, soft-404 titles, no-index pages without product evidence, and known error selectors raise `PageNotAvailableError`. HTTP 200 maintenance/outage splash pages (`detectSiteMaintenance` with product-evidence and size guards), maintenance redirects (`/maintenance`, `/site-maintenance`, `/under-maintenance`, `/downtime`, `/service-unavailable`), and HTTP 502/503/504/520–526 responses (after bot-challenge precedence) surface `site_maintenance` (`SiteMaintenanceError` or `maintenanceReason`) and bypass soft-404/auto-mapping. Every path that yields HTML — Axios, `impit`, and either proxy retry — applies the same order: challenge, then maintenance, then soft-404. A maintenance page never teaches a transport flag.
6. **Optional price source** — When the retailer has a `price_source` and the instance has its API key (issue #352), `orchestration/price-source.ts` starts the API call before step 1, alongside acquisition. Its answer never clears a detected challenge.
   - **Page read:** the price joins Phase 5 as one `price-source` candidate. Its stock status is ignored.
   - **Page challenged, a transport error, or no price over HTTP while the browser this shop needs is switched off:** Phases 2–4 learn nothing from it, and Phase 5 runs on that candidate alone, without AI. The result keeps its `unavailableReason`, so the refresh still counts the failure.
   - **Page gone, or under maintenance:** the API's answer is ignored.
   - **`priceSourceOnly`** is set on the result when the API's price won and the user had not picked it (always when the page was not read). Persistence then records the price with `details.price_source`, and neither the anchor nor the preferred method changes. A refresh compares such a price only with others of its kind, and sends no alert when the page was not read.

Generic acquisition errors are returned to the orchestration error path. They do not currently create a product-level exponential backoff counter; normal scheduling continues through `next_check_at` and `refresh_interval`.

> **Scrape Engine tiers (Admin > Retailers):**
> - **Standard HTTP (Auto)** (`use_browser_scraper=false`, `use_impersonated_http=false`): Starts with Axios and automatically escalates to `impit` (and `impit` + HTTP proxy) on bot challenges.
> - **Impersonated HTTP (Impit)** (`use_impersonated_http=true`): Skips Axios and fetches directly with browser TLS/HTTP2/header-order impersonation (`impit`), ideal for SSR sites that only block Node's TLS fingerprint.
> - **Browser Scraper (Chromium)** (`use_browser_scraper=true`): Renders pages in the remote `scraper` Chromium container for React/Vue SPAs, lazy-loaded prices, or interactive JS challenges.
>
> The `Browser Scraper URL` system setting (Admin > System) must point to the running `scraper` container, and **Enable Browser Scraper** must be on, before Browser Scraper takes effect.

> **URL cleaning:** `cleanUrl()` in `urlHelper.ts` strips UTM/affiliate/tracking parameters before lookup and storage. 
> **Known quirk:** The hash-stripping logic uses `.includes(k)` against KEEP_LIST, meaning single-char entries like `'v'` match fragments like `#reviews` — documented in `url-helper.test.ts`. upstream audit issue **U-1**.

---

## Phase 2 — Data Extraction

**Files:** `backend/src/services/scraper/orchestration/extraction.ts`, `backend/src/services/scraper/extractors/`

Runs in this order:

1. **DOM Denoiser** — `denoiseDomForExtraction()` strips `<script>`, `<style>`, `<noscript>`, `<footer>`, `<nav>`, `<header>`, `<aside>` etc. from the Cheerio DOM. Preserves nodes matching any retailer price/stock/name selector to avoid destroying evidence.
2. **Metadata extraction** — Product name, retailer name, image, stock status, and extraction candidates (see Stock Extraction below).
3. **Price candidate collection** — Seven-layer cascade (see Price Extraction below).

### Stock Extraction Order

| # | Method | Confidence | File |
|---|--------|-----------|------|
| 1 | Pre-order price selectors (`pre_order_price_selectors`) | Implicit high | `stock/pre-order.ts` |
| 2 | Custom stock selectors (`stock_selectors`) | 0.95 | `stock/custom.ts` |
| 3 | Schema.org `[itemprop="availability"]` | 0.90 | `stock/schema.ts` |
| 3b | Global system stock selectors | 0.85 | `stock/custom.ts` |
| 4 | Generic phrase matching (`main`, fallback `body`) | 0.50 | `stock/generic.ts` |

Winner = highest-confidence candidate where `value !== 'unknown'`. Supported final statuses are `in_stock`, `out_of_stock`, `pre_order`, `member_only`, `not_available`, and `unknown`. An `unknown` result does not overwrite an existing known product status during persistence.

When the result is `unknown`, extraction also records why: `stock_unrecognised` if schema.org or one of the retailer's own `stock_selectors` returned a value nothing could interpret, or if the page carried only a store or pickup notice (issue #261), otherwise `stock_not_found`. It is stored in `products.unavailable_reason` while the status stays unknown, and the UI explains it to the user (issue #391). These are not scrape failures, so they are not part of `UnavailableReason`.

### Price Extraction Cascade

| # | Method | Confidence | Weight |
|---|--------|-----------|--------|
| 1 | JSON-LD (`extractJsonLdCandidates`) | 0.95 | 2.0 |
| 2 | Deal price selectors | 0.95 | 1.0* |
| 3 | Member price selectors | 0.95 | 1.0* |
| 4 | Pre-order price selectors | 0.95 | 1.0* |
| 5 | Original price selectors | 0.95 | 1.0* |
| 6 | Custom CSS selectors | 0.90 | 1.5 |
| 7 | Generic CSS selectors (capped at 40 candidates) | 0.60 | 0.2 |

\* Deal and pre-order candidates use a priority path in `findPriceConsensus`; they do not participate in the weighted fallback. Member and original candidates are collected separately as metadata and do not become the primary price through this function.

**Retailer rules outrank the global defaults, per price type (issue #159).** For each pass, `extractAllPriceCandidates` uses `retailer_configs.<type>_price_selectors` when that array is non-empty, and the matching `generic_*_selectors` system setting otherwise. The two sets are never evaluated as one pool, and the choice is made by what is **configured**, not by what matched — a retailer that has a Deal/Sale rule owns that price type for that shop, and the defaults never top it up.

The cascade is per type, not per retailer: a retailer configured only for the standard price still gets the global deal, member, pre-order and original defaults.

This matters most on the Deals pass, because a `deal-price` candidate takes strict priority in `findPriceConsensus` over any standard price whatever found it. Merging the sets (the behaviour before this fix) let a seeded default such as `.special-price .price` take that priority away from the retailer's own rules. Because the offending selector was a global default rather than anything on the retailer, editing the retailer's own rules could not remove it.

The trace names the tier that supplied the selectors:

```text
Extract | Deals | Retailer selectors: ["meta[property=\"product:sale_price:amount\"]::attr(content)"]
Extract | Deals | Default selectors: [".price-item--sale", ".special-price .price", ...]
```

JSON-LD is not part of this cascade: it is a structured-data source, always evaluated, and carries weight 2.0 in the weighted fallback.

### Which option of the page is tracked

A page can sell several sizes or configurations (issue #277). `arbitrators/variant-choice.ts` is the only place that decides which one a scrape is about, in this order:

1. **The option the user picked** (`products.variant_id` / `variant_options`). Its price and stock replace the page's before Phase 5, and AI does not get to correct them. It is matched by ID, then by exactly the same option values. If it is not on the page, no price or stock is recorded, and the scrape reports the transient reason `variant_not_found` (`variant_extraction_failed` when no options could be read at all).
2. **The option the tracked URL names** (`extractors/schema-variant.ts`, issue #367).
3. **Neither, and the options have different prices.** Adding a product asks in the Voting Modal. A check keeps to the option that still costs the last recorded price. When none does, it records nothing and reports `variant_choice_needed`.

A page that states only a price range (`AggregateOffer` with `lowPrice` and `highPrice`) is not treated as undecided during a check: its low end is tracked, as before. A price from the retailer's own selector is not questioned either.

Options come from `extractors/variants/`, by the retailer's `variant_config` or from Schema.org. They use the same JSON-LD, price and availability parsers as the rest of Phase 2.

`products.variant_changed_at` marks when the tracked option or URL last changed. A refresh never compares a price with one recorded before it, and a scrape that was overtaken by such a change is dropped.

---

## Phase 3 — Bot/Maintenance Validation

**Files:** `backend/src/services/scraper/orchestration/index.ts`, `backend/src/services/scraper/orchestration/maintenance.ts`

- Checks the acquisition challenge and site-maintenance results after extraction.
- **Success-first logic:** If extraction produced price candidates despite a challenge or maintenance signal, the signal is ignored for that scrape.
- If a maintenance signal remains with no price candidates, metadata/stock extracted from the splash page is discarded (`stockStatus = 'unknown'`), retailer maintenance/auto-mapping/consensus/AI verification are skipped, and the scrape records transient `unavailableReason = 'site_maintenance'` (so monitoring is never paused).
- Otherwise, if an unresolved bot challenge remains, extracted splash metadata/stock is discarded, Phases 4–6 are skipped, and the retailer configuration is flagged as `BLOCKED` when a configured retailer is affected.
- A page-unavailable error is handled by the top-level orchestration and becomes `stockStatus = not_available`; it does not pass through retailer maintenance handling.

---

## Phase 4 — AI Auto-Mapping

**File:** `backend/src/services/scraper/orchestration/maintenance.ts`

Triggers only when all of these are true:

- no retailer config exists, or the config is considered a shell config;
- there is no active acquisition challenge;
- the result is not definitively unavailable;
- no standard price was resolved; and
- `ai_auto_mapping_enabled = true`.

1. **DOM Pruner** — `cleanHtml()` strips boilerplate to fit within the lightweight AI context window (typically ≤50 KB).
2. **Config Generation** — Sends pruned HTML + meta tags to the active AI provider (`RETAILER_GENERATION_PROMPT`).
3. **Config Save** — Saves generated CSS selectors to `retailer_configs`.
4. **Re-Scrape** — Full extraction re-runs with the new config.

> The shell-config test checks every selector category (issue #167). A retailer config is only considered a shell if standard, deal, member, pre-order, original price selectors, name, image, stock selectors, and the JSON-LD price key are all empty.

---

## Phase 5 — Price Consensus & OOS Guardrails

**Files:** `backend/src/services/scraper/arbitrators/consensus.ts`, `backend/src/services/scraper/arbitrators/preference.ts`, `backend/src/services/scraper/orchestration/consensus.ts`

### Consensus Algorithm

`findPriceConsensus(candidates)` uses a **priority-plus-weighted** approach. It is important to distinguish a selected candidate from a corroborated consensus: the weighted phase can accept a single sufficiently weighted source.

**Stage A — Separate price types and priority paths:**

1. Member prices (`member-price`) are grouped separately and the largest approximate-price group is retained as `memberPrice`.
2. Original prices (`original-price`) are grouped separately and the largest approximate-price group is retained as `originalPrice`.
3. If any deal-price candidate exists, the largest deal-price group is selected as the primary price and the weighted fallback is skipped.
4. Otherwise, if any pre-order-price candidate exists, the largest pre-order-price group is selected as the primary price and the weighted fallback is skipped.
5. Member/original ties are not currently surfaced as ambiguity, and deal/pre-order selection does not require two agreeing candidates. These are known follow-up issues.

**Stage B — Weighted fallback:**

Standard candidates are grouped by approximate numeric price. Each distinct source key (`method + selector`) contributes its method weight once to the group. Repeated candidates from the same source do not increase the score. The highest-scoring group wins.

The candidate `confidence` value is not multiplied into this score and is not used to break weighted ties.

Weights:

| Method | Weight |
|--------|--------|
| `expert-*` | 5.0 |
| `custom-regex` | 2.6 |
| `custom-css` | 2.5 |
| `json-ld` | 2.0 |
| `price-source` | 2.0 |
| `generic-css` | 0.2 |
| All others | 1.0 |

`custom-css` and `custom-regex` were raised above `json-ld` in #308 (finding 1). `price-source` is the optional per-retailer price API (issue #352, see [Optional Price Sources](../admin/price_sources.md)): level with JSON-LD, so it can reach consensus alone when the page yields nothing but is outvoted by a retailer's own rule.

If the top two groups have effectively equal scores, `hasConsensus` is false and arbitration may be attempted. The no-AI/no-anchor fallback then sorts by candidate confidence and chooses the lowest price when confidence is tied. This remains a known issue; it is not a median or anchor-aware tie-breaker.

Price grouping currently uses a 5% relative tolerance, compares candidates against the first candidate in each group, and does not include currency in the grouping key. Grouping can therefore depend on candidate order and can combine equal numeric prices expressed in different currencies.

### The Saved Extraction Preference

`findPriceConsensus` answers from the page alone. `runConsensusPhase` then gives the product's own history a say: `products.preferred_extraction_method` records the method behind the candidate a user picked in the Voting Modal, and the refresh path passes it down as `preferredMethod` (issue #159).

`selectPreferredCandidate` (`arbitrators/preference.ts`) looks for candidates on *this* scrape carrying that method, groups them by approximate price and returns the largest group's representative — the same rule the deal-price and pre-order-price priority paths use. When it returns one, that candidate becomes the standard price and arbitration is skipped.

It is a preference, not a pin:

| Stored value | This scrape | Result |
|---|---|---|
| absent, null or blank | — | Nothing changes. Identical to no preference at all. |
| a method with candidates | matched | That candidate wins, over a deal-price strict priority if need be. |
| a method with no candidates | no match | Trace records it; normal consensus/arbitration decides. A stale preference never leaves a product priceless. |
| `member-price` / `original-price` | any | Refused and traced. A secondary price type may not stand in as the standard price (issue #167). |
| a method no scrape reproduces (`manual`) | no match | Falls through as an unmatched preference. |

The preference **selects**; it does not **vouch**. It runs before the OOS guardrails below, and the guardrails judge the preferred candidate on its own merits — a preference for `generic-css` is still nullified while out of stock, and corroboration is read from the preferred group's sources, not from the group consensus had settled on.

The preference also composes with the retailer-over-defaults cascade rather than competing with it: extraction decides which selectors were allowed to produce candidates, and the preference chooses among what they produced. It cannot resurrect a selector the cascade excluded.

The trace names the decision:

```text
Consensus | Preference | Saved choice honoured: 812.32 via custom-css (.e4y-current .amount) (1/1 candidates of that method agreed)
Consensus | Preference | Overrides 762.5 via deal-price, which would otherwise have won consensus
Consensus | Preference | Saved choice json-ld matched no candidate this scrape; falling back to normal arbitration
```

There is no separate staleness counter for the preference, and it is never cleared on a timer. It does not need one: `ProductPersistenceService` rewrites the column with `selectedMethod` every time it records a price, so the first scrape where the preferred method yields nothing and a different method produces a *different* price replaces the preference in place. A preference that survives that is inert by construction — it only ever applies when it matches a candidate.

### OOS Guardrails (`runConsensusPhase`)

After `findPriceConsensus` resolves a price, additional checks apply **only when the product is out of stock:**

| Check | Condition | Action |
|-------|-----------|--------|
| Single-source isolation | Only 1 JSON-LD candidate, no corroboration | Nullify price, `needsReview = true` |
| Low-confidence generic | Score < 0.85 and method is generic | Nullify price, `needsReview = true` |
| Anchor drift | Price < 50% or > 250% of anchor (last known price) | Nullify price, `needsReview = true` |

The drift guard detects extreme movement in both directions (`price < anchor * 0.5` or `price > anchor * 2.5`). Corroboration metadata is produced by the deterministic consensus phase and is not fully recalculated if AI or anchor arbitration selects a different candidate; see audit item **O-8**.

Additionally, an **RRP sanity guardrail** validates `originalPrice` against the resolved standard price: if `originalPrice < standardPrice` or `originalPrice > standardPrice * 10`, the original price is discarded to prevent generic strikethrough/was-price selectors from polluting price history (issue #55).

`highConfidenceMethods` whitelist (retains an out-of-stock price) includes `json-ld`, `custom-css`, `custom-regex`, `deal-price`, `member-price`, `pre-order-price`, `expert-ai`, `ai-extraction`, `manual-selector`, and `ai`, plus any `expert-*` prefix.

---

## Phase 6 — AI Verification

**File:** `backend/src/services/scraper/orchestration/verification.ts`

If a price was resolved, HTML and a user ID are available, no prior AI status exists, and verification has not been skipped:

- Sends the resolved price candidate + denoised HTML to the active AI provider for cross-check.
- If the AI disagrees → `needsReview = true`, `aiStatus = 'corrected'`.
- If the AI agrees → `aiStatus = 'verified'`.

---

## Browser Try While Adding

**File:** `backend/src/services/scraper/orchestration/browser-render.ts`

A page built by JavaScript has no price over HTTP and causes no block, so nothing in Phase 1 asks the browser for it (issue #306). While a product is being added (`isAdding`), `renderForPrice()` does so after Phase 2, at most once.

**It runs when** the retailer has no configuration, HTTP returned a page with no price candidate and no out-of-stock or pre-order status, the HTML looks client-rendered (`looksClientRendered`, shared with the stock pass), Phase 1 has not asked the browser already, a `Browser Scraper URL` is set and switched on, and `retailer_updates_disabled` is not `true`. Scheduled checks, re-scans, the Live Tester and the debug extractor never do.

- **Leftover configurations:** a failed add can leave a `retailer_configs` row behind. While adding, a row without products and without `admin_managed` is ignored unless it already uses the browser (`isLeftover`).
- **The right page:** `isRequestedPage()` compares the canonical or `og:url` address with the one asked for. If the page states no usable address, the product's name must appear in the URL, or the price must come from structured data. Consent screens, home pages and other products are rejected.
- **What is used:** if a price is found, the browser's page replaces the HTTP page for the rest of the pipeline. Otherwise the HTTP result stays.
- **What is learned:** `use_browser_scraper`, and only once a final price is settled or the user is asked to choose a variant.
- **No second call:** the browser pass for stock does not run in an add that has already asked the browser.
- **Existing configurations** are never changed. `result.browserRender` records the outcome, and `services/domain/product/add/failure-message.ts` turns it into an error for an admin or another user.

---

## Browser Scraper Switched Off

While `browser_scraper_enabled` is `false`, a retailer with `use_browser_scraper` is read over plain HTTP. If HTTP gives a price, it is used. If not, `discardUnreadPage()` sets the result to `unknown` with the reason `browser_scraper_disabled`, whatever HTTP said (a 404, a block, "out of stock"), so the stored price and stock stay. Maintenance and auto-mapping are skipped, and a re-map is refused with `409`, so the retailer learns nothing from pages it cannot be read from.

---

## Browser Pass for Stock

**File:** `backend/src/services/scraper/orchestration/browser-stock.ts`

Some storefronts send the price in their HTML and add the stock with JavaScript (issue #391). `use_browser_scraper` would fetch every check of such a retailer with Chromium. Instead, after Phase 6, `runBrowserStockPass()` can ask the browser scraper for the stock alone. It fills in `stockStatus` and changes nothing else: not the price, name, image or learned transport flags.

**It runs when** the page was read over HTTP, the stock is still `unknown`, a `Browser Scraper URL` is set, the retailer does not use the browser scraper anyway, and `retailer_configs.browser_stock_mode` is `learned` or `on`. Only product checks, adding a product and re-scans can trigger it. The Live Tester and the debug extractor never do.

- **Learning** happens only on a retailer's first scrape or a re-map, with a price found, no stock signal at all, and HTML that looks client-rendered (`looksClientRendered`). The mode becomes `learned` only if that pass finds a status.
- **Gap:** `BROWSER_STOCK_MIN_GAP_MS` (6 hours) per listing, from `products.browser_stock_checked_at`. Checks the user asks for ignore it. The pass is part of its listing's check, so the scheduler's spacing per retailer applies after it.
- **Evidence:** JSON-LD, microdata, the retailer's own `stock_selectors` and pre-order price selectors, or an active buy button. Generic phrases and the global stock selectors do not count. A buy button alone does not turn a known "out of stock" into "in stock", because some shops keep it working on sold-out products.
- **The right page:** the product's name or its JSON-LD price must match what HTTP read. A consent screen or a home page is therefore not evidence of anything.
- **Chosen variants:** only that variant's own status is used, never the page's.

| Pass | Stored stock | Counts towards turning it off |
|---|---|---|
| Status found | Updated | No, resets the count |
| Skipped because of the gap | Kept | No |
| Outage, challenge, maintenance, other page, variant not identified | Kept | No |
| Product page without clear stock | Kept | Yes, if the mode is `learned` |

After `BROWSER_STOCK_MAX_MISSES` (3) counted passes in a row at a retailer, a `learned` mode is cleared. `on` and `off` are an admin's and never change. `products.stock_from_browser` marks a status that came from a pass. When the retailer no longer uses passes, nothing keeps such a status up to date, so the listing's next check that finds no stock over HTTP sets it back to `unknown`. This is the one case where `unknown` replaces a known status.

---

## Voting Modal Flow

When `needsReview = true`, the API response includes a `PriceReviewResponse` blob:

```
POST /api/products (new product add)
 └─ productDiscoveryService.initiateProductDiscovery()
 └─ if needsReview=true → returns PriceReviewResponse (no product row is written yet)
 └─ Frontend shows PriceSelectionModal
 └─ User confirms → POST /api/products (with selectedPrice + selectedMethod)

POST /api/products/:id/scan (re-scan existing product)
 └─ productRescanService.scanProduct()
 └─ ALWAYS returns PriceReviewResponse + full voting blob
 └─ Frontend shows PriceSelectionModal
 └─ User confirms → POST /api/products/:id/confirm
 └─ confirmation.ts → saveScrapeResult('manual-confirm')
 → runAutoRetailerConfig() → may promote selector to priority 0 in DB
 → productRepository.update({ needs_price_review: false, ai_status: 'confirmed' })
```

The confirmation also writes `products.preferred_extraction_method` (through `saveScrapeResult` → `updateExtractionMethod`), which the next refresh honours. Selector promotion and the preference do different jobs: promotion changes what the *retailer* extracts, while the preference decides which of this *product's* candidates wins. Both are needed, because a selector promoted to index 0 still produces an ordinary candidate that a deal-price priority path or a heavier-weighted source can outrank. See [The Saved Extraction Preference](#the-saved-extraction-preference).

### Candidate Enrichment

Before returning to the client, `memberPrice` and `originalPrice` top-level fields are injected as typed `PriceCandidate` entries into `priceCandidates[]`:

- `method: 'member-price'`, `context: 'Member / loyalty price'`
- `method: 'original-price'`, `context: 'Original / RRP price'`

This gives the frontend a unified candidate list for the modal's tab-based pill UI.

---

## Scheduler & Refresh Monitoring

**Files:** `backend/src/services/domain/product/ProductRefreshService.ts`, `backend/src/services/scheduler/tasks/PriceCheckTask.ts`

- The scheduler finds products due by `next_check_at`, skips paused products, and refreshes up to three products concurrently (`pLimit(3)`).
- **Per-retailer domain pacing (issue #67):** Requests are interleaved by retailer, and tasks to the same domain are serialised with a minimum 30s gap plus 0–15s jitter (`DOMAIN_GAP_MS = 30_000`, `DOMAIN_GAP_JITTER_MS = 15_000`). This spaces requests per retailer to avoid bot walls while allowing distinct retailers to run concurrently.
- Each refresh calls `scrapeProductWithVoting()` and then `saveScrapeResult('refresh')`, which can update metadata, stock history, price history, selector learning, review state, and the next scheduled check.
- Price notifications are evaluated after persistence. The current event types include price drops, target-price hits, price announcements for pre-orders, back-in-stock transitions, product-unavailable alerts, and product restoration notices.
- A `not_available` result is debounced using three consecutive page-gone results (`PAGE_GONE_THRESHOLD = 3`) before the product is marked unavailable, automatically paused (`checking_paused = true, auto_paused = true`), and notified. Before the threshold, the previous stock status is retained.
- Transient transport failures (network timeouts, DNS errors, connection resets) do not pause the product; they are tracked separately and notify the user once if 6 consecutive failures occur (`SITE_FAILURE_NOTIFY_THRESHOLD = 6`).
- An auto-paused product whose page becomes available again during a refresh is unpaused (`checking_paused = false, auto_paused = false`) and triggers a "product restored" notification. A user-initiated manual pause is preserved.
- On `needsReview = true` from refresh, `products.needs_price_review = true` is written to the database so the product can surface in the review queue.

### Product state transitions

The scraper result and the product monitoring state are separate concerns:

| Scrape result | Product effect |
|---|---|
| `in_stock`, `out_of_stock`, `pre_order`, or `member_only` | Persist a stock transition if it differs from the previous status; evaluate relevant notifications. |
| `unknown` | Preserve a previously known stock status rather than treating uncertainty as a real observation. One exception: a status from a [browser pass](#browser-pass-for-stock) at a retailer that no longer uses them. |
| `not_available` below the page-gone threshold | Increment the page-gone streak and retain the previous status. |
| `not_available` at the threshold (3 consecutive) | Persist unavailable status, auto-pause checking, and notify the user. |
| Transient transport error (streak of 6) | Retain stock status; notify user of unreachable retailer without pausing. |
| Available result after an auto-paused product is refreshed | Clear the auto-pause, resume monitoring, and send a restored notification. (Manual pauses are kept.) |

---

## Auto-Config Learning Loop

After persistence of a scrape result (or user confirmation via the Voting Modal), `runAutoRetailerConfig()` may update `retailer_configs`:

1. **`resolveWinningSelector()`** — Finds the candidate whose price matches the saved price and whose method is in the allowed whitelist (`custom-css`, `deal-price`, `member-price`, `pre-order-price`, `original-price`, `custom-regex`).
2. **Selector promotion** — Winning selector is `unshift`ed to index 0 of the relevant selector array in `retailer_configs`.
3. **Staleness tracking** — `selector_metadata.selectors[selector]` is updated: `match_count++`, `consecutive_failures = 0`, `last_matched_at = now()`. Other custom selectors in the array receive `consecutive_failures++`.
4. **Score-based eviction** — If any selector array exceeds 10 entries, the lowest-scoring selectors are evicted. Score = `match_count - (consecutive_failures × 2)`.
5. **Generic selector cleaning** — `cleanSelectorArray()` removes any generic/global selectors that are now in the domain-specific array to prevent redundancy.
6. **Cache invalidation** — `configCache.invalidate(domain)` fires after the DB upsert commits.

The persistence service passes its active transaction client into this operation. The cache is invalidated after the persistence transaction commits.

---

## Key Data Stores

| Table | Purpose |
|-------|---------|
| `items` | Canonical product tracked by the user: holds alert settings (`target_price`, `price_drop_threshold`, `notify_back_in_stock`) and user display fields |
| `products` | Retailer listing row: URL, schedule, `needs_price_review`, `checking_paused`, `auto_paused`, `ai_status` |
| `price_history` | Change-based history for standard, member, and original prices per product |
| `stock_status_history` | Append-only log of all stock status changes |
| `retailer_configs` | Domain-keyed scraping configs: selectors, `selector_metadata`, booleans |
| `system_logs` | Structured scrape/notification logs (14-day retention) |
| `exchange_rates` | Daily FX rates updated at 4 AM via cron |

## Product lifecycle boundaries

The scrape engine is reused by several entry points:

- product discovery when a new URL is submitted;
- manual rescan of an existing product;
- confirmation of a candidate from the voting modal;
- scheduled product refresh;
- administrative or diagnostic test runs.

Only the discovery and refresh paths automatically proceed into product persistence. A discovery or rescan result that requires review is returned to the frontend without being persisted until the user confirms a candidate. Scheduled refreshes can persist a result while also setting `needs_price_review` for later review.

## Notifications

Notifications are side effects of persisted product state and price comparisons, not part of the extraction engine itself. The refresh service evaluates six core lifecycle notification events:

- price drops (when `price_drop_threshold` is exceeded);
- target-price hits (when price drops to or below `target_price`);
- back-in-stock transitions from `out_of_stock`, `pre_order`, `not_available`, or `member_only` to `in_stock` (when `notify_back_in_stock` is enabled);
- price announcements when a pre-order product receives its first price;
- product-unavailable alerts after three consecutive page-gone results (with automatic pause); and
- product-restored alerts when an auto-paused product becomes available again and monitoring resumes.

In addition, transient transport failures (network/DNS/timeout errors) alert after six consecutive failures (`SITE_FAILURE_NOTIFY_THRESHOLD = 6`) without pausing the product.

The event payload, delivery-provider behaviour, and frontend presentation are documented separately because one persisted event can fan out to multiple notification channels.

---

## Version History & Pipeline Evolution

PriceStalker's scrape engine and monitoring pipeline evolved across several major versions:

* **[v2.2.0](../../CHANGELOG.md#220-beta1---2026-10-11)**:
  - **Canonical Items Architecture**: Alert settings (`target_price`, `price_drop_threshold`, `notify_back_in_stock`) moved to `items`, decoupling user alerts from individual store listings on `products` (migration 020, issue #143).
  - **Saved Extraction Preference**: Honoured on refresh via `preferred_extraction_method` to prevent repeated re-extraction drift (issue #159).
  - **Retailer Rules Outranking Defaults**: Retailer-specific selectors take strict priority over global defaults per price type (issue #159).
  - **Secondary Price Isolation**: Member and original price candidates are isolated as secondary metadata and barred from winning as standard price (issue #167).
  - **Bounded Extraction**: Custom and generic CSS evaluations bounded to 40 candidates each to avoid flooding consensus (issue #169).
  - **Bidirectional Drift Guard**: Out-of-stock drift check detects both extreme drops (<50%) and extreme spikes (>250%) against the anchor price.
  - **Scheduler Retailer Pacing**: Requests to the same shop spaced by 30s + jitter (`DOMAIN_GAP_MS = 30_000`, issue #67) to prevent bot walls.
  - **Restored Notifications**: Product restoration announced when an auto-paused product comes back online.

* **[v2.1.0](../../CHANGELOG.md#210-beta1---2026-08-31)**:
  - **Stealth Remote Browser**: Remote Patchright container (`use_browser_scraper`, headful Xvfb by default) added for JS-heavy sites and bot-protected retailers.
  - **Voting Modal & Human Review**: Ambiguous or uncorroborated prices surface in the frontend `PriceSelectionModal` (`needsReview = true`).
  - **Automated Selector Learning**: `runAutoRetailerConfig()` promotes winning selectors to index 0 with staleness scoring and eviction.
  - **AI Auto-Mapping**: Phase 4 generates retailer selector configurations from DOM evidence for shell domains.
  - **Lifecycle Diagrams**: Graphviz overview and 8 detailed stage flowcharts published.

* **[v2.0.0](../../CHANGELOG.md#200---2026-08-31)**:
  - Complete architectural rewrite from Python monolith to TypeScript/Node.js, Express, Cheerio, and PostgreSQL.
  - Introduced the seven-phase scrape pipeline (Phases 0–6) and consensus weighting system.

* **v1.x (Legacy)**:
  - Monolithic single-pass scraper with SQLite storage; lacked consensus arbitration, browser scraper containers, and voting review.

---

## Related Documentation

- [SELECTORS.md](SELECTORS.md) — Selector format reference (CSS, Scrapy `::attr`, regex `~pattern~`, modifiers)
- [DEVELOPER_GUIDE.md](DEVELOPER_GUIDE.md) — Developer setup, Vitest suites, and local execution workflows
- [DATABASE.md](DATABASE.md) — Database schema, migration mechanics, and backup procedures
- [Upstream Scraping Audit](../audit/upstream_scraping_consensus_audit.md) — Consensus audit register and known scraper behavior

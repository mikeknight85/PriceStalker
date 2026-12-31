# Browser Scraper Guide

PriceStalker scrapes most retailers in-process using lightweight HTTP (`axios` + `cheerio`). The optional **Browser Scraper** (`scraper` container) runs a pooled Chromium service for sites that require JavaScript execution or sit behind strict CDN/bot protection (such as Cloudflare, Imperva, or Kasada).

---

## When You Need It

Enable the browser scraper when a retailer:
- Renders prices dynamically via JavaScript (SPAs, hydration delays).
- Blocks plain HTTP requests with bot-challenge interstitials (Cloudflare Turnstile, Imperva/Incapsula, Kasada, Akamai).
- Requires full browser TLS/HTTP2 and header parity.

For standard HTML, Shopify JSON, or Schema.org sites, leave **Scrape Engine** on **Standard HTTP (Auto)** — plain HTTP completes in ~1–2s with minimal RAM.

---

## Quick Setup

1. **Start the scraper profile** (the [Swarm stack](swarm.md) already includes it):
   ```bash
   docker compose --profile scraper up -d
   ```
2. **Point the backend at it** in **Admin → System → Network & Integration**:
   - Leave **Enable Browser Scraper** (`browser_scraper_enabled`) on.
   - Set **Browser Scraper URL** (`remote_scraper_url`) to `http://scraper:5100/scrape` (for Docker Compose/Swarm on the same network).
   - Click **Test**. It shows **Connected** or **Unreachable** with the reason, for the URL in the field, before you save it.
3. **Enable per retailer** in **Admin → Retailers**:
   - Set **Scrape Engine** to **Browser Scraper (Chromium)** (`use_browser_scraper`) for domains that need it. This applies to all products of that shop.
   - New retailers can get this setting by themselves, see [Adding a product from a new shop](#adding-a-product-from-a-new-shop).

---

## Adding a Product from a New Shop

For a retailer PriceStalker does not know yet, it can use the browser by itself:

- **The shop blocks plain HTTP:** the browser is tried after the other ways to
  fetch the page.
- **The page has no price and looks like a JavaScript app:** the browser opens it
  once. The retailer is set to **Browser Scraper (Chromium)** only if a price is
  found on that product's page. A cookie notice, a bot check or the home page
  does not count.

A retailer that is already in **Admin → Retailers** is not changed, because the
setting affects all of its products. The error names the setting to change, and
administrators get a link to that retailer.

A product that is sold out, or not sold in the server's region, often shows no
price in the browser either and cannot be added this way.

**Disable Auto Retailer Updates** (**Admin → System**) also turns off the attempt
for pages without a price.

---

## Switching It Off

**Enable Browser Scraper** (**Admin → System → Network & Integration**) turns the
browser off for the whole system and keeps the URL. While it is off:

- Nothing calls the scraper service, including **Stock from Browser** and the
  attempt after a block.
- Retailers set to **Browser Scraper (Chromium)** are read over plain HTTP. If
  that finds no price, the last price and stock stay and the product says that the
  Browser Scraper is switched off. **Admin → Retailers** marks these retailers.
- A stock status that came from **Stock from Browser** goes back to "Stock
  unknown" at the next check.
- Re-mapping a retailer that is set to the browser is refused, because plain HTTP
  would teach it the wrong rules.

---

## Stock from Browser

Some shops send the price in their HTML but add the stock with JavaScript, so
their stores stay on "Stock unknown". **Stock from Browser** (**Admin → Retailers
→ Page acquisition**) lets the browser scraper read the stock while HTTP still
reads the price, name and image.

| Setting | Meaning |
|---|---|
| **Automatic** | Off until needed. When a retailer is scraped for the first time or re-mapped, its page looks like a JavaScript app and no stock is found, PriceStalker tries the browser once. It turns the setting on only if that run finds a clear status. |
| **Always on** | You decided to use it. PriceStalker never turns it off. |
| **Never** | You decided against it. PriceStalker never turns it on. |

- **For retailers you already have**, set it to **Always on**, or use **Re-run
  Auto-Map** or **Re-map on Next Scrape** to let Automatic try.
- **How often:** only when HTTP shows no stock, and at most every 6 hours per
  store. Refreshing a product yourself ignores that limit.
- **What counts:** structured data (Schema.org), your own stock selectors, or a
  working buy button. Wording found somewhere on the page does not, so some shops
  stay on "Stock unknown". A stock selector helps there.
- **When the browser scraper is down or blocked**, the last known stock stays.
- **When it stops working:** after three runs in a row that loaded the product
  page but found no stock, Automatic turns itself off. The stores show "Stock
  unknown" again from their next check.
- It has no effect on retailers set to **Browser Scraper (Chromium)**.

---

## Anti-Bot & Session Features

The `scraper` service (`scraper/`) is built around `patchright-core` and `@ghostery/adblocker-playwright`:
- **Headful Chromium under Xvfb (default):** `BROWSER_HEADLESS=false` runs real headful Chromium against an internal `Xvfb` virtual display to avoid headless-detection walls.
- **Warm session pooling:** Reuses browser sessions across requests (up to `MAX_SCRAPES_PER_BROWSER`, default `50`) instead of cold-booting Chromium on every scrape.
- **Cold-origin warm-up:** When a challenge or soft-block wall is detected, automatically warms up the site's origin before retrying the target URL.
- **Cloudflare clearance caching:** Caches `cf_clearance` cookies per origin/session.
- **Challenge detection:** Recognizes Cloudflare Turnstile, Imperva/Incapsula, Kasada, and soft-block interstitials with size-gated checks so full product pages are not misclassified.
- **Identity & adblocking:** Uses native Chromium identity when no custom `user_agent` is set (or CDP Client Hints parity when one is), normalizes `Accept-Language`, and runs `@ghostery/adblocker-playwright` with `blockTrackers: false` so anti-bot verification scripts can still complete.
- **Decoupled proxy routing:** Configure `use_proxy_http` and `use_proxy_browser` independently per retailer in **Admin → Retailers** (e.g., direct Axios on residential IP while routing browser sessions through a proxy, or vice versa).

---

## Memory & Tuning

Set these `SCRAPER_`-prefixed variables in your `.env`, or in `deploy/.env` for [Swarm](swarm.md) (both map them into the container):

| Host `.env` Variable | Container Variable | Default | Notes |
|---|---|---|---|
| `SCRAPER_MAX_BROWSERS` | `MAX_BROWSERS` | `3` | Max concurrent Chromium processes. Lower to `1` on a 1–2 GB VPS. |
| `SCRAPER_MAX_PAGES` | `MAX_PAGES_PER_BROWSER` | `4` | Max concurrent tabs per browser process. |
| `SCRAPER_MAX_SCRAPES` | `MAX_SCRAPES_PER_BROWSER` | `50` | Scrapes before recycling a browser to reclaim memory. |
| `SCRAPER_IDLE_TIMEOUT_MS` | `IDLE_TIMEOUT_MS` | `300000` | Idle timeout (ms) before closing unused browsers. |
| `SCRAPER_BROWSER_HEADLESS` | `BROWSER_HEADLESS` | `false` | Set `true` for headless mode (lower RAM/CPU, weaker against strict bot walls). |
| `SCRAPER_ENABLE_ADBLOCKER` | `ENABLE_ADBLOCKER` | `true` | Set `false` if adblocking interferes with page rendering. |

See [Environment Variables](../developer/ENVIRONMENT_VARIABLES.md#browser-scraper-configuration) for the full variable reference.

---

## Troubleshooting

- **Check service health:** **Test** in **Admin → System → Network & Integration**, `GET /health` on port `5100` inside the Docker network (or `docker compose logs -f scraper`).
- **503 "All browser instances at capacity":** All `MAX_BROWSERS` slots are busy; either raise `SCRAPER_MAX_BROWSERS` (if RAM allows) or stagger product check intervals.
- **Retailer fails instead of falling back to HTTP:** Intentional — a retailer with `use_browser_scraper=true` fails rather than quietly falling back to HTTP, so a blocked HTTP response is never mistaken for an out-of-stock or missing price.
- **Deeper pipeline details:** See [Scraper Lifecycle Guide](../developer/SCRAPER_LIFECYCLE.md).

# Optional Price Sources

A price source is a third-party API that answers "what does this listing cost now" without PriceStalker reading the retailer's page. It is **off by default**, set **per retailer**, and needs an API key. A retailer without a source, or a source without a key, scrapes exactly as before.

Two sources are available (issue #352):

| Source | Retailer | What it reads | Key from |
| :--- | :--- | :--- | :--- |
| **Asin** | Amazon (`.com`, `.co.uk`, `.de`, `.fr`, `.it`, `.es`, `.ca`, `.co.jp`, `.com.br`, `.com.mx`, `.in`) | The offers on an ASIN: Amazon's own price, kept apart from marketplace sellers | [asin.dev](https://www.asin.dev) |
| **Waltrack** | Walmart (`walmart.com`) | The item's price, stock, title and image from its latest check | [waltrack.dev](https://www.waltrack.dev) |

---

## Setting one up

1. Open **Admin → Retailers**, edit the retailer (for example `amazon.com`) and expand **Page acquisition**.
2. Under **Price Source (optional)**, pick the source.
3. Paste the API key and press **Save key**. The key is saved at once and is instance-wide: every retailer that uses the same source shares it. It is never shown again; the field only says whether one is set. **Remove** deletes it.
4. Press **Save** on the retailer to store the choice of source.

Each Amazon store is its own retailer in PriceStalker, so `amazon.com` and `amazon.de` are enabled separately.

---

## How the answer is used

The source never decides the price on its own. On each scrape of a retailer with a source:

1. The API call runs **alongside** the page fetch.
2. Its price joins the page's candidates as one more candidate, method `price-source` (shown as **Price API** in the Voting Modal), with a consensus weight of **2.0**: level with JSON-LD, above generic selectors, below the retailer's own rules (`custom-css` 2.5, `custom-regex` 2.6). When it agrees with the page it corroborates it; when it disagrees with a retailer rule the rule wins; a tie with JSON-LD goes to arbitration as any tie does.
3. Deal and pre-order prices keep their strict priority, a saved Voting Modal choice is honoured as usual (including choosing the Price API candidate), and the **out-of-stock guardrails still apply**: `price-source` is not a high-confidence method, so a page that says out of stock nullifies it and asks for review.
4. Its stock status is used only when the page did not determine one; its title and image fill only what the page did not provide.
5. **Fallback:** when the page cannot be fetched at all (timeout, connection refused, browser scraper failure), the scrape continues with the source's candidate alone, through the same consensus phase. A page that is gone (404/410, soft 404) stays `not_available` whatever the source says. A bot challenge is still recorded against the retailer, even when the source supplies the price.

Quotes older than 48 hours are dropped. Every step appears in the scrape trace under `Price Source | ...`.

---

## Cost and side effects

- **Asin** calls `POST /offers` for the ASIN. That costs one credit per call, unless the same ASIN was read by anyone in the last three hours, in which case the stored read is returned free. The number of calls follows the product's check interval.
- **Waltrack** has no call that reads Walmart on demand without tracking the item. PriceStalker therefore adds the item to the key's Waltrack watchlist (`POST /products`, which returns the item unchanged when it is already tracked). The watchlist entry takes one product slot and is checked daily by Waltrack, about 30 credits a month. When PriceStalker creates the entry, it turns the entry's drop alert off, since PriceStalker sends its own notifications. The price PriceStalker receives is Waltrack's latest check, at most a day old.

Both services have a free plan (50 products checked daily, 200 API requests a month) and paid plans for heavier use.

---

## API

The keys are write-only over the API, like the OIDC client secret:

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/admin/price-sources` | The registered sources, each with `has_api_key`. Never the key. |
| `PUT` | `/api/admin/price-sources/:id` | Body `{ "api_key": ... }`: a string sets it, `null` or `""` removes it, an absent field leaves it as is. |
| `POST` | `/api/admin/retailers` | `price_source`: a source id, or `null` for none. An unknown id is refused with 400. |

The keys are stored in `system_settings` as `price_source_<id>_api_key` and filtered out of `GET /api/admin/settings`. Migration 034 adds `retailer_configs.price_source`; rolling it back drops the column and deletes the saved keys.

---

## Adding a source

Sources follow the same provider pattern as the AI and notification providers: implement `PriceSourceProvider` (`backend/src/services/scraper/sources/types.ts`) in a new file under `sources/providers/` and add one entry to `sources/registry.ts`. Tests use faked HTTP (`vi.mock('axios')`); see `backend/tests/unit/price-source-providers.test.ts`.

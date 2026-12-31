# Optional Price Sources

A price source is a third-party API that answers "what does this listing cost now" without PriceStalker reading the retailer's page. It is **off by default**, set **per retailer**, and needs an API key. A retailer without a source, or a source without a key, scrapes exactly as before.

One source is available (issue #352):

| Source | Retailer | What is used | Key from |
| :--- | :--- | :--- | :--- |
| **Asin** | Amazon (`.com`, `.co.uk`, `.de`, `.fr`, `.it`, `.es`, `.ca`, `.co.jp`, `.com.br`, `.com.mx`, `.in`) | The price of Amazon's own offer | [asin.dev](https://www.asin.dev) |

---

## What is shared

On every check, the ASIN and the Amazon store of each tracked product of that retailer are sent to asin.dev, under the account the API key belongs to. The service can therefore tell which products that account follows. Nothing else is sent: no user name, price, target or page content. The same notice is shown next to the picker.

---

## Setting one up

1. Open **Admin → Retailers**, edit the retailer (for example `amazon.com`) and expand **Page acquisition**.
2. Under **Price Source (optional)**, pick the source.
3. Paste the API key and press **Save key**. The key is saved at once and is instance-wide: every retailer that uses the same source shares it. It is never shown again; the field only says whether one is set. **Remove** deletes it.
4. Press **Save** on the retailer to store the choice of source.

Each Amazon store is its own retailer in PriceStalker, so `amazon.com` and `amazon.de` are enabled separately.

---

## Which price is used

Only the offer sold by **Amazon itself**. When Amazon does not sell the item, the source gives no price and the page decides alone.

The API also returns the cheapest offer of all sellers. It is not used, because it can be a different kind of price from the one on the page: it is not always the featured offer, its delivery cost is separate, and the API recognises used offers only from Amazon's own outlet.

An answer is also dropped when it is older than 30 hours, has no date, or is in another currency than the product's last price or the prices on the page. It is not asked for when the product tracks a chosen option (size, colour) of the page.

---

## How the answer is used

### When the page was read

The price joins the page's candidates as one more candidate, method `price-source` (shown as **Price API** in the Voting Modal), with a consensus weight of **2.0**: level with JSON-LD, above generic selectors, below the retailer's own rules (`custom-css` 2.5, `custom-regex` 2.6). When it disagrees with a retailer rule the rule wins; a tie with JSON-LD goes to arbitration as any tie does. Deal and pre-order prices keep their strict priority.

The stock status always comes from the page. If the page says out of stock, a **Price API** price is dropped and sent for review, and its agreement with a page price does not count as a second source for it.

### When the page could not be read

After a timeout, a connection error or a bot challenge, the source's price is used alone. The same goes for a shop that needs the Browser Scraper while that is [switched off](browser_scraper.md) and HTTP finds no price:

- the price is recorded, and marked as coming from the API;
- **no alert is sent** (price drop, target price, back in stock, price announced);
- the stock status stays as it was, and the API's is used only if none was known;
- the check still counts as a failed page, so the product page says so and the usual notice is sent if the failures continue.

The next page that is read is compared with the last *page* price, not with the API's. A real price change is therefore still reported, one check later.

A page that is gone (404/410, soft 404) stays gone, and a shop under maintenance keeps its last price, whatever the source says.

### Choosing "Price API" for a product

The source becomes a product's preferred method only when a user picks **Price API** in the Voting Modal. A check never sets it. Picking it changes nothing in the retailer's rules.

Every step appears in the scrape trace under `Price Source | ...`.

---

## Cost and failures

Each check of a product makes one API request (`POST /offers`). It costs one credit, unless the same ASIN was read by anyone in the last three hours, in which case that read is returned free. The call starts with the page fetch, so it is also made when the page then turns out to be gone.

At the default interval of 12 hours a product makes about 60 requests a month. The free plan's 200 requests a month cover about three products. For more, use a paid plan or a longer interval on those products.

**Test** in the retailer editor, the [Scrape Inspector](scrape_inspector.md) and the MCP tool `debug_extract` only ask for the last known offers (`GET /offers`). According to the service, that never reads Amazon or spends a credit, but it does count as one API request and does send the ASIN. **Plain HTTP only** in the inspector, trying selectors there, and a `/debug/extract` request that brings its own `config` do not ask at all. **Discover Variants** does not call the source.

When the service refuses the key or the quota is used up (HTTP 401, 402, 403 or 429), calls to it pause until the time in its `Retry-After` header, or for one hour without one, and products are read from the page only. The last error and the end of the pause are shown next to the key. Saving a key ends the pause; so does a restart.

---

## API

The keys are write-only over the API, like the OIDC client secret:

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/admin/price-sources` | The registered sources, each with `data_notice`, `has_api_key` and `last_error` (`message`, `at`, `paused_until`, or `null`). Never the key. |
| `PUT` | `/api/admin/price-sources/:id` | Body `{ "api_key": ... }`: a string sets it, `null` or `""` removes it, an absent field leaves it as is. |
| `POST` | `/api/admin/retailers` | `price_source`: a source id, or `null` for none. An unknown id is refused with 400. |

The keys are stored in `system_settings` as `price_source_<id>_api_key` and filtered out of `GET /api/admin/settings`. Migration 040 adds `retailer_configs.price_source`; rolling it back drops the column and deletes the saved keys.

---

## Adding a source

Sources follow the same provider pattern as the AI and notification providers: implement `PriceSourceProvider` (`backend/src/services/scraper/sources/types.ts`) in a new file under `sources/providers/` and add one entry to `sources/registry.ts`. Tests use faked HTTP (`vi.mock('axios')`); see `backend/tests/unit/price-source-providers.test.ts`.

# PriceStalker Admin: Selectors & Rules Guide

PriceStalker uses a unified selector engine that allows administrators to define custom paths to extract prices, product titles, and stock statuses. You can mix CSS, XPath, and Regex patterns within your retailer configurations.

---

## 1. Retailer Configuration Structure
When configuring a retailer via **Admin → Retailers**, the configuration cards are structured by purpose:

| Section | Key Settings & Fields | Description |
| :--- | :--- | :--- |
| **Retailer Identity** | `name`, `domain`, `description`, `retailer_name_selectors` | Domain lookup, display name, administrative notes, and selectors identifying the shop (not the product brand). |
| **Page Acquisition** | `use_browser_scraper`, `use_impersonated_http`, `browser_stock_mode`, `use_proxy_http`, `use_proxy_browser`, `use_proxy` (legacy), `price_source`, `currency_hint`, `user_agent`, `referrer` | 3-tier Scrape Engine (`Standard HTTP (Auto)`, `Impersonated HTTP (Impit)`, `Browser Scraper (Chromium)`), [Stock from Browser](browser_scraper.md#stock-from-browser), decoupled HTTP and browser proxy routing, an optional [price source](price_sources.md) API, fallback currency, and custom request headers. |
| **Product Information** | `name_selectors`, `image_selectors`, `jsonld_name_key`, `jsonld_image_key` | Selectors and JSON-LD keys for extracting the product title and image. |
| **Pricing** | `price_selectors`, `deal_price_selectors`, `member_price_selectors`, `pre_order_price_selectors`, `original_price_selectors`, `jsonld_price_key`, `prefer_jsonld_image` | Selectors for each price type, JSON-LD price key override, and per-retailer JSON-LD image preference. |
| **Availability & Phrases** | `stock_selectors`, `in_stock_phrases`, `out_of_stock_phrases`, `pre_order_phrases`, `member_only_phrases` | Stock element selectors and phrase lists evaluated in priority order: Member Only → Pre-Order → Out of Stock → In Stock. |
| **Variant Tracking** | `variant_config` | Optional per-retailer strategy (`schema`, `json`, or `dom`) and **Detect Strategy** helper for per-URL variant extraction. |
| **False-Positive Prevention** | `exclusion_selectors`, `skip_denoising`, `custom_selectors` | CSS selectors to strip before extraction, raw HTML bypass, and custom raw selector JSON. |
| **AI Preprocessor** | `ai_selectors.price`, `ai_selectors.image` | Specific candidate patterns passed to AI extraction when standard selectors fail. |
| **Validation Hub** | Live Scrape Tester & **Re-run Auto-Map** | Live tester to preview extraction results on a URL, and automated selector regeneration from a sample product page. |

---

## 2. Selector Types

### CSS (Default)
By default, any rule you input is treated as a CSS selector. Cheerio parses the page, finds the element, and extracts its text.
* **Syntax**: `.price-amount`, `span[itemprop="price"]`, `#pdp-details .current-price`
* **Attribute extraction**: Add `::attr(attributeName)` to pull metadata values.
  * *Example*: `link[itemprop="availability"]::attr(href)` (extracts the link URL)
* **Raw HTML extraction**: Prefix with `!` to extract the HTML snippet instead of plain text.
  * *Example*: `!.product-title`
  * A CSS rule returns the element's **inner** HTML; an XPath rule returns the
    node's outer HTML. That difference is in `evaluateSelector`
    (`backend/src/services/scraper/core/engine.ts`), not a typo here.
* **Prices**: The decimal point is put back where a shop only shows it through styling: `<span>20</span><span class="cents">95</span>` is read as 20.95, and a price in an attribute such as `content` is used if the text shows the same digits. A plain `2095` stays 2095. An explicit `::attr(...)` or regex is always taken as written.
* **Former prices**: The built-in default price selectors leave out prices that the page marks as former, by a class such as `old-price`, `<s>`, `<del>` or a line through the text, and bare discounts such as `-60%`. If that leaves nothing, they are used after all. A selector you write yourself always reads what it matches.

### XPath
When CSS is not flexible enough (e.g. you need to select elements based on sibling positioning or text contents), you can use XPath queries.
* **Syntax**: Must start with `xpath://` — the full prefix, slashes included. `xpath:` on its own is not recognised and the rule is run as CSS.
* **Prepend Rule**: The `xpath://` prefix is stripped whole, and if what remains does not start with `/` or `.`, PriceStalker puts `//` back in front of it.
  * *Example*: `xpath://div[@class="pricing"]` (evaluates `//div[@class="pricing"]`)
  * *Example*: `xpath:///html/body/span` (evaluates the absolute path `/html/body/span`)

### Regex (Regular Expressions)
If the price or details are locked inside script blocks or raw Javascript variables on the page, you can use regular expressions.
* **Syntax**: Must start with `regex:/pattern/`
* **Capture Groups**: The first match capture group `()` is extracted. If no groups are present, the entire expression match is taken.
  * *Example*: `regex:/var price = "([0-9.]+)";/`
* **Legacy format**: Patterns enclosed in tildes (`~pattern~`) are automatically treated as regex rules.
* **What the pattern is matched against**: the *denoised* document, not the raw
  response. Sidebars, navigation, footers, related-product carousels and
  marketing/tracking scripts have already been removed, so a pattern aimed at the
  product area will not pick up prices from elsewhere on the page.
* **State scripts are preserved.** Script blocks whose contents mention `price`,
  `sku`, `offers`, `availability` or `currency` survive denoising, so a rule
  targeting `window.__INITIAL_STATE__` or `__NEXT_DATA__` still works on sites
  that render the price from JavaScript rather than into the DOM.

---

## 3. Suffix Modifiers (Asserting Stock Status)
Modifiers allow you to assert a status directly instead of checking against global phrase lists. This is highly useful for stock indicators.

### Syntax
`base-selector::equals(targetValue)->status`  
`base-selector::contains(substring)->status`

### Target Statuses
The returned value must be one of:
* `in_stock`
* `out_of_stock`
* `pre_order`
* `member_only`

### Examples
* `xpath://div[@class="stock"]::attr(data-status)::equals(preorder)->pre_order`
* `.availability-label::contains(sold out)->out_of_stock`
* `.member-badge::contains(VIP only)->member_only`

---

## 4. DOM Denoising & Preservation
The pre-extraction HTML denoiser prunes page noise (like sidebars and script sections) while preserving target elements to ensure clean matches:

1. **Automatic Preservation**: Any element targeted by a custom CSS selector in your retailer configuration (including its parent tree) is automatically protected from deletion.
2. **Global Fallbacks**: High-confidence attributes like `data-testid` and `itemprop` are also preserved to serve as universal fallbacks.
3. **Safety Switch**: Toggle **"Skip Denoising"** on a retailer config to pass the raw HTML directly to the extraction engine if the layout is stripping required nodes.

---

## 5. Selector Eviction & Health
Every custom selector you define has a health score calculated by the database. The system automatically prunes unused or failing custom selectors when the array exceeds 10 entries.

* **Score Formula**: `score = match_count - consecutive_failures * 2`
* When a product is successfully scraped, the winning selector gets its `match_count` incremented, `consecutive_failures` reset to `0`, and is promoted to the top of the list (`index 0`).
* Stale selectors that fail will gradually lose points and be evicted.

## Prefer JSON-LD Images (per retailer)

`Prefer JSON-LD Images` under **Admin -> Retailers -> [Retailer] -> Extraction
Parameters** decides whether a JSON-LD image outranks the configured CSS and
generic image selectors for that one retailer.

| Setting | Behaviour |
|---|---|
| Use global setting | Follow the system-wide **Prefer JSON-LD Images** toggle (the default) |
| Prefer JSON-LD images | Rank JSON-LD image candidates first for this retailer |
| Prefer CSS selectors | Rank configured and generic image selectors first for this retailer |

Resolution order is retailer override, then the global setting.

Use the override for retailers whose structured data contains a thumbnail, a
directory-style path such as `/content/dam/example/product/`, or an otherwise
unusable image, while leaving JSON-LD preference on everywhere else. The scrape
trace records which source decided it:

```text
Extract | Image | Prefer JSON-LD: false from retailer override (false)
Extract | Image | Prefer JSON-LD: true from global (true)
```

---

## 6. Per-URL Variant Tracking (`variant_config`)

Each retailer can optionally configure how per-URL variants (sizes, colours, configurations) are extracted under **Admin → Retailers → Variant tracking**:

| Mode | When to use | Key fields |
| :--- | :--- | :--- |
| **Structured Data (`schema`)** | Automatic default for `ProductGroup` (`hasVariant`) and `Product` (`offers` arrays). | Automatic — no configuration required. |
| **Embedded / Returned JSON (`json`)** | Next.js `__NEXT_DATA__`, Shopify `script[data-product-json]`, WooCommerce `form.variations_form\|data-product_variations`, or raw JSON. | `sourceType` (`css`/`regex`/`raw`), `source`, `variantsPath`, `optionPaths[]` (supports `*` wildcards), `availabilityPath`, optional `pricePath`, `priceMapPath` + `priceKeyPath`, `priceDivisor`, and `idPath`. |
| **DOM Elements (`dom`)** | Static variant buttons/swatches in HTML. | `elementSelector`, optional `labelSelector` (`\|attr` or child), `outOfStockRule` (selector or `\|attr` ignoring `"false"`), optional `priceSelector`, and `idSelector`. |

Prices with decimals are never divided by `priceDivisor`: a shop that states cents states whole numbers.

A saved configuration is checked first. A selector or regular expression that cannot be used is refused with the reason. Regular expressions run on the whole page on every check, so avoid nested repetition such as `(a+)+`.

Give an ID field (`idPath`, `idSelector`) wherever the page has one. A tracked option is found again by its ID, then by exactly the same option values, and never by anything looser. See [which option is tracked](../developer/SCRAPER_LIFECYCLE.md#which-option-of-the-page-is-tracked).

Use **Detect Strategy** with a sample product URL to auto-detect Schema.org, WooCommerce, Shopify, or Next.js `__NEXT_DATA__` variant configurations without AI tokens.

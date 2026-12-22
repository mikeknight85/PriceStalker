---
name: debug-scraper
description: >-
  Use this skill when investigating scraper extraction failures, debugging HTML dumps,
  or testing retail selector patterns.
---

# Scraper HTML Debugging Runbook

## Overview
Scraper HTML responses are often minified into a single giant line. Printing raw dumps directly to terminal causes token spikes and poor visibility. Follow this structured runbook when inspecting retailer responses.

## Procedures

### 0. Check Scrape Traces First
Before opening HTML dumps, check `system_logs` for the failing product/domain to see which pipeline stage failed (acquisition, denoiser, structured data, arbitration, OOS nullification, or Phase 4 AI auto-mapping).

### 1. Locate and Format Debug HTML
The backend writes HTML debug dumps inside containers or local debug directories:
```bash
# Locate recent debug dumps
find backend/debug_html/ -name "*.html" -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -n 5
```

If the HTML file is minified onto a single line, split closing tags before analysis:
```bash
tr '>' '\n' < /path/to/dump.html > /tmp/broken.html
```

### 2. Search High-Signal Attributes
Search for structured data and price elements using bounded grep:
```bash
# Target microdata, test IDs, and JSON-LD
grep -E -i 'itemprop="price"|data-testid.*price|class=".*price|application/ld\+json' /tmp/broken.html -C 2 | head -c 3000
```

### 3. Check Stored Retailer Configs (For Diagnosis, Not as a Band-Aid)
Inspect existing selector rules in the database to see what the scraper currently has, not to paper over a pipeline bug with a manual `price_selectors` override:
```sql
SELECT domain, price_selectors, name_selectors, availability_selectors, is_active
FROM retailer_configs
WHERE domain = 'example.com';
```

### 4. Isolate the Failing Pipeline Stage
Before recommending a site-specific selector, verify which stage of the seven-stage pipeline failed and why:
- **Acquisition:** Verify whether the site hit a bot wall or requires the remote stealth Puppeteer scraper vs basic HTTP acquisition.
- **Denoiser / Extraction:** Check whether global exclusions pruned the price node or whether structured data (JSON-LD / microdata) and generic heuristics missed a standard pattern.
- **Arbitration / OOS:** Verify that out-of-stock heuristics did not falsely nullify an in-stock price and that candidate scoring picked the right group.
- **Auto-mapping:** Check whether Phase 4 AI auto-mapping failed or learned a defective selector.
- Refer to `docs/developer/SCRAPER_LIFECYCLE.md` for stage transitions and `docs/admin/selectors.md` for the selector DSL syntax.

### 5. Symptom → Stage Quick Lookup
| Symptom | First stage to inspect |
|---|---|
| Price is `null` on an in-stock page | OOS phrase scanner (`generic_out_of_stock_phrases` / availability) and denoiser pruning |
| Wrong price picked (RRP, accessory, carousel, shipping) | Denoiser exclusions and candidate arbitration / consensus scoring |
| Price missing from fetched HTML | Acquisition (bot wall, JS rendering, remote stealth Puppeteer routing) |
| Wrong selector learned automatically | `retailer_configs` (stale/bad learned rule) and Phase 4 AI auto-mapping |

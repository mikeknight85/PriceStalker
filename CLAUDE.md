# Working on PriceStalker

Guidance for anyone — human or AI — changing this repository. Claude Code and
most AI coding tools read this file automatically. Read it before your first
change.

For a 60-second overview of the directory layout and key backend paths, see the **[AI Agent Quick-Start](docs/AGENT_QUICKSTART.md)**.

Before searching the codebase or running discovery commands, check `CLAUDE.md`,
`docs/AGENT_QUICKSTART.md`, and `docs/developer/SCRAPER_LIFECYCLE.md` first. Grepping the
entire codebase for answers that are already documented wastes time and misses
context.

PriceStalker is a self-hosted personal price tracker. It checks the public
retail product pages its users add, on a schedule they choose, and records price
and stock. It is a TypeScript/Express backend, a React/Vite frontend, PostgreSQL,
and an optional remote browser scraper (Chromium driven by Patchright) for
JS-rendered storefronts and for pages that answer plain HTTP with a bot
challenge. What the fetcher does and does not do is set out in
[Fetching scope](#fetching-scope).
It is a pnpm workspace (`backend`, `frontend`, `scraper`, `mcp`).

---

## The rules that matter most

These protect deliberate decisions. Breaking one silently undoes work that took
real effort to get right.

### 1. Do not reintroduce emoji into the UI

The interface uses a custom SVG icon set at
`frontend/src/components/Icon/Icon.tsx`. Emoji were deliberately removed from
every screen: they render differently per platform, ignore the theme, cannot
take a colour, and never align. **Do not add emoji to any `.tsx`/`.ts` file** —
not in JSX, not in strings, not as Unicode escapes (`'\u{1F514}'`), not in
`title`/`label`/placeholder text.

Need an icon? Use `<Icon name="..." />`. If none fits, add one to `Icon.tsx`
following the existing style (24×24 viewBox, stroke-based, `currentColor`) rather
than reaching for an emoji.

Typographic characters — `→ ← ↑ ↓ ↻` — are acceptable where they are genuine
text (a "Back" arrow, a sort indicator). Emoji are not.

This is enforced in CI: `pnpm run lint` (`scripts/check-no-emoji.mjs`) fails the
build on any emoji — literal or escaped — before anything is published. It runs
the same locally as in CI, so run it before committing frontend changes:

```bash
pnpm run lint
```

### 2. Locale and currency formatting must survive null

`users.locale` can be null. `Intl.NumberFormat(null, ...)` and
`Date#toLocaleDateString(null, ...)` **throw a TypeError**, and a throw during
render blanks the whole page. This exact bug shipped once.

Always format through `frontend/src/utils/format.ts` (`formatPrice`,
`formatDate`), which normalise null to undefined. Never call `Intl` or
`toLocale*` with a raw user-supplied locale.

### 3. Every route section stays inside an ErrorBoundary

`frontend/src/components/ErrorBoundary` exists because the app had none, so any
render error produced a blank white page with nothing to diagnose. New pages and
new tab sections must be wrapped in `<ErrorBoundary section="...">`. See the
product-detail page for the pattern.

### 4. Schema changes go through a migration — and migrations run at boot

Migrations live in `backend/src/migrations/NNN_name.ts` and are applied
automatically at startup by `backend/src/app/migrateOnBoot.ts`. There is no
manual "run the migrations" step in production.

- Number the next migration in sequence. Give it `up` and `down`. `main` ends at
  `044`, so the next free number is `045`. `036` is a gap. Check the directory
  and the open PRs, which may already claim a number.
- **Make it idempotent.** It may run against a fresh database, a database
  restored from `init.sql`, or one already partly migrated. Use
  `IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, and existence guards.
- **Never edit a migration that has shipped.** Add a new one.
- Cast parameters when a placeholder is used both as an inserted value and in a
  `WHERE` — Postgres cannot always deduce the type, and it fails at runtime, not
  compile time (`inconsistent types deduced for parameter $N`).
- A new `retailer_configs` column that `retailerMutationRepository.upsert` writes
  also needs slots there, and those parameters are numbered by hand. `$1`–`$69`
  are taken, so the next free one is `$70`. Two branches that take the same slot
  collide without a type error;
  `backend/tests/integration/retailer-upsert-parameter-binding.test.ts` catches
  it, but skips unless `TEST_DATABASE_URL` is set.
- **Destructive data updates must snapshot for rollback.** If an `up` migration
  modifies existing user or learned configurations (such as repairing
  `retailer_configs.price_selectors`), snapshot the affected rows in a dedicated
  backup table (e.g. `_backup_NNN_...`) so `down` can cleanly restore them.
  Never leave `down` as an empty no-op after a data mutation.
- **Match the exact defective string, not the absence of a pattern.** Use
  precise equality (such as `jsonb_array_elements_text(...) = '.a-offscreen'`)
  rather than negative pattern checks (`NOT LIKE '%corePrice%'`). Negative
  matching inadvertently overwrites valid alternative configurations already
  learned by the system.
- Test it against a throwaway Postgres before committing. `tsc` will not catch a
  bad query.

`001_baseline.ts` is **generated** by `database/v2-migration/generate-baseline.py`
— do not hand-edit it.

Reference data is not schema. Tables like `global_currencies` and
`regional_currency_mappings` are read by the app but written by nobody; their
rows must be seeded by a migration or a fresh install comes up with empty
dropdowns and broken currency inference. If you add a table the app reads from,
seed it.

---

## Architecture you should not fight

New features follow one of three patterns depending on what they are. Apply the
wrong one and the code will fight the rest of the system:

- **CRUD / data domain work** (users, products, retailers, settings): add a
  service in `backend/src/services/domain/<aggregate>/`, a repository under
  `.../repositories/`, and a thin Express route in `backend/src/routes/`. No SQL
  outside repositories. No business logic in routes.
- **Scraper pipeline work** (acquisition, extraction, arbitration): work inside
  `backend/src/services/scraper/` following the existing phase structure in
  `orchestration/`. Do not add scraper logic to domain services or routes.
- **Scheduled / background jobs**: add a task in
  `backend/src/services/scheduler/`. Do not trigger background work by calling
  services directly from routes.

Other rules that hold across all three:

- **Frontend is feature-sliced.** `frontend/src/features/<feature>/` holds its
  own `pages/`, `components/`, `services/`, `hooks/`. Shared UI lives in
  `frontend/src/components/`. Put new work in the right feature, not in a
  catch-all. `frontend/src/pages/` contains top-level route shells only —
  do not add business logic, hooks, or API calls there.
- **AI and notification channels use a provider pattern.** AI providers
  implement `AIProvider` (`services/ai/providers/types.ts`) and are registered
  in `services/ai/client.ts`. Notification providers are registered in
  `services/notifications/registry.ts`. Adding a new provider means creating a
  new file in the relevant `providers/` folder and adding one entry to the
  registry — not modifying existing providers.
- **`SettingsCache` has a 30-minute TTL, normally cut short by a listener.** A
  trigger on `system_settings` and `retailer_configs` notifies
  `SettingsListenerService`, which clears the caches about 250 ms later. If its
  database connection is down, a change can stay invisible until the TTL
  expires — restart the backend or wait before concluding something is broken.
- **Default system settings require a migration to reach existing installs.**
  `SettingsCache.DEFAULT_CONFIG` is only a cold fallback for when a database key
  is completely absent or unparseable. Because initial migrations seed keys like
  `generic_exclusion_selectors` and `generic_out_of_stock_phrases`, changing
  defaults in TypeScript code will never take effect on existing deployments
  without an accompanying database migration.
- **AI and auth config are instance-wide**, stored in the database and edited
  under **Admin**, not per user. SSO requires **both** `ENABLE_SSO=true` in the
  environment **and** the in-app Admin toggle — enabling one without the other
  intentionally does nothing.
- **Secrets are write-only over the API.** The auth-config endpoint returns
  `has_client_secret`, never the value. Preserve that pattern for any secret.
- **`axios` is pinned to exactly `1.14.0`** in every workspace. This is a hard
  upstream mandate — do not bump or use a range.

## Agent constraints

- **Never search high-volume directories.** Do not run `find`, `grep`, or `ls`
  against `node_modules`, `dist`, or `.git`. Always exclude them explicitly:
  `find backend/src -name "*.ts"` not `find . -name "*.ts"`. Use `-maxdepth 2`
  for any `find` at the project root.
- **Treat log files as streams.** The backend writes to `logs/backend.log` and
  `logs/error.log`. Always use `tail -n 100` or `grep` for specific keywords.
  Never `cat` a full log file.
- **Verify before acting on docs.** Plans, audit reports, and markdown files may
  be stale. Before acting on anything in `docs/` that seems inconsistent — check
  the actual source file or running code first. Correct stale docs as part of the
  task.
- **Read large files in ranges.** `docs/SCRAPER_AUDIT.md` (136KB) and
  `backend/src/migrations/001_baseline.ts` are known large files. Check file
  size before opening any file. Never read more than needed — use line ranges or
  `grep` for targeted lookups.
- **Do not log credentials raw.** The logger (`backend/src/utils/system/logging/
  scrubber.ts`) auto-redacts passwords, tokens, and API keys. Never use
  `console.log` for anything containing user data or secrets. Never bypass the
  logger to work around scrubbing.
- **No `as any` or `// @ts-ignore`.** Fix the type error — do not suppress it.
  If a third-party type definition is wrong, use a minimal local override rather
  than widening to `any`. TypeScript strict mode is on; escape hatches hide real
  bugs.

## Understanding the scraper

Before changing anything in `backend/src/services/scraper/`, read
[docs/developer/SCRAPER_LIFECYCLE.md](docs/developer/SCRAPER_LIFECYCLE.md) (the seven-stage pipeline) and
[docs/admin/selectors.md](docs/admin/selectors.md) (the selector DSL). The engine is subtle —
consensus weighting, out-of-stock price nullification, and AI auto-mapping all
interact. Guessing at it is how extraction bugs get introduced.

### Fetching scope

**What is fetched.** Product URLs that users submit, plus what loading one
involves: redirects, page assets in the browser, and sometimes a `HEAD` request
to check an image or a visit to the retailer's home page (see below).
Administrators can also fetch a URL that is not tracked, one at a time, through
the retailer test and re-map, the AI extraction test and the debug extractor,
which the MCP `debug_extract` tool calls too. The optional product search sends
the user's query to the configured SearXNG instance and lists the results; no
result page or image is fetched until the user submits one. The scraper does not
follow links to discover products. It reads price, currency, stock, name, image
and related offer details. When AI features are enabled, a pruned copy of the
page may be sent to the configured AI provider. When an admin has chosen a price
source for a retailer and saved its key, each check also sends the product's ID
at that shop (for Amazon the ASIN and the store) to that service
([price_sources.md](docs/admin/price_sources.md)). Tests and inspections pass
`mode: 'stored'` or `'off'` to `scrapeProductWithVoting`, because the default
spends credits.

**How often.** Each listing has its own interval: 12 hours by default, 1 to 24
hours in the UI. Stored defaults are held to at least 1 hour, but an explicit
per-listing value sent through the API has no such floor. Within a scheduled
sweep, listings at one retailer are checked one at a time with a 30–45 second
gap (`PriceCheckTask.ts`). Manual rescans skip that pacing, and one check can
send several requests when it retries or escalates. Check times are jittered,
partly so they do not form a pattern that bot detection recognises.

**How it gets the page.** Contributors need to know that acquisition is built to
get past bot detection, not only to render JavaScript:

- **Browser impersonation.** Axios sends browser-like headers. `impit`
  reproduces a Chrome or Firefox TLS/HTTP2 fingerprint, and is used when Axios is
  challenged or when `use_impersonated_http` is set or learned.
- **Stealth browser.** The `scraper` workspace runs Chromium through
  `patchright-core`, headful under Xvfb by default because headless mode is
  flagged more often, and makes synthetic mouse movements and scrolls.
- **Proxy routing.** Requests can go through proxies the administrator
  configures. A challenged direct request may be retried through one.
- **Stock only.** Where HTTP shows a price but no stock, one extra browser run may
  read the stock and nothing else (`browser_stock_mode`), at most every 6 hours
  per listing unless the user refreshes.
- **JavaScript pages.** When a product is added from a retailer without a
  configuration, and HTTP returns a page with no price that looks
  client-rendered, the browser opens it once. It saves `use_browser_scraper`
  only if it found a price on that product's page.
- **Master switch.** `browser_scraper_enabled` turns all browser use off. Get the
  scraper's address from `settingsCache.getRemoteScraperUrl()`, which respects
  it, never from the `remote_scraper_url` key.
- **Challenge pages.** They are detected and can trigger the escalation above. The
  browser waits for a challenge to clear by itself, with more synthetic input
  between waits; may visit the retailer's home page first to obtain session
  cookies; and caches Cloudflare `cf_clearance` cookies in memory for reuse. If
  the challenge stays and no price can be read, the scrape fails as blocked.

The code does not read `robots.txt`.

**What is out of scope.** There is no CAPTCHA solver or solving service, no
sign-in to retailer accounts and no place to store retailer credentials, no cart
or checkout automation, and no site crawling. Keep it that way: changes here
should serve reading price and stock from the pages users track, at intervals
suited to personal use.

### Changing the pipeline

The AI auto-mapping flow (Phase 4) and the Voting Modal are how PriceStalker
*learns* retailer configurations from real scrape results. Do not short-circuit,
skip, or cache-bust these flows when debugging extraction issues. If a scrape
looks wrong, check the `retailer_configs` table in the database for the
domain's selector config and `system_logs` for recent scrape trace history first.

- **Do not treat adding `retailer_configs` selectors as the default fix.** When a
  scrape fails or extracts the wrong price, diagnose which stage of the
  seven-stage pipeline failed and why before recommending or adding
  site-specific `price_selectors`. Check acquisition (bot wall, `impit` or proxy
  escalation, JS rendering, remote Patchright browser), denoiser pruning
  (`generic_exclusion_selectors` vs preserved ancestors), structured data /
  generic heuristic extraction, candidate arbitration / consensus weighting,
  out-of-stock nullification, currency/number parsing, and Phase 4 AI
  auto-mapping. Adding a selector to `retailer_configs` papers over pipeline
  bugs and should only be recommended when the pipeline is working as designed
  and the retailer uses non-standard DOM markup with no structured data (or
  needs site-specific `exclusion_selectors`).
- **Back every scraper fix with a minimal fixture test.** When fixing a
  pipeline bug (denoiser pruning, structured-data precedence, OOS phrase false
  positives, arbitration, or parsing), add a regression test in
  `backend/tests/unit/` using a stripped-down HTML or JSON-LD snippet rather
  than relying only on live URL checks.
- **Global exclusions run unconditionally before DOM preservation.** Step 0 of
  the denoiser prunes `generic_exclusion_selectors` before
  `getPreservedElements()` compiles custom selector ancestors. Never put generic
  component classes (`[class*="carousel"]`, `[id*="bundle"]`, `[id*="accessory"]`)
  into global exclusions — product galleries use carousel classes, and
  bundle/accessory kits are valid tracked products. Site-specific noise belongs
  in `retailer_configs.exclusion_selectors` or targeted by unique, non-colliding
  IDs.
- **Generic out-of-stock phrases must never describe in-stock pages.** The
  generic OOS phrase scanner searches the main content area, or the whole body if
  it finds none. An active buy button is checked first and wins, but it is not
  always recognised, and the phrases then decide. Phrases like `"buying options"`
  or `"other sellers on"` routinely appear on marketplace pages with an active
  buy-box; matching them can mark in-stock items as out-of-stock and nullify
  their prices. Keep generic phrases strictly unambiguous
  (`"see all buying options"`, `"available from these sellers"`).
- **Candidate comparators must define a single total order.** Sorting candidate
  groups must never switch criteria conditionally per pair (e.g. comparing drift
  only when count difference <= 3). This causes intransitive cycles and makes
  the selected price non-deterministic based on DOM arrival order. Score candidate
  groups on a strict total order: `(isPlausible, count, drift)` using the group's
  mean price, and import canonical drift constants (`PRICE_DRIFT_LOWER`,
  `PRICE_DRIFT_UPPER`).

### Debugging scraper HTML

Scraper HTML pages are often large and frequently arrive as a **single line with
no whitespace or line breaks** (minified). Do not attempt to read them directly.

- **Detect minification first.** If a fetched HTML file appears to be one
  massive single line, break it before searching:
  ```bash
  # Insert a newline after every closing tag
  sed 's/>/>\'$'\n/g' /path/to/dump.html > /tmp/broken.html
  # or
  tr '>' '\n' < /path/to/dump.html > /tmp/broken.html
  ```
- **Redirect dumps, never print.** Always write raw HTML to a temp file rather
  than outputting to the console:
  ```bash
  # The backend writes debug HTML here inside the container:
  # /app/backend/debug_html/<domain>_<timestamp>.html
  ```
- **Use targeted grep with small windows.** Pipe through `head` to prevent token
  spikes:
  ```bash
  grep -E -i 'itemprop="price"|data-testid.*price|class=".*price' /tmp/broken.html -C 2 | head -c 2000
  ```
- **Focus on high-signal attributes** rather than generic text searches:
  `itemprop="price"`, `data-testid`, `data-price`, `class="*price*"`,
  `application/ld+json`.

---

## Commands

```bash
pnpm install --frozen-lockfile    # install all workspaces

# backend
pnpm --filter pricestalker-backend run build  # tsc (NOT a bundler — see below)
pnpm --filter pricestalker-backend test       # vitest
pnpm --filter pricestalker-backend run db:migrate:dev  # run migrations against $DATABASE_URL

# frontend
pnpm --filter pricestalker-frontend run build  # vite build (also typechecks)
pnpm --filter pricestalker-frontend run dev    # dev server

# full clean install + verification suite
make verify
```

The backend image compiles with `tsc`, **not** `build:bundle`. Migrations are
globbed as `dist/migrations/*.js` at runtime; a bundler collapses them into one
file and none are found. Do not change the backend build to bundle.

---

## Before you commit

- `pnpm --filter pricestalker-frontend run build` — passes, and typechecks.
- `pnpm --filter pricestalker-backend test` and `pnpm --filter pricestalker-backend run build` — pass.
- `pnpm --filter pricestalker-frontend test` — the unit tests.
- `pnpm --filter pricestalker-frontend run test:routes` — the Playwright suite,
  which CI runs and which is easy to forget because the other commands pass
  without it. **Build the frontend first.** Playwright serves the prebuilt
  `dist` via `vite preview` and reuses a running server outside CI, so a stale
  bundle will happily pass tests for code you have just changed.
- `pnpm run lint` (the emoji check, rule 1) passes.
- New migrations tested against a real Postgres, not just `tsc`.
- Verify against the **built bundle / running app**, not only the source. Three
  separate bugs here were invisible in source and only showed up in the compiled
  output or against real data (escaped emoji, null locale, unseeded reference
  tables).
- **Never assume the shape of an API response in a component.** The e2e suite
  answers unmocked endpoints with `{}`, and so does a misconfigured proxy in
  production. `data?.find(...)` on an object throws and takes its whole section
  down; `Array.isArray(data) ? data : []` renders without it. The ErrorBoundary
  will catch the throw, but a section that renders slightly reduced beats one
  that does not render.
- Update `CHANGELOG.md` for any user-facing change. Add an entry under
  `## [Unreleased]` using `### Added`, `### Fixed`, or `### Changed`. The file
  follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) — match the
  existing format exactly.

## Git workflow

- Do not commit or push unless the user explicitly requests it.
- Treat committing and pushing as separate actions. A request to commit does
  not automatically authorise pushing to a remote.
- Before committing, run the relevant verification commands and
  `git diff --check`.
- Use short Conventional Commit-style messages, following the conventions
  already established in this repository:
  - `feat:` — new functionality
  - `fix:` — bug fixes
  - `docs:` — documentation
  - `test:` — tests
  - `refactor:` — code restructuring
  - `chore:` — maintenance
  - `ci:` — CI or build workflow changes
- Use descriptive branch names such as
  `feat/<short-description>`, `fix/<short-description>`,
  `refactor/<short-description>`, `docs/<short-description>`,
  `test/<short-description>`, `chore/<short-description>`, or
  `ci/<short-description>`.
- Link implementation work to its GitHub issue or pull request when one
  exists, and report the commit hash and verification results after committing.
- These commit and branch conventions are currently project practice, not
  enforced by commit-lint tooling. Do not claim that a commit is valid solely
  because it matches the prefix convention.

## Deployment context

Images build in GitHub Actions and publish to GHCR. `main` publishes the `:beta`
tag, which production tracks. Production runs on Docker Swarm; the schema
migrates one-way on deploy, so **a database backup precedes any production
deploy**. See `deploy/swarm-stack.yml` and `CHANGELOG.md`.

`deploy/swarm-stack.yml` holds no values of a real server. Anything specific to
one installation (domain, node, network, secret name, Traefik setting) is a
`${NAME:?...}` variable, documented with a neutral example in
`deploy/.env.example`. Never put a real value in either file, in docs or in
tests. A new required variable breaks the next deploy until it is set, so name
it in `CHANGELOG.md`. Steps: [docs/admin/swarm.md](docs/admin/swarm.md).

## Items and products are different things

A **`products`** row is one retailer's listing: a URL, its own schedule, its own
scrape history. An **`items`** row is the thing the user actually wants to buy,
which may be listed at several retailers. Every product belongs to exactly one
item; a product tracked at a single shop is an item with one listing.

The two layers use different words on purpose:

| | canonical thing | one retailer's listing |
|---|---|---|
| database | `items` | `products` |
| UI | "Product" | "Store" |

Users think "I am tracking a product, sold by these stores". Developers need
names that cannot be misread. Do not try to make these agree — the mismatch is
the design, and it is why the table is `items` rather than `products`.

**Alert settings live on the item**, not the listing: `target_price`,
`price_drop_threshold` and `notify_back_in_stock` describe what the user wants
("tell me when anyone has this under 50"), not anything about a shop's page.
The identically-named columns still on `products` are dead — retained only so
migration 020 can be rolled back — and a later migration drops them. Never read
them. Any query returning a product for code that reads those fields must join
through `ITEM_ALERT_COLUMNS` / `ITEM_ALERT_JOIN` and map rows with
`withItemAlertSettings` (`repositories/item-alert-settings.ts`); the aliases
exist because selecting `i.target_price` beside `p.*` yields two columns of the
same name and the winner is a driver detail.

## Things that are intentionally the way they are

- Emoji removed in favour of the icon set (rule 1).
- The database is named `priceghost`, not `pricestalker` — renaming it would
  orphan existing data. See `deploy/swarm-stack.yml`.
- `site_configs` and `user_memberships` tables exist but are unused by current
  code. Leave them; do not build against them without checking first.
  (`product_groups` used to be on this list. It is now `items` and is in active
  use — see below.)
- The daily update-check, per-product currency override and
  notify-on-any-change were dropped from 1.x. Do not "restore" them without
  asking — their absence is deliberate. (OpenRouter was also dropped, but was
  deliberately reinstated via issue #39.)

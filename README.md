<p align="center">
  <img src="assets/header.svg" alt="PriceStalker" width="580">
</p>

<p align="center">
  <strong>We stalk prices so you don't have to.</strong><br>
  Open-source, self-hosted price tracking with Docker.
</p>

<p align="center">
  <a href="https://github.com/mikeknight85/PriceStalker/releases"><img alt="Version" src="https://img.shields.io/github/v/release/mikeknight85/PriceStalker?color=6366f1"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-10b981"></a>
  <a href="https://github.com/mikeknight85/PriceStalker/pkgs/container/pricestalker-backend"><img alt="GHCR" src="https://img.shields.io/badge/docker-ghcr.io-1f2937"></a>
</p>

<p align="center">
  <img src="assets/screenshots/Home-v2.png" alt="Dashboard" width="48%">
  &nbsp;
  <img src="assets/screenshots/ProductDetail-v2.png" alt="Product detail" width="48%">
  <br>
  <sub>Note: Screenshots show the v2 interface. See the <a href="assets/screenshots/">screenshots directory</a> for more.</sub>
</p>

PriceStalker tracks prices and stock across retailers, with multi-currency
alerts, retailer-specific selectors, AI-assisted extraction, notifications,
and optional stealth-browser scraping.

---

## About this fork

PriceStalker is an actively developed fork of [PriceGhost](https://github.com/clucraft/PriceGhost) (MIT), rebuilt by [@stevene1919](https://github.com/stevene1919). It brings a rewritten scraping and consensus pipeline, multi-store product comparison, per-retailer selector rules, live currency conversion, OIDC/SSO, expanded notifications, and an optional stealth-browser scraper.

Existing PriceGhost databases carry over cleanly via automatic one-way migrations — see [Upgrading & migrating from PriceGhost](#upgrading--migrating-from-priceghost) before switching.

---

## You choose the price. Always.

Product pages often contain several prices: sale prices, member prices, financing amounts, bundle prices, and recommended retail prices.

PriceStalker compares the available candidates and saves a clear result automatically. When the correct price is uncertain, it shows you the candidates and lets you choose which one to track. Confirmed selections can also improve future checks for that retailer.

For more detail, see [How price selection works](docs/user/README.md#7-price-consensus--the-voting-modal).

---

## Built for speed and low resource footprint

Self-hosted shouldn't mean resource-heavy. PriceStalker is engineered from the ground up for speed, minimal RAM usage, and homelab efficiency:

- **Fast HTTP engine (the large majority of sites):** Standard checks run via a lightweight, non-blocking HTTP parser (`axios` + `cheerio`), typically completing in under a couple of seconds with virtually zero CPU overhead (versus 10+ seconds for a headless browser).
- **On-demand stealth browser:** Browser sessions (Patchright under headful Xvfb) are only invoked when a retailer strictly requires JavaScript execution or bot challenge bypass. No wasted browser cycles on standard pages.
- **Instant React SPA:** Built with React 19 and Vite 8 for fast client-side navigation, instant filtering, and responsive interactions without server-side page re-renders.
- **Lean resource baseline:** Runs comfortably on a Raspberry Pi, low-spec VPS, or small Docker container alongside other homelab services (~270 MB RAM idle for the core stack of backend, frontend, and PostgreSQL, or ~500 MB+ idle with the optional browser scraper enabled — tunable via `MAX_BROWSERS` for 1–2 GB VPSes).
- **Modern storage with PostgreSQL:** Connection pooling, indexed lookups on the hot paths (scheduler queue, price history, log queries), and JSONB for selector configuration without a schema migration per field.

---

## What's new in this fork

| Version | Highlights |
|---------|-----------|
| **2.2.x (beta)** | **Self-hosted anti-bot upgrade** — migrated remote scraper to `patchright-core` + `@ghostery/adblocker-playwright`, headful Xvfb default, cold-origin warm-up, `cf_clearance` caching, and Kasada/Imperva challenge handling (#313, #345). **Built-in MCP server** (`pricestalker-mcp`) for AI agent diagnostics (#163). **Configurable URL canonicalization** (#289), **decoupled HTTP/browser proxy routing** (#284), and **configurable SearXNG engines** (#287). |
| **2.2.0** | **Multi-store product comparison** — track one product across multiple stores with combined price history, tag sync, and shared alerts (#304), plus currency/number parser fixes and expanded test coverage. |
| **2.1.x** | **Unavailable product lifecycle & reasons** — track why a page could not be reached, resume monitoring, and retry on demand (#133, #134). **Server-side notification event filtering** across six distinct event types (#135). **Notification resilience & delivery fixes** — history recorded regardless of channel outcome, event-aware shared descriptions (#136, #140, #142). **Scraper identity parity** — matching User-Agent and client hints across HTTP and browser scraper (#141). **Bounded scheduler jitter** (#139). |
| **2.0.0 (stable)** | **Rebuilt scraping engine** — acquisition/transport/extraction split with consensus arbitration and DOM denoising. **Per-retailer configuration UI** — tune selectors, stock phrases, user-agent and engine per domain, with a visual selector picker. **Optional remote scraper** — stealth browser in its own container for sites that block ordinary scraping. **Live currency conversion** with daily FX rates and per-user preferred currency. **Product categories**, dashboard tabs, pagination and filtering. **Email/SMTP notifications** and per-channel message templates. **Product search** via SearXNG. **Persisted system logs** with an admin viewer, and **system API tokens** for machine access. Schema migrations now run automatically at startup. |

Full history (including 1.x releases) in [CHANGELOG.md](CHANGELOG.md).

---

## Features

### Multi-strategy price extraction
- **Seven-stage extraction & consensus** — multiple extractors (Custom CSS, JSON-LD, Microdata, OpenGraph, Shopify JSON, generic heuristics, and AI) vote on the correct price (`Custom CSS > JSON-LD > Generic` + AI arbitration)
- **DOM denoising before extraction** — prunes recommendation carousels, hidden modals, and `header`/`nav`/`footer` noise so unrelated prices don't hijack your product
- **Automatic transport escalation & learning** — probes Axios → proxy fallback → stealth browser automatically and persists the winning configuration per domain
- **Self-hosted anti-bot resilience** (no paid scraping APIs required) — `patchright-core` + Ghostery adblocker under headful Xvfb, cold-origin warm-up, `cf_clearance` caching, and Kasada/Imperva/Turnstile challenge handling
- Price Selection Modal with candidates, confidence scores, and context when extractors disagree

### Price tracking
- Universal scraping across any e-commerce site (with AI fallback)
- AI price verification catches `$189 off` scraped as `$189`
- Interactive price history charts (7d / 30d / 90d / all time)
- 7-day sparklines on the dashboard
- Configurable check intervals (1 h to 24 h per product)
- Live countdown timers + progress bars to the next check

### Multi-currency
- 37 global currencies supported (USD, EUR, GBP, CAD, AUD, JPY, CHF, CNY, INR, NZD, and [27 more](docs/user/README.md#supported-currencies))
- Currency-aware number parsing: `R$2.720,00` → 2720 BRL (not 2.72); `CHF 1'234.56` with Swiss apostrophe; `€1.234,56` with European thousands
- **Live conversion (2.0)** — daily FX rates, a per-user preferred currency, and prices shown in it regardless of what the retailer quoted
- Display formatter centralised — notifications, charts, tables all speak the same currency

### Notifications
Telegram · Discord · Pushover · ntfy.sh (self-hosted supported) · Gotify · **Apprise** · **Email/SMTP (2.0)** · **Custom Webhook** (any HTTP endpoint — Apprise, Home Assistant, n8n, Zapier, your own backend) · per-channel toggles · **customisable message templates per channel (2.0)** · test buttons for every provider.

- **Price drop alerts** — set a CHF/USD/EUR threshold
- **Target price alerts** — get notified when a specific price is reached
- **Any-change alerts** — fire on every price movement (up or down), useful for a complete log
- **Back-in-stock alerts** — know when out-of-stock items return

### Stock tracking
Automatic out-of-stock detection, visual badges, stock-change history timeline per product, notifications when items come back.

### User experience
PWA installable on mobile · dark/light/auto theme · responsive design · toast notifications · real-time countdowns · manual refresh · per-product pause.

### Organising your watchers (2.0+)
Compare **one product across multiple stores** in a unified view with combined price history, shared alerts, and tag sync · tags with a filter bar · dashboard tabs · pagination and sorting · multiple price types per product (standard, deal, member, pre-order) · product search by name via configurable SearXNG engines · URL canonicalization rules that strip tracking params while preserving variant parameters.

### Retailer configuration (2.0+)
Per-domain scraping control in **Admin → Retailers**: selector sets for price, name, image and stock; in-stock / out-of-stock / pre-order phrase lists; JSON-LD key mapping; custom user-agent and referrer; **decoupled HTTP vs. browser proxy routing**; browser or remote-scraper engine choice; and a visual selector picker that runs against the live page. Retailer status and history are tracked so you can see what is failing.

### Operations (2.0+)
Persisted system logs with an admin viewer and search · system API tokens for machine/CLI access · **built-in MCP server (`pricestalker-mcp`)** for AI-agent live URL debugging · database health monitoring with optional SMTP alerting · disable a user without deleting them.

### User management
Multi-user with per-user products and settings · admin panel · registration toggle · profile / password changes · **OIDC/SSO** with just-in-time provisioning, account linking by email, and a configurable sign-in policy (**Admin → Authentication**).

---

## AI providers

Multiple providers are supported centrally under **Admin → AI Engine**: **Anthropic (Claude)**, **OpenAI**, **Google Gemini**, **Google Vertex AI**, **Groq** (free tier), **OpenRouter**, **DeepSeek**, **Mistral**, **Ollama** (local), and any **OpenAI-Compatible** server (LocalAI, vLLM, LM Studio).

AI extraction kicks in when standard scrapers fail, AI verification catches bad extractions (like `$189 off` scraped as `$189`), and AI arbitration breaks ties. For step-by-step setup and model recommendations, see the **[AI Features & Setup Guide](docs/admin/ai_features.md)**.

---

## Documentation

PriceStalker features comprehensive user and administrator guides:

* **[User Guide](docs/user/README.md)**: A simple, non-technical overview of how product scraping, consensus voting, out-of-stock safety rails, and AI auto-mapping work.
* **[Administration Guide](docs/admin/README.md)**: Configure retailers, selectors, AI, notifications, system settings, and API access.
* **[Developer & System Administration Portal](docs/README.md)**: The technical documentation index covering database schemas, backups, developer watch-outs, OIDC Single Sign-On (SSO) setups, and advanced configuration.
* **[Environment Configuration Guide](docs/developer/ENVIRONMENT_VARIABLES.md)**: Details on required and optional environment variables and settings overrides.
* **[Contributing & Local Development](CONTRIBUTING.md)**: Local setup (`make dev`), prerequisites, container workflows, and testing (also see the **[Developer Guide](docs/developer/DEVELOPER_GUIDE.md)**).


---

## Quick start

### Docker (recommended)

```bash
git clone https://github.com/mikeknight85/PriceStalker.git
cd PriceStalker
cp .env.example .env
$EDITOR .env                      # set required POSTGRES_PASSWORD and JWT_SECRET
docker compose up -d
```

*Runs the stable release (`latest`) by default. See [Image channels](#image-channels) to switch to beta or pin an exact version.*

Access at <http://localhost>. Create your first account, add a product URL, done.

`POSTGRES_PASSWORD` and `JWT_SECRET` are **required** — the stack refuses to
start without them rather than falling back to a built-in default, which would
mean every deployment shared one database password and one session-signing key.
Generate a secret with `openssl rand -base64 48`.

The optional stealth scraper (see [Browser scraper](#browser-scraper)) is off by
default:

```bash
docker compose --profile scraper up -d
```

### Docker Swarm

`deploy/swarm-stack.yml` is a Swarm stack for use behind Traefik. It needs a few
settings of your own, listed in `deploy/.env.example`. See the
**[Docker Swarm guide](docs/admin/swarm.md)**.

### Browser scraper

Some retailers block ordinary scraping, require heavy JavaScript/CSS execution to render prices, or sit behind CDN/bot protection (such as Cloudflare, Imperva, or Kasada). PriceStalker can offload those pages to a separate container running a stealth browser with a pooled, recycled Chromium instance. The backend scrapes in-process without it, so it is entirely optional.

Once running, set the URL in **Admin → System → Network & Integration** to
`http://scraper:5100/scrape`, then enable it per domain in
**Admin → Retailers**. See the **[Browser Scraper Guide](docs/admin/browser_scraper.md)** for setup, sizing, and tuning, and the **[Scraper Lifecycle Guide](docs/developer/SCRAPER_LIFECYCLE.md)** for pipeline internals.

### Upgrading & migrating from PriceGhost

**Take a database backup before major upgrades. Schema migrations run automatically at boot and are one-way: rolling back means restoring that backup.** See [Database Backup](docs/developer/DATABASE.md#2-database-backup) for the `pg_dump` command. It is written for Docker Swarm and the `priceghost` database; with Docker Compose, run `pg_dump` through `docker compose exec -T postgres` and use your own database name.

To keep your existing data, set these in `.env` before the first start:

| Coming from | `POSTGRES_DB` | `POSTGRES_VOLUME_NAME` |
|---|---|---|
| [clucraft/PriceGhost](https://github.com/clucraft/PriceGhost) | `priceghost` | `priceghost_postgres_data` (confirm with `docker volume ls`) |
| PriceStalker 1.x, default Compose settings | `pricestalker` | `pricestalker_postgres_data` (the default) |

If you changed either value in 1.x, keep your own. `POSTGRES_PASSWORD` must match the existing database's password (the 1.x Compose default was `postgres`), and `JWT_SECRET` is now required. PriceGhost users also swap their images to `ghcr.io/mikeknight85/pricestalker-*`.

After the first boot from PriceGhost or 1.x, log out and back in, and have an admin re-enter the AI provider key under **Admin → AI Engine**: per-user AI keys are not migrated. The [2.0.0-beta.1 upgrade notes](CHANGELOG.md#200-beta1---2026-07-21) list everything the migration changes, including the conversion and removal of `notification_history`. See [.env.example](.env.example) for all available overrides.

### Image channels

Rolling and versioned tags are published to GHCR, in order of stability:

| Tag | When it updates | Use for |
|-----|-----------------|---------|
| `:latest` / `:stable` | Every final release (`vX.Y.Z`) | Current stable release (2.0.0+). Recommended for production. |
| `:2.2` | Minor release line (`X.Y`) | Production tracking patch updates within the `2.2.x` line. |
| `:beta` | Every merge to `main` | Pre-release staging tracking active development. |

Pin to an immutable version for absolute stability (note: published GHCR image tags omit the leading `v`):

```yaml
image: ghcr.io/mikeknight85/pricestalker-backend:2.2.0
image: ghcr.io/mikeknight85/pricestalker-frontend:2.2.0
```

---

## Tech stack

| Layer | Tech |
|-------|------|
| Frontend | React 19, TypeScript, Vite, Recharts |
| Backend | Node.js 24, Express, TypeScript, umzug migrations |
| Database | PostgreSQL 16 |
| Scraping | Cheerio, Patchright (headful Xvfb + Ghostery adblocker), optional remote scraper service |
| AI & Agents | Anthropic, OpenAI, Gemini, Vertex, Groq, DeepSeek, Mistral, Ollama, `pricestalker-mcp` (MCP) |
| Auth | JWT + bcrypt, optional OIDC/SSO |
| Scheduling | node-cron |
| Deploy | Docker Compose / Docker Swarm |

---

## Privacy & telemetry

PriceStalker sends an **anonymous daily heartbeat**, on by default and easy to turn off. It contains only:

- a random instance UUID
- the PriceStalker version and build commit
- the OS platform, CPU architecture, and Node.js version
- whether it runs in Docker
- whether AI, the browser scraper, SearXNG, and SSO are configured (yes/no flags only)
- rough size ranges for the number of tracked products, stores, and users (for example `11-50`)

It never sends product names, URLs, prices, retailer names, user details, credentials, or API keys. The receiving service records a two-letter country code supplied by Cloudflare; its code never reads or stores your IP address.

You can inspect the exact payload and turn it off under **Admin → System → Anonymous Telemetry**, or disable it with any one of `DISABLE_TELEMETRY=true`, `TELEMETRY_ENABLED=false`, or `DO_NOT_TRACK=1` (see [Environment Variables](docs/developer/ENVIRONMENT_VARIABLES.md#general-configuration)).

---

## Rate limiting & retailer etiquette

Don't get banned:

- **Staggered checks** — products are scheduled with ±15% jitter
- **Request delays** — 2–5 s random delay between different products
- **Reasonable intervals** — default 12 h; go longer if you track many items
- **Browser-like headers** — standard User-Agent strings, not a scraper fingerprint

---

## Support

If PriceStalker has saved you money or helped you track items, consider supporting us:

- [@stevene1919](https://github.com/stevene1919) via [Ko-fi](https://ko-fi.com/stevene_)

[![Support on Ko-fi](https://img.shields.io/badge/Support%20on-Ko--fi-F16061?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/stevene_)

---

## License

MIT — see [LICENSE](LICENSE). Original copyright to @clucraft (PriceGhost),
additional changes copyright to contributors to this fork.

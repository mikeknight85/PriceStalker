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
  <sub>Note: Screenshots show the v2/beta interface. See the <a href="assets/screenshots/">screenshots directory</a> for more.</sub>
</p>

PriceStalker tracks prices and stock across retailers, with multi-currency
alerts, retailer-specific selectors, AI-assisted extraction, notifications,
and optional stealth-browser scraping.

---

## About this fork

PriceStalker is an actively developed v2 fork of
[PriceGhost](https://github.com/clucraft/PriceGhost), retaining the upstream MIT
licence and crediting the original project.

The 2.0 rebuild was carried forward by
[@stevene1919](https://github.com/stevene1919) on a heavily reworked branch. It
introduces a rebuilt scraping pipeline, per-retailer configuration, consensus
price selection, live currency conversion, optional stealth-browser scraping,
expanded notifications, and OIDC/SSO support.

PriceStalker remains compatible with the existing PriceGhost database format.
If you are migrating from PriceGhost, see
[Migrating from PriceGhost](#migrating-from-priceghost). Before upgrading to
2.0, take a database backup because migrations are automatic and one-way. See
[Upgrading to 2.0](#upgrading-to-20).

---

## You choose the price. Always.

Product pages often contain several prices: sale prices, member prices, financing amounts, bundle prices, and recommended retail prices.

PriceStalker compares the available candidates and saves a clear result automatically. When the correct price is uncertain, it shows you the candidates and lets you choose which one to track. Confirmed selections can also improve future checks for that retailer.

For more detail, see [How price selection works](docs/user/README.md#5-price-consensus--the-voting-modal).

---

## Built for speed and low resource footprint

Self-hosted shouldn't mean resource-heavy. PriceStalker is engineered from the ground up for speed, minimal RAM usage, and homelab efficiency:

- **Fast HTTP engine (the large majority of sites):** Standard checks run via a lightweight, non-blocking HTTP parser (`axios` + `cheerio`), typically completing in under a couple of seconds with virtually zero CPU overhead (versus 10+ seconds for a headless browser).
- **On-demand stealth browser:** Full headless browser sessions (Puppeteer) are only invoked when a retailer strictly requires JavaScript execution or bot challenge bypass. No wasted browser cycles on standard pages.
- **Instant React SPA:** Built with React 19 and Vite 8 for fast client-side navigation, instant filtering, and responsive interactions without server-side page re-renders.
- **Lean resource baseline:** Runs comfortably on a Raspberry Pi, low-spec VPS, or small Docker container alongside other homelab services (~230 MB RAM baseline for the full stack including PostgreSQL and the browser scraper, or ~65–120 MB for the backend alone).
- **Modern storage with PostgreSQL:** Connection pooling, indexed lookups on the hot paths (scheduler queue, price history, log queries), and JSONB for selector configuration without a schema migration per field.

---

## What's new in this fork

| Version | Highlights |
|---------|-----------|
| **2.1.x (beta)** | **Unavailable product lifecycle & reasons** — track why a page could not be reached, resume monitoring, and retry on demand (#133, #134). **Server-side notification event filtering** across six distinct event types (#135). **Notification resilience & delivery fixes** — history recorded regardless of channel outcome, event-aware shared descriptions (#136, #140, #142). **Scraper identity parity** — matching User-Agent and client hints across HTTP and browser scraper (#141). **Bounded scheduler jitter** (#139). |
| **2.0.0 (stable)** | **Rebuilt scraping engine** — acquisition/transport/extraction split with consensus arbitration and DOM denoising. **Per-retailer configuration UI** — tune selectors, stock phrases, user-agent and engine per domain, with a visual selector picker. **Optional remote scraper** — stealth browser in its own container for sites that block ordinary scraping. **Live currency conversion** with daily FX rates and per-user preferred currency. **Product categories**, dashboard tabs, pagination and filtering. **Email/SMTP notifications** and per-channel message templates. **Product search** via SearXNG. **Persisted system logs** with an admin viewer, and **system API tokens** for machine access. Schema migrations now run automatically at startup. |
| **1.4.x** | **Edit a watcher's price selection** after creation — re-pick the price/selector without losing price history (#21). Relative product image URLs now resolved to absolute so images stop breaking (#22). |
| **1.3.x** | **Custom Webhook** notification provider (any HTTP endpoint). **`:beta` Docker channel** + BETA pill in Settings. Shopify-aware extraction (`/products/<handle>.js`). Per-product currency override + "Detected via …" hint. Any-price-change alert (#5). Self-healing product images. In-app update notification. Themed textareas + UI polish. |
| **1.1.2** | New logo (ghost with binoculars). `/version.json` caching hardened. |
| **1.1.1** | Fix version display stuck at 1.0.6 post-release. |
| **1.1.0** | Rebrand to PriceStalker. **Groq** and **OpenRouter** AI providers. Multi-currency parser fixes (BRL, Swiss apostrophe, EUR thousands-only). Base image bumped to Node 22 LTS. Default insecure port mappings removed. Migration path from upstream PriceGhost. |

Full history in [CHANGELOG.md](CHANGELOG.md).

---

## Features

### Multi-strategy price extraction
- Four independent extractors vote on the correct price
- Price Selection Modal with candidates, confidence scores, and context
- Puppeteer + stealth plugin for JavaScript-heavy sites (Best Buy, Target, Walmart)
- AI arbitration when methods disagree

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

### Organising your watchers (2.0)
Tags with a filter bar · dashboard tabs · pagination and sorting · multiple price types per product (standard, deal, member, pre-order) · product search by name via SearXNG.

### Retailer configuration (2.0)
Per-domain scraping control in **Admin → Retailers**: selector sets for price, name, image and stock; in-stock / out-of-stock / pre-order phrase lists; JSON-LD key mapping; custom user-agent and referrer; proxy, browser or remote-scraper engine choice; and a visual selector picker that runs against the live page. Retailer status and history are tracked so you can see what is failing.

### Operations (2.0)
Persisted system logs with an admin viewer and search · system API tokens for machine/CLI access · database health monitoring with optional SMTP alerting · disable a user without deleting them.

### User management
Multi-user with per-user products and settings · admin panel · registration toggle · profile / password changes · **OIDC/SSO** with just-in-time provisioning, account linking by email, and a configurable sign-in policy (**Admin → Authentication**).

---

## AI providers

Multiple providers supported, from cloud APIs to local models. AI extraction kicks in when standard scrapers fail; AI verification catches bad extractions; AI arbitration breaks ties.

| Provider | Get a key | Recommended model | Cost |
|----------|-----------|-------------------|------|
| **Anthropic (Claude)** | [console.anthropic.com](https://console.anthropic.com) | Claude Haiku 4.5 | ~$0.001 / check |
| **OpenAI (GPT)** | [platform.openai.com](https://platform.openai.com/api-keys) | GPT-4.1 Nano | ~$0.001 / check |
| **Google Gemini** | [aistudio.google.com](https://aistudio.google.com/apikey) | Gemini 2.5 Flash Lite | Free tier available |
| **Google Vertex AI** | [console.cloud.google.com](https://console.cloud.google.com) | Gemini via Vertex | GCP billing |
| **Groq** | [console.groq.com](https://console.groq.com/keys) | Llama 3.3 70B Versatile | **Free tier** |
| **OpenRouter** | [openrouter.ai](https://openrouter.ai/keys) | Any compatible model | Usage-based |
| **DeepSeek** | [platform.deepseek.com](https://platform.deepseek.com) | `deepseek-chat` | Low cost |
| **Mistral** | [console.mistral.ai](https://console.mistral.ai) | `mistral-large-latest` | Paid |
| **Ollama (local)** | [ollama.ai](https://ollama.ai) | `ollama pull qwen3` | **Free**, local compute |
| **OpenAI-Compatible** | Self-hosted | LocalAI, vLLM, LM Studio | **Free**, local compute |

Configured in **Admin → AI Engine**. For detailed step-by-step registration guides and model setup instructions for every provider, see the **[AI Features & Setup Guide](docs/admin/ai_features.md)**. Start with AI Verification: it's the highest-leverage single setting and catches the most embarrassing extraction errors.

---

## Documentation

PriceStalker features comprehensive user and administrator guides:

* **[User Guide](docs/user/README.md)**: A simple, non-technical overview of how product scraping, consensus voting, out-of-stock safety rails, and AI auto-mapping work.
* **[Administration Guide](docs/admin/README.md)**: Configure retailers, selectors, AI, notifications, system settings, and API access.
* **[Developer & System Administration Portal](docs/README.md)**: The technical documentation index covering database schemas, backups, developer watch-outs, OIDC Single Sign-On (SSO) setups, and advanced configuration.
* **[Environment Configuration Guide](docs/developer/ENVIRONMENT_VARIABLES.md)**: Details on required and optional environment variables and settings overrides.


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

### Native application development

For hot reload without building application images, run:

```bash
make dev
```

This runs PostgreSQL in Docker on `127.0.0.1:5432` and starts the backend and
frontend with pnpm. It automatically preserves existing configured values and
fills missing local-development values in `.env`. See the [Developer Guide](docs/developer/DEVELOPER_GUIDE.md#native-hot-reload-workflow)
for setup details and database commands.

### Browser scraper

Some retailers block ordinary scraping, require heavy JavaScript/CSS execution to render prices, or sit behind CDN/bot protection (such as Cloudflare or Imperva). 2.0 can offload those pages to a separate container running a stealth browser with a pooled, recycled Chromium instance. The backend scrapes in-process without it, so it is entirely optional.

Once running, set the URL in **Admin → System → Network & Integration** to
`http://scraper:5100/scrape`, then enable it per domain in
**Admin → Retailers**.

### Upgrading to 2.0

**Take a database backup first. The upgrade is one-way.**

```bash
docker compose exec postgres \
  pg_dump -U postgres --no-owner --no-privileges priceghost | gzip > backup.sql.gz
```

Then pull the new images and start. Schema migrations run automatically when
the backend boots — it waits for the database, applies what is pending, and
only then starts serving. A first boot on a large database takes longer than
usual for that reason.

What the migration does to your data:

- Products, price history and stock history carry over unchanged.
- `notification_history` is converted into the new in-app notification model
  and then **dropped**. Anything you had already cleared arrives read; the rest
  arrives unread. The original payloads are preserved in each notification's
  `data` column.
- Each user's preferred currency is derived from the currency they have most
  often recorded, rather than defaulting everyone to one value.
- Per-user AI credentials are **not** migrated — 2.0 manages AI centrally, so
  an admin re-enters the key once under **Admin → AI Engine**.
- SSO users keep their linked identity; `password_hash` becomes nullable to
  allow accounts that have no password.

**Log out and back in afterwards.** The frontend caches your user object at
sign-in, so a session that spans the upgrade keeps the one 1.x issued — which
shows up as a missing Admin entry in the user dropdown.

There is no down migration. Rolling back means restoring the backup.

### Migrating from PriceGhost

If you're running [clucraft/PriceGhost](https://github.com/clucraft/PriceGhost)
and want to switch without losing data, set these in `.env`:

```env
POSTGRES_DB=priceghost
POSTGRES_VOLUME_NAME=priceghost_postgres_data
```

Then swap your image references from `ghcr.io/clucraft/priceghost-*` to
`ghcr.io/mikeknight85/pricestalker-*`. Missing columns are added automatically
on first boot. The same backup advice applies.

See [.env.example](.env.example) for all available overrides.

### Image channels

Rolling and versioned tags are published to GHCR, in order of stability:

| Tag | When it updates | Use for |
|-----|-----------------|---------|
| `:latest` / `:stable` | Every final release (`vX.Y.Z`) | Current stable release (2.0.0+). Recommended for production. |
| `:2.0` | Minor release line | Production tracking patch updates within the 2.0.x line. |
| `:beta` | Every merge to `main` | Pre-release staging tracking active development. |

Pin to an immutable version for absolute stability (note: published GHCR image tags omit the leading `v`):

```yaml
image: ghcr.io/mikeknight85/pricestalker-backend:2.1.0-beta.8
image: ghcr.io/mikeknight85/pricestalker-frontend:2.1.0-beta.8
```

---

## Development

For local setup, prerequisites, container workflows, and testing — see
**[CONTRIBUTING.md](CONTRIBUTING.md)** and **[docs/developer/DEVELOPER_GUIDE.md](docs/developer/DEVELOPER_GUIDE.md)**.

---

## Tech stack

| Layer | Tech |
|-------|------|
| Frontend | React 19, TypeScript, Vite, Recharts |
| Backend | Node.js 24, Express, TypeScript, umzug migrations |
| Database | PostgreSQL 16 |
| Scraping | Cheerio, Puppeteer (stealth + adblock), optional remote scraper service |
| AI | Anthropic, OpenAI, Gemini, Vertex, Groq, DeepSeek, Mistral, Ollama |
| Auth | JWT + bcrypt, optional OIDC/SSO |
| Scheduling | node-cron |
| Deploy | Docker Compose / Docker Swarm |

---

## Project structure

For a full breakdown of the directory layout and key source paths, see
**[docs/developer/DEVELOPER_GUIDE.md](docs/developer/DEVELOPER_GUIDE.md)**.

---

## Update check & privacy

**No telemetry, no analytics, no phone-home.** PriceStalker transmits nothing
about your deployment, users, or products.

1.x checked GitHub once a day for a newer release and showed a dismissible
banner. **That check is not present in 2.0** — watch
[Releases](https://github.com/mikeknight85/PriceStalker/releases) instead. It
may return in a later 2.x; `DISABLE_UPDATE_CHECK` currently does nothing.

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

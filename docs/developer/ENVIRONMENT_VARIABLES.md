# PriceStalker Environment Variables

This document outlines the environment variables used to configure PriceStalker deployments. These variables are typically defined inside your `.env` file or passed directly to Docker Compose.

Docker Swarm uses other variables: `deploy/swarm-stack.yml` reads the ones listed in
[`deploy/.env.example`](../../deploy/.env.example), and takes passwords from Docker
secrets. See the [Docker Swarm guide](../admin/swarm.md).

---

## Required Configuration

These parameters must be configured for the stack to start successfully. The application will refuse to boot with placeholder values.

| Variable | Description | Example / Default |
|:---|:---|:---|
| `POSTGRES_PASSWORD` | Password for the PostgreSQL database connection. | `a-strong-secure-password` |
| `JWT_SECRET` | Secret key used to sign JSON Web Tokens (JWT) for user sessions. Changing this key will log out all active users. Generate using: `openssl rand -base64 48` | `replace-with-a-long-random-string` |

---

## Database Configuration

Used to customize the database connection and volume persistence.

| Variable | Description | Default |
|:---|:---|:---|
| `POSTGRES_DB` | Name of the PostgreSQL database. Defaults to `priceghost` to maintain compatibility for upgrades from earlier versions. | `priceghost` |
| `POSTGRES_USER` | Username for the database administrator account. | `postgres` |
| `POSTGRES_VOLUME_NAME` | The named Docker volume used to store database files. | `pricestalker_postgres_data` |

---

## General Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `FRONTEND_PORT` | The host machine port exposed to access the PriceStalker Web UI. | `80` |
| `IMAGE_REGISTRY` | Docker image registry URL. | `ghcr.io` |
| `IMAGE_NAMESPACE` | GitHub container namespace or owner. | `mikeknight85` |
| `IMAGE_TAG` | Image release tag. Use `stable` (or `latest`) for versioned releases, `beta` for the pre-release channel tracking `main`, or pin an immutable version tag (e.g. `2.1.0-beta.8`, note: published GHCR image tags omit the leading `v`). | `latest` |
| `TZ` | System timezone. Affects log timestamps in both services and cron schedule targets. Database timestamps and API payloads remain UTC. An unrecognised zone falls back to UTC and is reported once at startup. | `UTC` |
| `LOG_LEVEL` | Verbosity of the system logger: `debug`, `info`, `warn`, or `error`. See [LOGGING.md](LOGGING.md) for detailed configuration options. | `info` |
| `DEBUG` | Shortcut boolean. When `true`, forces log levels to `DEBUG` and enables detailed HTTP request body logging. | `false` |
| `CONSOLE_LOG_LEVEL` | Overrides the log level threshold specifically for console / stdout container output. | `LOG_LEVEL` |
| `FILE_LOG_LEVEL` | Overrides the log level threshold specifically for disk logs (`logs/backend.log`). | `LOG_LEVEL` |
| `DB_LOG_LEVEL` | Overrides the log level threshold specifically for the `system_logs` table (Admin -> System Event Log). | `LOG_LEVEL` |
| `SLOW_QUERY_MS` | Threshold in milliseconds for database query tracing; queries taking longer are logged at `WARN` instead of `DEBUG`. | `500` |
| `AI_TRACE_CHARS` | Maximum character length of AI prompts and raw responses to log at `DEBUG`. | `2000` |
| `BACKEND_MEM_LIMIT` | Docker container memory constraint for the backend service. | `1g` |
| `REDACT_API_KEYS` | When set to `true`, AI API credentials stored in settings are masked (`sk-...xxxx`) in the Admin panel and cannot be revealed via the UI. | `false` |
| `ALLOW_INTERNAL_SCRAPING` | When set to `true`, any URL the application fetches may point at loopback, private, or link-local addresses. Leave it unset in production. Without it, admin tools (retailer config test, debug extract, retailer remap) refuse every internal address, and the product paths (add, rescan, scheduled refresh) refuse loopback and link-local — the cloud metadata endpoint `169.254.169.254` among them — while still allowing a shop on a private LAN such as `192.168.1.50`. Only the address check is waived: non-`http`/`https` schemes are always refused. | `false` |
| `DISABLE_TELEMETRY` | Disables the daily anonymous heartbeat ping. Accepts `true`, `1` or `yes` (case-insensitive). Can also be toggled in Admin -> System Settings. `make dev` writes `true` into a local `.env` so development instances are not counted as deployments; set it to `false` there if you are testing telemetry itself. | `false` (`true` for `make dev`) |
| `DO_NOT_TRACK` | Standard web privacy flag. Disables anonymous telemetry. Accepts `true`, `1` or `yes` (case-insensitive). | `0` |
| `TELEMETRY_ENABLED` | Set to `false` to disable anonymous telemetry. A third spelling of the opt-out, accepted for symmetry with the Admin setting; any of the three is sufficient on its own. | unset |
| `DISABLE_PRICE_CHECK_SCHEDULER` | Stops the every-minute scheduled price sweep. Accepts `true`, `1` or `yes` (case-insensitive). Manual adds and rescans from the UI are unaffected, and the other scheduled jobs (cleanup, exchange rates, AI model refresh, telemetry) keep running. `make dev` writes `true` into a local `.env`, because a local database is often a restored production backup and the sweep would scrape the whole catalogue alongside your live instance; set it to `false` there if you are working on the scheduler itself. | `false` (`true` for `make dev`) |
| `APP_VERSION` | Optional version override reported in **Admin → About** and telemetry pings (defaults to `package.json`). | `package.json` |
| `APP_CHANNEL` | Optional release channel override (`stable`, `beta`, `dev`) for **Admin → About** (inferred from `APP_VERSION` when unset). | inferred |
| `GIT_SHA` | Git commit SHA injected at Docker build time and surfaced in **Admin → About** and telemetry `build_commit`. | unset |
| `BUILD_DATE` | ISO build timestamp injected at Docker build time and surfaced in **Admin → About**. | unset |

---

## SSO / OIDC Configuration

These parameters enable and coordinate Single Sign-On integrations. Detailed setups are described in the Authentication guide.

| Variable | Description | Default |
|:---|:---|:---|
| `ENABLE_SSO` | Set to `true` to activate the OpenID Connect (OIDC) authentication endpoints and reveal SSO login routes in the UI. | `false` |
| `PUBLIC_URL` | The external public base URL of this PriceStalker instance. Required when `ENABLE_SSO` is active to formulate callback redirects. | `https://pricestalker.example.com` |
| `OIDC_REDIRECT_URI_OVERRIDE` | Override callback URL for custom reverse proxy routing configurations if different from `${PUBLIC_URL}/api/auth/oidc/callback`. | *(Empty)* |

---

## Optional Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `ADMIN_API_TOKEN` | A bootstrap/emergency API token that grants administrative access without requiring a standard user login. Leave unset in production. | *(Empty)* |
| `SMTP_FALLBACK_HOST` | Hostname of the fallback SMTP email server. | *(Empty)* |
| `SMTP_FALLBACK_PORT` | Port number of the fallback SMTP email server. | `587` |
| `SMTP_FALLBACK_USER` | Username / account for authenticating with the fallback SMTP server. | *(Empty)* |
| `SMTP_FALLBACK_PASS` | Password / app password for authenticating with the fallback SMTP server. | *(Empty)* |
| `SMTP_FALLBACK_FROM` | The sender email address used for system fallback notifications. | *(Empty)* |
| `SMTP_FALLBACK_TLS_MODE` | TLS mode for the fallback SMTP relay (`auto`, `starttls`, `tls`, `none`). | `auto` |
| `SMTP_FALLBACK_REJECT_UNAUTHORIZED` | Set to `true` to verify the fallback SMTP server's TLS certificate. | `false` |
| `ADMIN_ALERT_EMAIL` | The recipient email address where database-health alert logs are forwarded on failure. | *(Empty)* |

---

## Browser Scraper Configuration

Read by the optional `scraper` service only (`scraper/src/core/SessionManager.ts`),
and only when that service is deployed. The backend scrapes over plain HTTP
without it; these change nothing on an install that has no browser scraper.

Each of the four numeric limits must be a **positive integer**. Anything else —
a negative number, a fraction, text — is refused with a warning at startup and
the default stands. A negative limit used to be accepted at face value and
quietly made the pool unusable: `sessions.length >= -1` is true on an empty
pool, so every scrape came back as "all browser instances at capacity".

| Variable | Description | Default |
|:---|:---|:---|
| `MAX_BROWSERS` | Maximum concurrent Chromium processes. The main lever for memory: each browser is a separate process with its own renderer children. Lower it to `1` on a 1–2 GB VPS. | `3` |
| `MAX_PAGES_PER_BROWSER` | Maximum concurrent tabs per browser process. Raising it increases throughput per browser at the cost of per-process memory. | `4` |
| `MAX_SCRAPES_PER_BROWSER` | Scrapes a browser serves before it is recycled, to reclaim the memory Chromium does not return. | `50` |
| `IDLE_TIMEOUT_MS` | Idle time, in milliseconds, before an unused browser is closed. | `300000` (5 minutes) |
| `ENABLE_ADBLOCKER` | Set to `false` to disable the built-in adblocker. It runs with `blockTrackers: false` so anti-bot verification scripts (Turnstile, Reese84, DataDome) can still report their telemetry; disable it entirely only when adblocking interferes with rendering. | `true` |
| `BROWSER_HEADLESS` | Set to `true` to run headless Chromium instead of headful Chromium under an internal `Xvfb` virtual display inside the `scraper` container. Headful mode (`false`) is the default because it helps bypass bot-wall checks (e.g. Kasada, Akamai Bot Manager), at higher memory/CPU cost. | `false` |
| `PROFILE_BASE_DIR` | Base directory for Chromium's per-session profiles. Set it to a path under `/dev/shm` to trade RAM for disk I/O. The default lives under the container's `/tmp`, which `docker-compose.yaml` and `deploy/swarm-stack.yml` back with a capped `tmpfs` so leaked profiles cannot fill the node's overlay storage (issue #52). | `<os tmpdir>/scraper-profiles` |

`docker-compose.yaml` and `deploy/swarm-stack.yml` both pass these through from
`SCRAPER_`-prefixed host variables (`SCRAPER_MAX_BROWSERS`, `SCRAPER_MAX_PAGES`,
`SCRAPER_MAX_SCRAPES`, `SCRAPER_IDLE_TIMEOUT_MS`, `SCRAPER_ENABLE_ADBLOCKER`,
`SCRAPER_BROWSER_HEADLESS`, `SCRAPER_PROFILE_BASE_DIR`), so set the prefixed names in `.env`
(`deploy/.env` for Swarm, which must be [exported before deploying](../admin/swarm.md))
rather than editing the compose files.

### Per-scrape options, which are not environment variables

Navigation strategy, the scrape budget, the hydration delay and the challenge
auto-resolve knobs (`interstitialWaitMs`, `interstitialRetries`) arrive per
request over the scraper's HTTP API, not from the environment. The backend
sources the first three from the `browser_timeout` and `browser_delay` system
settings under **Admin -> System**; `browser_timeout` is the budget for the
*whole* scrape, which the scraper divides across navigation, the
post-navigation phase and a reserved slice for the challenge auto-resolve loop
(`scraper/src/utils/budget.ts`). All three remote call paths send it, so the
scraper's own 45s fallback is not reachable in a normal install. The challenge
phrase list is the `generic_challenge_phrases` system setting, editable under
**Admin -> Extraction Rules**.

Defaults for the auto-resolve loop are three attempts of up to 8s each. Each
attempt polls the page and returns the moment the challenge clears, so the
budget is only spent in full on a wall that never resolves -- which the scraper
then logs as `Unresolved challenge wall returned`, not as a success.

# PriceStalker Developer Guide

This document describes the codebase architecture, development workspace setup, unit testing, and debugging workflows when modifying the PriceStalker application.

---

## 1. Project Directory Structure

PriceStalker V2 utilizes a monorepo workspace managed with pnpm, separating components into distinct backend, frontend, and utility sub-projects.

```
├── backend/
│   ├── src/
│   │   ├── app/            # Application bootstrappers (migrations, cron loops)
│   │   ├── migrations/     # Idempotent DB schema changes
│   │   ├── routes/         # Express endpoint controllers
│   │   ├── services/       
│   │   │   ├── domain/     # Core DDD layers (Aggregate services & repositories)
│   │   │   └── scraper/    # Scraper transport, extraction cascade, & AI logic
│   │   └── utils/          # Universal helpers (price parser, cache invalidator)
│   └── tests/
│       ├── fixtures/       # Mock HTML files for extraction validation
│       └── unit/           # Backend Vitest suite
├── frontend/
│   ├── src/
│   │   ├── components/     # Globally shared UI components (Icons, Spinners)
│   │   ├── features/       # Feature-sliced aggregates (admin, products, auth)
│   │   │   └── <feature>/  # Each feature folder bundles its pages, hooks, & services
│   │   └── utils/          # Null-safe locale and date formatters
├── scraper/                # Optional stealth Chromium container (Patchright) for JS-heavy sites
│                           #   or retailers behind CDN/bot protection (e.g. Cloudflare, Imperva).
│                           #   Enabled per-retailer via the Admin UI. Requires `Browser Scraper URL`
│                           #   to be configured in Admin > System.
├── mcp/                    # Model Context Protocol (MCP) server & operator CLI (@pricestalker/mcp)
│                           #   over stdio for Claude Desktop, Cursor, and AI assistant tools.
├── deploy/                 # Docker Swarm stack and its .env.example (see docs/admin/swarm.md)
├── Makefile                # Unified project runner commands (make dev, make up, make verify)
├── .env.example            # Baseline environment configurations
└── docker-compose.yaml     # Multi-container local orchestration
```

---

## 2. Development Setup & Workflows

### Prerequisites
* **Node.js**: Version 24.x (at least 24.18)
* **pnpm**: Version 11.x (at least 11.4)
* **Docker**: With Compose v2 plugin
* **Build tool**: `make` (POSIX shell required)
* *Volta is recommended to automatically lock Node and pnpm to verified development versions.*

### Running via Local Docker Stack
The Makefile compiles the code into local container images and spins up PostgreSQL, the backend API, and the React frontend.

```bash
# Clone and setup node modules
git clone https://github.com/mikeknight85/PriceStalker.git
cd PriceStalker
pnpm install --frozen-lockfile
make check-tools                 # verify system prerequisites

# Copy default configurations and run the stack
cp .env.example .env
# Open .env and set non-placeholder POSTGRES_PASSWORD and JWT_SECRET
make up
```
The web UI is accessible at `http://localhost:8080` by default.

### Container Helper Commands
Use these commands to manage your local container stack:
* **`make status`**: View container status and port mappings.
* **`make logs`**: Stream all container logs.
* **`make logs-backend`**: Stream logs for the backend container only.
* **`make logs-frontend`**: Stream logs for the frontend container only.
* **`make dev-db-logs`**: Stream logs for the local PostgreSQL development container.
* **`make up-scraper`**: Start the stack including the optional browser scraper.
* **`make down`**: Stop and remove active containers (preserves database volumes).


### Building with Custom Registries
For organization repositories, forks, or private registry deployments, configure custom registry targets:
```bash
make IMAGE_REGISTRY=ghcr.io IMAGE_NAMESPACE=your-username up
```

### Native Hot-Reload Workflow
Use this workflow to develop with local Node processes, without building or
running the application containers. `make dev` starts just PostgreSQL in Docker
and runs the backend and frontend on your host with hot reload. You may instead
point `DATABASE_URL` at an existing native or remote PostgreSQL server.

1. Install workspace dependencies and create a local configuration:
   ```bash
   pnpm install --frozen-lockfile
   ```
2. Validate the setup and start both hot-reloading processes:
   ```bash
   make dev
   ```

`make dev` calls `make dev-env` first. It generates URL-safe local credentials
and a matching `DATABASE_URL` if they are missing, while preserving configured
values in an existing `.env`. Run `make dev-env` on its own to populate or
repair the local configuration without starting services.

`make dev` starts PostgreSQL without building application images, then starts
the backend on `http://localhost:3001` and the Vite frontend on
`http://localhost:8080` by default; Vite proxies `/api` requests to the backend.
Set `FRONTEND_PORT` to use another port. Vite fails immediately when that port
is occupied, so the displayed local-development URL always matches the running
server. The
backend runs pending migrations at startup. Use `make dev-db-up` to start only
the database, `make dev-db-down` to stop it while keeping its volume,
`make dev-migrate` to apply migrations without starting the server, and
`make dev-backend` or `make dev-frontend` to run one process in its own
terminal. `Ctrl-C` stops `make dev` but leaves the database running.

If you already have an `.env`, `make dev-env` fills only the missing values.
`DATABASE_URL` must use the same credentials as the Docker database and point
to `127.0.0.1`; set `LOCAL_POSTGRES_PORT` to use another host port.

### Workspace Validation & Utilities
These helpers verify codebase sanity, formatting, and generate developer assets:
* **`make verify`**: Performs a clean installation, compiles all workspace sub-packages, and executes backend tests natively on the host.
* **`make diagrams`**: Rebuilds the overview and detailed SVG/PNG product lifecycle flowcharts from the DOT files under `assets/` and `assets/lifecycle/`. *(Requires Graphviz `dot` installed on host)*.
* **`pnpm run lint`**: Checks for codebase compliance with visual formatting rules (such as checking for forbidden emojis).
* **`pnpm run test:dev-env`**: Runs the unit test suite verifying the credentials auto-generation script.
* **`pnpm run tree`**: Prints an updated ASCII folder layout tree for documentation updates.

### Documentation maintenance

When changing scraper, product, notification, or admin behavior, check the
corresponding guide and diagram references as part of the change. Run
`make diagrams` after editing a lifecycle DOT source, and use
`git diff --check` before committing documentation changes. Audit files under
`docs/audit/` are investigative material and should be verified against the
current source before being treated as implementation documentation.

### Building Docker Images Locally
If you need to manually compile Docker container images locally to verify builds:
* **`make build`**: Builds local container images for both the frontend and backend services.
* **`make build-backend`**: Builds only the local backend image using multi-stage compilations (`pricestalker-backend:local`).
* **`make build-frontend`**: Compiles the Vite build and packages the Nginx frontend image (`pricestalker-frontend:local`).
* **`make build-scraper`**: Builds the optional Patchright/Chromium remote browser scraper service image (`pricestalker-scraper:local`).

---

## 3. Unit Testing with Vitest

For testing parsers, CSS selectors, extraction pipelines, and database model helper updates without external web scraping dependencies, use **Vitest**.

```bash
# Run all backend unit tests in the suite
pnpm --filter pricestalker-backend test

# Run a specific unit test file
pnpm --filter pricestalker-backend exec vitest run tests/unit/price-extraction.test.ts

# Run tests in watch mode for active iteration
pnpm --filter pricestalker-backend exec vitest tests/unit/price-extraction.test.ts
```

### Mocking with HTML Fixtures
Do not run live scrapes during unit tests. Instead, capture raw web pages:
1. Save raw page HTML files inside the `backend/tests/fixtures/` directory.
2. Read the local fixture file in your test suite to run parser checks.

---

## 4. Integration & E2E Testing

PriceStalker contains integration test scripts that execute against a remote test environment via SSH and Docker.

### Configuration
To run these integration scripts, you must configure target variables in your terminal shell or local environment:
* **`TEST_SSH_TARGET`**: The user and host IP address of the target testing server (e.g. `user@192.168.1.50`).
* **`TEST_MOCK_HOST`**: The IP and port hosting the test web server files (default: `127.0.0.1:5080`).
* **`TEST_API_URL`**: The base URL of the running backend API (default: `http://127.0.0.1:3001`).
* **`TEST_VODKA_DIR`**: The workspace root directory path on the remote host (default: `/opt/usb/docker-compose/pricestalker/source`).
* **`TEST_DEV_SITE_DIR`**: The directory path serving mock HTML files on the remote web host (default: `/opt/usb/dev-home/html/shop`).

### Running the Integration Tests

* **Extraction Priority Test**:
  Verifies that the scraper parses candidate elements matching the correct priority hierarchy (e.g. deal-price vs standard-price). Runs inside the target container:
  ```bash
  TEST_SSH_TARGET=user@host pnpm --filter pricestalker-backend exec tsx tests/integration/test-extraction-priority.ts --remote
  ```

* **E2E Product Lifecycle Test**:
  Simulates a complete tracking lifecycle (creating mock pages on a web server, importing/scanning products, confirming selectors, updating prices/stock, simulating 404 page-gone triggers, and checking database cascades):
  ```bash
  TEST_SSH_TARGET=user@host pnpm --filter pricestalker-backend exec tsx tests/integration/test-product-lifecycle.ts
  ```

---

## 5. Live Scraper Debugging & Tracing

The [Scrape Inspector](../admin/scrape_inspector.md) at `/admin/debug` shows what was read from a page and why each selector matched or failed. The code is in `frontend/src/features/debug/`, `backend/src/routes/admin/debug-inspect.ts` and `backend/src/services/scraper/diagnostics/`.

Scripts and the MCP tools can use the debug endpoint.

* **Endpoint**: `POST /api/admin/debug/extract`
* **Payload**:
  ```json
  {
    "url": "https://www.example.com/product",
    "mode": "scraper",
    "config": {
      "use_browser_scraper": false,
      "use_impersonated_http": false
    },
    "use_ai": true,
    "returnHtml": false
  }
  ```
  * Set `mode` to `"bypass"` to execute a raw Axios HTTP request.
  * Set `mode` to `"scraper"` to run the headless browser scraper.
  * Set `returnHtml: true` to return the complete fetched DOM structure in the response payload.
* **HTML Page Dumps**: Every debug extraction writes a raw HTML file copy to `/app/backend/debug_html/` inside the container. You can inspect this file to verify exactly what DOM structure the parser evaluated.

---

## 6. Development Code Rules

These rules protect deliberate architecture designs. Breaking them will fail local validations and CI workflows:

* **No Emojis**: Emojis are strictly banned from UI JSX and backend files to prevent rendering layout and theme inconsistencies. Enforced via `pnpm run lint`. Use `<Icon name="..." />` instead.
* **Null-Safe Formatters**: Never call browser `Intl` or `toLocale*` formatters directly with raw user locale values, as `users.locale` can be `null` and will crash rendering. Use the wrapper formatters inside `frontend/src/utils/format.ts` (`formatPrice`, `formatDate`).
* **Error Boundaries**: Every page-level layout and tab section must be wrapped in a `<ErrorBoundary>` component.
* **Idempotent Migrations**: Database migrations under `backend/src/migrations/` must be idempotent. Do not hand-edit shipped migrations; create a new numbered migration instead.
* **No Backend Bundling**: The backend compiles with `tsc` to maintain individual output files under `dist/migrations/` so the bootstrapper can glob them dynamically. Do not bundle backend code.
* **Domain Service Architecture**: SQL query layers must stay within repositories (`backend/src/services/domain/<aggregate>/repositories/`), not in Express routes or service files.
* **Pin Dependencies**: `axios` is pinned to exactly `1.14.0` in all workspaces and must not be bumped.

---

## 7. Frontend Component Context Patterns

When splitting a large page into modular sub-components, follow these conventions
to preserve structural context for future developers and AI agents navigating the
codebase. These are recommended conventions — not yet enforced by tooling.

### Sub-component JSDoc Header

Every sub-component file should start with a context block linking it back to
its parent shell and CSS:

```typescript
/**
 * @component ComponentName
 * @parentShell ParentName (path/to/parent/index.tsx)
 * @stylesheet StylesheetName (path/to/parent/ParentName.css)
 * @stateOwner [Parent|Self|Context] (Which component owns and manages the state)
 */
```

### Visual State Tree (Parent Shell)

The main page controller (`index.tsx`) should contain an ASCII tree showing the
component hierarchy and state bindings, so the ownership model is visible at a
glance without reading every child file:

```typescript
/**
 * ParentShell (state: { activeItem, isLoading })
 * ├── SubComponentHeader (read-only: activeItem)
 * ├── SubComponentForm (callbacks: onSubmit)
 * └── SubComponentFooter (read-only: isLoading)
 */
```

> [!TIP]
> Apply these patterns when breaking apart a component that has grown past ~200
> lines or has more than 3–4 child sub-components. They are most valuable in
> feature-heavy pages like product detail and admin settings.

---

## 8. Related Developer Documentation

* **[CLAUDE.md](../../CLAUDE.md)**: Developer quick-start cheat sheet for building, linting, and formatting.
* **[CONTRIBUTING.md](../../CONTRIBUTING.md)**: Workspace setup, package manager guidelines (`pnpm`), and development container workflows.
* **[Scraper Lifecycle](SCRAPER_LIFECYCLE.md)**: In-depth technical breakdown of the seven-stage scrape lifecycle.
* **[Logging](LOGGING.md)**: Configuration reference and developer guide for the multi-target logging system.
* **[Selectors](SELECTORS.md)**: Details on the unified selectors engine syntax, XPath, and regex.
* **[Database](DATABASE.md)**: Information on tables, schema design, and pg_notify cache invalidations.
* **[Internationalisation design](../design/I18N_DESIGN.md)**: Guidelines for localizing UI labels and managing translation key JSON files.
* **[SSO / Authentication Guide](../admin/authentication.md)**: Configuration details for OpenID Connect (OIDC) Single Sign-On providers and JWT authentication.
* **[Design tokens](../design/DESIGN_TOKENS.md)**: Developer styling guide mapping global CSS colors, shadows, and spacing tokens.

/**
 * PriceStalker Telemetry Worker
 * Privacy-first telemetry aggregation service running on Cloudflare Workers & D1.
 *
 * Endpoint: https://ps-telemetry.enuff.com
 * D1 Database: pricestalker-telemetry
 */

export interface Env {
  DB: D1Database;
  GATEWAY_SECRET?: string;
  ENVIRONMENT?: string;
}

interface TelemetryPayload {
  instance_id: string;
  version: string;
  build_commit?: string;
  os?: {
    platform?: string;
    arch?: string;
    node_version?: string;
  };
  runtime?: {
    is_docker?: boolean;
  };
  features?: Record<string, boolean>;
  usage?: {
    items_bucket?: string;
    stores_bucket?: string;
    users_bucket?: string;
  };
}

const SECURITY_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PAYLOAD_BYTES = 16384; // 16 KB

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: SECURITY_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Enforce Gateway Shared Secret on write endpoints to prevent direct workers.dev bypass
    if (env.GATEWAY_SECRET && (path === '/v1/ping' || request.method === 'POST')) {
      const incomingSecret = request.headers.get('x-telemetry-gateway-secret');
      if (incomingSecret !== env.GATEWAY_SECRET) {
        return jsonResponse(
          { error: 'Direct access forbidden. Requests must route via ps-telemetry.enuff.com' },
          403
        );
      }
    }

    // Protect against oversized payload flooding
    const contentLength = parseInt(request.headers.get('content-length') || '0', 10);
    if (contentLength > MAX_PAYLOAD_BYTES) {
      return jsonResponse({ error: 'Payload Too Large (max 16KB)' }, 413);
    }

    try {
      if (path === '/' || path === '/health') {
        return jsonResponse({
          service: 'pricestalker-telemetry',
          status: 'healthy',
          version: '1.0.0',
        });
      }

      if (path === '/v1/ping' && request.method === 'POST') {
        return await handlePing(request, env, ctx);
      }

      if (path === '/dashboard' || path === '/stats') {
        const accept = request.headers.get('accept') || '';
        if (accept.includes('text/html') || !accept.includes('application/json')) {
          return await renderDashboardHtml(env);
        }
        return await handleStats(env);
      }

      if (path === '/v1/stats' && request.method === 'GET') {
        return await handleStats(env);
      }

      return jsonResponse({ error: 'Not Found' }, 404);
    } catch (err: any) {
      console.error('Unhandled telemetry worker error:', err);
      return jsonResponse({ error: 'Internal Server Error' }, 500);
    }
  },
};

async function handlePing(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let body: TelemetryPayload;
  try {
    const rawText = await request.text();
    if (rawText.length > MAX_PAYLOAD_BYTES) {
      return jsonResponse({ error: 'Payload Too Large (max 16KB)' }, 413);
    }
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  // Validate instance_id (must be valid UUID format to prevent key injection / garbage)
  if (!body.instance_id || typeof body.instance_id !== 'string' || !UUID_REGEX.test(body.instance_id)) {
    return jsonResponse({ error: 'Invalid or missing instance_id UUID' }, 400);
  }

  // Version must match strict allowlist (alphanumeric, dot, plus, hyphen, 1-32 chars)
  const VERSION_REGEX = /^[0-9A-Za-z.+-]{1,32}$/;
  const version = typeof body.version === 'string' && VERSION_REGEX.test(body.version.trim())
    ? body.version.trim()
    : 'unknown';

  const buildCommit = typeof body.build_commit === 'string' && /^[0-9a-fA-F]{7,40}$/.test(body.build_commit.trim())
    ? body.build_commit.trim()
    : null;

  // OS & Node
  const SAFE_ID_REGEX = /^[0-9A-Za-z._-]{1,16}$/;
  const osPlatform = typeof body.os?.platform === 'string' && SAFE_ID_REGEX.test(body.os.platform)
    ? body.os.platform
    : null;
  const osArch = typeof body.os?.arch === 'string' && SAFE_ID_REGEX.test(body.os.arch)
    ? body.os.arch
    : null;
  const nodeVersion = typeof body.os?.node_version === 'string' && /^[0-9A-Za-z.v-]{1,16}$/.test(body.os.node_version)
    ? body.os.node_version
    : null;

  // Runtime
  const isDocker = body.runtime?.is_docker === true ? 1 : 0;

  // Privacy-first Geo: country code from header forwarded by gateway or Cloudflare edge. Never log or store IP!
  const cfCountry = request.headers.get('cf-ipcountry') || (request as Request & { cf?: { country?: string } }).cf?.country;
  const country = typeof cfCountry === 'string' && cfCountry.length === 2 ? cfCountry.toUpperCase() : 'XX';

  // Feature flags sanitized (alphanumeric/underscore keys up to 32 chars, strictly boolean values)
  let featuresJson: string | null = null;
  if (body.features && typeof body.features === 'object') {
    const cleanFeatures: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(body.features)) {
      if (typeof v === 'boolean' && /^[a-z0-9_]{1,32}$/.test(k)) {
        cleanFeatures[k] = v;
      }
    }
    featuresJson = JSON.stringify(cleanFeatures);
  }

  // Coarse usage buckets (e.g. "0", "1-10", "11-50", "51-200", "200+")
  const VALID_ITEM_BUCKETS = new Set(['0', '1-10', '11-50', '51-200', '200+']);
  const VALID_USER_BUCKETS = new Set(['1', '2-5', '6+']);

  const itemsBucket = typeof body.usage?.items_bucket === 'string' && VALID_ITEM_BUCKETS.has(body.usage.items_bucket)
    ? body.usage.items_bucket
    : null;
  const storesBucket = typeof body.usage?.stores_bucket === 'string' && VALID_ITEM_BUCKETS.has(body.usage.stores_bucket)
    ? body.usage.stores_bucket
    : null;
  const usersBucket = typeof body.usage?.users_bucket === 'string' && VALID_USER_BUCKETS.has(body.usage.users_bucket)
    ? body.usage.users_bucket
    : null;

  // Upsert into D1
  await env.DB.prepare(`
    INSERT INTO instances (
      instance_id, first_seen_at, last_seen_at, version, build_commit,
      os_platform, os_arch, node_version, is_docker, country,
      features_json, items_bucket, stores_bucket, users_bucket, ping_count
    ) VALUES (?1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1)
    ON CONFLICT(instance_id) DO UPDATE SET
      last_seen_at = CURRENT_TIMESTAMP,
      version = excluded.version,
      build_commit = excluded.build_commit,
      os_platform = excluded.os_platform,
      os_arch = excluded.os_arch,
      node_version = excluded.node_version,
      is_docker = excluded.is_docker,
      country = excluded.country,
      features_json = excluded.features_json,
      items_bucket = excluded.items_bucket,
      stores_bucket = excluded.stores_bucket,
      users_bucket = excluded.users_bucket,
      ping_count = instances.ping_count + 1
  `).bind(
    body.instance_id,
    version,
    buildCommit,
    osPlatform,
    osArch,
    nodeVersion,
    isDocker,
    country,
    featuresJson,
    itemsBucket,
    storesBucket,
    usersBucket
  ).run();

  // Periodic pruning of dead instances (unseen for > 180 days) in background
  if (Math.random() < 0.05) {
    ctx.waitUntil(
      env.DB.prepare(`
        DELETE FROM instances
        WHERE last_seen_at < datetime('now', '-180 days')
      `).run().catch(() => null)
    );
  }

  return jsonResponse({
    ok: true,
    server_time: new Date().toISOString(),
  });
}

async function fetchStatsData(env: Env) {
  const activeStats = await env.DB.prepare(`
    SELECT
      COUNT(CASE WHEN last_seen_at >= datetime('now', '-1 day') THEN 1 END) as active_24h,
      COUNT(CASE WHEN last_seen_at >= datetime('now', '-7 days') THEN 1 END) as active_7d,
      COUNT(CASE WHEN last_seen_at >= datetime('now', '-30 days') THEN 1 END) as active_30d,
      COUNT(*) as total_instances,
      COUNT(CASE WHEN ping_count > 1 THEN 1 END) as returning_instances,
      COUNT(CASE WHEN ping_count = 1 THEN 1 END) as single_ping_instances,
      AVG(CASE WHEN last_seen_at >= datetime('now', '-30 days') THEN is_docker ELSE NULL END) as docker_ratio
    FROM instances
  `).first<{
    active_24h: number;
    active_7d: number;
    active_30d: number;
    total_instances: number;
    returning_instances: number;
    single_ping_instances: number;
    docker_ratio: number | null;
  }>();

  const topVersions = await env.DB.prepare(`
    SELECT version, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY version
    ORDER BY count DESC
    LIMIT 10
  `).all<{ version: string; count: number }>();

  const versionBuilds = await env.DB.prepare(`
    SELECT version, build_commit, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY version, build_commit
    ORDER BY count DESC, version DESC
    LIMIT 15
  `).all<{ version: string; build_commit: string | null; count: number }>();

  const topPlatforms = await env.DB.prepare(`
    SELECT os_platform, os_arch, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY os_platform, os_arch
    ORDER BY count DESC
    LIMIT 10
  `).all<{ os_platform: string; os_arch: string; count: number }>();

  const nodeVersions = await env.DB.prepare(`
    SELECT COALESCE(node_version, 'unknown') as node_version, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY node_version
    ORDER BY count DESC
    LIMIT 10
  `).all<{ node_version: string; count: number }>();

  const dailyNewInstalls = await env.DB.prepare(`
    SELECT DATE(first_seen_at) as date, COUNT(*) as count
    FROM instances
    WHERE first_seen_at >= datetime('now', '-30 days')
    GROUP BY DATE(first_seen_at)
    ORDER BY date ASC
  `).all<{ date: string; count: number }>();

  const itemsBuckets = await env.DB.prepare(`
    SELECT COALESCE(items_bucket, 'unknown') as bucket, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY items_bucket
  `).all<{ bucket: string; count: number }>();

  const storesBuckets = await env.DB.prepare(`
    SELECT COALESCE(stores_bucket, 'unknown') as bucket, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY stores_bucket
  `).all<{ bucket: string; count: number }>();

  const usersBuckets = await env.DB.prepare(`
    SELECT COALESCE(users_bucket, 'unknown') as bucket, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY users_bucket
  `).all<{ bucket: string; count: number }>();

  const featureAdoption = await env.DB.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN json_extract(features_json, '$.ai_enabled') = 1 THEN 1 ELSE 0 END) as ai_enabled,
      SUM(CASE WHEN json_extract(features_json, '$.remote_scraper_enabled') = 1 THEN 1 ELSE 0 END) as remote_scraper_enabled,
      SUM(CASE WHEN json_extract(features_json, '$.searxng_enabled') = 1 THEN 1 ELSE 0 END) as searxng_enabled,
      SUM(CASE WHEN json_extract(features_json, '$.sso_enabled') = 1 THEN 1 ELSE 0 END) as sso_enabled
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days') AND features_json IS NOT NULL
  `).first<{
    total: number;
    ai_enabled: number | null;
    remote_scraper_enabled: number | null;
    searxng_enabled: number | null;
    sso_enabled: number | null;
  }>();

  const topCountries = await env.DB.prepare(`
    SELECT country, COUNT(*) as count
    FROM instances
    WHERE last_seen_at >= datetime('now', '-30 days')
    GROUP BY country
    ORDER BY count DESC
    LIMIT 20
  `).all<{ country: string; count: number }>();

  const bucketOrder = ['0', '1-10', '11-50', '51-200', '200+', 'unknown'];
  const sortBuckets = (rows: { bucket: string; count: number }[]) =>
    [...rows].sort((a, b) => {
      const ia = bucketOrder.indexOf(a.bucket);
      const ib = bucketOrder.indexOf(b.bucket);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

  const totalInstances = activeStats?.total_instances ?? 0;
  const returningInstances = activeStats?.returning_instances ?? 0;
  const featureTotal = featureAdoption?.total ?? 0;

  return {
    generated_at: new Date().toISOString(),
    active_24h: activeStats?.active_24h ?? 0,
    active_7d: activeStats?.active_7d ?? 0,
    active_30d: activeStats?.active_30d ?? 0,
    total_instances: totalInstances,
    returning_instances: returningInstances,
    single_ping_instances: activeStats?.single_ping_instances ?? 0,
    returning_ratio: totalInstances > 0 ? Math.round((returningInstances / totalInstances) * 100) : 0,
    docker_ratio: activeStats?.docker_ratio != null ? Math.round(activeStats.docker_ratio * 100) : 0,
    versions: topVersions.results ?? [],
    version_builds: versionBuilds.results ?? [],
    platforms: topPlatforms.results ?? [],
    node_versions: nodeVersions.results ?? [],
    daily_new_installs: dailyNewInstalls.results ?? [],
    scale: {
      items: sortBuckets(itemsBuckets.results ?? []),
      stores: sortBuckets(storesBuckets.results ?? []),
      users: sortBuckets(usersBuckets.results ?? []),
    },
    features: {
      reported_count: featureTotal,
      ai_enabled: featureAdoption?.ai_enabled ?? 0,
      remote_scraper_enabled: featureAdoption?.remote_scraper_enabled ?? 0,
      searxng_enabled: featureAdoption?.searxng_enabled ?? 0,
      sso_enabled: featureAdoption?.sso_enabled ?? 0,
    },
    countries: topCountries.results ?? [],
  };
}

async function handleStats(env: Env): Promise<Response> {
  const stats = await fetchStatsData(env);
  return jsonResponse(stats, 200, {
    'Cache-Control': 'public, max-age=1800',
  });
}

async function renderDashboardHtml(env: Env): Promise<Response> {
  const stats = await fetchStatsData(env);

  // Safely serialize data into JavaScript strings escaping '<' and '>' to prevent inline <script> breakouts / XSS
  const escapeScriptJson = (str: string): string => str.replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const escapeHtml = (str: string): string =>
    str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const versionLabels = escapeScriptJson(JSON.stringify(stats.versions.map(v => v.version)));
  const versionCounts = escapeScriptJson(JSON.stringify(stats.versions.map(v => v.count)));

  const platformLabels = escapeScriptJson(JSON.stringify(stats.platforms.map(p => `${p.os_platform}/${p.os_arch}`)));
  const platformCounts = escapeScriptJson(JSON.stringify(stats.platforms.map(p => p.count)));

  const installLabels = escapeScriptJson(JSON.stringify(stats.daily_new_installs.map(d => d.date)));
  const installCounts = escapeScriptJson(JSON.stringify(stats.daily_new_installs.map(d => d.count)));

  const itemBucketLabels = escapeScriptJson(JSON.stringify(stats.scale.items.map(b => b.bucket)));
  const itemBucketCounts = escapeScriptJson(JSON.stringify(stats.scale.items.map(b => b.count)));

  const nodeLabels = escapeScriptJson(JSON.stringify(stats.node_versions.map(n => n.node_version)));
  const nodeCounts = escapeScriptJson(JSON.stringify(stats.node_versions.map(n => n.count)));

  const featureTotal = stats.features.reported_count || 1;
  const featurePcts = escapeScriptJson(JSON.stringify([
    Math.round((stats.features.remote_scraper_enabled / featureTotal) * 100),
    Math.round((stats.features.ai_enabled / featureTotal) * 100),
    Math.round((stats.features.searxng_enabled / featureTotal) * 100),
    Math.round((stats.features.sso_enabled / featureTotal) * 100),
  ]));

  const versionBuildRows = stats.version_builds
    .map(vb => `<tr><td><strong>${escapeHtml(vb.version)}</strong></td><td><code>${vb.build_commit ? escapeHtml(vb.build_commit) : '—'}</code></td><td style="text-align: right;">${vb.count}</td></tr>`)
    .join('');

  const countryRows = stats.countries
    .map(c => `<tr><td><strong>${escapeHtml(c.country || 'unknown')}</strong></td><td style="text-align: right;">${c.count}</td></tr>`)
    .join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>PriceStalker Telemetry Dashboard</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>
  <style>
    :root {
      --bg: #0f172a;
      --card-bg: #1e293b;
      --border: #334155;
      --text: #f8fafc;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --accent-green: #34d399;
      --accent-purple: #a78bfa;
      --accent-amber: #fbbf24;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      padding: 2rem;
      min-height: 100vh;
    }
    .container { max-width: 1180px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 2rem;
      border-bottom: 1px solid var(--border);
      padding-bottom: 1.5rem;
    }
    h1 { font-size: 1.75rem; font-weight: 700; color: #fff; }
    .subtitle { color: var(--text-muted); font-size: 0.875rem; margin-top: 0.25rem; }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      background: rgba(56, 189, 248, 0.1);
      color: var(--accent);
      border: 1px solid rgba(56, 189, 248, 0.2);
      padding: 0.35rem 0.75rem;
      border-radius: 9999px;
      font-size: 0.8rem;
      font-weight: 600;
    }
    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 1.25rem;
      margin-bottom: 2rem;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--border);
      border-radius: 0.75rem;
      padding: 1.25rem;
    }
    .card-title { color: var(--text-muted); font-size: 0.8rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; }
    .card-value { font-size: 2rem; font-weight: 700; margin-top: 0.5rem; color: #fff; }
    .card-desc { font-size: 0.75rem; color: var(--text-muted); margin-top: 0.25rem; }
    .charts-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(450px, 1fr));
      gap: 1.5rem;
      margin-bottom: 2rem;
    }
    .tables-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
      gap: 1.5rem;
      margin-bottom: 2rem;
    }
    .chart-container { position: relative; height: 260px; margin-top: 1rem; }
    table { width: 100%; border-collapse: collapse; margin-top: 0.75rem; font-size: 0.875rem; }
    th, td { padding: 0.6rem 0.75rem; border-bottom: 1px solid var(--border); text-align: left; }
    th { color: var(--text-muted); font-size: 0.75rem; text-transform: uppercase; }
    code { color: var(--accent); font-size: 0.8rem; }
    footer { text-align: center; color: var(--text-muted); font-size: 0.75rem; margin-top: 3rem; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>PriceStalker Telemetry</h1>
        <div class="subtitle">Cloudflare D1 Edge Analytics &amp; Fleet Insights</div>
      </div>
      <div class="badge">
        <span>Cloudflare Protected</span>
      </div>
    </header>

    <div class="metrics-grid">
      <div class="card">
        <div class="card-title">Total Registered</div>
        <div class="card-value">${stats.total_instances}</div>
        <div class="card-desc">${stats.returning_instances} returning &middot; ${stats.single_ping_instances} single-ping</div>
      </div>
      <div class="card">
        <div class="card-title">Active (24 Hours)</div>
        <div class="card-value" style="color: var(--accent-green);">${stats.active_24h}</div>
        <div class="card-desc">Seen in the past 24 hours</div>
      </div>
      <div class="card">
        <div class="card-title">Active (7 Days)</div>
        <div class="card-value" style="color: var(--accent-green);">${stats.active_7d}</div>
        <div class="card-desc">Seen in the past 7 days</div>
      </div>
      <div class="card">
        <div class="card-title">Active (30 Days)</div>
        <div class="card-value" style="color: var(--accent);">${stats.active_30d}</div>
        <div class="card-desc">Seen in the past 30 days</div>
      </div>
      <div class="card">
        <div class="card-title">Stickiness</div>
        <div class="card-value" style="color: var(--accent-amber);">${stats.returning_ratio}%</div>
        <div class="card-desc">Instances with &gt;1 ping</div>
      </div>
      <div class="card">
        <div class="card-title">Containerized</div>
        <div class="card-value" style="color: var(--accent-purple);">${stats.docker_ratio}%</div>
        <div class="card-desc">Docker deployments (30d)</div>
      </div>
    </div>

    <div class="charts-grid">
      <div class="card">
        <div class="card-title">Release Version Adoption (30d)</div>
        <div class="chart-container">
          <canvas id="versionChart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-title">Platform &amp; Architecture (30d)</div>
        <div class="chart-container">
          <canvas id="platformChart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-title">New Installs / Day (30d)</div>
        <div class="chart-container">
          <canvas id="installsChart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-title">Tracked Items Scale (30d)</div>
        <div class="chart-container">
          <canvas id="scaleChart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-title">Feature Adoption (30d, % of ${stats.features.reported_count})</div>
        <div class="chart-container">
          <canvas id="featuresChart"></canvas>
        </div>
      </div>

      <div class="card">
        <div class="card-title">Node.js Runtime (30d)</div>
        <div class="chart-container">
          <canvas id="nodeChart"></canvas>
        </div>
      </div>
    </div>

    <div class="tables-grid">
      <div class="card">
        <div class="card-title">Version &amp; Build Commit (30d)</div>
        <table>
          <thead>
            <tr><th>Version</th><th>Build Commit</th><th style="text-align: right;">Instances</th></tr>
          </thead>
          <tbody>
            ${versionBuildRows || '<tr><td colspan="3" style="text-align: center; color: var(--text-muted);">No records yet</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="card">
        <div class="card-title">Geographic Distribution (Country Codes - 30d)</div>
        <table>
          <thead>
            <tr><th>Country</th><th style="text-align: right;">Active Instances</th></tr>
          </thead>
          <tbody>
            ${countryRows || '<tr><td colspan="2" style="text-align: center; color: var(--text-muted);">No country records yet</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <footer>
      Last computed: ${stats.generated_at} &bull; Data privacy strictly enforced (zero PII, zero IPs, zero URLs stored)
    </footer>
  </div>

  <script>
    const chartOptions = {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: '#94a3b8' } }
      }
    };

    const barScales = {
      x: { ticks: { color: '#94a3b8' }, grid: { display: false } },
      y: { ticks: { color: '#94a3b8', precision: 0 }, grid: { color: '#334155' } }
    };

    new Chart(document.getElementById('versionChart'), {
      type: 'doughnut',
      data: {
        labels: ${versionLabels},
        datasets: [{
          data: ${versionCounts},
          backgroundColor: ['#38bdf8', '#34d399', '#a78bfa', '#fbbf24', '#f87171']
        }]
      },
      options: chartOptions
    });

    new Chart(document.getElementById('platformChart'), {
      type: 'bar',
      data: {
        labels: ${platformLabels},
        datasets: [{
          label: 'Instances',
          data: ${platformCounts},
          backgroundColor: '#38bdf8',
          borderRadius: 6
        }]
      },
      options: { ...chartOptions, scales: barScales }
    });

    new Chart(document.getElementById('installsChart'), {
      type: 'line',
      data: {
        labels: ${installLabels},
        datasets: [{
          label: 'New Installs',
          data: ${installCounts},
          borderColor: '#34d399',
          backgroundColor: 'rgba(52, 211, 153, 0.15)',
          fill: true,
          tension: 0.3
        }]
      },
      options: { ...chartOptions, scales: barScales }
    });

    new Chart(document.getElementById('scaleChart'), {
      type: 'bar',
      data: {
        labels: ${itemBucketLabels},
        datasets: [{
          label: 'Instances',
          data: ${itemBucketCounts},
          backgroundColor: '#a78bfa',
          borderRadius: 6
        }]
      },
      options: { ...chartOptions, scales: barScales }
    });

    new Chart(document.getElementById('featuresChart'), {
      type: 'bar',
      data: {
        labels: ['Remote Scraper', 'AI Extraction', 'SearXNG', 'SSO'],
        datasets: [{
          label: '% Enabled',
          data: ${featurePcts},
          backgroundColor: ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24'],
          borderRadius: 6
        }]
      },
      options: {
        ...chartOptions,
        indexAxis: 'y',
        scales: {
          x: { min: 0, max: 100, ticks: { color: '#94a3b8' }, grid: { color: '#334155' } },
          y: { ticks: { color: '#94a3b8' }, grid: { display: false } }
        }
      }
    });

    new Chart(document.getElementById('nodeChart'), {
      type: 'bar',
      data: {
        labels: ${nodeLabels},
        datasets: [{
          label: 'Instances',
          data: ${nodeCounts},
          backgroundColor: '#fbbf24',
          borderRadius: 6
        }]
      },
      options: { ...chartOptions, scales: barScales }
    });
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
      ...SECURITY_HEADERS,
    },
  });
}

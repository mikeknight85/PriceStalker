import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminAboutQuery } from '../../../../api/queries';
import { useToast } from '../../../../context/ToastContext';
import { useAuth } from '../../../auth';
import { formatDate } from '../../../../utils/format';
import Icon from '../../../../components/Icon';

const GITHUB_REPO_URL = 'https://github.com/mikeknight85/PriceStalker';

const tileStyle: React.CSSProperties = {
  background: 'var(--surface-raised, rgba(255, 255, 255, 0.03))',
  border: '1px solid var(--border)',
  borderRadius: '0.5rem',
  padding: '0.75rem 0.875rem',
  display: 'flex',
  flexDirection: 'column',
  gap: '0.25rem',
  minWidth: 0,
};

const tileLabelStyle: React.CSSProperties = {
  fontSize: '0.7rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.04em',
  color: 'var(--text-muted)',
};

function formatUptime(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return 'Unknown';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function inferFrontendChannel(): string {
  if (__APP_CHANNEL__) return __APP_CHANNEL__;
  if (__APP_VERSION__.includes('-beta')) return 'beta';
  if (__APP_VERSION__.includes('-dev')) return 'dev';
  return 'stable';
}

function shortCommit(sha: string | null | undefined): string | null {
  if (!sha) return null;
  const trimmed = sha.trim();
  return /^[0-9a-f]{7,40}$/i.test(trimmed) ? trimmed.slice(0, 7) : null;
}

function formatBuildDate(iso: string | null | undefined, locale?: string | null): string {
  if (!iso) return '—';
  return formatDate(iso, locale);
}

const StatusPill: React.FC<{ label: string; tone: 'ok' | 'warn' | 'muted' }> = ({ label, tone }) => {
  const dotColor =
    tone === 'ok'
      ? '#22c55e'
      : tone === 'warn'
        ? '#f59e0b'
        : 'var(--text-muted)';
  const bg =
    tone === 'ok'
      ? 'rgba(34, 197, 94, 0.1)'
      : tone === 'warn'
        ? 'rgba(245, 158, 11, 0.1)'
        : 'rgba(255, 255, 255, 0.04)';
  const borderColor =
    tone === 'ok'
      ? 'rgba(34, 197, 94, 0.3)'
      : tone === 'warn'
        ? 'rgba(245, 158, 11, 0.3)'
        : 'var(--border)';

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '0.375rem',
        padding: '0.15rem 0.55rem',
        borderRadius: '9999px',
        fontSize: '0.75rem',
        fontWeight: 600,
        border: `1px solid ${borderColor}`,
        background: bg,
        color: tone === 'muted' ? 'var(--text-muted)' : 'var(--text-primary)',
        width: 'fit-content',
      }}
    >
      <span
        style={{
          width: '0.45rem',
          height: '0.45rem',
          borderRadius: '9999px',
          background: dotColor,
          flexShrink: 0,
        }}
      />
      <span>{label}</span>
    </span>
  );
};

interface ServiceRowProps {
  name: string;
  versionDisplay: string;
  versionMuted?: boolean;
  channel: string | null;
  commitSha: string | null;
  buildDate: string | null;
  locale?: string | null;
  statusText?: string;
  statusTone?: 'ok' | 'warn' | 'muted';
  isLast?: boolean;
}

const ServiceRow: React.FC<ServiceRowProps> = ({
  name,
  versionDisplay,
  versionMuted = false,
  channel,
  commitSha,
  buildDate,
  locale,
  statusText,
  statusTone = 'ok',
  isLast = false,
}) => {
  const shortSha = shortCommit(commitSha);

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'minmax(140px, 1.1fr) minmax(150px, 1.5fr) minmax(90px, 0.8fr) minmax(90px, 0.8fr) minmax(110px, 1fr)',
        gap: '0.75rem',
        alignItems: 'center',
        padding: '0.875rem 1rem',
        borderBottom: isLast ? 'none' : '1px solid var(--border)',
        fontSize: '0.875rem',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
        <span style={{ fontWeight: 600 }}>{name}</span>
        {statusText && <StatusPill label={statusText} tone={statusTone} />}
      </div>
      <div
        style={{
          fontFamily: versionMuted ? 'inherit' : 'monospace',
          color: versionMuted ? 'var(--text-muted)' : 'inherit',
          fontSize: versionMuted ? '0.8125rem' : '0.875rem',
        }}
      >
        {versionDisplay}
      </div>
      <div>
        {channel ? (
          <span
            style={{
              display: 'inline-block',
              padding: '0.125rem 0.55rem',
              borderRadius: '9999px',
              fontSize: '0.75rem',
              fontWeight: 600,
              border: '1px solid var(--border)',
              background: 'var(--surface-raised, rgba(255, 255, 255, 0.04))',
              textTransform: 'lowercase',
            }}
          >
            {channel}
          </span>
        ) : (
          <span style={{ color: 'var(--text-muted)' }}>—</span>
        )}
      </div>
      <div style={{ fontFamily: 'monospace', fontSize: '0.8125rem' }}>
        {shortSha ? (
          <a
            href={`${GITHUB_REPO_URL}/commit/${commitSha}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: 'var(--primary)', textDecoration: 'none' }}
          >
            {shortSha}
          </a>
        ) : (
          <span style={{ color: 'var(--text-muted)' }}>—</span>
        )}
      </div>
      <div style={{ color: 'var(--text-muted)', fontSize: '0.8125rem' }}>
        {formatBuildDate(buildDate, locale)}
      </div>
    </div>
  );
};

const AboutSection: React.FC = () => {
  const { showToast } = useToast();
  const { user } = useAuth();
  const [copied, setCopied] = useState(false);

  const { data, isLoading, isError, refetch, isFetching } = useQuery(adminAboutQuery());

  const frontendVersion = __APP_VERSION__;
  const frontendChannel = inferFrontendChannel();
  const frontendCommit = __GIT_SHA__ || null;
  const frontendBuildDate = __BUILD_DATE__ || null;

  const backend = data?.backend;
  const database = data?.database;
  const scraper = data?.scraper;
  const integrations = data?.integrations;

  const versionMismatch = useMemo(() => {
    const base = (v: string) => v.split('+')[0];
    const versions = new Set<string>([base(frontendVersion)]);
    if (backend?.version) versions.add(base(backend.version));
    if (scraper?.configured && scraper?.reachable && scraper?.version) {
      versions.add(base(scraper.version));
    }
    return versions.size > 1;
  }, [frontendVersion, backend?.version, scraper?.configured, scraper?.reachable, scraper?.version]);

  const scraperPoolSummary = useMemo(() => {
    if (!scraper?.configured) return 'Not configured';
    if (scraper.enabled === false) return 'Switched off';
    if (!scraper.reachable) return scraper.error || 'Unreachable';
    const parts: string[] = [];
    if (scraper.chromiumVersion) parts.push(scraper.chromiumVersion);
    if (scraper.pool) parts.push(`Pool ${scraper.pool.active}/${scraper.pool.max} active`);
    return parts.length > 0 ? parts.join(' · ') : 'Connected (legacy /health)';
  }, [scraper]);

  const diagnosticMarkdown = useMemo(() => {
    const lines = [
      '### PriceStalker Diagnostics',
      `- **Frontend:** v${frontendVersion} (${frontendChannel})${shortCommit(frontendCommit) ? ` [${shortCommit(frontendCommit)}]` : ''}`,
      `- **Backend:** ${backend?.version ? `v${backend.version} (${backend.channel})` : 'Unavailable'}${shortCommit(backend?.commitSha) ? ` [${shortCommit(backend?.commitSha)}]` : ''}`,
      `- **Scraper:** ${
        !scraper?.configured
          ? 'Not configured'
          : scraper.enabled === false
          ? 'Switched off'
          : scraper.reachable
            ? `${scraper.version ? `v${scraper.version}` : 'Connected (legacy)'}${scraper.channel ? ` (${scraper.channel})` : ''}${scraper.chromiumVersion ? ` - ${scraper.chromiumVersion}` : ''}`
            : `Unreachable (${scraper.error || 'error'})`
      }`,
      `- **Runtime:** ${backend?.nodeVersion || 'Unknown'} on ${backend?.platform || 'Unknown'}/${backend?.arch || 'Unknown'} (TZ: ${backend?.timezone || 'Unknown'})`,
      `- **Database:** ${database?.version || 'Unknown'}`,
      `- **Latest Migration:** ${database?.latestMigration || 'Unknown'}`,
      `- **Integrations:** SSO=${integrations?.ssoEnabled ? 'enabled' : 'disabled'}, AI=${integrations?.aiConfigured ? `${integrations.aiProvider || 'enabled'}${integrations.aiModel ? ` (${integrations.aiModel})` : ''}` : 'disabled'}, Proxy=${integrations?.proxyConfigured ? 'enabled' : 'disabled'}, Fallback SMTP=${integrations?.fallbackSmtpConfigured ? 'enabled' : 'disabled'}, SearXNG=${integrations?.searxngEnabled ? 'enabled' : 'disabled'}`,
    ];
    return lines.join('\n');
  }, [frontendVersion, frontendChannel, frontendCommit, backend, database, scraper, integrations]);

  const handleCopyDiagnostics = async () => {
    try {
      await navigator.clipboard.writeText(diagnosticMarkdown);
      setCopied(true);
      showToast('Diagnostic summary copied to clipboard', 'success');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast('Failed to copy diagnostics to clipboard', 'error');
    }
  };

  const backendVersionDisplay = isLoading
    ? 'Loading...'
    : backend?.version
      ? `v${backend.version}`
      : 'Unavailable';

  const scraperVersionDisplay = !scraper?.configured || scraper.enabled === false
    ? '—'
    : !scraper.reachable
      ? 'Unavailable'
      : scraper.version
        ? `v${scraper.version}`
        : 'Legacy (/health only)';

  return (
    <div className="settings-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', gap: '1rem', flexWrap: 'wrap' }}>
        <h2 className="settings-card-title" style={{ margin: 0 }}>About</h2>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => refetch()}
          disabled={isFetching}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem' }}
        >
          <Icon name="refresh" />
          <span>{isFetching ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Service Versions */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="info" />
            <span>Service Versions</span>
          </h3>
          <p style={{ margin: '0.25rem 0 0', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
            Running versions and build metadata for each PriceStalker container.
          </p>
        </div>

        <div className="card-body">

        {versionMismatch && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              padding: '0.625rem 0.75rem',
              borderRadius: '0.375rem',
              border: '1px solid var(--warning)',
              background: 'rgba(245, 158, 11, 0.1)',
              color: 'var(--warning)',
              fontSize: '0.8125rem',
              marginBottom: '0.75rem',
            }}
          >
            <Icon name="alertTriangle" />
            <span>
              Service versions do not match. Check that all containers were updated to the same image tag.
            </span>
          </div>
        )}

        {isError && (
          <div style={{ color: 'var(--danger)', fontSize: '0.875rem', marginBottom: '0.75rem' }}>
            Failed to load backend diagnostics. Showing frontend build info only.
          </div>
        )}

        <div
          style={{
            overflowX: 'auto',
            border: '1px solid var(--border)',
            borderRadius: '0.5rem',
            background: 'var(--surface-raised, rgba(255, 255, 255, 0.02))',
          }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(140px, 1.1fr) minmax(150px, 1.5fr) minmax(90px, 0.8fr) minmax(90px, 0.8fr) minmax(110px, 1fr)',
              gap: '0.75rem',
              padding: '0.65rem 1rem',
              borderBottom: '1px solid var(--border)',
              background: 'rgba(255, 255, 255, 0.02)',
              fontSize: '0.7rem',
              fontWeight: 600,
              color: 'var(--text-muted)',
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            <div>Service</div>
            <div>Version</div>
            <div>Channel</div>
            <div>Commit</div>
            <div>Built</div>
          </div>

          <ServiceRow
            name="Frontend"
            versionDisplay={`v${frontendVersion}`}
            channel={frontendChannel}
            commitSha={frontendCommit}
            buildDate={frontendBuildDate}
            locale={user?.locale}
          />
          <ServiceRow
            name="Backend"
            versionDisplay={backendVersionDisplay}
            versionMuted={isLoading || !backend?.version}
            channel={backend?.channel ?? null}
            commitSha={backend?.commitSha ?? null}
            buildDate={backend?.buildDate ?? null}
            locale={user?.locale}
          />
          <ServiceRow
            name="Scraper"
            versionDisplay={scraperVersionDisplay}
            versionMuted={!scraper?.configured || !scraper.reachable || !scraper.version}
            channel={scraper?.channel ?? null}
            commitSha={scraper?.commitSha ?? null}
            buildDate={scraper?.buildDate ?? null}
            locale={user?.locale}
            statusText={
              !scraper?.configured
                ? 'Not configured'
                : scraper.enabled === false
                ? 'Switched off'
                : scraper.reachable
                  ? 'Connected'
                  : scraper.error || 'Unreachable'
            }
            statusTone={
              !scraper?.configured || scraper.enabled === false
                ? 'muted'
                : scraper.reachable
                  ? 'ok'
                  : 'warn'
            }
            isLast
          />
        </div>
        </div>
      </div>

      {/* Runtime & Database */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="cpu" />
            <span>Runtime &amp; Database</span>
          </h3>
        </div>
        <div className="card-body">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: '0.75rem',
              fontSize: '0.875rem',
            }}
          >
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Node.js</span>
            <span style={{ fontFamily: 'monospace', fontWeight: 500 }}>{backend?.nodeVersion || 'Unknown'}</span>
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>OS / Architecture</span>
            <span style={{ fontFamily: 'monospace', fontWeight: 500 }}>
              {backend ? `${backend.platform} / ${backend.arch}` : 'Unknown'}
            </span>
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Timezone</span>
            <span style={{ fontFamily: 'monospace', fontWeight: 500 }}>{backend?.timezone || 'Unknown'}</span>
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Backend Uptime</span>
            <span style={{ fontWeight: 500 }}>{formatUptime(backend?.uptimeSeconds)}</span>
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Latest Migration</span>
            <span style={{ fontFamily: 'monospace', fontSize: '0.8125rem', wordBreak: 'break-word' }}>
              {database?.latestMigration || 'Unknown'}
            </span>
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Chromium / Pool</span>
            <span style={{ fontFamily: 'monospace', fontSize: '0.8125rem', wordBreak: 'break-word' }}>
              {scraperPoolSummary}
            </span>
          </div>
          <div style={{ ...tileStyle, gridColumn: '1 / -1' }}>
            <span style={tileLabelStyle}>PostgreSQL</span>
            <span style={{ fontFamily: 'monospace', fontSize: '0.8125rem', wordBreak: 'break-word' }}>
              {database?.version || 'Unknown'}
            </span>
          </div>
        </div>
        </div>
      </div>

      {/* Active Integrations */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="sliders" />
            <span>Active Integrations</span>
          </h3>
        </div>
        <div className="card-body">
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
              gap: '0.75rem',
              fontSize: '0.875rem',
            }}
          >
          <div style={tileStyle}>
            <span style={tileLabelStyle}>SSO / OIDC</span>
            <StatusPill
              label={integrations?.ssoEnabled ? 'Enabled' : 'Disabled'}
              tone={integrations?.ssoEnabled ? 'ok' : 'muted'}
            />
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>AI Engine</span>
            <StatusPill
              label={integrations?.aiConfigured ? (integrations.aiProvider || 'Configured') : 'Not configured'}
              tone={integrations?.aiConfigured ? 'ok' : 'muted'}
            />
            {integrations?.aiConfigured && integrations.aiModel && (
              <span style={{ fontFamily: 'monospace', fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.125rem' }}>
                {integrations.aiModel}
              </span>
            )}
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>HTTP Proxy</span>
            <StatusPill
              label={integrations?.proxyConfigured ? 'Configured' : 'Direct'}
              tone={integrations?.proxyConfigured ? 'ok' : 'muted'}
            />
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>Fallback SMTP</span>
            <StatusPill
              label={integrations?.fallbackSmtpConfigured ? 'Configured' : 'Not configured'}
              tone={integrations?.fallbackSmtpConfigured ? 'ok' : 'muted'}
            />
          </div>
          <div style={tileStyle}>
            <span style={tileLabelStyle}>SearXNG Discovery</span>
            <StatusPill
              label={integrations?.searxngEnabled ? 'Enabled' : 'Disabled'}
              tone={integrations?.searxngEnabled ? 'ok' : 'muted'}
            />
          </div>
        </div>
        </div>
      </div>

      {/* Support & Diagnostics */}
      <div className="card">
        <div className="card-header">
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Icon name="clipboard" />
            <span>Support &amp; Diagnostics</span>
          </h3>
        </div>
        <div className="card-body">
          <p style={{ margin: '0 0 1rem', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
            Copy a sanitized environment summary (no credentials, tokens, or internal URLs) to attach to bug reports.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleCopyDiagnostics}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem' }}
          >
            <Icon name={copied ? 'check' : 'clipboard'} />
            <span>{copied ? 'Copied Diagnostics' : 'Copy Diagnostic Summary'}</span>
          </button>
          <a
            href={`${GITHUB_REPO_URL}/releases`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', textDecoration: 'none' }}
          >
            <Icon name="tag" />
            <span>Releases</span>
          </a>
          <a
            href={`${GITHUB_REPO_URL}/blob/main/CHANGELOG.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', textDecoration: 'none' }}
          >
            <Icon name="fileText" />
            <span>Changelog</span>
          </a>
          <a
            href={`${GITHUB_REPO_URL}/issues/new/choose`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.375rem', textDecoration: 'none' }}
          >
            <Icon name="link" />
            <span>Report an Issue</span>
          </a>
        </div>
        </div>
      </div>
      </div>
    </div>
  );
};

export default AboutSection;

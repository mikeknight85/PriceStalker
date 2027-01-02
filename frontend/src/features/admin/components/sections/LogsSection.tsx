import { useState, useEffect, useCallback, Fragment } from 'react';
import { Link } from '@tanstack/react-router';
import { AdminSystemService } from '../../services/AdminSystemService';
import { useToast } from '../../../../context/ToastContext';
import { apiErrorMessage } from '../../../../api/error';
import ConfirmationModal from '../../../../components/ConfirmationModal';
import type { SystemLog } from '../../../../types/api';
import { useAuth } from '../../../auth';
import { formatDateTime } from '../../../../utils/format';
import { logTraceSteps } from './logTrace';

interface LogsSectionProps {
  onSearchRetailer: (domain: string) => void;
}

type LogScope = 'system' | 'scrape' | 'all';

const LOG_SCOPE_META: Record<LogScope, { label: string; description: string; purgeTitle: string }> = {
  system: {
    label: 'System Events',
    description: 'HTTP errors, authentication, database slow queries, scheduler, notifications, and server events.',
    purgeTitle: 'Purge System Events',
  },
  scrape: {
    label: 'Scrape & Extraction',
    description: 'Product fetches, extraction traces, bot challenges, retailer auto-config, and AI runs.',
    purgeTitle: 'Purge Scrape & Extraction Logs',
  },
  all: {
    label: 'All Logs',
    description: 'Combined timeline across system and scraping events.',
    purgeTitle: 'Purge All System Logs',
  },
};

function hasMeaningfulDetails(log: SystemLog): boolean {
  return Boolean(log.details && typeof log.details === 'object' && Object.keys(log.details).length > 0);
}

export default function LogsSection({ onSearchRetailer }: LogsSectionProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [logScope, setLogScope] = useState<LogScope>('system');
  const [logs, setLogs] = useState<SystemLog[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [logPage, setLogPage] = useState(1);
  const [logPages, setLogPages] = useState(1);
  const [logSearch, setLogSearch] = useState('');
  const [logLevel, setLogLevel] = useState('');
  const [logContext, setLogContext] = useState('');
  const [requestIdFilter, setRequestIdFilter] = useState('');
  const [domainFilter, setDomainFilter] = useState('');
  const [productIdFilter, setProductIdFilter] = useState<number | null>(null);
  const [isLogsLoading, setIsLogsLoading] = useState(false);
  const [selectedLogIds, setSelectedLogIds] = useState<number[]>([]);
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);
  const [availableContexts, setAvailableContexts] = useState<string[]>([]);
  const [isAutoRefresh, setIsAutoRefresh] = useState(false);

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showPurgeConfirm, setShowPurgeConfirm] = useState(false);

  const fetchLogs = useCallback(async (page: number) => {
    setIsLogsLoading(true);
    try {
      const res = await AdminSystemService.getLogs({
        page,
        limit: 50,
        scope: logScope,
        search: logSearch,
        level: logLevel,
        context: logContext,
        ...(requestIdFilter ? { requestId: requestIdFilter } : {}),
        ...(domainFilter ? { domain: domainFilter } : {}),
        ...(productIdFilter !== null ? { productId: productIdFilter } : {}),
      });
      // The list and the filter options are rendered with .map(), so a response
      // missing either array takes the whole admin page down through the
      // ErrorBoundary rather than degrading to an empty table or filter.
      setLogs(Array.isArray(res.logs) ? res.logs : []);
      setTotalCount(res.total ?? 0);
      setLogPage(page);
      setLogPages(res.pages ?? 1);
      setAvailableContexts(Array.isArray(res.contexts) ? res.contexts : []);
    } catch (err) {
      showToast('Failed to load logs', 'error', apiErrorMessage(err));
    } finally {
      setIsLogsLoading(false);
    }
  }, [logScope, logSearch, logLevel, logContext, requestIdFilter, domainFilter, productIdFilter, showToast]);

  useEffect(() => {
    fetchLogs(1);
  }, [logScope, logLevel, logContext, requestIdFilter, domainFilter, productIdFilter, fetchLogs]);

  useEffect(() => {
    if (isAutoRefresh && !isLogsLoading) {
      const interval = setInterval(() => fetchLogs(logPage), 10000);
      return () => clearInterval(interval);
    }
  }, [isAutoRefresh, isLogsLoading, logPage, fetchLogs]);

  const handleScopeChange = (nextScope: LogScope) => {
    if (nextScope === logScope) return;
    setLogScope(nextScope);
    setLogContext('');
    setExpandedLogId(null);
    setSelectedLogIds([]);
  };

  const handleDeleteLogs = async () => {
    if (selectedLogIds.length === 0) return;
    const count = selectedLogIds.length;
    try {
      await AdminSystemService.deleteLogs(selectedLogIds);
      showToast(`${count} log(s) deleted`, 'success');
      setSelectedLogIds([]);
      fetchLogs(logPage);
    } catch (err) { showToast('Failed to delete logs', 'error', apiErrorMessage(err)); }
  };

  const handleClearLogs = async () => {
    try {
      await AdminSystemService.clearLogs({
        scope: logScope,
        level: logLevel || undefined,
        context: logContext || undefined,
        search: logSearch || undefined,
        requestId: requestIdFilter || undefined,
        domain: domainFilter || undefined,
        productId: productIdFilter ?? undefined,
      });
      showToast('Logs purged', 'success');
      fetchLogs(1);
    } catch (err) { showToast('Failed to purge logs', 'error', apiErrorMessage(err)); }
  };

  const hasStructuredFilters = Boolean(requestIdFilter || domainFilter || productIdFilter !== null);

  const clearStructuredFilters = () => {
    setRequestIdFilter('');
    setDomainFilter('');
    setProductIdFilter(null);
  };

  const handleFilterRelated = (requestId: string) => {
    setLogScope('all');
    setLogLevel('');
    setLogContext('');
    setLogSearch('');
    setDomainFilter('');
    setProductIdFilter(null);
    setRequestIdFilter(requestId);
    setExpandedLogId(null);
  };

  const activeScopeMeta = LOG_SCOPE_META[logScope];

  return (
    <div className="admin-section-wrapper">
      <ConfirmationModal
        isOpen={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={handleDeleteLogs}
        title="Delete Log Entries"
        message={`Are you sure you want to delete ${selectedLogIds.length} selected log entries?`}
        confirmText="Delete Entries"
        isDanger={true}
      />
      <ConfirmationModal
        isOpen={showPurgeConfirm}
        onClose={() => setShowPurgeConfirm(false)}
        onConfirm={handleClearLogs}
        title={activeScopeMeta.purgeTitle}
        message={`Are you sure you want to purge all ${activeScopeMeta.label.toLowerCase()} matching current filters? This cannot be undone.`}
        confirmText="Purge"
        isDanger={true}
      />
      <div className="settings-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
          <h2 className="settings-card-title">System Event Log</h2>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', flex: '1' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer', marginRight: '0.5rem' }}>
              <input type="checkbox" checked={isAutoRefresh} onChange={e => setIsAutoRefresh(e.target.checked)} />
              <span className="mobile-hide">Auto Refresh</span>
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              {selectedLogIds.length > 0 && <button className="btn btn-danger btn-sm" onClick={() => setShowDeleteConfirm(true)}>Del ({selectedLogIds.length})</button>}
              <button className="btn btn-secondary btn-sm" style={{ minWidth: '85px' }} onClick={() => fetchLogs(logPage)} disabled={isLogsLoading}>{isLogsLoading ? '...' : 'Refresh'}</button>
              <button className="btn btn-danger btn-sm" onClick={() => setShowPurgeConfirm(true)}>Purge</button>
            </div>
          </div>
        </div>

        <div style={{ marginBottom: '1.5rem' }}>
          <div className="log-scope-tabs" role="tablist" aria-label="Log category">
            {(Object.keys(LOG_SCOPE_META) as LogScope[]).map(scopeKey => (
              <button
                key={scopeKey}
                type="button"
                role="tab"
                aria-selected={logScope === scopeKey}
                className={`log-scope-tab ${logScope === scopeKey ? 'active' : ''}`}
                onClick={() => handleScopeChange(scopeKey)}
              >
                {LOG_SCOPE_META[scopeKey].label}
              </button>
            ))}
          </div>
          <p className="settings-card-description" style={{ marginBottom: 0 }}>
            {activeScopeMeta.description}
          </p>
        </div>

        <div className="form-grid" style={{ marginBottom: hasStructuredFilters ? '1rem' : '1.5rem' }}>
          <div className="form-group">
            <label>Search Content</label>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                className="form-control"
                style={{ minWidth: 0, flex: 1 }}
                value={logSearch}
                onChange={e => setLogSearch(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && fetchLogs(1)}
                placeholder="Search message, URL, domain, or request ID..."
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => fetchLogs(1)}
                disabled={isLogsLoading}
              >
                Search
              </button>
            </div>
          </div>
          <div className="form-group">
            <label>Level Filter</label>
            <select className="form-control" value={logLevel} onChange={e => setLogLevel(e.target.value)}>
              <option value="">All Severities</option>
              <option value="ERROR,WARN">Problems (Errors &amp; Warnings)</option>
              <option value="ERROR">Errors</option>
              <option value="WARN">Warnings</option>
              <option value="INFO">Information</option>
              <option value="DEBUG">Debug</option>
            </select>
          </div>
          <div className="form-group">
            <label>Context Filter</label>
            <select className="form-control" value={logContext} onChange={e => setLogContext(e.target.value)}>
              <option value="">All Sources</option>
              {availableContexts.map(ctx => <option key={ctx} value={ctx}>{ctx}</option>)}
            </select>
          </div>
        </div>

        {hasStructuredFilters && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1.5rem' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600 }}>Active Filters:</span>
            {requestIdFilter && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem' }}
                onClick={() => setRequestIdFilter('')}
              >
                Request: {requestIdFilter} x
              </button>
            )}
            {domainFilter && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem' }}
                onClick={() => setDomainFilter('')}
              >
                Domain: {domainFilter} x
              </button>
            )}
            {productIdFilter !== null && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem' }}
                onClick={() => setProductIdFilter(null)}
              >
                Product: {productIdFilter} x
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ fontSize: '0.75rem', padding: '0.15rem 0.5rem' }}
              onClick={clearStructuredFilters}
            >
              Clear filters
            </button>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.875rem', color: 'var(--text-muted)', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.25rem' }}>
          <span>Showing {logs.length} of {totalCount} events</span>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => fetchLogs(logPage - 1)} disabled={logPage <= 1 || isLogsLoading}>Prev</button>
            <span style={{ display: 'flex', alignItems: 'center', padding: '0 0.5rem' }}>{logPage} / {logPages}</span>
            <button className="btn btn-secondary btn-sm" onClick={() => fetchLogs(logPage + 1)} disabled={logPage >= logPages || isLogsLoading}>Next</button>
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table className="users-table responsive-log-table" style={{ borderBottom: 'none' }}>
            <thead>
              <tr>
                <th style={{ width: '36px' }}><input type="checkbox" checked={selectedLogIds.length === logs.length && logs.length > 0} onChange={e => setSelectedLogIds(e.target.checked ? logs.map(l => l.id) : [])} /></th>
                <th style={{ width: '148px' }} className="mobile-hide">Timestamp</th>
                <th style={{ width: '78px' }}>Level</th>
                <th style={{ width: '108px' }} className="mobile-hide">Source</th>
                <th>Message</th>
                <th style={{ width: '68px', textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
               {logs.map(log => {
                 const canExpand = hasMeaningfulDetails(log) || log.message.length > 120;
                 const traceSteps = logTraceSteps(log.details);
                 const domainValue = log.details?.retailer_domain || log.details?.domain;
                 const extraEntries = log.details
                   ? Object.entries(log.details).filter(([k]) => !['steps', 'trace', 'error', 'stack', 'sql'].includes(k))
                   : [];

                 return (
                 <Fragment key={log.id}>
                   <tr style={{ fontSize: '0.8125rem', background: expandedLogId === log.id ? 'rgba(var(--primary-rgb), 0.05)' : 'none' }}>
                      <td className="log-select-cell"><input type="checkbox" checked={selectedLogIds.includes(log.id)} onChange={e => setSelectedLogIds(prev => e.target.checked ? [...prev, log.id] : prev.filter(id => id !== log.id))} /></td>
                      <td style={{ color: 'var(--text-muted)' }} className="mobile-hide log-timestamp-cell">{formatDateTime(log.created_at, user?.locale)}</td>
                      <td className="log-level-cell">
                        <span style={{
                          fontWeight: 700, fontSize: '0.65rem', padding: '0.125rem 0.4rem', borderRadius: '4px',
                          background: log.level === 'ERROR' ? 'rgba(239, 68, 68, 0.1)' : log.level === 'WARN' ? 'rgba(245, 158, 11, 0.1)' : 'rgba(16, 185, 129, 0.1)',
                          color: log.level === 'ERROR' ? '#ef4444' : log.level === 'WARN' ? '#f59e0b' : '#10b981'
                        }}>{log.level}</span>
                      </td>
                      <td style={{ fontWeight: 600 }} className="mobile-hide">{log.context}</td>
                      <td className="log-message-cell">
                        <div className="log-message-content">
                          {log.message.replace(/<[^>]*>?/gm, '')}
                        </div>
                      </td>
                      <td className="log-action-cell" style={{ textAlign: 'right' }}>
                        {canExpand ? (
                          <button className="btn btn-secondary btn-sm" onClick={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)} style={{ padding: '0.25rem 0.5rem' }}>
                            {expandedLogId === log.id ? 'Hide' : 'View'}
                          </button>
                        ) : (
                          <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>—</span>
                        )}
                      </td>
                   </tr>
                   {expandedLogId === log.id && (
                     <tr className="details-row">
                       <td colSpan={6} style={{ padding: '0 0 1.5rem 0', background: 'rgba(var(--primary-rgb), 0.05)' }}>
                         <div style={{ background: 'var(--surface)', padding: '1rem', borderRadius: '0.75rem', border: '1px solid var(--border)', fontSize: '0.8125rem', overflowX: 'auto', boxShadow: 'var(--shadow)' }}>
                            <div style={{ marginBottom: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Event Details <span style={{ fontWeight: 400, fontSize: '0.75rem', color: 'var(--text-muted)' }}>({formatDateTime(log.created_at, user?.locale)})</span></span>
                              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                {log.details?.tokens && (
                                  <>
                                    <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.4rem', borderRadius: '4px', background: 'rgba(59, 130, 246, 0.1)', color: '#3b82f6', border: '1px solid rgba(59, 130, 246, 0.2)' }}>
                                      In: {log.details.tokens.input}
                                    </span>
                                    <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.4rem', borderRadius: '4px', background: 'rgba(16, 185, 129, 0.1)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
                                      Out: {log.details.tokens.output}
                                    </span>
                                  </>
                                )}
                                {log.details?.requestId && (
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    style={{ fontSize: '0.65rem', height: '20px', padding: '0 0.5rem', display: 'flex', alignItems: 'center' }}
                                    onClick={() => handleFilterRelated(log.details!.requestId!)}
                                  >
                                    Related Events
                                  </button>
                                )}
                                {log.details?.product_id && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ fontSize: '0.65rem', height: '20px', padding: '0 0.5rem', display: 'flex', alignItems: 'center' }}
                                      onClick={() => { setProductIdFilter(log.details!.product_id!); setExpandedLogId(null); }}
                                    >
                                      Filter Product
                                    </button>
                                    <Link to="/products/$productId" params={{ productId: String(log.details.product_id) }} className="btn btn-secondary btn-sm" style={{ fontSize: '0.65rem', height: '20px', padding: '0 0.5rem', display: 'flex', alignItems: 'center' }}>
                                      Product
                                    </Link>
                                  </>
                                )}
                                {domainValue && (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      style={{ fontSize: '0.65rem', height: '20px', padding: '0 0.5rem', display: 'flex', alignItems: 'center' }}
                                      onClick={() => { setDomainFilter(domainValue); setExpandedLogId(null); }}
                                    >
                                      Filter Domain
                                    </button>
                                    <button
                                      className="btn btn-secondary btn-sm"
                                      style={{ fontSize: '0.65rem', height: '20px', padding: '0 0.5rem', display: 'flex', alignItems: 'center' }}
                                      onClick={() => onSearchRetailer(domainValue)}
                                    >
                                      Retailer
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                            <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: '1.5rem', padding: '1rem', background: 'var(--background)', borderRadius: '0.5rem', border: '1px solid var(--border)', color: 'var(--text)' }}>
                              {log.message.replace(/<[^>]*>?/gm, '')}
                            </div>

                            {traceSteps.length > 0 && (
                              <div style={{ marginBottom: '1.5rem' }}>
                                <div style={{ marginBottom: '0.75rem', fontWeight: 700, fontSize: '0.9rem' }}>Process Flow</div>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                  {traceSteps.map((step, idx) => (
                                    <div key={idx} style={{
                                      padding: '0.5rem 0.75rem',
                                      background: 'var(--background)',
                                      borderLeft: `3px solid ${step.toLowerCase().includes('failed') || step.toLowerCase().includes('error') || step.toLowerCase().includes('block') ? 'var(--danger)' : 'var(--primary)'}`,
                                      fontSize: '0.75rem',
                                      display: 'flex',
                                      gap: '0.75rem',
                                      alignItems: 'center'
                                    }}>
                                      <span style={{ opacity: 0.5, fontWeight: 700, minWidth: '20px' }}>{idx + 1}</span>
                                      <span style={{ wordBreak: 'break-word' }}>{step.replace(/<[^>]*>?/gm, '')}</span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {log.details && (
                              <>
                                <div style={{ marginBottom: '0.5rem', fontWeight: 700, fontSize: '0.9rem' }}>Technical Data</div>
                                {log.details.error && (
                                  <div style={{ marginBottom: '0.5rem', padding: '0.75rem', background: 'rgba(239, 68, 68, 0.05)', border: '1px solid rgba(239, 68, 68, 0.2)', borderRadius: '0.5rem', color: 'var(--danger)', fontSize: '0.75rem', fontFamily: 'monospace', wordBreak: 'break-word' }}>
                                    <strong>Error:</strong> {typeof log.details.error === 'string' ? log.details.error : JSON.stringify(log.details.error)}
                                  </div>
                                )}
                                {log.details.stack && (
                                  <div style={{ marginBottom: '0.5rem', padding: '0.75rem', background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '0.5rem', color: 'var(--text-muted)', fontSize: '0.7rem', fontFamily: 'monospace', maxHeight: '150px', overflowY: 'auto', wordBreak: 'break-all' }}>
                                    <strong>Stack Trace:</strong><br/>
                                    {log.details.stack}
                                  </div>
                                )}
                                {typeof log.details.sql === 'string' && (
                                  <div style={{ marginBottom: '0.5rem', padding: '0.75rem', background: 'var(--background)', border: '1px solid var(--border)', borderRadius: '0.5rem', color: 'var(--text)', fontSize: '0.7rem', fontFamily: 'monospace', maxHeight: '150px', overflowY: 'auto', wordBreak: 'break-all' }}>
                                    <strong>SQL:</strong><br/>
                                    {log.details.sql}
                                  </div>
                                )}
                                {extraEntries.length > 0 && (
                                  <pre style={{
                                    margin: 0,
                                    padding: '0.75rem',
                                    background: 'var(--background)',
                                    borderRadius: '0.5rem',
                                    fontSize: '0.75rem',
                                    border: '1px solid var(--border)',
                                    whiteSpace: 'pre-wrap',
                                    wordBreak: 'break-all'
                                  }}>
                                    {JSON.stringify(Object.fromEntries(extraEntries), null, 2)}
                                  </pre>
                                )}
                              </>
                            )}
                         </div>
                       </td>
                     </tr>
                   )}
                 </Fragment>
                 );
               })}
               {logs.length === 0 && (
                 <tr><td colSpan={6} style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-muted)' }}>No system events found matching your criteria.</td></tr>
               )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

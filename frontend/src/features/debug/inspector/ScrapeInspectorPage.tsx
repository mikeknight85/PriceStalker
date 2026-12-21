import React, { useState } from 'react';
import { Link } from '@tanstack/react-router';
import Layout from '../../../layouts/Layout';
import ErrorBoundary from '../../../components/ErrorBoundary';
import Icon from '../../../components/Icon';
import { useToast } from '../../../context/ToastContext';
import { useAuth } from '../../auth';
import { SelectorDiagnosticCategory } from '../../../types/api';
import { formatPrice } from '../../../utils/format';
import ImagePreview from '../components/ImagePreview';
import InlineSelectorTester from './InlineSelectorTester';
import SelectorAuditTable from './SelectorAuditTable';
import { formatFailureReason } from './inspectorUtils';
import { useScrapeInspector } from './useScrapeInspector';
import './ScrapeInspector.css';

export default function ScrapeInspectorPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const { state, actions } = useScrapeInspector();

  const [showFetchOptions, setShowFetchOptions] = useState(false);
  const [testerSelector, setTesterSelector] = useState('');
  const [testerCategory, setTesterCategory] = useState<SelectorDiagnosticCategory>('price');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void actions.inspectUrl();
  };

  const handleCopyJson = async () => {
    if (!state.result) return;
    try {
      const { html: _omitted, ...rest } = state.result;
      await navigator.clipboard.writeText(JSON.stringify(rest, null, 2));
      showToast('Copied inspection payload to clipboard', 'success');
    } catch {
      showToast('Could not copy to clipboard', 'error');
    }
  };

  const getFullDebugUrl = (path: string) => {
    const apiBase = import.meta.env.VITE_API_URL || '';
    return `${apiBase}${path}`;
  };

  if (state.isEnabled === false) {
    return (
      <Layout>
        <div className="si-container">
          <div className="si-disabled-box">
            <Icon name="lock" size="2.5rem" />
            <h2>Debug Access Restricted</h2>
            <p>
              The debug tools are currently disabled. An administrator can enable
              them in System Settings.
            </p>
          </div>
        </div>
      </Layout>
    );
  }

  const { result } = state;
  const activeDomain =
    state.baselineConfig?.domain || result?.resolvedDomain || null;

  return (
    <Layout>
      <div className="si-container">
        <header className="si-header">
          <div>
            <h1 className="si-title">
              <Icon name="search" /> Scrape Inspector
            </h1>
            <p className="si-subtitle">
              Paste a product URL or Product ID to see what extracted, which
              selectors failed, and test fixes without re-fetching.
            </p>
          </div>
          <div className="si-header-links">
            <Link to="/admin/retailers" className="si-link-btn">
              <Icon name="store" /> Retailers
            </Link>
            <Link to="/admin/debug" className="si-link-btn">
              <Icon name="wrench" /> Classic Workstation
            </Link>
          </div>
        </header>

        {/* Target Bar */}
        <section className="si-card si-target-card">
          <form onSubmit={handleSubmit} className="si-target-form">
            <input
              type="text"
              className="si-input si-target-input"
              value={state.input}
              onChange={(e) => state.setInput(e.target.value)}
              placeholder="Paste a product URL (https://...) or Product ID (e.g. 42)"
              aria-label="Product URL or ID"
            />
            <button
              type="button"
              className={`si-btn si-btn-secondary ${showFetchOptions || state.fetchOptions.enabled ? 'is-active' : ''}`}
              onClick={() => setShowFetchOptions((v) => !v)}
              title="Override browser scraper or proxy settings for this fetch"
            >
              <Icon name="sliders" /> Fetch Options
            </button>
            <button
              type="submit"
              className="si-btn si-btn-primary"
              disabled={state.isFetching || !state.input.trim()}
            >
              {state.isFetching ? 'Inspecting...' : 'Inspect'}
            </button>
          </form>

          {showFetchOptions && (
            <div className="si-fetch-options">
              <label className="si-toggle-inline">
                <input
                  type="checkbox"
                  checked={state.fetchOptions.enabled}
                  onChange={(e) =>
                    state.setFetchOptions({
                      ...state.fetchOptions,
                      enabled: e.target.checked,
                    })
                  }
                />
                <span>Override retailer fetch transport</span>
              </label>

              {state.fetchOptions.enabled && (
                <div className="si-fetch-flags">
                  <label className="si-toggle-inline">
                    <input
                      type="checkbox"
                      checked={state.fetchOptions.useBrowserScraper}
                      onChange={(e) =>
                        state.setFetchOptions({
                          ...state.fetchOptions,
                          useBrowserScraper: e.target.checked,
                        })
                      }
                    />
                    <span>Browser Scraper</span>
                  </label>
                  <label className="si-toggle-inline">
                    <input
                      type="checkbox"
                      checked={state.fetchOptions.useProxyHttp}
                      onChange={(e) =>
                        state.setFetchOptions({
                          ...state.fetchOptions,
                          useProxyHttp: e.target.checked,
                        })
                      }
                    />
                    <span>HTTP Proxy</span>
                  </label>
                  <label className="si-toggle-inline">
                    <input
                      type="checkbox"
                      checked={state.fetchOptions.useProxyBrowser}
                      onChange={(e) =>
                        state.setFetchOptions({
                          ...state.fetchOptions,
                          useProxyBrowser: e.target.checked,
                        })
                      }
                    />
                    <span>Browser Proxy</span>
                  </label>
                </div>
              )}
            </div>
          )}

          {state.recentUrls.length > 0 && (
            <div className="si-recent-row">
              <span className="si-recent-label">
                <Icon name="clock" /> Recent:
              </span>
              {state.recentUrls.map((item) => (
                <button
                  key={item.url}
                  type="button"
                  className="si-recent-chip"
                  onClick={() => {
                    state.setInput(item.url);
                    void actions.inspectUrl(item.url);
                  }}
                  title={item.url}
                >
                  {item.domain}
                </button>
              ))}
            </div>
          )}
        </section>

        {!result && !state.isFetching && (
          <div className="si-empty-state">
            <Icon name="search" size="2.25rem" />
            <h2>Ready to inspect</h2>
            <p>
              Enter any product URL or tracked Product ID above to inspect its
              selectors, denoiser pruning, and consensus decision.
            </p>
          </div>
        )}

        {result && (
          <>
            {/* Summary Card */}
            <ErrorBoundary section="Scrape Summary">
              <section className="si-card si-summary-card">
                <div className="si-summary-top">
                  <div className="si-summary-main">
                    <div className="si-thumb">
                      <ImagePreview src={result.imageUrl} size={88} />
                    </div>
                    <div className="si-summary-info">
                      <div className="si-summary-meta">
                        <span className="si-retailer-tag">
                          {result.retailerName || activeDomain || 'Unknown Retailer'}
                        </span>
                        {state.baselineConfig ? (
                          <Link
                            to="/admin/retailers"
                            search={{ retailer: state.baselineConfig.domain }}
                            className="si-config-pill is-configured"
                          >
                            Config: {state.baselineConfig.domain}
                          </Link>
                        ) : (
                          <span className="si-config-pill is-generic">
                            Using global defaults (no retailer config)
                          </span>
                        )}
                        {result.fromCache && (
                          <span className="si-config-pill is-cached">
                            Cached dry-run
                          </span>
                        )}
                      </div>

                      <h2 className="si-product-title">
                        {result.name || 'No product title extracted'}
                      </h2>

                      <div className="si-price-row">
                        <span className="si-price-value">
                          {result.price
                            ? formatPrice(result.price.price, result.price.currency, user?.locale)
                            : 'No Price'}
                        </span>
                        <span className={`si-stock-pill si-stock-${result.stockStatus}`}>
                          {result.stockStatus.replace(/_/g, ' ')}
                        </span>
                        {result.selectedMethod && (
                          <span className="si-method-pill">
                            via {result.selectedMethod}
                          </span>
                        )}
                        {result.memberPrice && (
                          <span className="si-secondary-pill">
                            Member:{' '}
                            {formatPrice(
                              result.memberPrice.price,
                              result.memberPrice.currency,
                              user?.locale
                            )}
                          </span>
                        )}
                        {result.originalPrice && (
                          <span className="si-secondary-pill">
                            Original:{' '}
                            {formatPrice(
                              result.originalPrice.price,
                              result.originalPrice.currency,
                              user?.locale
                            )}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="si-summary-actions">
                    {result.debugFileUrl && (
                      <a
                        href={getFullDebugUrl(result.debugFileUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="si-btn si-btn-secondary si-btn-sm"
                      >
                        Open raw HTML
                      </a>
                    )}
                    <button
                      type="button"
                      className="si-btn si-btn-secondary si-btn-sm"
                      onClick={() => void handleCopyJson()}
                    >
                      <Icon name="clipboard" /> Copy JSON
                    </button>
                    <button
                      type="button"
                      className="si-btn si-btn-secondary si-btn-sm"
                      onClick={() => void actions.inspectUrl(state.resolvedUrl)}
                      disabled={state.isFetching}
                    >
                      <Icon name="refresh" /> Re-fetch
                    </button>
                  </div>
                </div>

                {!result.price && (
                  <div className="si-alert si-alert-warn mt-3">
                    <Icon name="alertTriangle" />{' '}
                    {formatFailureReason(result.failureReason, result.failureDetail)}
                  </div>
                )}
              </section>
            </ErrorBoundary>

            {/* Sticky Save Bar (only when draft changes exist) */}
            {state.diffSummary.hasChanges && (
              <div className="si-save-bar">
                <div className="si-save-diff">
                  <strong>
                    Unsaved changes for {activeDomain || 'new retailer'}:
                  </strong>
                  <div className="si-diff-chips">
                    {state.diffSummary.items.map((item) => (
                      <span key={item.field} className="si-diff-chip">
                        {item.label}:
                        {item.added.length > 0 && ` +${item.added.length}`}
                        {item.removed.length > 0 && ` -${item.removed.length}`}
                        {item.reordered && ' reordered'}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="si-save-actions">
                  <button
                    type="button"
                    className="si-btn si-btn-secondary si-btn-sm"
                    onClick={actions.resetDraft}
                    disabled={state.isSaving || state.isEvaluating}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="si-btn si-btn-primary si-btn-sm"
                    onClick={() => void actions.saveChanges()}
                    disabled={state.isSaving || state.isEvaluating}
                  >
                    <Icon name="save" />{' '}
                    {state.isSaving ? 'Saving...' : 'Save to Retailer Config'}
                  </button>
                </div>
              </div>
            )}

            {/* Per-Selector Audit Table */}
            <ErrorBoundary section="Selector Audit">
              <SelectorAuditTable
                diagnostics={result.selectorDiagnostics || []}
                baselineConfig={state.baselineConfig}
                draftChanges={state.draftChanges}
                onRemoveSelector={actions.removeSelector}
                onPrioritizeSelector={(cat, sel) => actions.addSelector(cat, sel, true)}
                onPromoteDefault={(cat, sel) => actions.addSelector(cat, sel, true)}
                onTestSelector={(sel, cat) => {
                  setTesterSelector(sel);
                  setTesterCategory(cat);
                }}
              />
            </ErrorBoundary>

            {/* Inline Selector Tester */}
            <ErrorBoundary section="Selector Tester">
              <InlineSelectorTester
                selector={testerSelector}
                onSelectorChange={setTesterSelector}
                category={testerCategory}
                onCategoryChange={setTesterCategory}
                cachedHtml={state.cachedHtml}
                userLocale={user?.locale}
                isEvaluating={state.isEvaluating}
                onTestServerSide={actions.testSingleSelector}
                onAddAndRetest={(cat, sel) =>
                  actions.addSelector(cat, sel, cat !== 'exclusion')
                }
              />
            </ErrorBoundary>

            {/* Collapsible Pipeline Trace */}
            <ErrorBoundary section="Pipeline Trace">
              <details className="si-card si-trace-details">
                <summary className="si-trace-summary">
                  <span>
                    <Icon name="code" /> Pipeline Trace (
                    {Array.isArray(result.extractionSteps)
                      ? result.extractionSteps.length
                      : 0}{' '}
                    steps)
                  </span>
                </summary>
                <div className="si-trace-list">
                  {Array.isArray(result.extractionSteps) &&
                  result.extractionSteps.length > 0 ? (
                    result.extractionSteps.map((step, i) => (
                      <div key={i} className="si-trace-row">
                        <span className="si-trace-idx">{i + 1}</span>
                        <code className="si-trace-text">{step}</code>
                      </div>
                    ))
                  ) : (
                    <div className="si-muted-note">No trace steps recorded.</div>
                  )}
                </div>
              </details>
            </ErrorBoundary>
          </>
        )}
      </div>
    </Layout>
  );
}

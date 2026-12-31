import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import Layout from '../../../layouts/Layout';
import ErrorBoundary from '../../../components/ErrorBoundary';
import Icon from '../../../components/Icon';
import { useAuth } from '../../auth';
import { SelectorDiagnosticCategory } from '../../../types/api';
import CandidatesTable from './CandidatesTable';
import FetchOptions from './FetchOptions';
import InlineSelectorTester from './InlineSelectorTester';
import ScrapeSummary from './ScrapeSummary';
import SelectorAuditTable from './SelectorAuditTable';
import { useScrapeInspector } from './useScrapeInspector';
import './ScrapeInspector.css';

export default function ScrapeInspectorPage() {
  const { user } = useAuth();
  const { state, actions } = useScrapeInspector();
  const { result, target, baselineConfig, draft, diff, isBusy } = state;

  const [showFetchOptions, setShowFetchOptions] = useState(false);
  const [testerSelector, setTesterSelector] = useState('');
  const [testerCategory, setTesterCategory] = useState<SelectorDiagnosticCategory>('price');

  if (state.isEnabled === false) {
    return (
      <Layout>
        <div className="si-container">
          <div className="si-disabled-box">
            <Icon name="lock" size="2.5rem" />
            <h2>Debug Access Restricted</h2>
            <p>The Scrape Inspector is switched off. An administrator can turn on the debug page under Admin, System.</p>
          </div>
        </div>
      </Layout>
    );
  }

  const steps = Array.isArray(result?.extractionSteps) ? result.extractionSteps : [];
  // Fetching a page drops the draft, so that needs a decision first.
  const isFetchBlocked = isBusy || diff.hasChanges;

  return (
    <Layout>
      <div className="si-container">
        <header className="si-header">
          <div>
            <h1 className="si-title">
              <Icon name="search" /> Scrape Inspector
            </h1>
            <p className="si-subtitle">
              See what was read from a product page, which selectors failed and why, and try fixes without fetching it again.
            </p>
          </div>
          <div className="si-header-links">
            <Link to="/admin/retailers" className="si-link-btn">
              <Icon name="store" /> Retailers
            </Link>
          </div>
        </header>

        <ErrorBoundary section="Inspect a Page">
          <section className="si-card">
            <form
              className="si-target-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!isFetchBlocked) void actions.inspectInput(state.input);
              }}
            >
              <input
                type="text"
                className="si-input si-target-input"
                value={state.input}
                onChange={(e) => actions.setInput(e.target.value)}
                placeholder="Product URL (https://...) or product ID (e.g. 42)"
                aria-label="Product URL or ID"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
              />
              <button
                type="button"
                className={`si-btn si-btn-secondary ${showFetchOptions || state.fetchOverride ? 'is-active' : ''}`}
                aria-expanded={showFetchOptions}
                onClick={() => setShowFetchOptions((v) => !v)}
              >
                <Icon name="sliders" /> Fetch Options{state.fetchOverride ? ' (on)' : ''}
              </button>
              <button type="submit" className="si-btn si-btn-primary" disabled={isFetchBlocked || !state.input.trim()}>
                {state.isFetching ? 'Inspecting...' : 'Inspect'}
              </button>
            </form>
            {diff.hasChanges && <p className="si-card-subtitle">Save or discard your changes to inspect another page.</p>}

            {showFetchOptions && (
              <FetchOptions config={baselineConfig} value={state.fetchOverride} onChange={actions.setFetchOverride} />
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
                    disabled={isFetchBlocked}
                    onClick={() => {
                      actions.setInput(item.url);
                      void actions.inspectInput(item.url);
                    }}
                    title={item.url}
                  >
                    {item.domain}
                  </button>
                ))}
              </div>
            )}
          </section>
        </ErrorBoundary>

        {!result && !state.isFetching && (
          <div className="si-empty-state">
            <Icon name="search" size="2.25rem" />
            <h2>Ready to inspect</h2>
            <p>Enter a product URL or the ID of a tracked product. An ID also uses the option that product tracks.</p>
          </div>
        )}

        {result && target && (
          <>
            <ErrorBoundary section="Scrape Summary">
              <ScrapeSummary
                result={result}
                config={baselineConfig}
                productId={target.productId}
                userLocale={user?.locale}
                isBusy={isBusy}
                hasUnsavedChanges={diff.hasChanges}
                onRefetch={() => void actions.inspect(target)}
              />
            </ErrorBoundary>

            {diff.hasChanges && (
              <div className="si-save-bar" role="region" aria-label="Unsaved changes">
                <div className="si-save-diff">
                  <strong>Unsaved changes for {baselineConfig?.domain || result.resolvedDomain || 'this retailer'}:</strong>
                  <div className="si-diff-chips">
                    {diff.items.map((item) => (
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
                    onClick={() => void actions.resetDraft()}
                    disabled={isBusy}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="si-btn si-btn-primary si-btn-sm"
                    onClick={() => void actions.saveChanges()}
                    disabled={isBusy}
                  >
                    <Icon name="save" /> {state.isSaving ? 'Saving...' : 'Save to Retailer Config'}
                  </button>
                </div>
              </div>
            )}

            <ErrorBoundary section="Selector Audit">
              <SelectorAuditTable
                diagnostics={result.selectorDiagnostics ?? []}
                baselineConfig={baselineConfig}
                draft={draft}
                isBusy={isBusy}
                onRemoveSelector={(category, selector) => void actions.removeSelector(category, selector)}
                onUseSelector={(category, selector) => void actions.addSelector(category, selector)}
                onTestSelector={(selector, category) => {
                  setTesterSelector(selector);
                  setTesterCategory(category);
                }}
              />
            </ErrorBoundary>

            <ErrorBoundary section="Selector Tester">
              <InlineSelectorTester
                selector={testerSelector}
                onSelectorChange={setTesterSelector}
                category={testerCategory}
                onCategoryChange={setTesterCategory}
                html={state.html}
                userLocale={user?.locale}
                isBusy={isBusy}
                onTest={actions.testSelector}
                onAdd={(category, selector) => void actions.addSelector(category, selector)}
              />
            </ErrorBoundary>

            <ErrorBoundary section="Candidates">
              <CandidatesTable
                result={result}
                userLocale={user?.locale}
                isBusy={isBusy}
                onUseSelector={(category, selector) => void actions.addSelector(category, selector)}
              />
            </ErrorBoundary>

            <ErrorBoundary section="Pipeline Trace">
              <details className="si-card">
                <summary className="si-trace-summary">
                  <Icon name="code" /> Pipeline Trace ({steps.length} steps)
                </summary>
                <div className="si-trace-list">
                  {steps.length === 0 && <div className="si-muted-note">No steps were recorded.</div>}
                  {steps.map((step, i) => (
                    <div key={i} className="si-trace-row">
                      <span className="si-trace-idx">{i + 1}</span>
                      <code className="si-trace-text">{step}</code>
                    </div>
                  ))}
                </div>
              </details>
            </ErrorBoundary>
          </>
        )}
      </div>
    </Layout>
  );
}

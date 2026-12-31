import { useDeferredValue, useMemo, useState } from 'react';
import { apiErrorMessage } from '../../../api/error';
import Icon from '../../../components/Icon';
import { SelectorDiagnosticCategory, SingleSelectorEvalResult } from '../../../types/api';
import { stockStatusLabel } from '../../../utils/availability';
import { formatPrice } from '../../../utils/format';
import { parseSelector } from '../../../utils/selectorDsl';
import { MAX_MATCHES, evaluateLiveSelector } from '../utils/liveSelector';
import { CATEGORIES, CATEGORY_LABELS } from './inspectorUtils';

interface InlineSelectorTesterProps {
  selector: string;
  onSelectorChange: (value: string) => void;
  category: SelectorDiagnosticCategory;
  onCategoryChange: (category: SelectorDiagnosticCategory) => void;
  html: string;
  userLocale?: string | null;
  isBusy: boolean;
  onTest: (selector: string, category: SelectorDiagnosticCategory) => Promise<SingleSelectorEvalResult>;
  onAdd: (category: SelectorDiagnosticCategory, selector: string) => void;
}

export default function InlineSelectorTester({
  selector, onSelectorChange, category, onCategoryChange, html, userLocale, isBusy, onTest, onAdd,
}: InlineSelectorTesterProps) {
  const [tested, setTested] = useState<{ category: SelectorDiagnosticCategory; result: SingleSelectorEvalResult } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  const trimmed = selector.trim();
  const previewed = useDeferredValue(trimmed);
  // A regex is only run on the server, which stops one that takes too long. Here
  // it would freeze the tab.
  const preview = useMemo(
    () => (previewed && parseSelector(previewed).engine !== 'regex' ? evaluateLiveSelector(html, previewed) : null),
    [html, previewed]
  );
  const result = tested && tested.category === category && tested.result.selector === trimmed ? tested.result : null;

  const handleTest = async () => {
    setIsTesting(true);
    setError(null);
    try {
      setTested({ category, result: await onTest(trimmed, category) });
    } catch (err) {
      setTested(null);
      setError(apiErrorMessage(err, 'Failed to test the selector'));
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <section className="si-card">
      <div className="si-card-header">
        <div>
          <h2 className="si-card-title">
            <Icon name="flask" /> Try a Selector
          </h2>
          <p className="si-card-subtitle">Runs on the page that was already fetched, the way the scraper would run it.</p>
        </div>
        {preview && (
          <div className="si-live-hint">
            {preview.error ? (
              <span className="si-text-danger">Syntax error</span>
            ) : (
              <span>
                On the page: {preview.matches.length}
                {preview.matches.length === MAX_MATCHES && '+'} element(s)
              </span>
            )}
          </div>
        )}
      </div>

      <form
        className="si-tester-controls"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed && !isTesting && !isBusy) void handleTest();
        }}
      >
        <select
          className="si-select"
          value={category}
          onChange={(e) => onCategoryChange(e.target.value as SelectorDiagnosticCategory)}
          aria-label="Selector category"
        >
          {CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>{CATEGORY_LABELS[cat]}</option>
          ))}
        </select>
        <input
          type="text"
          className="si-input si-input-mono"
          value={selector}
          onChange={(e) => {
            setError(null);
            onSelectorChange(e.target.value);
          }}
          aria-label="Selector"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="e.g. .price-now, meta[itemprop='price']::attr(content), xpath://span[@id='price']"
        />
        <button type="submit" className="si-btn si-btn-secondary" disabled={!trimmed || isTesting || isBusy}>
          {isTesting ? 'Testing...' : 'Test'}
        </button>
        <button
          type="button"
          className="si-btn si-btn-primary"
          onClick={() => onAdd(category, trimmed)}
          disabled={!trimmed || isTesting || isBusy}
        >
          <Icon name="plus" /> Add &amp; Re-test
        </button>
      </form>

      {error && (
        <div className="si-alert si-alert-error mt-3" role="alert">
          <Icon name="alertTriangle" /> {error}
        </div>
      )}

      {result && (
        <div className="si-tester-result" data-testid="selector-test-result">
          {result.error ? (
            <div className="si-alert si-alert-error">
              <Icon name="alertTriangle" /> {result.error}
            </div>
          ) : category === 'exclusion' ? (
            <div className="si-muted-note">
              {result.rawMatchCount === 0
                ? 'Nothing on the page matches, so it would remove nothing.'
                : `Would remove ${result.rawMatchCount} element(s) before extraction.`}
            </div>
          ) : (
            <>
              <div className="si-tester-stats">
                <span>Engine: <strong>{result.engine}</strong> ({result.method})</span>
                <span>Raw HTML: <strong>{result.rawMatchCount}</strong></span>
                <span>After Denoiser: <strong>{result.denoisedMatchCount}</strong></span>
              </div>
              {result.prunedReason && (
                <div className="si-alert si-alert-warn">
                  <Icon name="alertTriangle" /> {result.prunedReason}
                </div>
              )}
              {result.rawMatchCount === 0 && <div className="si-muted-note">Nothing on the page matches.</div>}
              {result.matches.length > 0 && (
                <div className="si-tester-matches">
                  {result.matches.map((m, idx) => (
                    <div key={idx} className="si-tester-match-row">
                      <code className="si-match-val">{m.value || '(empty)'}</code>
                      {m.parsedPrice && (
                        <span className="si-parsed-chip">
                          Parsed: {formatPrice(m.parsedPrice.price, m.parsedPrice.currency, userLocale)}
                        </span>
                      )}
                      {m.status && <span className="si-cat-pill">Stock: {stockStatusLabel(m.status)}</span>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {preview && !preview.error && preview.matches.length > 0 && (
        <details className="mt-3">
          <summary className="si-muted-note">Matched elements on the page</summary>
          <div className="si-tester-matches mt-3">
            {preview.matches.map((m, idx) => (
              <div key={idx} className="si-tester-match-row">
                <span className="si-cat-pill">&lt;{m.tagName}&gt;</span>
                <code className="si-match-val">{m.value || '(empty)'}</code>
                <span className="si-match-attrs">
                  {Object.entries(m.attributes).map(([name, value]) => `${name}="${value.slice(0, 120)}"`).join(' ')}
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

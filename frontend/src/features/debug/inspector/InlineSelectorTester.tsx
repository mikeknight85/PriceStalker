import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import { apiErrorMessage } from '../../../api/error';
import {
  SelectorDiagnosticCategory,
  SingleSelectorEvalResult,
} from '../../../types/api';
import { formatPrice } from '../../../utils/format';
import { evaluateLiveSelector } from '../utils/liveSelector';
import { CATEGORY_LABELS } from './inspectorUtils';

interface InlineSelectorTesterProps {
  selector: string;
  onSelectorChange: (value: string) => void;
  category: SelectorDiagnosticCategory;
  onCategoryChange: (category: SelectorDiagnosticCategory) => void;
  cachedHtml: string;
  userLocale?: string | null;
  isEvaluating: boolean;
  onTestServerSide: (selector: string) => Promise<SingleSelectorEvalResult>;
  onAddAndRetest: (category: SelectorDiagnosticCategory, selector: string) => void;
}

const CATEGORIES: SelectorDiagnosticCategory[] = [
  'price',
  'deal-price',
  'member-price',
  'original-price',
  'pre-order-price',
  'name',
  'retailer',
  'image',
  'stock',
  'exclusion',
];

export default function InlineSelectorTester({
  selector,
  onSelectorChange,
  category,
  onCategoryChange,
  cachedHtml,
  userLocale,
  isEvaluating,
  onTestServerSide,
  onAddAndRetest,
}: InlineSelectorTesterProps) {
  const [serverResult, setServerResult] = useState<SingleSelectorEvalResult | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);

  const clientPreview = useMemo(
    () => evaluateLiveSelector(cachedHtml, selector),
    [cachedHtml, selector]
  );

  const handleServerTest = async () => {
    const trimmed = selector.trim();
    if (!trimmed) return;
    setIsTesting(true);
    setServerError(null);
    try {
      const res = await onTestServerSide(trimmed);
      setServerResult(res);
    } catch (err) {
      setServerError(apiErrorMessage(err, 'Failed to test selector'));
      setServerResult(null);
    } finally {
      setIsTesting(false);
    }
  };

  const handleAdd = () => {
    const trimmed = selector.trim();
    if (!trimmed) return;
    onAddAndRetest(category, trimmed);
  };

  return (
    <section className="si-card">
      <div className="si-card-header">
        <div>
          <h2 className="si-card-title">
            <Icon name="flask" /> Try a Selector (Zero Re-fetch)
          </h2>
          <p className="si-card-subtitle">
            Tests against the already-fetched HTML using the real backend Cheerio, Denoiser, and price parser.
          </p>
        </div>
        {selector.trim() && (
          <div className="si-live-hint">
            {clientPreview.error ? (
              <span className="si-text-danger">Syntax error</span>
            ) : (
              <span>Raw DOM preview: {clientPreview.matches.length} match(es)</span>
            )}
          </div>
        )}
      </div>

      <div className="si-tester-controls">
        <select
          className="si-select"
          value={category}
          onChange={(e) => onCategoryChange(e.target.value as SelectorDiagnosticCategory)}
          aria-label="Selector category"
        >
          {CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABELS[cat]}
            </option>
          ))}
        </select>

        <input
          type="text"
          className="si-input si-input-mono"
          value={selector}
          onChange={(e) => {
            onSelectorChange(e.target.value);
            if (serverResult && serverResult.selector !== e.target.value.trim()) {
              setServerResult(null);
            }
          }}
          placeholder="e.g. .price-now, meta[itemprop='price']::attr(content), xpath://span[@id='price']"
        />

        <button
          type="button"
          className="si-btn si-btn-secondary"
          onClick={() => void handleServerTest()}
          disabled={!selector.trim() || isTesting || isEvaluating}
        >
          {isTesting ? 'Testing...' : 'Test on Cached HTML'}
        </button>

        <button
          type="button"
          className="si-btn si-btn-primary"
          onClick={handleAdd}
          disabled={!selector.trim() || isEvaluating}
        >
          <Icon name="plus" /> Add &amp; Re-test
        </button>
      </div>

      {serverError && (
        <div className="si-alert si-alert-error mt-3">
          <Icon name="alertTriangle" /> {serverError}
        </div>
      )}

      {serverResult && (
        <div className="si-tester-result">
          <div className="si-tester-stats">
            <span>Engine: <strong>{serverResult.engine}</strong> ({serverResult.method})</span>
            <span>Raw HTML: <strong>{serverResult.rawMatchCount}</strong></span>
            <span>After Denoiser: <strong>{serverResult.denoisedMatchCount}</strong></span>
          </div>

          {serverResult.error && (
            <div className="si-alert si-alert-error">
              <Icon name="alertTriangle" /> {serverResult.error}
            </div>
          )}

          {serverResult.prunedReason && (
            <div className="si-alert si-alert-warn">
              <Icon name="alertTriangle" /> {serverResult.prunedReason}
            </div>
          )}

          {!serverResult.error && serverResult.matches.length > 0 && (
            <div className="si-tester-matches">
              {serverResult.matches.map((m, idx) => (
                <div key={idx} className="si-tester-match-row">
                  <code className="si-match-val">{m.value || '(empty)'}</code>
                  {m.parsedPrice && (
                    <span className="si-parsed-chip">
                      Parsed: {formatPrice(m.parsedPrice.price, m.parsedPrice.currency, userLocale)}
                    </span>
                  )}
                  {m.status && (
                    <span className="si-cat-pill">Stock: {m.status}</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {!serverResult.error && serverResult.denoisedMatchCount === 0 && !serverResult.prunedReason && (
            <div className="si-muted-note">No elements matched in the fetched HTML.</div>
          )}
        </div>
      )}
    </section>
  );
}

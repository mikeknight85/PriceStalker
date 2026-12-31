import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import {
  RetailerConfig,
  SelectorDiagnosticCategory,
  SelectorDiagnosticEntry,
  SelectorDiagnosticStatus,
} from '../../../types/api';
import { CATEGORY_LABELS, SelectorDraft, getEffectiveSelectorList } from './inspectorUtils';

interface SelectorAuditTableProps {
  diagnostics: SelectorDiagnosticEntry[];
  baselineConfig: RetailerConfig | null;
  draft: SelectorDraft;
  /** While the page is being fetched or tried again, so that edits cannot overtake each other. */
  isBusy: boolean;
  onRemoveSelector: (category: SelectorDiagnosticCategory, selector: string) => void;
  /** Puts a selector first in the retailer's list. */
  onUseSelector: (category: SelectorDiagnosticCategory, selector: string) => void;
  onTestSelector: (selector: string, category: SelectorDiagnosticCategory) => void;
}

type FilterGroup = 'price' | 'all' | 'name' | 'image' | 'stock' | 'exclusion';

const PRICE_CATEGORIES = new Set<SelectorDiagnosticCategory>([
  'price',
  'deal-price',
  'member-price',
  'original-price',
  'pre-order-price',
]);

const STATUS_LABELS: Record<SelectorDiagnosticStatus, string> = {
  winner: 'Winner',
  matched: 'Matched',
  parse_failed: 'Parse Failed',
  pruned: 'Pruned',
  no_match: 'No Match',
  invalid: 'Invalid',
};

export default function SelectorAuditTable({
  diagnostics,
  baselineConfig,
  draft,
  isBusy,
  onRemoveSelector,
  onUseSelector,
  onTestSelector,
}: SelectorAuditTableProps) {
  const [filterGroup, setFilterGroup] = useState<FilterGroup>('price');
  const [showIdleDefaults, setShowIdleDefaults] = useState(false);

  const safeDiagnostics = useMemo(() => (Array.isArray(diagnostics) ? diagnostics : []), [diagnostics]);

  const filtered = useMemo(() => {
    const matches = safeDiagnostics.filter((entry) => {
      // There are dozens of defaults and most fit other shops, so they would bury the rest.
      if (!showIdleDefaults && entry.tier === 'default' && entry.status === 'no_match') return false;
      if (filterGroup === 'all') return true;
      if (filterGroup === 'price') return PRICE_CATEGORIES.has(entry.category);
      if (filterGroup === 'name') return entry.category === 'name' || entry.category === 'retailer';
      return entry.category === filterGroup;
    });
    // The retailer's own selectors first. Otherwise in the order the scraper runs them.
    return [...matches.filter((e) => e.tier !== 'default'), ...matches.filter((e) => e.tier === 'default')];
  }, [filterGroup, safeDiagnostics, showIdleDefaults]);

  const counts = useMemo(() => {
    const byGroup: Record<FilterGroup, number> = {
      price: 0,
      all: safeDiagnostics.length,
      name: 0,
      image: 0,
      stock: 0,
      exclusion: 0,
    };
    for (const d of safeDiagnostics) {
      if (PRICE_CATEGORIES.has(d.category)) byGroup.price++;
      else if (d.category === 'name' || d.category === 'retailer') byGroup.name++;
      else if (d.category === 'image') byGroup.image++;
      else if (d.category === 'stock') byGroup.stock++;
      else if (d.category === 'exclusion') byGroup.exclusion++;
    }
    return byGroup;
  }, [safeDiagnostics]);

  return (
    <section className="si-card">
      <div className="si-card-header">
        <div>
          <h2 className="si-card-title">
            <Icon name="listChecks" /> Selectors — What Matched &amp; What Failed
          </h2>
          <p className="si-card-subtitle">
            Every selector evaluated for this page, including pruned and dead rules.
          </p>
        </div>

        <label className="si-toggle-inline">
          <input
            type="checkbox"
            checked={showIdleDefaults}
            onChange={(e) => setShowIdleDefaults(e.target.checked)}
          />
          <span>Show global defaults that found nothing</span>
        </label>
      </div>

      <div className="si-filter-bar">
        {(
          [
            ['price', 'Price'],
            ['all', 'All'],
            ['name', 'Name & Retailer'],
            ['image', 'Image'],
            ['stock', 'Stock'],
            ['exclusion', 'Exclusions'],
          ] as Array<[FilterGroup, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`si-filter-pill ${filterGroup === key ? 'active' : ''}`}
            onClick={() => setFilterGroup(key)}
          >
            <span>{label}</span>
            <span className="si-filter-count">{counts[key]}</span>
          </button>
        ))}
      </div>

      <div className="si-table-wrap">
        <table className="si-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Selector &amp; Source</th>
              <th>What It Found</th>
              <th className="si-col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={4} className="si-empty-cell">
                  {counts[filterGroup] > 0 ? 'Only global defaults ran, and none of them found anything.' : 'No selectors to show.'}
                </td>
              </tr>
            ) : (
              filtered.map((entry, idx) => {
                const isEditableTier = entry.tier === 'retailer' || entry.tier === 'override';
                const currentList = isEditableTier
                  ? getEffectiveSelectorList(baselineConfig, draft, entry.category)
                  : [];
                const indexInConfig = isEditableTier ? currentList.indexOf(entry.selector) : -1;
                const canRemove = isEditableTier && indexInConfig !== -1;
                const canPrioritize =
                  canRemove &&
                  indexInConfig > 0 &&
                  (entry.status === 'matched' || entry.status === 'winner');
                const canPromoteDefault =
                  entry.tier === 'default' &&
                  (entry.status === 'matched' || entry.status === 'winner') &&
                  entry.category !== 'exclusion';

                return (
                  <tr key={`${entry.category}-${entry.tier}-${entry.selector}-${idx}`} className={`si-row si-row-${entry.status}`}>
                    <td>
                      <span className={`si-status-pill si-status-${entry.status}`}>
                        {STATUS_LABELS[entry.status]}
                      </span>
                    </td>

                    <td>
                      <div className="si-selector-cell">
                        <code className="si-selector-code">{entry.selector}</code>
                        <div className="si-meta-pills">
                          <span className={`si-tier-pill si-tier-${entry.tier}`}>
                            {entry.tier === 'json-ld'
                              ? 'JSON-LD'
                              : entry.tier === 'default'
                                ? 'Global Default'
                                : entry.tier === 'override'
                                  ? 'Draft'
                                  : 'Retailer'}
                          </span>
                          <span className="si-cat-pill">{CATEGORY_LABELS[entry.category]}</span>
                          {entry.health && entry.health.consecutive_failures >= 3 && (
                            <span
                              className="si-health-pill si-health-bad"
                              title={`Last matched: ${entry.health.last_matched_at || 'never'}`}
                            >
                              Failed {entry.health.consecutive_failures}x in prod
                            </span>
                          )}
                          {entry.health && entry.health.consecutive_failures < 3 && entry.health.match_count > 0 && (
                            <span
                              className="si-health-pill si-health-good"
                              title={`Last matched: ${entry.health.last_matched_at || 'unknown'}`}
                            >
                              Matched {entry.health.match_count}x
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <div className="si-finding-cell">
                        {entry.parsedValues && entry.parsedValues.length > 0 && (
                          <div className="si-parsed-list">
                            {entry.parsedValues.map((val, i) => (
                              <span key={i} className="si-parsed-chip">
                                {val}
                              </span>
                            ))}
                          </div>
                        )}
                        {entry.sampleValues.length > 0 && (
                          <div className="si-sample-text">
                            {entry.sampleValues.slice(0, 2).join(' · ')}
                          </div>
                        )}
                        {entry.reason && <div className="si-reason-text">{entry.reason}</div>}
                        <div className="si-counts-text">
                          {entry.category === 'exclusion'
                            ? `${entry.rawMatchCount} on the page`
                            : `${entry.rawMatchCount} raw → ${entry.denoisedMatchCount} denoised`}
                        </div>
                      </div>
                    </td>

                    <td className="si-col-actions">
                      <div className="si-row-actions">
                        {entry.tier !== 'json-ld' && (
                          <button
                            type="button"
                            className="si-btn-xs"
                            onClick={() => onTestSelector(entry.selector, entry.category)}
                            title="Load into inline selector tester"
                          >
                            Test
                          </button>
                        )}
                        {canPrioritize && (
                          <button
                            type="button"
                            className="si-btn-xs"
                            disabled={isBusy}
                            onClick={() => onUseSelector(entry.category, entry.selector)}
                            title="Move to top priority (#1)"
                          >
                            Use #1
                          </button>
                        )}
                        {canPromoteDefault && (
                          <button
                            type="button"
                            className="si-btn-xs si-btn-promote"
                            disabled={isBusy}
                            onClick={() => onUseSelector(entry.category, entry.selector)}
                            title="Add this working default to the retailer's own rules"
                          >
                            <Icon name="plus" /> Use
                          </button>
                        )}
                        {canRemove && (
                          <button
                            type="button"
                            className="si-btn-xs si-btn-danger"
                            disabled={isBusy}
                            onClick={() => onRemoveSelector(entry.category, entry.selector)}
                            title="Remove selector from retailer config draft"
                          >
                            <Icon name="trash" /> Remove
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

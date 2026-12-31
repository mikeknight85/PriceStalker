import { useState } from 'react';
import Icon from '../../../components/Icon';
import { ExtractionCandidate, InspectResponse, PriceCandidate, SelectorDiagnosticCategory } from '../../../types/api';
import { stockStatusLabel } from '../../../utils/availability';
import { formatPrice } from '../../../utils/format';
import ImagePreview from '../components/ImagePreview';
import { CATEGORY_LABELS, CATEGORY_TO_FIELD } from './inspectorUtils';

interface CandidatesTableProps {
  result: InspectResponse;
  userLocale?: string | null;
  isBusy: boolean;
  onUseSelector: (category: SelectorDiagnosticCategory, selector: string) => void;
}

const TABS = [
  ['price', 'Price'],
  ['name', 'Name'],
  ['image', 'Image'],
  ['retailer', 'Retailer'],
  ['stock', 'Stock'],
] as const;
type Tab = (typeof TABS)[number][0];

const list = <T,>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);

/** The list a candidate's selector belongs in. The method of a price says which kind of price it is. */
const categoryOf = (tab: Tab, method: string): SelectorDiagnosticCategory =>
  tab === 'price' && method in CATEGORY_TO_FIELD ? (method as SelectorDiagnosticCategory) : tab;

/** Everything the extractor considered, including what it rejected. */
export default function CandidatesTable({ result, userLocale, isBusy, onUseSelector }: CandidatesTableProps) {
  const [tab, setTab] = useState<Tab>('price');

  const candidates: Record<Tab, Array<PriceCandidate | ExtractionCandidate>> = {
    price: list(result.priceCandidates),
    name: list(result.nameCandidates),
    image: list(result.imageCandidates),
    retailer: list(result.retailerNameCandidates),
    stock: list(result.stockCandidates),
  };

  const renderValue = (c: PriceCandidate | ExtractionCandidate) => {
    if ('price' in c) {
      return (
        <>
          {formatPrice(c.price, c.currency, userLocale)}
          {c.variant?.variant_label && <div className="si-counts-text">{c.variant.variant_label}</div>}
        </>
      );
    }
    const value = String(c.value ?? '-');
    if (tab === 'image') {
      return (
        <div className="si-candidate-image">
          <ImagePreview src={value} size={32} /> <span>{value}</span>
        </div>
      );
    }
    return tab === 'stock' ? stockStatusLabel(value) : value;
  };

  return (
    <details className="si-card">
      <summary className="si-trace-summary">
        <Icon name="search" /> All Candidates ({Object.values(candidates).reduce((sum, c) => sum + c.length, 0)})
      </summary>
      <div className="si-filter-bar mt-3">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`si-filter-pill ${tab === key ? 'active' : ''}`}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            <span>{label}</span>
            <span className="si-filter-count">{candidates[key].length}</span>
          </button>
        ))}
      </div>
      <div className="si-table-wrap">
        <table className="si-table">
          <thead>
            <tr>
              <th>Method</th>
              <th>Value</th>
              <th>Selector</th>
              <th>Confidence</th>
              <th className="si-col-actions">Actions</th>
            </tr>
          </thead>
          <tbody>
            {candidates[tab].length === 0 && (
              <tr>
                <td colSpan={5} className="si-empty-cell">Nothing was found for this.</td>
              </tr>
            )}
            {candidates[tab].map((c, i) => {
              const category = categoryOf(tab, c.method);
              const selector = c.method === 'json-ld' ? undefined : c.selector;
              return (
                <tr key={i}>
                  <td><span className="si-cat-pill">{c.method}</span></td>
                  <td>{renderValue(c)}</td>
                  <td><code className="si-selector-code">{c.selector || '-'}</code></td>
                  <td>{Math.round((c.confidence ?? 0) * 100)}%</td>
                  <td className="si-col-actions">
                    {selector && (
                      <button
                        type="button"
                        className="si-btn-xs si-btn-promote"
                        disabled={isBusy}
                        onClick={() => onUseSelector(category, selector)}
                        title={`Put it first in the ${CATEGORY_LABELS[category]} selectors of this retailer`}
                      >
                        <Icon name="plus" /> Use
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

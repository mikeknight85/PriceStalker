import { Link } from '@tanstack/react-router';
import Icon from '../../../components/Icon';
import { useToast } from '../../../context/ToastContext';
import { InspectResponse, RetailerConfig, ReviewReason } from '../../../types/api';
import { stockStatusLabel } from '../../../utils/availability';
import { formatPrice } from '../../../utils/format';
import ImagePreview from '../components/ImagePreview';
import { describeMissingPrice } from './inspectorUtils';

interface ScrapeSummaryProps {
  result: InspectResponse;
  config: RetailerConfig | null;
  productId?: number;
  userLocale?: string | null;
  isBusy: boolean;
  hasUnsavedChanges: boolean;
  onRefetch: () => void;
}

const AI_LABELS = { verified: 'AI verified', corrected: 'AI corrected', confirmed: 'Confirmed' } as const;

const REVIEW_NOTES: Partial<Record<ReviewReason, string>> = {
  no_consensus: 'Different prices were found and none clearly won, so this price would be put up for review.',
  missing_currency: 'The currency of the price is not known, so it would be put up for review.',
  ai_correction: 'The AI suggests another price, so this one would be put up for review.',
  oos_guardrail: 'The item looks out of stock, so its price would be put up for review.',
  multiple_options: 'The page has several prices for different options, so this one would be put up for review.',
};

/** What the result does not say by itself. */
function notesFor(result: InspectResponse, config: RetailerConfig | null): string[] {
  const notes: string[] = [];
  if (!result.price) notes.push(describeMissingPrice(result));
  const reviewNote = result.price && result.needsReview && result.reviewReason && REVIEW_NOTES[result.reviewReason];
  if (reviewNote) notes.push(reviewNote);

  const choice = result.variantChoice;
  if (choice?.by === 'open') {
    const labels = (Array.isArray(choice.options) ? choice.options : []).map((o) => o.label).join(', ');
    notes.push(`The page sells several options${labels ? ` (${labels})` : ''} and none is chosen. Inspect a tracked product by its ID to use the option it tracks.`);
  }

  if (result.stockStatus === 'unknown') {
    if (result.stockUnknownReason === 'stock_unrecognised') {
      notes.push('The page states its stock in words no rule recognises. The Stock tab below shows them.');
    } else if (result.stockUnknownReason === 'stock_not_found') {
      notes.push('Nothing on the page states the stock.');
    }
    if (config?.browser_stock_mode === 'on' || config?.browser_stock_mode === 'learned') {
      notes.push('Scheduled checks also read the stock of this retailer with the Browser Scraper. The inspector does not, unless you choose that engine under Fetch Options.');
    }
  }
  return notes;
}

export default function ScrapeSummary({
  result, config, productId, userLocale, isBusy, hasUnsavedChanges, onRefetch,
}: ScrapeSummaryProps) {
  const { showToast } = useToast();
  const notes = notesFor(result, config);
  const choice = result.variantChoice;
  const trackedOption = choice?.by === 'user' || choice?.by === 'url' ? choice.resolution?.matchedVariants?.[0]?.label : undefined;

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
      showToast('Copied the result to the clipboard', 'success');
    } catch {
      showToast('Could not copy to the clipboard', 'error');
    }
  };

  return (
    <section className="si-card">
      <div className="si-summary-top">
        <div className="si-summary-main">
          <div className="si-thumb">
            <ImagePreview src={result.imageUrl} size={88} />
          </div>
          <div className="si-summary-info">
            <div className="si-summary-meta">
              <span className="si-retailer-tag">{result.retailerName || result.resolvedDomain || 'Unknown Retailer'}</span>
              {config ? (
                <Link to="/admin/retailers" search={{ retailer: config.domain }} className="si-config-pill is-configured">
                  Config: {config.domain}
                </Link>
              ) : (
                <span className="si-config-pill is-generic">Using global defaults (no retailer config)</span>
              )}
              {productId !== undefined && (
                <Link to="/products/$productId" params={{ productId: String(productId) }} className="si-config-pill is-cached">
                  Product #{productId}
                </Link>
              )}
              {result.fromCache && <span className="si-config-pill is-cached">Cached dry-run</span>}
            </div>

            <h2 className="si-product-title">{result.name || 'No product title extracted'}</h2>

            <div className="si-price-row">
              <span className="si-price-value">
                {result.price ? formatPrice(result.price.price, result.price.currency, userLocale) : 'No Price'}
              </span>
              <span className={`si-stock-pill si-stock-${result.stockStatus}`}>{stockStatusLabel(result.stockStatus)}</span>
              {trackedOption && <span className="si-secondary-pill">Option: {trackedOption}</span>}
              {result.selectedMethod && <span className="si-secondary-pill">via {result.selectedMethod}</span>}
              {result.memberPrice && (
                <span className="si-secondary-pill">
                  Member: {formatPrice(result.memberPrice.price, result.memberPrice.currency, userLocale)}
                </span>
              )}
              {result.originalPrice && (
                <span className="si-secondary-pill">
                  Original: {formatPrice(result.originalPrice.price, result.originalPrice.currency, userLocale)}
                </span>
              )}
              {result.needsReview && <span className="si-secondary-pill">Needs review</span>}
              {result.aiStatus && <span className="si-secondary-pill">{AI_LABELS[result.aiStatus]}</span>}
              {result.isMarketplace && <span className="si-secondary-pill">Marketplace</span>}
              {result.isOnlineOnly && <span className="si-secondary-pill">Online only</span>}
            </div>
          </div>
        </div>

        <div className="si-summary-actions">
          {result.debugFileUrl && (
            <a
              href={`${import.meta.env.VITE_API_URL || ''}${result.debugFileUrl}`}
              target="_blank"
              rel="noopener noreferrer"
              className="si-btn si-btn-secondary si-btn-sm"
              title="The page as it was fetched. Click an element there to copy a selector for it."
            >
              <Icon name="code" /> Open raw HTML
            </a>
          )}
          <button type="button" className="si-btn si-btn-secondary si-btn-sm" onClick={() => void copyJson()}>
            <Icon name="clipboard" /> Copy JSON
          </button>
          <button
            type="button"
            className="si-btn si-btn-secondary si-btn-sm"
            onClick={onRefetch}
            disabled={isBusy || hasUnsavedChanges}
            title={hasUnsavedChanges ? 'Save or discard your changes first' : 'Fetch the page again'}
          >
            <Icon name="refresh" /> Re-fetch
          </button>
        </div>
      </div>

      {notes.length > 0 && (
        <div className="si-summary-notes">
          {notes.map((note) => (
            <div key={note} className="si-alert si-alert-warn">
              <Icon name="alertTriangle" /> <span>{note}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

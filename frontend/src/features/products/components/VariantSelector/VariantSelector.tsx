import React, { useEffect, useRef, useState } from 'react';
import type { DiscoveredVariant, VariantExtractionMode } from '../../../../types/api';
import { ProductService } from '../../services/ProductService';
import { formatPrice } from '../../../../utils/format';
import { stockStatusLabel } from '../../../../utils/availability';
import { apiErrorMessage } from '../../../../api/error';
import Icon from '../../../../components/Icon';
import {
  clearVariantIdOnUrlChange,
  parseTypedOptions,
  selectDiscoveredVariant,
  type VariantSelectionValue,
} from './utils';

export type { VariantSelectionValue };

interface VariantSelectorProps {
  url: string;
  value: VariantSelectionValue;
  onChange: (next: VariantSelectionValue) => void;
  userLocale?: string | null;
  disabled?: boolean;
  compact?: boolean;
}

/** False for an ID we made up ourselves (backend: PAGE_OPTION_ID_PREFIX, `range:`), which means nothing to a user. */
function hasPageId(id?: string | null): boolean {
  return Boolean(id) && !/^(option|range):/.test(id!);
}

function describeStrategy(strategy?: VariantExtractionMode): string {
  switch (strategy) {
    case 'json':
      return 'Embedded / Returned JSON';
    case 'dom':
      return 'DOM Elements';
    case 'schema':
    default:
      return 'Schema.org';
  }
}

export const VariantSelector: React.FC<VariantSelectorProps> = ({
  url,
  value,
  onChange,
  userLocale,
  disabled = false,
  compact = false,
}) => {
  const [typedInput, setTypedInput] = useState(
    !value.variant_id && Array.isArray(value.variant_options) ? value.variant_options.join(', ') : ''
  );
  const [discovered, setDiscovered] = useState<DiscoveredVariant[]>([]);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [emptyNotice, setEmptyNotice] = useState<string | null>(null);
  const prevUrlRef = useRef<string>(url.trim());

  // Sync external option resets without clobbering in-progress typing (e.g. trailing comma/space)
  useEffect(() => {
    if (value.variant_id) {
      setTypedInput('');
      return;
    }
    const external = Array.isArray(value.variant_options) ? value.variant_options : [];
    const currentParsed = parseTypedOptions(typedInput) || [];
    if (JSON.stringify(external) !== JSON.stringify(currentParsed)) {
      setTypedInput(external.join(', '));
    }
  }, [value.variant_id, value.variant_options]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear cached detections and saved variant_id if the URL changes
  useEffect(() => {
    const trimmed = url.trim();
    const { shouldClearCache, nextValue } = clearVariantIdOnUrlChange(
      prevUrlRef.current,
      trimmed,
      value
    );
    if (shouldClearCache) {
      setDiscovered([]);
      setDiscoverError(null);
      setEmptyNotice(null);
      if (nextValue.variant_id !== value.variant_id) {
        onChange(nextValue);
      }
      prevUrlRef.current = trimmed;
    }
  }, [url]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleTypedChange = (raw: string) => {
    setTypedInput(raw);
    const parsed = parseTypedOptions(raw);
    onChange({
      variant_options: parsed,
      variant_id: null,
      variant_label: parsed ? parsed.join(' / ') : null,
    });
  };

  const handleDiscover = async () => {
    const trimmed = url.trim();
    if (!trimmed || isDiscovering) return;

    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    setIsDiscovering(true);
    setDiscoverError(null);
    setEmptyNotice(null);
    try {
      const res = await ProductService.discoverVariants(normalizedUrl);
      const list = Array.isArray(res?.variants) ? res.variants : [];
      setDiscovered(list);
      prevUrlRef.current = trimmed;
      if (list.length === 0) {
        if (!res?.strategy) {
          setEmptyNotice('No variants could be detected from this page. Check the URL or configure a Variants Strategy under Admin -> Retailers.');
        } else {
          const strategyName = describeStrategy(res.strategy);
          setEmptyNotice(
            res.strategy === 'json' || res.strategy === 'dom'
              ? `No variants found using the retailer's ${strategyName} strategy. Check the Variants Strategy under Admin -> Retailers, or leave this blank to track the whole product.`
              : `No variants found using the retailer's ${strategyName} strategy. To track a specific variant on this site, configure its Variants Strategy under Admin -> Retailers.`
          );
        }
      }
    } catch (err) {
      setDiscoverError(apiErrorMessage(err) || 'Failed to auto-detect variants');
    } finally {
      setIsDiscovering(false);
    }
  };

  const handleSelectDiscovered = (variant: DiscoveredVariant) => {
    const next = selectDiscoveredVariant(variant);
    if (next.variant_id) {
      setTypedInput('');
      onChange(next);
    } else if (next.variant_options) {
      setTypedInput(next.variant_options.join(', '));
      onChange(next);
    }
  };

  const handleClear = () => {
    setTypedInput('');
    onChange({
      variant_options: null,
      variant_id: null,
      variant_label: null,
    });
  };

  const hasSelection = Boolean(value.variant_id || (value.variant_options && value.variant_options.length > 0));
  const parsedTokens = Array.isArray(value.variant_options) ? value.variant_options : [];

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '0.5rem' : '0.75rem',
        padding: compact ? '0.65rem' : '0.85rem',
        background: 'var(--background)',
        borderRadius: '0.5rem',
        border: '1px solid var(--border)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: compact ? 'flex-end' : 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
        {!compact && (
          <label htmlFor="variant-options-input" style={{ fontWeight: 600, fontSize: '0.85rem', margin: 0 }}>
            Target Variant (optional)
          </label>
        )}
        <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
          {hasSelection && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleClear}
              disabled={disabled}
              style={{ fontSize: '0.75rem', padding: '0.2rem 0.5rem' }}
            >
              Clear
            </button>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleDiscover}
            disabled={disabled || isDiscovering || !url.trim()}
            style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
          >
            <Icon name="search" size="0.8rem" />
            <span>{isDiscovering ? 'Detecting...' : 'Auto-detect variants'}</span>
          </button>
        </div>
      </div>

      <input
        id="variant-options-input"
        type="text"
        className="form-control"
        aria-label="Target variant options"
        value={typedInput}
        onChange={(e) => handleTypedChange(e.target.value)}
        placeholder="e.g. Small, Black"
        disabled={disabled}
      />

      {parsedTokens.length > 0 && !value.variant_id && (
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {parsedTokens.map(token => (
            <span key={token} className="pb-card-tag" style={{ fontSize: '0.74rem' }}>
              {token}
            </span>
          ))}
        </div>
      )}

      {!hasSelection && (
        <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', lineHeight: 1.35 }}>
          Leave blank to track the whole product.
        </div>
      )}

      {value.variant_id && !hasPageId(value.variant_id) && (
        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Selected: {value.variant_label}
        </div>
      )}

      {hasPageId(value.variant_id) && (
        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          Bound variant ID: <code>{value.variant_id}</code>
          {value.variant_label ? ` (${value.variant_label})` : ''}
        </div>
      )}

      {emptyNotice && (
        <div
          style={{
            fontSize: '0.78rem',
            color: 'var(--text-muted)',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '0.375rem',
            padding: '0.5rem 0.65rem',
            lineHeight: 1.4,
          }}
        >
          {emptyNotice}
        </div>
      )}

      {discoverError && (
        <div style={{ fontSize: '0.8rem', color: 'var(--danger)' }}>
          {discoverError}
        </div>
      )}

      {discovered.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600 }}>
            Select a variant below ({discovered.length} found):
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '210px', overflowY: 'auto' }}>
            {discovered.map((variant, idx) => {
              const isSelected = Boolean(
                (variant.id && value.variant_id && variant.id === value.variant_id) ||
                (!variant.id && value.variant_label && variant.label === value.variant_label)
              );
              return (
                <button
                  key={`${variant.id || variant.label}-${idx}`}
                  type="button"
                  onClick={() => handleSelectDiscovered(variant)}
                  disabled={disabled}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.45rem 0.65rem',
                    borderRadius: '0.375rem',
                    border: isSelected ? '1px solid var(--primary)' : '1px solid var(--border)',
                    background: isSelected ? 'rgba(99, 102, 241, 0.1)' : 'var(--surface)',
                    color: 'var(--text)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    fontSize: '0.8rem',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <strong>{variant.label}</strong>
                    {hasPageId(variant.id) && <code style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{variant.id}</code>}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                    {typeof variant.price === 'number' && variant.price > 0 && (
                      <span>{formatPrice(variant.price, variant.currency || undefined, userLocale)}</span>
                    )}
                    <span className={`badge status-${variant.stockStatus}`}>
                      {stockStatusLabel(variant.stockStatus)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default VariantSelector;

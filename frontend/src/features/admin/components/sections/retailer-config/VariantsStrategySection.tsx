import { useState } from 'react';
import type {
  DomVariantConfig,
  JsonVariantConfig,
  JsonVariantSourceType,
  RetailerConfig,
  RetailerVariantConfig,
  VariantExtractionMode,
} from '../../../../../types/api';
import { FieldHelp } from '../../../components';
import { RetailerAdminService } from '../../../services/RetailerAdminService';
import { apiErrorMessage } from '../../../../../api/error';
import { useToast } from '../../../../../context/ToastContext';

interface VariantsStrategySectionProps {
  draftConfig: Partial<RetailerConfig>;
  onUpdateConfig: (updates: Partial<RetailerConfig>) => void;
  sampleUrl?: string;
}

const DEFAULT_JSON_CONFIG: JsonVariantConfig = {
  sourceType: 'css',
  source: '',
  variantsPath: '',
  optionPaths: [],
  availabilityPath: '',
  pricePath: '',
  priceDivisor: undefined,
  idPath: '',
};

const DEFAULT_DOM_CONFIG: DomVariantConfig = {
  elementSelector: '',
  labelSelector: '',
  outOfStockRule: '',
  priceSelector: '',
  idSelector: '',
};

export default function VariantsStrategySection({
  draftConfig,
  onUpdateConfig,
  sampleUrl,
}: VariantsStrategySectionProps) {
  const { showToast } = useToast();
  const variantConfig: RetailerVariantConfig = draftConfig.variant_config || { mode: 'schema' };
  const mode: VariantExtractionMode = variantConfig.mode || 'schema';
  const jsonCfg: JsonVariantConfig = { ...DEFAULT_JSON_CONFIG, ...(variantConfig.json || {}) };
  const domCfg: DomVariantConfig = { ...DEFAULT_DOM_CONFIG, ...(variantConfig.dom || {}) };
  const [optionPathInput, setOptionPathInput] = useState('');
  const [detectUrl, setDetectUrl] = useState(sampleUrl || '');
  const [isDetecting, setIsDetecting] = useState(false);
  const [detectSummary, setDetectSummary] = useState<string | null>(null);

  const handleDetectFromUrl = async () => {
    const targetUrl = (detectUrl || sampleUrl || '').trim();
    if (!targetUrl || isDetecting) return;
    setIsDetecting(true);
    setDetectSummary(null);
    try {
      const res = await RetailerAdminService.detectVariantStrategy(targetUrl, draftConfig);
      if (res.found && res.variant_config) {
        onUpdateConfig({ variant_config: res.variant_config });
        const count = Array.isArray(res.variants) ? res.variants.length : 0;
        setDetectSummary(`Detected ${res.variant_config.mode.toUpperCase()} strategy (${count} variants found). Review and save to apply.`);
        showToast(`Detected ${res.variant_config.mode.toUpperCase()} variant strategy (${count} variants)`, 'success');
      } else {
        setDetectSummary(res.error || 'No known variant pattern (Schema.org, WooCommerce, Shopify, or Next.js) was detected on that page.');
      }
    } catch (err) {
      setDetectSummary(apiErrorMessage(err) || 'Variant strategy detection failed.');
    } finally {
      setIsDetecting(false);
    }
  };

  const updateVariantConfig = (next: RetailerVariantConfig | null) => {
    onUpdateConfig({ variant_config: next });
  };

  const handleModeChange = (nextMode: VariantExtractionMode) => {
    if (nextMode === 'schema') {
      updateVariantConfig({ mode: 'schema' });
    } else if (nextMode === 'json') {
      updateVariantConfig({ mode: 'json', json: jsonCfg });
    } else {
      updateVariantConfig({ mode: 'dom', dom: domCfg });
    }
  };

  const updateJson = (updates: Partial<JsonVariantConfig>) => {
    updateVariantConfig({
      mode: 'json',
      json: { ...jsonCfg, ...updates },
    });
  };

  const updateDom = (updates: Partial<DomVariantConfig>) => {
    updateVariantConfig({
      mode: 'dom',
      dom: { ...domCfg, ...updates },
    });
  };

  const addOptionPath = () => {
    const trimmed = optionPathInput.trim();
    if (!trimmed) return;
    const current = Array.isArray(jsonCfg.optionPaths) ? jsonCfg.optionPaths : [];
    if (!current.includes(trimmed)) {
      updateJson({ optionPaths: [...current, trimmed] });
    }
    setOptionPathInput('');
  };

  const removeOptionPath = (path: string) => {
    const current = Array.isArray(jsonCfg.optionPaths) ? jsonCfg.optionPaths : [];
    updateJson({ optionPaths: current.filter(p => p !== path) });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', padding: '0.75rem', background: 'var(--background)', borderRadius: '0.5rem', border: '1px solid var(--border)' }}>
        <label style={{ fontWeight: 600, fontSize: '0.82rem', margin: 0 }}>
          Auto-detect Variant Strategy from Sample URL
        </label>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input
            type="url"
            className="form-control"
            value={detectUrl}
            onChange={(e) => setDetectUrl(e.target.value)}
            placeholder="https://retailer.example.com/product-with-variants"
            style={{ flex: 1, minWidth: '220px' }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleDetectFromUrl}
            disabled={isDetecting || !(detectUrl || sampleUrl || '').trim()}
            style={{ width: 'auto' }}
          >
            {isDetecting ? 'Detecting...' : 'Detect Strategy'}
          </button>
        </div>
        {detectSummary && (
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
            {detectSummary}
          </div>
        )}
      </div>

      <div className="form-group" style={{ marginBottom: 0 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <span>Variants Strategy</span>
          <FieldHelp>Controls how per-URL variants (sizes, colours, configurations) are extracted from product pages.</FieldHelp>
        </label>
        <select
          className="form-control"
          value={mode}
          onChange={(e) => handleModeChange(e.target.value as VariantExtractionMode)}
        >
          <option value="schema">Structured Data (Schema.org — automatic default)</option>
          <option value="json">Embedded or Returned JSON</option>
          <option value="dom">DOM Elements</option>
        </select>
      </div>

      {mode === 'schema' && (
        <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: 0 }}>
          Automatically reads Schema.org <code>ProductGroup</code> (<code>hasVariant</code>) and <code>Product</code> (<code>offers</code>) JSON-LD blocks on the page.
        </p>
      )}

      {mode === 'json' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', padding: '0.85rem', background: 'var(--background)', borderRadius: '0.5rem', border: '1px solid var(--border)' }}>
          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>JSON Source Type</label>
              <select
                className="form-control"
                value={jsonCfg.sourceType}
                onChange={(e) => updateJson({ sourceType: e.target.value as JsonVariantSourceType })}
              >
                <option value="css">CSS Selector (script tag or attribute)</option>
                <option value="regex">Regex Capture Group</option>
                <option value="raw">Raw JSON Response</option>
              </select>
            </div>

            {jsonCfg.sourceType !== 'raw' && (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>{jsonCfg.sourceType === 'regex' ? 'Regex Pattern' : 'CSS Selector'}</label>
                <input
                  type="text"
                  className="form-control"
                  value={jsonCfg.source || ''}
                  onChange={(e) => updateJson({ source: e.target.value })}
                  placeholder={
                    jsonCfg.sourceType === 'regex'
                      ? 'var variants = (\\[.*?\\]);'
                      : 'script[data-product-json] or form.variations_form|data-product_variations'
                  }
                />
              </div>
            )}
          </div>

          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                <span>Variants List Path</span>
                <FieldHelp>Dot-path to the variants array (supports * wildcards). Leave empty if the JSON root is already an array.</FieldHelp>
              </label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.variantsPath || ''}
                onChange={(e) => updateJson({ variantsPath: e.target.value })}
                placeholder="e.g. props.pageProps.variants (or empty for root array)"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Availability Path</label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.availabilityPath || ''}
                onChange={(e) => updateJson({ availabilityPath: e.target.value })}
                placeholder="e.g. available, is_in_stock, inventory_quantity"
              />
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <span>Option Paths (inside each variant)</span>
              <FieldHelp>Dot-paths with * wildcards, e.g. options.*.value.*.label or attributes.*</FieldHelp>
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
              {(Array.isArray(jsonCfg.optionPaths) ? jsonCfg.optionPaths : []).map(path => (
                <span
                  key={path}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    padding: '0.2rem 0.55rem',
                    borderRadius: '999px',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    fontSize: '0.78rem',
                  }}
                >
                  <code>{path}</code>
                  <button
                    type="button"
                    onClick={() => removeOptionPath(path)}
                    aria-label={`Remove option path ${path}`}
                    style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, lineHeight: 1 }}
                  >
                    x
                  </button>
                </span>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                type="text"
                className="form-control"
                value={optionPathInput}
                onChange={(e) => setOptionPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addOptionPath();
                  }
                }}
                placeholder="e.g. attributes.* or options.*.value.*.label"
              />
              <button type="button" className="btn btn-secondary" onClick={addOptionPath} style={{ width: 'auto' }}>
                Add Path
              </button>
            </div>
          </div>

          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Price Path (optional)</label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.pricePath || ''}
                onChange={(e) => updateJson({ pricePath: e.target.value })}
                placeholder="e.g. price or display_price"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Price Divisor (optional)</label>
              <input
                type="number"
                className="form-control"
                min="1"
                step="any"
                value={jsonCfg.priceDivisor ?? ''}
                onChange={(e) => {
                  const val = e.target.value.trim();
                  updateJson({ priceDivisor: val ? Number(val) : undefined });
                }}
                placeholder="e.g. 100 for cents"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>ID Path (optional, e.g. SKU)</label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.idPath || ''}
                onChange={(e) => updateJson({ idPath: e.target.value })}
                placeholder="e.g. id or sku"
              />
            </div>
          </div>

          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Price Lookup Map Path (optional)</label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.priceMapPath || ''}
                onChange={(e) => updateJson({ priceMapPath: e.target.value })}
                placeholder="e.g. mainDisplayValues.prices"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Price Lookup Key Path (optional)</label>
              <input
                type="text"
                className="form-control"
                value={jsonCfg.priceKeyPath || ''}
                onChange={(e) => updateJson({ priceKeyPath: e.target.value })}
                placeholder="e.g. priceKey"
              />
            </div>
          </div>
        </div>
      )}

      {mode === 'dom' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', padding: '0.85rem', background: 'var(--background)', borderRadius: '0.5rem', border: '1px solid var(--border)' }}>
          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Variant Element Selector</label>
              <input
                type="text"
                className="form-control"
                value={domCfg.elementSelector || ''}
                onChange={(e) => updateDom({ elementSelector: e.target.value })}
                placeholder="e.g. .size-selector button"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Label Selector (optional; defaults to element text)</label>
              <input
                type="text"
                className="form-control"
                value={domCfg.labelSelector || ''}
                onChange={(e) => updateDom({ labelSelector: e.target.value })}
                placeholder="e.g. |data-size or .swatch-label"
              />
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label>Out-of-Stock Condition</label>
            <input
              type="text"
              className="form-control"
              value={domCfg.outOfStockRule || ''}
              onChange={(e) => updateDom({ outOfStockRule: e.target.value })}
              placeholder="e.g. [disabled], .is-sold-out or |aria-disabled"
            />
          </div>

          <div className="form-grid">
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Price Selector (optional)</label>
              <input
                type="text"
                className="form-control"
                value={domCfg.priceSelector || ''}
                onChange={(e) => updateDom({ priceSelector: e.target.value })}
                placeholder="e.g. .variant-price or |data-price"
              />
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>ID Selector (optional)</label>
              <input
                type="text"
                className="form-control"
                value={domCfg.idSelector || ''}
                onChange={(e) => updateDom({ idSelector: e.target.value })}
                placeholder="e.g. |data-variant-id or |data-sku"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

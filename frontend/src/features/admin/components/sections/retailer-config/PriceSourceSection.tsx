import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RetailerConfig } from '../../../../../types/api';
import PasswordInput from '../../../../../components/PasswordInput';
import { useToast } from '../../../../../context/ToastContext';
import { useAuth } from '../../../../auth';
import { formatDateTime } from '../../../../../utils/format';
import { apiErrorMessage } from '../../../../../api/error';
import { adminPriceSourcesQuery, queryKeys } from '../../../../../api/queries';
import { PriceSourceAdminService, PriceSourceAdminView } from '../../../services/PriceSourceAdminService';

interface PriceSourceSectionProps {
  draftConfig: Partial<RetailerConfig>;
  onUpdateConfig: (updates: Partial<RetailerConfig>) => void;
}

/**
 * Optional price source for this retailer (issue #352).
 *
 * The choice of source is part of the retailer config and saved with it. The
 * API key is instance-wide and write-only, so it is saved on its own here and
 * the server only ever answers whether one is stored.
 */
export default function PriceSourceSection({ draftConfig, onUpdateConfig }: PriceSourceSectionProps) {
  const { showToast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data } = useQuery(adminPriceSourcesQuery());
  // The e2e suite and a misconfigured proxy answer with {}; render without it.
  const sources: PriceSourceAdminView[] = Array.isArray(data) ? data : [];

  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedId = draftConfig.price_source || '';
  const selected = sources.find(s => s.id === selectedId) || null;

  const saveKey = async (value: string | null) => {
    if (!selected) return;
    setSaving(true);
    try {
      const updated = await PriceSourceAdminService.setApiKey(selected.id, value);
      queryClient.setQueryData(queryKeys.adminPriceSources, updated);
      setApiKey('');
      showToast(value ? `${selected.label} API key saved` : `${selected.label} API key removed`, 'success');
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to save the API key'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ background: 'var(--surface)', padding: '1rem', borderRadius: '0.5rem', border: '1px solid var(--border)', marginBottom: '1.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
        <div>
          <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>Price Source (optional)</span>
          <small style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.125rem' }}>
            Ask a price API for this retailer as well as reading the page. Its answer is one more candidate in the
            price vote. When the page cannot be read it is used alone, without price or stock alerts.
          </small>
        </div>
        <select
          className="form-control"
          aria-label="Price source"
          style={{ width: 'auto', minWidth: '220px' }}
          value={selectedId}
          onChange={e => onUpdateConfig({ price_source: e.target.value || null })}
        >
          <option value="">None (page only)</option>
          {sources.map(s => (
            <option key={s.id} value={s.id}>
              {s.label} ({s.retailer})
            </option>
          ))}
          {selectedId && !selected && <option value={selectedId}>{selectedId} (unknown)</option>}
        </select>
      </div>

      {selected && (
        <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border)' }}>
          <p style={{ margin: '0 0 0.75rem', fontSize: '0.8125rem' }}>
            <strong>Data sharing:</strong> {selected.data_notice}
          </p>
          <label style={{ fontSize: '0.8125rem', fontWeight: 500, marginBottom: '0.25rem', display: 'block' }}>
            {selected.label} API key {selected.has_api_key ? '(set)' : '(not set)'}
          </label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <div style={{ flex: 1 }}>
              <PasswordInput secret
                className="form-control"
                aria-label={`${selected.label} API key`}
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder={selected.has_api_key ? '••••••• (leave empty to keep existing)' : 'Paste the API key'}
              />
            </div>
            <button
              className="btn btn-primary"
              disabled={saving || apiKey.trim() === ''}
              onClick={() => saveKey(apiKey.trim())}
              style={{ whiteSpace: 'nowrap' }}
            >
              Save key
            </button>
            {selected.has_api_key && (
              <button
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => saveKey(null)}
                style={{ whiteSpace: 'nowrap' }}
              >
                Remove
              </button>
            )}
          </div>
          {selected.last_error && (
            <div role="status" style={{ fontSize: '0.8125rem', color: 'var(--danger)', marginTop: '0.375rem' }}>
              Last call failed: {selected.last_error.message} ({formatDateTime(selected.last_error.at, user?.locale)}).
              {selected.last_error.paused_until && (
                <> Calls are paused until {formatDateTime(selected.last_error.paused_until, user?.locale)}, or until a new key is saved.</>
              )}
            </div>
          )}
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.375rem' }}>
            The key is shared by every {selected.retailer} retailer that uses {selected.label} and is never shown again
            once saved. Calls count against the plan of the key; get one at{' '}
            <a href={selected.website} target="_blank" rel="noopener noreferrer">{selected.website.replace(/^https:\/\//, '')}</a>.
            {!selected.has_api_key && ' Without a key this retailer is scraped from the page only.'}
          </div>
        </div>
      )}
    </div>
  );
}

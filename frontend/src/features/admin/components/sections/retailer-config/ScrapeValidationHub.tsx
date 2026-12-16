import { formatPrice } from '../../../../../utils/format';
import Icon from '../../../../../components/Icon';
import { TestRetailerConfigResult } from '../../../../../types/api';

interface ScrapeValidationHubProps {
  testUrl: string;
  setTestUrl: (url: string) => void;
  onTest: () => void;
  isTesting: boolean;
  testResult: TestRetailerConfigResult | null;
  userLocale?: string;
  showToast: (msg: string, type?: 'success' | 'error' | 'info', details?: unknown) => void;
}



export default function ScrapeValidationHub({
  testUrl,
  setTestUrl,
  onTest,
  isTesting,
  testResult,
  userLocale,
  showToast
}: ScrapeValidationHubProps) {
  return (
    <div className="scrape-validation-hub">
      <div className="form-group">
        <label>Scrape Test URL</label>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input 
            type="text" 
            className="form-control" 
            value={testUrl} 
            onChange={e => setTestUrl(e.target.value)} 
            placeholder="https://..." 
            style={{ flex: '1', minWidth: '200px' }} 
          />
          <button 
            className="btn btn-secondary" 
            onClick={onTest} 
            disabled={isTesting} 
            style={{ width: 'auto' }}
          >
            {isTesting ? 'Testing...' : 'Extract'}
          </button>
        </div>
      </div>
      
      {testResult && (
        <div style={{ background: 'var(--surface)', padding: '1.25rem', borderRadius: '0.5rem', border: '1px solid var(--border)', marginTop: '1rem', fontSize: '0.875rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '1rem' }}>
            <strong style={{ fontSize: '1rem' }}>Test Results</strong>
            <button 
              className="btn btn-secondary btn-sm" 
              onClick={() => showToast('Test details logged to session activity', 'info', testResult)}
            >
              Log Details
            </button>
          </div>
          <div className="form-grid" style={{ gap: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <strong>Status:</strong> 
              <span style={{ color: testResult.success ? 'var(--secondary)' : 'var(--danger)', fontWeight: 700 }}>
                {testResult.success
                  ? <><Icon name="checkCircle" /> SUCCESS</>
                  : <><Icon name="xCircle" /> FAILED</>}
              </span>
            </div>
            <div>
              <strong>Stock:</strong> 
              <span className={`badge status-${testResult.stockStatus}`}>
                {testResult.stockStatus}
              </span>
            </div>
            <div style={{ gridColumn: '1 / -1', padding: '0.5rem', background: 'var(--background)', borderRadius: '0.25rem' }}>
              <strong>Found Title:</strong> {testResult.name || '---'}
            </div>
            <div style={{ gridColumn: '1 / -1', padding: '0.5rem', background: 'var(--background)', borderRadius: '0.25rem' }}>
              <strong>Found Price:</strong> {testResult.price ? formatPrice(testResult.price.price, testResult.price.currency, userLocale) : '---'}
            </div>
          </div>
          {Array.isArray(testResult.discoveredVariants) && testResult.discoveredVariants.length > 0 && (
            <div style={{ marginTop: '1rem', padding: '0.75rem', background: 'var(--background)', borderRadius: '0.375rem', border: '1px solid var(--border)' }}>
              <strong style={{ display: 'block', marginBottom: '0.5rem' }}>
                Discovered Variants ({testResult.discoveredVariants.length})
              </strong>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '180px', overflowY: 'auto' }}>
                {testResult.discoveredVariants.map((v, idx) => (
                  <div
                    key={`${v.id || v.label}-${idx}`}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', padding: '0.35rem 0.5rem', background: 'var(--surface)', borderRadius: '0.25rem' }}
                  >
                    <span>
                      <strong>{v.label}</strong>
                      {v.id ? <code style={{ marginLeft: '0.4rem', color: 'var(--text-muted)' }}>{v.id}</code> : null}
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      {typeof v.price === 'number' && v.price > 0 ? formatPrice(v.price, v.currency || undefined, userLocale) : null}
                      <span className={`badge status-${v.stockStatus}`}>{v.stockStatus}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {testResult.error && (
            <div style={{ marginTop: '1rem', padding: '0.75rem', background: 'rgba(239, 68, 68, 0.1)', color: 'var(--danger)', borderRadius: '0.375rem', fontFamily: 'monospace', fontSize: '0.75rem', whiteSpace: 'pre-wrap' }}>
              <strong>Error Trace:</strong><br />
              {testResult.error}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

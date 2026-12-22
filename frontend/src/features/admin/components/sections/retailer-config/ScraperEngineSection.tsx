import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RetailerConfig } from '../../../../../types/api';
import ToggleSwitch from '../../../../../components/ToggleSwitch';
import Icon from '../../../../../components/Icon';
import { GROUPED_PRESET_USER_AGENTS, diagnoseRetailerUserAgent } from '../../index';
import { adminSystemSettingsQuery } from '../../../../../api/queries';

interface ScraperEngineSectionProps {
  draftConfig: Partial<RetailerConfig>;
  onUpdateConfig: (updates: Partial<RetailerConfig>) => void;
}

export default function ScraperEngineSection({ draftConfig, onUpdateConfig }: ScraperEngineSectionProps) {
  const { data: systemSettings } = useQuery(adminSystemSettingsQuery());
  const isSystemProxyEnabled = Boolean(systemSettings?.scraper_proxy);

  const isHttpTrue = draftConfig.use_proxy_http === true;
  const isHttpFalse = draftConfig.use_proxy_http === false;
  const isBrowserTrue = draftConfig.use_proxy_browser === true;
  const isBrowserFalse = draftConfig.use_proxy_browser === false;

  const isSplit = (isHttpTrue !== isBrowserTrue) || (isHttpFalse !== isBrowserFalse);
  const [showAdvancedProxy, setShowAdvancedProxy] = useState(isSplit);

  let currentMode: 'system' | 'always' | 'direct' | 'custom' = 'system';
  if (isSplit) {
    currentMode = 'custom';
  } else if (isHttpTrue) {
    currentMode = 'always';
  } else if (isHttpFalse) {
    currentMode = 'direct';
  } else {
    currentMode = 'system';
  }

  return (
    <div className="scraper-engine-section">
      <div className="form-grid" style={{ background: 'var(--surface)', padding: '1rem', borderRadius: '0.5rem', border: '1px solid var(--border)', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div>
            <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>Scrape Engine</span>
            <small style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.125rem' }}>
              Standard HTTP starts with Axios and automatically escalates to browser-impersonating HTTP (Impit) on bot challenges; Impersonated HTTP skips Axios; Browser Scraper uses remote Chromium for JS-heavy sites.
            </small>
          </div>
          <select
            className="form-control"
            style={{ width: 'auto', minWidth: '240px' }}
            value={
              draftConfig.use_browser_scraper
                ? 'browser'
                : (draftConfig.use_impersonated_http ? 'impersonated' : 'standard')
            }
            onChange={e => {
              const val = e.target.value;
              if (val === 'browser') {
                onUpdateConfig({ use_browser_scraper: true, use_impersonated_http: false });
              } else if (val === 'impersonated') {
                onUpdateConfig({ use_browser_scraper: false, use_impersonated_http: true });
              } else {
                onUpdateConfig({ use_browser_scraper: false, use_impersonated_http: false });
              }
            }}
          >
            <option value="standard">Standard HTTP (Auto)</option>
            <option value="impersonated">Impersonated HTTP (Impit)</option>
            <option value="browser">Browser Scraper (Chromium)</option>
          </select>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center' }}>
          <div>
            <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>Skip Denoising</span>
            <small style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.125rem' }}>
              Bypass regex cleanup of noisy tags before extraction.
            </small>
          </div>
          <ToggleSwitch
            active={!!draftConfig.skip_denoising}
            onToggle={() => onUpdateConfig({ skip_denoising: !draftConfig.skip_denoising })}
          />
        </div>
      </div>

      <div style={{ background: 'var(--surface)', padding: '1rem', borderRadius: '0.5rem', border: '1px solid var(--border)', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <span style={{ fontWeight: 600, fontSize: '0.875rem' }}>Proxy Routing</span>
            <small style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.125rem' }}>
              {isSystemProxyEnabled
                ? 'System proxy is currently ENABLED globally.'
                : 'System proxy is currently DISABLED globally.'}
            </small>
          </div>
          <select
            className="form-control"
            style={{ width: 'auto', minWidth: '220px' }}
            value={currentMode}
            onChange={e => {
              const val = e.target.value;
              if (val === 'always') {
                onUpdateConfig({ use_proxy_http: true, use_proxy_browser: true, use_proxy: true });
              } else if (val === 'direct') {
                onUpdateConfig({ use_proxy_http: false, use_proxy_browser: false, use_proxy: false });
              } else if (val === 'system') {
                onUpdateConfig({ use_proxy_http: null, use_proxy_browser: null, use_proxy: false });
              }
            }}
          >
            <option value="system">
              System Default ({isSystemProxyEnabled ? 'Proxied' : 'Direct'})
            </option>
            <option value="always">Always Proxy</option>
            <option value="direct">Direct Only (Bypass Proxy)</option>
            {currentMode === 'custom' && <option value="custom" disabled>Custom (Split HTTP / Browser)</option>}
          </select>
        </div>

        <div style={{ marginTop: '0.75rem' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showAdvancedProxy}
              onChange={e => setShowAdvancedProxy(e.target.checked)}
            />
            Separate HTTP and Browser proxy settings
          </label>
        </div>

        {showAdvancedProxy && (
          <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid var(--border)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
            <div>
              <label style={{ fontSize: '0.8125rem', fontWeight: 500, marginBottom: '0.25rem', display: 'block' }}>HTTP Proxy (Axios / Impit)</label>
              <select
                className="form-control"
                value={draftConfig.use_proxy_http === true ? 'always' : (draftConfig.use_proxy_http === false ? 'direct' : 'system')}
                onChange={e => {
                  const val = e.target.value;
                  const nextHttp = val === 'always' ? true : (val === 'direct' ? false : null);
                  onUpdateConfig({
                    use_proxy_http: nextHttp,
                    use_proxy: nextHttp === true || draftConfig.use_proxy_browser === true
                  });
                }}
              >
                <option value="system">System Default</option>
                <option value="always">Always Proxy</option>
                <option value="direct">Direct Only</option>
              </select>
            </div>
            <div>
              <label style={{ fontSize: '0.8125rem', fontWeight: 500, marginBottom: '0.25rem', display: 'block' }}>Browser Proxy (Chromium)</label>
              <select
                className="form-control"
                value={draftConfig.use_proxy_browser === true ? 'always' : (draftConfig.use_proxy_browser === false ? 'direct' : 'system')}
                onChange={e => {
                  const val = e.target.value;
                  const nextBrowser = val === 'always' ? true : (val === 'direct' ? false : null);
                  onUpdateConfig({
                    use_proxy_browser: nextBrowser,
                    use_proxy: nextBrowser === true || draftConfig.use_proxy_http === true
                  });
                }}
              >
                <option value="system">System Default</option>
                <option value="always">Always Proxy</option>
                <option value="direct">Direct Only</option>
              </select>
            </div>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', gridColumn: '1 / -1' }}>
          <div>
            <span>Re-map on Next Scrape</span>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              Automatically trigger auto-mapping or heuristic re-discovery on the next price check.
            </div>
          </div>
          <ToggleSwitch
            active={!!draftConfig.re_auto_map}
            onToggle={() => onUpdateConfig({ re_auto_map: !draftConfig.re_auto_map })}
          />
        </div>
      </div>

      <div className="form-group">
        <label>User Agent Profile</label>
        <select
          className="form-control mb-2"
          value={draftConfig.user_agent || ''}
          onChange={e => { onUpdateConfig({ user_agent: e.target.value || null }); }}
        >
          <option value="">Use System Default (Inherit)</option>
          {Boolean(
            draftConfig.user_agent &&
            !GROUPED_PRESET_USER_AGENTS.some(grp => grp.options.some(p => p.value === draftConfig.user_agent))
          ) && (
            <option value={draftConfig.user_agent || ''}>
              Custom User-Agent
            </option>
          )}
          {GROUPED_PRESET_USER_AGENTS.map(grp => (
            <optgroup key={grp.group} label={grp.group}>
              {grp.options.map(p => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <input
          type="text"
          className="form-control"
          value={draftConfig.user_agent || ''}
          onChange={e => onUpdateConfig({ user_agent: e.target.value || null })}
          placeholder="System default (leave empty to inherit)..."
        />
        {(() => {
          const diag = diagnoseRetailerUserAgent(draftConfig.user_agent, !!draftConfig.use_browser_scraper);
          if (diag.message) {
            return (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  marginTop: '0.5rem',
                  padding: '0.5rem 0.75rem',
                  borderRadius: '0.375rem',
                  background: 'rgba(var(--warning-rgb, 217, 119, 6), 0.1)',
                  border: '1px solid rgba(var(--warning-rgb, 217, 119, 6), 0.3)',
                  color: 'var(--warning)',
                  fontSize: '0.8rem'
                }}
              >
                <Icon name="alertTriangle" size="16px" />
                <span>{diag.message}</span>
              </div>
            );
          }
          return null;
        })()}
      </div>
      
      <div className="form-group mt-2">
        <label>HTTP Referrer</label>
        <input 
          type="text" 
          className="form-control" 
          value={draftConfig.referrer || ''} 
          onChange={e => onUpdateConfig({ referrer: e.target.value })} 
          placeholder="https://www.google.com" 
        />
      </div>
    </div>
  );
}

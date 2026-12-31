import { useQuery } from '@tanstack/react-query';
import { adminSystemSettingsQuery } from '../../../api/queries';
import Icon from '../../../components/Icon';
import { InspectFetchOverride, RetailerConfig } from '../../../types/api';
import { UserAgentPresetSelect } from '../../admin';
import { browserScraperState, describeUnusableBrowser } from '../../admin/browserScraperState';

interface FetchOptionsProps {
  /** The retailer of the inspected page, which the options start from. */
  config: RetailerConfig | null;
  value: InspectFetchOverride | null;
  onChange: (value: InspectFetchOverride | null) => void;
}

function asConfigured(config: RetailerConfig | null): InspectFetchOverride {
  return {
    engine: config?.use_browser_scraper ? 'browser' : config?.use_impersonated_http ? 'impersonated' : 'standard',
    use_proxy_http: config?.use_proxy_http === true,
    use_proxy_browser: config?.use_proxy_browser === true,
    user_agent: config?.user_agent ?? '',
  };
}

/** How the next inspection fetches the page. Never saved. */
export default function FetchOptions({ config, value, onChange }: FetchOptionsProps) {
  const { data: settings } = useQuery(adminSystemSettingsQuery());
  const browserWarning = value?.engine === 'browser'
    ? describeUnusableBrowser(browserScraperState(settings), { use_browser_scraper: true })
    : null;

  return (
    <div className="si-fetch-options">
      <label className="si-toggle-inline">
        <input
          type="checkbox"
          checked={value !== null}
          onChange={(e) => onChange(e.target.checked ? asConfigured(config) : null)}
        />
        <span>Fetch differently from the retailer's settings, for this test only</span>
      </label>

      {value && (
        <>
          <div className="si-fetch-fields">
            <label className="si-field">
              Scrape Engine
              <select
                className="si-select"
                value={value.engine}
                onChange={(e) => onChange({ ...value, engine: e.target.value as InspectFetchOverride['engine'] })}
              >
                <option value="standard">Standard HTTP (Auto)</option>
                <option value="impersonated">Impersonated HTTP (Impit)</option>
                <option value="browser">Browser Scraper (Chromium)</option>
                <option value="plain">Plain HTTP only (one request, no fallback)</option>
              </select>
            </label>
            <div className="si-field">
              <UserAgentPresetSelect
                label="User Agent"
                inheritLabel="Use the default"
                className="si-select"
                config={{
                  user_agent: value.user_agent,
                  use_browser_scraper: value.engine === 'browser',
                  use_impersonated_http: value.engine === 'impersonated',
                }}
                onChange={(user_agent) => onChange({ ...value, user_agent })}
              />
            </div>
          </div>
          {value.engine !== 'plain' && (
            <div className="si-fetch-flags">
              <label className="si-toggle-inline">
                <input
                  type="checkbox"
                  checked={value.use_proxy_http}
                  onChange={(e) => onChange({ ...value, use_proxy_http: e.target.checked })}
                />
                <span>HTTP Proxy</span>
              </label>
              <label className="si-toggle-inline">
                <input
                  type="checkbox"
                  checked={value.use_proxy_browser}
                  onChange={(e) => onChange({ ...value, use_proxy_browser: e.target.checked })}
                />
                <span>Browser Proxy</span>
              </label>
            </div>
          )}
          {browserWarning && (
            <div className="si-alert si-alert-warn" role="note">
              <Icon name="alertTriangle" /> {browserWarning}
            </div>
          )}
        </>
      )}
    </div>
  );
}

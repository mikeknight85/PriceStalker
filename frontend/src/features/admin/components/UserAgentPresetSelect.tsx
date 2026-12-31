import { useId, type ReactNode } from 'react';
import Icon from '../../../components/Icon';
import { RetailerConfig } from '../../../types/api';
import { GROUPED_PRESET_USER_AGENTS, PRESET_USER_AGENTS, diagnoseRetailerUserAgent } from './constants';

interface UserAgentPresetSelectProps {
  label: string;
  /** Text of the empty option, which inherits the default User-Agent. */
  inheritLabel: string;
  className: string;
  config: Pick<Partial<RetailerConfig>, 'user_agent' | 'use_browser_scraper' | 'use_impersonated_http'>;
  onChange: (userAgent: string) => void;
  /** Rendered between the dropdown and its notes, e.g. a custom text field. */
  children?: ReactNode;
}

/**
 * User-Agent dropdown that offers only the presets the chosen scrape engine can
 * honour (issue #399). A saved value that does not fit stays selected, with a
 * warning; it is never changed here.
 */
export default function UserAgentPresetSelect({
  label, inheritLabel, className, config, onChange, children
}: UserAgentPresetSelectProps) {
  const id = useId();
  const current = config.user_agent || '';
  const diagnose = (userAgent: string) =>
    diagnoseRetailerUserAgent(userAgent, config.use_browser_scraper, config.use_impersonated_http);
  const warning = diagnose(current).message;

  let note: string | null = null;
  if (config.use_browser_scraper) {
    note = 'Safari, Firefox and Chrome on iPad are disabled because the Browser Scraper runs Chromium, and a User-Agent from another engine can trigger bot checks.';
  } else if (config.use_impersonated_http) {
    note = 'Impersonated HTTP sends its own Chrome or Firefox User-Agent, and this setting picks which. Safari is disabled because there is no Safari profile.';
  }

  return (
    <>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className={className}
        value={current}
        onChange={e => onChange(e.target.value)}
        aria-describedby={`${id}-note ${id}-warning`}
      >
        <option value="">{inheritLabel}</option>
        {current && !PRESET_USER_AGENTS.some(p => p.value === current) && (
          <option value={current}>Custom User-Agent</option>
        )}
        {GROUPED_PRESET_USER_AGENTS.map(grp => (
          <optgroup key={grp.group} label={grp.group}>
            {grp.options.map(p => (
              <option
                key={p.value}
                value={p.value}
                disabled={p.value !== current && diagnose(p.value).isMismatchedEngine}
              >
                {p.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {children}
      <small
        id={`${id}-note`}
        style={{ display: note ? 'block' : 'none', color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '0.375rem' }}
      >
        {note}
      </small>
      <div id={`${id}-warning`} role="status">
        {warning && (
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
            <span style={{ display: 'inline-flex', flexShrink: 0 }}><Icon name="alertTriangle" size="16px" /></span>
            <span>{warning}</span>
          </div>
        )}
      </div>
    </>
  );
}

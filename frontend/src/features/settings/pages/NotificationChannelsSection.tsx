import { useState, useEffect } from 'react';
import { ProfileService } from '../services/ProfileService';
import { useToast } from '../../../context/ToastContext';
import { apiErrorMessage } from '../../../api/error';
import LoadingSpinner from '../../../components/LoadingSpinner';
import NotificationChannelCard from '../components/NotificationChannelCard';
import SecretField from '../components/SecretField';
import { queryClient } from '../../../api/queryClient';
import { notificationSettingsQuery, queryKeys } from '../../../api/queries';
import { NotificationSettings } from '../../../types/api';
import { useExpandedSections } from '../../../hooks';
import { webhookHeadersProblem, webhookTemplateFormat, webhookTemplateProblem } from '../webhookJson';
import {
  CLEAR_SECRET,
  clearedNotificationSecretInputs,
  notificationSecretFlags,
  notificationSecretUpdates,
  secretDraftText,
} from '../notificationSecrets';

/*
 * Shown as placeholder text, not prefilled into the fields (issue #92).
 *
 * These used to be the fields' initial values, so a user who opened this page
 * and pressed Save -- without ever intending to write a template -- stored
 * "{{product_name}} has dropped to {{current_price}}!" and received that
 * sentence for every event thereafter, including a product coming back in
 * stock and a product going missing.
 *
 * Left empty, the backend picks wording that matches the event. A template the
 * user actually types still wins, always: the variables to make one
 * event-aware are listed under the field.
 */
const EMAIL_SUBJECT_PLACEHOLDER = 'Leave empty for wording that matches each event';
const EMAIL_BODY_PLACEHOLDER = 'Leave empty for wording that matches each event, or write your own:\n\n{{product_name}}\n{{headline}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}';
const WEBHOOK_HEADERS_PLACEHOLDER = '{"Authorization": "Bearer ..."}';
const WEBHOOK_TEMPLATE_PLACEHOLDER = '{"title": "{{product_name}}", "body": "{{type}}: {{price}}", "url": "{{product_url}}"}';

interface ChannelSettings {
  telegram_bot_token: string;
  telegram_chat_id: string;
  telegram_enabled: boolean;
  telegram_message_template: string;
  discord_webhook_url: string;
  discord_enabled: boolean;
  discord_message_template: string;
  pushover_user_key: string;
  pushover_app_token: string;
  pushover_enabled: boolean;
  pushover_message_template: string;
  ntfy_server_url: string;
  ntfy_topic: string;
  ntfy_username: string;
  ntfy_password: string;
  ntfy_enabled: boolean;
  ntfy_message_template: string;
  gotify_url: string;
  gotify_app_token: string;
  gotify_enabled: boolean;
  gotify_message_template: string;
  apprise_url: string;
  apprise_config_key: string;
  apprise_urls: string;
  apprise_tag: string;
  apprise_enabled: boolean;
  apprise_message_template: string;
  email_enabled: boolean;
  smtp_host: string;
  smtp_port: string;
  smtp_user: string;
  smtp_pass: string;
  smtp_tls_mode: 'auto' | 'tls' | 'starttls' | 'none';
  smtp_reject_unauthorized: boolean;
  email_from: string;
  email_to: string;
  email_subject_template: string;
  email_body_template: string;
  email_notify_price: boolean;
  email_notify_stock: boolean;
  email_notify_unavailable_paused: boolean;
  email_notify_unavailable_transient: boolean;
  webhook_url: string;
  webhook_headers: string;
  webhook_payload_template: string;
  webhook_enabled: boolean;
}

/**
 * Which draft fields belong to which channel card.
 *
 * Exported for `notificationChannelFields.test.ts`, which asserts that every
 * field in the draft appears here exactly once. A field missing from this map
 * is editable but invisible to `isChannelDirty`, so its card never goes dirty
 * and Save stays disabled -- the user types a value and cannot keep it. That is
 * how the ntfy username could have been added and still not worked (#317).
 */
export const channelFields: Record<string, (keyof ChannelSettings)[]> = {
  telegram: ['telegram_bot_token', 'telegram_chat_id', 'telegram_enabled', 'telegram_message_template'],
  discord: ['discord_webhook_url', 'discord_enabled', 'discord_message_template'],
  pushover: ['pushover_user_key', 'pushover_app_token', 'pushover_enabled', 'pushover_message_template'],
  ntfy: ['ntfy_server_url', 'ntfy_topic', 'ntfy_username', 'ntfy_password', 'ntfy_enabled', 'ntfy_message_template'],
  gotify: ['gotify_url', 'gotify_app_token', 'gotify_enabled', 'gotify_message_template'],
  apprise: ['apprise_url', 'apprise_config_key', 'apprise_urls', 'apprise_tag', 'apprise_enabled', 'apprise_message_template'],
  email: [
    'email_enabled',
    'smtp_host',
    'smtp_port',
    'smtp_user',
    'smtp_pass',
    'smtp_tls_mode',
    'smtp_reject_unauthorized',
    'email_from',
    'email_to',
    'email_subject_template',
    'email_body_template',
    'email_notify_price',
    'email_notify_stock',
    'email_notify_unavailable_paused',
    'email_notify_unavailable_transient',
  ],
  webhook: ['webhook_url', 'webhook_headers', 'webhook_payload_template', 'webhook_enabled'],
};

/** A blank draft. Exported so the field-coverage test can enumerate the keys. */
export const emptyChannelSettings = (): ChannelSettings => ({
  telegram_bot_token: '', telegram_chat_id: '', telegram_enabled: false, telegram_message_template: '',
  discord_webhook_url: '', discord_enabled: false, discord_message_template: '',
  pushover_user_key: '', pushover_app_token: '', pushover_enabled: false, pushover_message_template: '',
  ntfy_server_url: '', ntfy_topic: '', ntfy_username: '', ntfy_password: '', ntfy_enabled: false, ntfy_message_template: '',
  gotify_url: '', gotify_app_token: '', gotify_enabled: false, gotify_message_template: '',
  apprise_url: '', apprise_config_key: '', apprise_urls: '', apprise_tag: '', apprise_enabled: false, apprise_message_template: '',
  email_enabled: false, smtp_host: '', smtp_port: '25', smtp_user: '', smtp_pass: '', smtp_tls_mode: 'auto', smtp_reject_unauthorized: false, email_from: '', email_to: '', email_subject_template: '', email_body_template: '',
  email_notify_price: true, email_notify_stock: true, email_notify_unavailable_paused: true, email_notify_unavailable_transient: false,
  webhook_url: '', webhook_headers: '', webhook_payload_template: '', webhook_enabled: false
});

export default function NotificationChannelsSection() {
  const { showToast } = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState<string | null>(null);

  const [savedSettings, setSavedSettings] = useState<ChannelSettings | null>(null);
  const [draftSettings, setDraftSettings] = useState<ChannelSettings>(emptyChannelSettings);

  /*
   * Which credentials the API reports stored. They are never returned, so this
   * is all the form knows about them, and the inputs above stay empty until the
   * user types a replacement (issue #272).
   */
  const [secretFlags, setSecretFlags] = useState(notificationSecretFlags(null));

  /*
   * Whether the *stored* webhook headers make the payload template plain text.
   * They are a credential and are not returned, so the server derives this from
   * them; undefined means the answer never arrived and the template is not
   * checked at all (issues #268, #272).
   */
  const [storedWebhookPlainText, setStoredWebhookPlainText] = useState<boolean | undefined>(undefined);

  const { expandedSections, toggleSection } = useExpandedSections({
    telegram: false, discord: false, pushover: false, ntfy: false, gotify: false, apprise: false, email: false, webhook: false
  });

  const isChannelDirty = (id: string): boolean => {
    if (!savedSettings) return false;
    const fields = channelFields[id];
    if (!fields) return false;
    return fields.some(field => draftSettings[field] !== savedSettings[field]);
  };

  const isDirty = savedSettings ? Object.keys(channelFields).some(id => isChannelDirty(id)) : false;

  useEffect(() => {
    fetchSettings();
  }, []);

  const fetchSettings = async () => {
    try {
      const res = await queryClient.fetchQuery(notificationSettingsQuery());
      const s = res;
      const initial: ChannelSettings = {
        telegram_bot_token: s.telegram_bot_token || '',
        telegram_chat_id: s.telegram_chat_id || '',
        telegram_enabled: !!s.telegram_enabled,
        telegram_message_template: s.telegram_message_template || '',
        discord_webhook_url: s.discord_webhook_url || '',
        discord_enabled: !!s.discord_enabled,
        discord_message_template: s.discord_message_template || '',
        pushover_user_key: s.pushover_user_key || '',
        pushover_app_token: s.pushover_app_token || '',
        pushover_enabled: !!s.pushover_enabled,
        pushover_message_template: s.pushover_message_template || '',
        ntfy_server_url: s.ntfy_server_url || '',
        ntfy_topic: s.ntfy_topic || '',
        ntfy_username: s.ntfy_username || '',
        ntfy_password: s.ntfy_password || '',
        ntfy_enabled: !!s.ntfy_enabled,
        ntfy_message_template: s.ntfy_message_template || '',
        gotify_url: s.gotify_url || '',
        gotify_app_token: s.gotify_app_token || '',
        gotify_enabled: !!s.gotify_enabled,
        gotify_message_template: s.gotify_message_template || '',
        apprise_url: s.apprise_url || '',
        apprise_config_key: s.apprise_config_key || '',
        apprise_urls: s.apprise_urls || '',
        apprise_tag: s.apprise_tag || '',
        apprise_enabled: !!s.apprise_enabled,
        apprise_message_template: s.apprise_message_template || '',
        email_enabled: !!s.email_enabled,
        smtp_host: s.smtp_host || '',
        smtp_port: String(s.smtp_port ?? 25),
        smtp_user: s.smtp_user || '',
        smtp_pass: s.smtp_pass || '',
        smtp_tls_mode: s.smtp_tls_mode || 'auto',
        smtp_reject_unauthorized: s.smtp_reject_unauthorized === true,
        email_from: s.email_from || '',
        email_to: s.email_to || '',
        email_subject_template: s.email_subject_template || '',
        email_body_template: s.email_body_template || '',
        email_notify_price: s.email_notify_price !== false,
        email_notify_stock: s.email_notify_stock !== false,
        email_notify_unavailable_paused: s.email_notify_unavailable_paused !== false,
        email_notify_unavailable_transient: s.email_notify_unavailable_transient === true,
        webhook_url: s.webhook_url || '',
        webhook_headers: s.webhook_headers || '',
        webhook_payload_template: s.webhook_payload_template || '',
        webhook_enabled: !!s.webhook_enabled
      };
      setDraftSettings(initial);
      setSavedSettings(initial);
      setSecretFlags(notificationSecretFlags(s));
      setStoredWebhookPlainText(typeof s.webhook_sends_plain_text === 'boolean' ? s.webhook_sends_plain_text : undefined);
    } catch (err) {
      showToast('Failed to load notification settings', 'error', apiErrorMessage(err));
    } finally {
      setIsLoading(false); 
    }
  };

  const handleUpdateField = <K extends keyof ChannelSettings>(field: K, value: ChannelSettings[K]) => {
    setDraftSettings(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // The credential fields go through notificationSecretUpdates, so an
      // untouched one is omitted rather than sent as the blank the form was
      // handed in place of the secret (issue #272).
      const parsedPort = parseInt(draftSettings.smtp_port, 10);
      const validPort = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 25;
      const updated = await ProfileService.updateNotificationSettings({
        ...draftSettings,
        smtp_port: validPort,
        ...notificationSecretUpdates(draftSettings),
      });
      queryClient.setQueryData<NotificationSettings>(queryKeys.notificationSettings, updated);
      // What was typed is stored now, so the inputs go back to empty: keeping a
      // credential on screen would re-send it on the next save and undo the
      // point of the API withholding it.
      const persisted = { ...draftSettings, smtp_port: String(validPort), ...clearedNotificationSecretInputs() };
      setDraftSettings(persisted);
      setSavedSettings(persisted);
      setSecretFlags(notificationSecretFlags(updated));
      setStoredWebhookPlainText(
        typeof updated?.webhook_sends_plain_text === 'boolean' ? updated.webhook_sends_plain_text : undefined
      );
      showToast('Notification settings saved', 'success');
    } catch (err) {
      showToast('Failed to save notification settings', 'error', apiErrorMessage(err));
    } finally {
      setIsSaving(false); 
    }
  };


  const handleTest = async (type: string) => {
    setIsTesting(type);
    try {
      if (type === 'telegram') await ProfileService.testTelegram();
      else if (type === 'discord') await ProfileService.testDiscord();
      else if (type === 'pushover') await ProfileService.testPushover();
      else if (type === 'ntfy') await ProfileService.testNtfy();
      else if (type === 'gotify') await ProfileService.testGotify();
      else if (type === 'apprise') await ProfileService.testApprise();
      else if (type === 'webhook') await ProfileService.testWebhook();
      else if (type === 'email') await ProfileService.testEmail();
      showToast(`Test notification sent (${type})`, 'success');
    } catch (err) {
      showToast(`Test failed (${type})`, 'error', apiErrorMessage(err));
    } finally {
      setIsTesting(null); 
    }
  };

  const renderTemplateHelp = () => (
    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '0.5rem', padding: '0.5rem', background: 'var(--background)', borderRadius: '0.25rem' }}>
      <strong>Available Tags:</strong> <code>{"{{product_name}}"}</code>, <code>{"{{product_url}}"}</code>, <code>{"{{app_url}}"}</code>, <code>{"{{old_price}}"}</code>, <code>{"{{current_price}}"}</code>, <code>{"{{price}}"}</code>, <code>{"{{savings}}"}</code>, <code>{"{{discount_percent}}"}</code>, <code>{"{{currency}}"}</code>, <code>{"{{currency_symbol}}"}</code>, <code>{"{{store}}"}</code>, <code>{"{{product_id}}"}</code>, <code>{"{{type}}"}</code>, <code>{"{{title}}"}</code>, <code>{"{{headline}}"}</code>, <code>{"{{detail}}"}</code>, <code>{"{{old_stock_status}}"}</code>, <code>{"{{new_stock_status}}"}</code>, <code>{"{{reason}}"}</code>
      <div style={{ marginTop: '0.375rem' }}>
        One template covers every event, so wording it around a price drop will read
        oddly on a back-in-stock or unavailable alert. Use <code>{"{{headline}}"}</code> or{' '}
        <code>{"{{type}}"}</code> to describe what happened, or leave the field
        empty to get HTML + plain-text emails tailored to each event.
      </div>
    </div>
  );

  if (isLoading) return <LoadingSpinner centered />;

  // Headers marked for removal hold nothing, so they are read as empty here --
  // and the stored format no longer applies either, because a webhook with no
  // headers sends the default JSON Content-Type.
  const webhookHeadersText = secretDraftText(draftSettings.webhook_headers);
  const webhookHeadersCleared = draftSettings.webhook_headers === CLEAR_SECRET;
  const templateFormat = webhookHeadersCleared
    ? 'json'
    : webhookTemplateFormat(webhookHeadersText, storedWebhookPlainText);
  const headersProblem = webhookHeadersProblem(webhookHeadersText);
  const templateProblem = webhookTemplateProblem(draftSettings.webhook_payload_template, templateFormat);
  // The backend sends nothing for headers or a template it cannot read, so
  // saving one would silently turn the webhook off.
  //
  // It only blocks Save while the webhook card itself is dirty, though. The
  // page has a single Save for every channel, and a problem in a webhook the
  // user has not touched -- a stored template the server's format hint did not
  // arrive for, say -- must not stop them saving a Telegram change.
  const hasWebhookProblem = headersProblem !== null || templateProblem !== null;
  const webhookBlocksSave = hasWebhookProblem && isChannelDirty('webhook');

  return (
    <div className="settings-card">
      <h2 className="settings-card-title">Notification Channels</h2>
      <p className="settings-card-description">
        Configure where you want to receive price drop and stock alerts.
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(100%, 1fr))', gap: '1rem' }}>
        <NotificationChannelCard 
          title="Telegram Bot" 
          id="telegram" 
          enabled={draftSettings.telegram_enabled}
          onToggle={() => handleUpdateField('telegram_enabled', !draftSettings.telegram_enabled)}
          onTest={() => handleTest('telegram')}
          isTesting={isTesting === 'telegram'}
          isExpanded={expandedSections.telegram}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('telegram')}
        >
          <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '1.5rem' }}><strong>Tip:</strong> Start a conversation with your bot (<code>/start</code>) to authorize messages.</p>
          <SecretField id="telegram-bot-token" label="Bot Token" isSet={secretFlags.telegram_bot_token} value={draftSettings.telegram_bot_token} onChange={value => handleUpdateField('telegram_bot_token', value)} placeholder="123456:ABC-DEF..." />
          <div className="form-group">
            <label>Chat ID</label>
            <input type="text" className="form-control" value={draftSettings.telegram_chat_id} onChange={e => handleUpdateField('telegram_chat_id', e.target.value)} placeholder="e.g. 987654321" />
          </div>
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.telegram_message_template} onChange={e => handleUpdateField('telegram_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard 
          title="Discord Webhook" 
          id="discord" 
          enabled={draftSettings.discord_enabled}
          onToggle={() => handleUpdateField('discord_enabled', !draftSettings.discord_enabled)}
          onTest={() => handleTest('discord')}
          isTesting={isTesting === 'discord'}
          isExpanded={expandedSections.discord}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('discord')}
        >
          <SecretField id="discord-webhook-url" label="Webhook URL" isSet={secretFlags.discord_webhook_url} value={draftSettings.discord_webhook_url} onChange={value => handleUpdateField('discord_webhook_url', value)} placeholder="https://discord.com/api/webhooks/..." />
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.discord_message_template} onChange={e => handleUpdateField('discord_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard 
          title="Pushover" 
          id="pushover" 
          enabled={draftSettings.pushover_enabled}
          onToggle={() => handleUpdateField('pushover_enabled', !draftSettings.pushover_enabled)}
          onTest={() => handleTest('pushover')}
          isTesting={isTesting === 'pushover'}
          isExpanded={expandedSections.pushover}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('pushover')}
        >
          <SecretField id="pushover-user-key" label="User Key" isSet={secretFlags.pushover_user_key} value={draftSettings.pushover_user_key} onChange={value => handleUpdateField('pushover_user_key', value)} placeholder="u..." />
          <SecretField id="pushover-app-token" label="App API Token" isSet={secretFlags.pushover_app_token} value={draftSettings.pushover_app_token} onChange={value => handleUpdateField('pushover_app_token', value)} placeholder="a..." />
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.pushover_message_template} onChange={e => handleUpdateField('pushover_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard 
          title="ntfy.sh" 
          id="ntfy" 
          enabled={draftSettings.ntfy_enabled}
          onToggle={() => handleUpdateField('ntfy_enabled', !draftSettings.ntfy_enabled)}
          onTest={() => handleTest('ntfy')}
          isTesting={isTesting === 'ntfy'}
          isExpanded={expandedSections.ntfy}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('ntfy')}
        >
          <div className="form-group">
            <label>Server URL</label>
            <input type="text" className="form-control" value={draftSettings.ntfy_server_url} onChange={e => handleUpdateField('ntfy_server_url', e.target.value)} placeholder="https://ntfy.sh (default)" />
          </div>
          <div className="form-group">
            <label>Topic</label>
            <input type="text" className="form-control" value={draftSettings.ntfy_topic} onChange={e => handleUpdateField('ntfy_topic', e.target.value)} placeholder="my_secret_topic" />
          </div>
          {/*
            ntfy has two auth modes and the provider picks between them by
            whether a username is present: username + password sends Basic,
            password alone sends Bearer. Without a username field the Basic
            path was unreachable from the app, so anyone whose ntfy server
            wants an account rather than a token filled their password into
            "Access Token", got `Authorization: Bearer <password>`, and saw it
            rejected with nothing to explain why (issue #317).
          */}
          <div className="form-group">
            <label>Username (Optional)</label>
            <input type="text" className="form-control" autoComplete="off" value={draftSettings.ntfy_username} onChange={e => handleUpdateField('ntfy_username', e.target.value)} placeholder="Leave empty when using an access token" />
          </div>
          <SecretField id="ntfy-access-token" label="Access Token or Password (Optional)" isSet={secretFlags.ntfy_password} value={draftSettings.ntfy_password} onChange={value => handleUpdateField('ntfy_password', value)} placeholder="tk_... or your account password" />
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '0.5rem' }}>
            Leave the username empty to authenticate with an access token. Fill both in to use
            username and password, which a self-hosted ntfy behind basic auth expects.
          </div>
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.ntfy_message_template} onChange={e => handleUpdateField('ntfy_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard 
          title="Gotify" 
          id="gotify" 
          enabled={draftSettings.gotify_enabled}
          onToggle={() => handleUpdateField('gotify_enabled', !draftSettings.gotify_enabled)}
          onTest={() => handleTest('gotify')}
          isTesting={isTesting === 'gotify'}
          isExpanded={expandedSections.gotify}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('gotify')}
        >
          <div className="form-group">
            <label>Server URL</label>
            <input type="text" className="form-control" value={draftSettings.gotify_url} onChange={e => handleUpdateField('gotify_url', e.target.value)} placeholder="https://gotify.example.com" />
          </div>
          <SecretField id="gotify-app-token" label="App Token" isSet={secretFlags.gotify_app_token} value={draftSettings.gotify_app_token} onChange={value => handleUpdateField('gotify_app_token', value)} placeholder="A..." />
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.gotify_message_template} onChange={e => handleUpdateField('gotify_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard
          title="Apprise"
          id="apprise"
          enabled={draftSettings.apprise_enabled}
          onToggle={() => handleUpdateField('apprise_enabled', !draftSettings.apprise_enabled)}
          onTest={() => handleTest('apprise')}
          isTesting={isTesting === 'apprise'}
          isExpanded={expandedSections.apprise}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('apprise')}
        >
          <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginBottom: '1.5rem' }}>
            Sends through an <a href="https://github.com/caronc/apprise-api" target="_blank" rel="noopener noreferrer">apprise-api</a> server,
            which reaches any service Apprise supports. Set a config key to use a stored configuration, or leave it empty and list Apprise URLs.
          </p>
          <div className="form-group">
            <label htmlFor="apprise-url">Server URL</label>
            <input id="apprise-url" type="text" className="form-control" value={draftSettings.apprise_url} onChange={e => handleUpdateField('apprise_url', e.target.value)} placeholder="http://apprise:8000" />
          </div>
          <SecretField id="apprise-config-key" label="Config Key" isSet={secretFlags.apprise_config_key} value={draftSettings.apprise_config_key} onChange={value => handleUpdateField('apprise_config_key', value)} placeholder="e.g. homelab">
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Posts to <code>/notify/&lt;key&gt;</code>. Leave empty for stateless mode. apprise-api has no authentication of its own, and this key also reads the stored configuration back, so it is treated as a credential.</span>
          </SecretField>
          <SecretField id="apprise-urls" label="Apprise URLs" isSet={secretFlags.apprise_urls} value={draftSettings.apprise_urls} onChange={value => handleUpdateField('apprise_urls', value)} placeholder="ntfys://topic, tgram://bot/chat">
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Stateless mode only: used when there is no config key. Separate several with commas or spaces.</span>
          </SecretField>
          <div className="form-group">
            <label htmlFor="apprise-tag">Tag</label>
            <input id="apprise-tag" type="text" className="form-control" value={draftSettings.apprise_tag} onChange={e => handleUpdateField('apprise_tag', e.target.value)} placeholder="Optional, e.g. deals" />
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Routes the alert to the services carrying this tag within a stored config. Ignored in stateless mode.</span>
          </div>
          <div className="form-group">
            <label>Message Template</label>
            <textarea className="form-control" style={{ height: '80px', fontSize: '0.8rem' }} value={draftSettings.apprise_message_template} onChange={e => handleUpdateField('apprise_message_template', e.target.value)} placeholder="Optional custom template..." />
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard
          title="Email Alerts"
          id="email" 
          enabled={draftSettings.email_enabled}
          onToggle={() => handleUpdateField('email_enabled', !draftSettings.email_enabled)}
          onTest={() => handleTest('email')}
          isTesting={isTesting === 'email'}
          isExpanded={expandedSections.email}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('email')}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '0.75rem' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>From Address</label>
              <input type="email" className="form-control" value={draftSettings.email_from} onChange={e => handleUpdateField('email_from', e.target.value)} placeholder="alerts@example.com" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Recipient Address</label>
              <input type="email" className="form-control" value={draftSettings.email_to} onChange={e => handleUpdateField('email_to', e.target.value)} placeholder="If empty, uses profile email" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>SMTP Host</label>
              <input type="text" className="form-control" value={draftSettings.smtp_host} onChange={e => handleUpdateField('smtp_host', e.target.value)} placeholder="Leave empty for server default" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>SMTP Port</label>
              <input type="number" className="form-control" value={draftSettings.smtp_port} onChange={e => handleUpdateField('smtp_port', e.target.value)} placeholder="25" min={1} max={65535} />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>SMTP Username</label>
              <input type="text" className="form-control" value={draftSettings.smtp_user} onChange={e => handleUpdateField('smtp_user', e.target.value)} placeholder="Optional" autoComplete="off" />
            </div>
            <SecretField id="email-smtp-pass" label="SMTP Password" isSet={secretFlags.smtp_pass} value={draftSettings.smtp_pass} onChange={value => handleUpdateField('smtp_pass', value)} placeholder="Optional" />
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>Encryption / TLS</label>
              <select
                className="form-control"
                value={draftSettings.smtp_tls_mode}
                onChange={e => handleUpdateField('smtp_tls_mode', e.target.value as ChannelSettings['smtp_tls_mode'])}
              >
                <option value="auto">Auto (465 TLS / STARTTLS)</option>
                <option value="starttls">Require STARTTLS (587)</option>
                <option value="tls">Implicit TLS / SSL (465)</option>
                <option value="none">None (unencrypted)</option>
              </select>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label>TLS Certificate</label>
              <label style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                margin: 0,
                padding: '0.75rem',
                background: 'var(--surface)',
                border: '1px solid var(--border-strong)',
                borderRadius: '0.5rem',
                cursor: 'pointer',
                fontWeight: 500,
                fontSize: '0.9rem',
              }}>
                <input
                  type="checkbox"
                  checked={draftSettings.smtp_reject_unauthorized}
                  onChange={e => handleUpdateField('smtp_reject_unauthorized', e.target.checked)}
                  style={{ width: '16px', height: '16px', flexShrink: 0, accentColor: 'var(--primary)' }}
                />
                Verify TLS certificate
              </label>
            </div>
          </div>
          <div className="form-group" style={{ marginTop: '1rem' }}>
            <label>Events to Email</label>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
              gap: '0.625rem',
            }}>
              {[
                {
                  key: 'email_notify_price' as const,
                  title: 'Price alerts',
                  hint: 'Price drops, target reached, price announced',
                },
                {
                  key: 'email_notify_stock' as const,
                  title: 'Stock alerts',
                  hint: 'Back in stock and reachable again',
                },
                {
                  key: 'email_notify_unavailable_paused' as const,
                  title: 'Unavailable (monitoring paused)',
                  hint: 'Dead links, 404s, or error redirects',
                },
                {
                  key: 'email_notify_unavailable_transient' as const,
                  title: 'Transient failures (still retrying)',
                  hint: 'Bot checks and timeouts being retried',
                },
              ].map(item => (
                <label
                  key={item.key}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '0.625rem',
                    margin: 0,
                    padding: '0.625rem 0.75rem',
                    background: 'var(--surface)',
                    border: '1px solid var(--border)',
                    borderRadius: '0.5rem',
                    fontWeight: 500,
                    fontSize: '0.825rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={draftSettings[item.key]}
                    onChange={e => handleUpdateField(item.key, e.target.checked)}
                    style={{ width: '16px', height: '16px', marginTop: '2px', flexShrink: 0, accentColor: 'var(--primary)' }}
                  />
                  <span>
                    <span style={{ display: 'block', color: 'var(--text)', lineHeight: 1.3 }}>{item.title}</span>
                    <span style={{ display: 'block', fontSize: '0.72rem', fontWeight: 400, color: 'var(--text-muted)', marginTop: '0.15rem', lineHeight: 1.3 }}>{item.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div className="form-group">
            <label>Subject Template</label>
            <input type="text" className="form-control" value={draftSettings.email_subject_template} onChange={e => handleUpdateField('email_subject_template', e.target.value)} placeholder={EMAIL_SUBJECT_PLACEHOLDER} />
          </div>
          <div className="form-group">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
              <label style={{ marginBottom: 0 }}>Body Template</label>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '0.25rem 0.65rem', width: 'auto' }}
                disabled={!draftSettings.email_subject_template && !draftSettings.email_body_template}
                onClick={() => {
                  handleUpdateField('email_subject_template', '');
                  handleUpdateField('email_body_template', '');
                }}
              >
                Reset templates to default
              </button>
            </div>
            <textarea className="form-control" style={{ height: '140px', fontSize: '0.8rem' }} value={draftSettings.email_body_template} onChange={e => handleUpdateField('email_body_template', e.target.value)} placeholder={EMAIL_BODY_PLACEHOLDER} />
            {(draftSettings.email_body_template.includes('{{current_price}}') || draftSettings.email_body_template.includes('{{old_price}}')) &&
              !draftSettings.email_body_template.includes('{{type}}') &&
              !draftSettings.email_body_template.includes('{{headline}}') &&
              !draftSettings.email_body_template.includes('{{title}}') && (
              <span role="alert" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--warning, #d97706)', marginTop: '0.35rem' }}>
                This template uses price variables without an event tag (<code>{"{{headline}}"}</code> or <code>{"{{type}}"}</code>), so stock or unavailable alerts may read as price drops.
              </span>
            )}
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>

        <NotificationChannelCard 
          title="Generic Webhook" 
          id="webhook" 
          enabled={draftSettings.webhook_enabled}
          onToggle={() => handleUpdateField('webhook_enabled', !draftSettings.webhook_enabled)}
          onTest={() => handleTest('webhook')}
          isTesting={isTesting === 'webhook'}
          isExpanded={expandedSections.webhook}
          onToggleSection={toggleSection}
          isDirty={isChannelDirty('webhook')}
        >
          <SecretField id="webhook-endpoint-url" label="Endpoint URL (POST)" isSet={secretFlags.webhook_url} value={draftSettings.webhook_url} onChange={value => handleUpdateField('webhook_url', value)} placeholder="https://api.example.com/alerts" />
          <SecretField multiline id="webhook-headers" label="Headers" isSet={secretFlags.webhook_headers} value={draftSettings.webhook_headers} onChange={value => handleUpdateField('webhook_headers', value)} placeholder={WEBHOOK_HEADERS_PLACEHOLDER}>
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Optional, as a JSON object. <code>Content-Type: application/json</code> is sent by default. Headers usually carry an <code>Authorization</code> value, so they are treated as a credential: typing here replaces the whole document.</span>
            {headersProblem && <span role="alert" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--danger)' }}>Fix before saving: {headersProblem}</span>}
          </SecretField>
          <div className="form-group">
            <label htmlFor="webhook-payload-template">Payload Template{templateFormat === 'unknown' ? '' : templateFormat === 'plain-text' ? ' (plain text)' : ' (JSON)'}</label>
            <textarea id="webhook-payload-template" className="form-control" style={{ height: '120px', fontSize: '0.8rem', fontFamily: 'monospace' }} value={draftSettings.webhook_payload_template} onChange={e => handleUpdateField('webhook_payload_template', e.target.value)} placeholder={WEBHOOK_TEMPLATE_PLACEHOLDER} />
            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Leave empty to send the standard JSON payload with product details. Values are escaped for you, so keep every variable inside quotes: <code>{'"{{product_name}}"'}</code>. To send plain text instead, set a non-JSON <code>Content-Type</code> header (e.g. <code>{'{"Content-Type": "text/plain"}'}</code>) and write the template as text.</span>
            {templateProblem && <span role="alert" style={{ display: 'block', fontSize: '0.7rem', color: 'var(--danger)' }}>Fix before saving: {templateProblem}</span>}
            {renderTemplateHelp()}
          </div>
        </NotificationChannelCard>
      </div>

      <div className="settings-actions">
        {webhookBlocksSave && <span role="alert" style={{ fontSize: '0.75rem', color: 'var(--danger)', marginRight: 'auto' }}>Fix the Generic Webhook fields to save.</span>}
        <button type="button" className="btn btn-secondary" onClick={() => savedSettings && setDraftSettings(savedSettings)} disabled={!isDirty || isSaving}>Cancel</button>
        <button type="button" className="btn btn-primary" onClick={handleSave} disabled={!isDirty || isSaving || webhookBlocksSave}>
          {isSaving ? 'Saving...' : 'Save'}
        </button>
      </div>
    </div>
  );
}

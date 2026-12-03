import { NotificationProvider } from './types';
import { DiscordProvider } from './providers/discord';
import { EmailProvider } from './providers/email';
import { SmtpTlsMode, normalizeTlsMode } from '../../utils/system/smtp';
import { TelegramProvider } from './providers/telegram';
import { PushoverProvider } from './providers/pushover';
import { NtfyProvider } from './providers/ntfy';
import { GotifyProvider } from './providers/gotify';
import { AppriseProvider, isAppriseConfigured } from './providers/apprise';
import { WebhookProvider } from './providers/webhook';
import { NotificationSettings } from './orchestrator';

/**
 * Interface for a provider initializer function.
 */
type ProviderInitializer = (settings: NotificationSettings) => NotificationProvider | null;

export interface ResolvedEmailConfig {
  smtpHost: string;
  smtpPort: number;
  emailFrom: string;
  emailTo: string;
  smtpUser: string | null;
  smtpPass: string | null;
  tlsMode: SmtpTlsMode;
  rejectUnauthorized: boolean;
}

/**
 * Resolves email transport and recipient settings, falling back to the
 * user's profile email when `email_to` is blank and to `SMTP_FALLBACK_*`
 * env vars when per-user SMTP settings are absent.
 */
export function resolveEmailConfig(s: NotificationSettings): ResolvedEmailConfig | null {
  const userHost = s.smtp_host?.trim() || '';
  const usingFallbackHost = !userHost && Boolean(process.env.SMTP_FALLBACK_HOST?.trim());
  const smtpHost = userHost || process.env.SMTP_FALLBACK_HOST?.trim() || null;
  const smtpPort = userHost
    ? s.smtp_port
    : parseInt(process.env.SMTP_FALLBACK_PORT || '587', 10);
  const emailFrom =
    s.email_from?.trim() ||
    process.env.SMTP_FALLBACK_FROM?.trim() ||
    (usingFallbackHost ? 'pricestalker@localhost' : null);
  const emailTo = s.email_to?.trim() || s.profile_email?.trim() || null;

  if (!smtpHost || !emailFrom || !emailTo) return null;

  return {
    smtpHost,
    smtpPort: Number.isInteger(smtpPort) && smtpPort >= 1 && smtpPort <= 65535 ? smtpPort : 587,
    emailFrom,
    emailTo,
    smtpUser: usingFallbackHost ? process.env.SMTP_FALLBACK_USER?.trim() || null : s.smtp_user?.trim() || null,
    smtpPass: usingFallbackHost ? process.env.SMTP_FALLBACK_PASS || null : s.smtp_pass || null,
    tlsMode: usingFallbackHost ? normalizeTlsMode(process.env.SMTP_FALLBACK_TLS_MODE) : normalizeTlsMode(s.smtp_tls_mode),
    rejectUnauthorized: usingFallbackHost
      ? process.env.SMTP_FALLBACK_REJECT_UNAUTHORIZED?.trim().toLowerCase() === 'true'
      : s.smtp_reject_unauthorized === true,
  };
}

/**
 * Registry of all available notification providers.
 */
export const PROVIDER_REGISTRY: Record<string, ProviderInitializer> = {
  telegram: (s) => {
    if (!s.telegram_bot_token || !s.telegram_chat_id || s.telegram_enabled === false) return null;
    return new TelegramProvider(s.telegram_bot_token, s.telegram_chat_id, s.telegram_message_template);
  },
  discord: (s) => {
    if (!s.discord_webhook_url || s.discord_enabled === false) return null;
    return new DiscordProvider(s.discord_webhook_url, s.discord_message_template);
  },
  pushover: (s) => {
    if (!s.pushover_user_key || !s.pushover_app_token || s.pushover_enabled === false) return null;
    return new PushoverProvider(s.pushover_user_key, s.pushover_app_token, s.pushover_message_template);
  },
  ntfy: (s) => {
    if (!s.ntfy_topic || s.ntfy_enabled === false) return null;
    return new NtfyProvider(s.ntfy_topic, s.ntfy_server_url, s.ntfy_username, s.ntfy_password, s.ntfy_message_template);
  },
  gotify: (s) => {
    if (!s.gotify_url || !s.gotify_app_token || s.gotify_enabled === false) return null;
    return new GotifyProvider(s.gotify_url, s.gotify_app_token, s.gotify_message_template);
  },
  apprise: (s) => {
    if (!isAppriseConfigured(s) || s.apprise_enabled === false) return null;
    return new AppriseProvider(s.apprise_url,s.apprise_config_key, s.apprise_urls, s.apprise_tag, s.apprise_message_template);
  },
  webhook: (s) => {
    if (!s.webhook_url || s.webhook_enabled === false) return null;
    return new WebhookProvider(s.webhook_url, s.webhook_headers, s.webhook_payload_template);
  },
  email: (s) => {
    if (s.email_enabled === false) return null;
    const cfg = resolveEmailConfig(s);
    if (!cfg) return null;
    return new EmailProvider(
      cfg.smtpHost,
      cfg.smtpPort,
      cfg.emailFrom,
      cfg.emailTo,
      // Passed through unset so the provider can choose a default that matches
      // the event. Substituting a generic one here is what made every email
      // look like a price alert.
      s.email_subject_template,
      s.email_body_template,
      cfg.smtpUser,
      cfg.smtpPass,
      cfg.tlsMode,
      cfg.rejectUnauthorized
    );
  }
};

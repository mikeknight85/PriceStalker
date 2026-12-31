export interface User {
  id: number;
  email: string;
  /** NULL for SSO-provisioned accounts, which have no password. */
  password_hash: string | null;
  name: string | null;
  currency: string | null;
  locale: string | null;
  is_admin: boolean;
  auth_provider: string;
  oidc_subject: string | null;
  oidc_issuer: string | null;
  disabled: boolean;
  telegram_bot_token: string | null;
  telegram_chat_id: string | null;
  telegram_enabled: boolean;
  telegram_message_template: string | null;
  discord_webhook_url: string | null;
  discord_enabled: boolean;
  discord_message_template: string | null;
  pushover_user_key: string | null;
  pushover_app_token: string | null;
  pushover_enabled: boolean;
  pushover_message_template: string | null;
  ntfy_topic: string | null;
  ntfy_server_url: string | null;
  ntfy_username: string | null;
  ntfy_password: string | null;
  ntfy_enabled: boolean;
  ntfy_message_template: string | null;
  gotify_url: string | null;
  gotify_app_token: string | null;
  gotify_enabled: boolean;
  gotify_message_template: string | null;
  apprise_url: string | null;
  apprise_config_key: string | null;
  apprise_urls: string | null;
  apprise_tag: string | null;
  apprise_enabled: boolean;
  apprise_message_template: string | null;
  webhook_url: string | null;
  webhook_headers: string | null;
  webhook_payload_template: string | null;
  webhook_enabled: boolean;
  email_enabled: boolean;
  smtp_host: string | null;
  smtp_port: number;
  smtp_user: string | null;
  smtp_pass: string | null;
  smtp_tls_mode: 'auto' | 'tls' | 'starttls' | 'none';
  smtp_reject_unauthorized: boolean;
  email_from: string | null;
  email_to: string | null;
  email_subject_template: string | null;
  email_body_template: string | null;
  email_notify_price: boolean;
  email_notify_stock: boolean;
  email_notify_unavailable_paused: boolean;
  email_notify_unavailable_transient: boolean;
  /** @deprecated Currency guessing no longer uses a user preference. */
  preferred_currency: string | null;
  categories: string[];
  created_at: Date;
}

export interface UserProfile {
  id: number;
  email: string;
  name: string | null;
  currency: string | null;
  locale: string | null;
  /** @deprecated Currency guessing no longer uses a user preference. */
  preferred_currency: string | null;
  /**
   * Seconds between checks for products this user adds (issue #239).
   * Null means follow the instance default in `system_settings`.
   */
  default_refresh_interval: number | null;
  is_admin: boolean;
  disabled: boolean;
  categories: string[];
  created_at: Date;
  /** 'local' or 'oidc'. Decides which fields an administrator may change. */
  auth_provider?: string;
  /** Null until the account signs in for the first time after 015. */
  last_login_at?: Date | null;
  /** Products this user tracks. Present only on the admin listing. */
  product_count?: number;
}

export interface NotificationSettings {
  telegram_bot_token: string | null;
  telegram_chat_id: string | null;
  telegram_enabled: boolean;
  telegram_message_template: string | null;
  discord_webhook_url: string | null;
  discord_enabled: boolean;
  discord_message_template: string | null;
  pushover_user_key: string | null;
  pushover_app_token: string | null;
  pushover_enabled: boolean;
  pushover_message_template: string | null;
  ntfy_topic: string | null;
  ntfy_server_url: string | null;
  ntfy_username: string | null;
  ntfy_password: string | null;
  ntfy_enabled: boolean;
  ntfy_message_template: string | null;
  gotify_url: string | null;
  gotify_app_token: string | null;
  gotify_enabled: boolean;
  gotify_message_template: string | null;
  apprise_url: string | null;
  apprise_config_key: string | null;
  apprise_urls: string | null;
  apprise_tag: string | null;
  apprise_enabled: boolean;
  apprise_message_template: string | null;
  webhook_url: string | null;
  webhook_headers: string | null;
  webhook_payload_template: string | null;
  webhook_enabled: boolean;
  email_enabled: boolean;
  smtp_host: string | null;
  smtp_port: number;
  smtp_user: string | null;
  smtp_pass: string | null;
  smtp_tls_mode: 'auto' | 'tls' | 'starttls' | 'none';
  smtp_reject_unauthorized: boolean;
  email_from: string | null;
  email_to: string | null;
  profile_email?: string | null;
  email_subject_template: string | null;
  email_body_template: string | null;
  email_notify_price: boolean;
  email_notify_stock: boolean;
  email_notify_unavailable_paused: boolean;
  email_notify_unavailable_transient: boolean;
}

import nodemailer from 'nodemailer';

export type SmtpTlsMode = 'auto' | 'tls' | 'starttls' | 'none';

/**
 * Normalizes a raw SMTP TLS mode string into a supported {@link SmtpTlsMode},
 * defaulting to `'auto'` for unrecognized or missing values.
 */
export function normalizeTlsMode(mode?: string | null): SmtpTlsMode {
  const normalized = mode?.trim().toLowerCase();
  if (normalized === 'tls' || normalized === 'starttls' || normalized === 'none' || normalized === 'auto') {
    return normalized;
  }
  return 'auto';
}

/**
 * Timeouts applied to every SMTP transport this module builds (#365).
 *
 * Nodemailer defaults to no socket timeout at all, so an SMTP host that
 * accepts a connection and then stops responding holds the caller open
 * indefinitely. Notification delivery used to run inline with the product
 * refresh that triggered it, so one unreachable mail server stalled the whole
 * scrape cycle; #365 makes delivery non-blocking, and these bound the failure
 * even when something does await it -- a test send from the settings page, or
 * the password-reset mailer.
 *
 * Set here rather than at the call sites so no future transport can be built
 * without them, and defined locally rather than imported from
 * `services/notifications/types` because this is a `utils` module and must not
 * depend on a service.
 */
const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS = 10_000;
/** Longer than the other two: a large HTML body is a legitimate slow write. */
const SMTP_SOCKET_TIMEOUT_MS = 15_000;

/**
 * Builds nodemailer transport options for a given SMTP host, TLS mode, and
 * certificate verification setting.
 */
export function buildSmtpTransportOptions(params: {
  host: string;
  port: number;
  user?: string | null;
  pass?: string | null;
  tlsMode: SmtpTlsMode;
  rejectUnauthorized: boolean;
}): nodemailer.TransportOptions & Record<string, unknown> {
  return {
    host: params.host,
    port: params.port,
    secure: params.tlsMode === 'tls' || (params.tlsMode === 'auto' && params.port === 465),
    connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
    greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
    socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
    requireTLS: params.tlsMode === 'starttls' ? true : undefined,
    ignoreTLS: params.tlsMode === 'none' ? true : undefined,
    auth: params.user && params.pass ? { user: params.user, pass: params.pass } : undefined,
    tls: {
      rejectUnauthorized: params.rejectUnauthorized,
    },
  };
}

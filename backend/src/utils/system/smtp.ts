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
    requireTLS: params.tlsMode === 'starttls' ? true : undefined,
    ignoreTLS: params.tlsMode === 'none' ? true : undefined,
    auth: params.user && params.pass ? { user: params.user, pass: params.pass } : undefined,
    tls: {
      rejectUnauthorized: params.rejectUnauthorized,
    },
  };
}

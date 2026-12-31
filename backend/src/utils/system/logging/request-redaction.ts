import { scrubSensitiveData } from './scrubber';

/**
 * Redaction for what `requestLogger` writes about an HTTP request.
 *
 * Kept apart from `scrubber.ts`, which runs on every log line: an email address
 * or a `code` parameter is only known to be private in the context of a request.
 */
const REDACTED = '[REDACTED]';

const SECRET_QUERY_PARAMS = new Set([
  'code', 'state', 'token', 'key', 'api_key', 'api-key', 'apikey', 'secret',
  'password', 'access_token', 'id_token', 'signature',
]);

/** Compared without case, `_` or `-`, so `emailTo` counts as `email_to`. */
const PERSONAL_FIELDS = new Set([
  'email', 'emailto', 'emailfrom', 'smtpuser', 'username',
  // Anyone who knows an ntfy topic can read what is published to it.
  'telegramchatid', 'ntfytopic', 'ntfyusername',
]);

/** `name` is a person here; elsewhere it is a product or a retailer. */
const PERSON_NAME_ROUTES = /^\/api\/(auth|profile|admin\/users)(?=[/?]|$)/i;

const EMAIL_VALUE = /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/;

const MAX_NESTED_URLS = 3;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isSecretParam(rawName: string): boolean {
  // `&amp;token=` in escaped text, and `token[]=` or `token[0]=` for arrays.
  const name = decode(rawName).replace(/^amp;/i, '').replace(/\[.*$/, '');
  return SECRET_QUERY_PARAMS.has(name.toLowerCase());
}

/**
 * Redacts the values of secret query and fragment parameters in a URL, or in
 * text that contains one. Parameter names must match in full, so `sku` and
 * `color_code` stay readable. A URL passed as a parameter is checked as well.
 */
export function redactUrlSecrets(text: string, nesting = MAX_NESTED_URLS): string {
  return text.replace(/([?&#])([^=&#?\s]+)=([^&#\s]*)/g, (match, delimiter, name, value) => {
    if (!value) return match;
    if (isSecretParam(name)) return `${delimiter}${name}=${REDACTED}`;

    const decoded = decode(value);
    if (!/[?&#]/.test(decoded) && !/%[0-9a-f]{2}/i.test(decoded)) return match;
    if (nesting === 0) return `${delimiter}${name}=${REDACTED}`;

    const redacted = redactUrlSecrets(decoded, nesting - 1);
    if (redacted === decoded) return match;
    return `${delimiter}${name}=${decoded === value ? redacted : encodeURIComponent(redacted)}`;
  });
}

function redactValue(value: unknown, isPrivate: (key: string) => boolean): unknown {
  if (typeof value === 'string') {
    return EMAIL_VALUE.test(value.trim()) ? REDACTED : redactUrlSecrets(value);
  }
  if (Array.isArray(value)) return value.map(item => redactValue(item, isPrivate));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      // An empty field is worth seeing, and says nothing about anybody.
      const isEmpty = child === null || child === undefined || child === '';
      return [key, !isEmpty && isPrivate(key) ? REDACTED : redactValue(child, isPrivate)];
    }));
  }
  return value;
}

/** Scrubs a request body and hides who it is about. Field names are kept. */
export function redactRequestBody(body: object, path: string): unknown {
  const nameIsPersonal = PERSON_NAME_ROUTES.test(path);
  return redactValue(scrubSensitiveData(body), key => {
    const field = key.toLowerCase().replace(/[_-]/g, '');
    return PERSONAL_FIELDS.has(field) || (nameIsPersonal && field === 'name');
  });
}

/** The parsed query string, with the same parameters hidden as in the URL. */
export function redactRequestQuery(query: object): unknown {
  return redactValue(scrubSensitiveData(query), isSecretParam);
}

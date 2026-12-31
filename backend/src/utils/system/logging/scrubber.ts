/**
 * Scrubs inline credentials from a URL string (e.g., http://user:pass@host -> http://[REDACTED]:[REDACTED]@host)
 */
export const scrubUrlCredentials = (val: string): string => {
  // Everything up to the last `@` before the path is userinfo. The pattern
  // below stops at the first `@` and needs a non-empty password, so it leaves
  // part of `user:p@ss@host` and all of `apikey@host` and `apikey:@host`.
  if (typeof val === 'string') val = val.replace(/(:\/\/)[^\s/?#"'<>]+@/g, '$1[REDACTED]:[REDACTED]@');
  if (typeof val !== 'string') return val;
  // Replace username:password in URL (http://user:pass@host)
  return val.replace(/(https?:\/\/)([^:]+):([^@]+)(@[^\s/?#]+)/gi, '$1[REDACTED]:[REDACTED]$4');
};

/**
 * Credential fields whose names contain none of the substrings below.
 *
 * `sensitiveKeys` matches on substrings -- `password`, `token`, `secret` and so
 * on -- which covers a field called `ntfy_password` and misses one called
 * `smtp_pass`, `pushover_user_key` or `webhook_url`. Six of the ten fields in
 * `NOTIFICATION_CREDENTIALS` fell through that gap, and they were the ones it
 * mattered most for: `smtp_pass` is the password to a user's real mail account,
 * and `apprise_config_key` reads the whole stored Apprise configuration back,
 * every embedded token in it included.
 *
 * It stayed invisible because nothing logged a settings object. `requestLogger`
 * now writes a scrubbed request body into `details` on any 4xx/5xx, and
 * `persistence.ts` puts `details` into `system_logs`, so a failed save of the
 * notification settings form would have written a mail password in plaintext
 * into an admin-readable table.
 *
 * Listed by exact name rather than imported from
 * `services/domain/user/notification-credentials.ts` on purpose: this module is
 * a leaf that the logger depends on, and the catalogue reaches `models/types`
 * and the notification providers, which depend on the logger in turn. Importing
 * it here would close that loop. The coupling is enforced in a test instead --
 * `scrubber-notification-credentials.test.ts` fails if a field is added to the
 * catalogue and not to this set, which is drift this file cannot otherwise see.
 */
const SENSITIVE_EXACT_KEYS = new Set([
  // Carry the secret in the value, where key-substring matching cannot reach.
  'webhook_url',
  'discord_webhook_url',
  'apprise_urls',
  // A JSON document whose Authorization header is the credential.
  'webhook_headers',
  // Named with `key`/`pass`, which `sensitiveKeys` does not list.
  'pushover_user_key',
  'apprise_config_key',
  'smtp_pass',
]);

/**
 * Scrubs sensitive keys and URL credentials from any data type (object, array, string, Error)
 */
export const scrubSensitiveData = (data: any): any => {
  if (!data) return data;

  if (typeof data === 'string') {
    return scrubUrlCredentials(data);
  }

  if (data instanceof Error) {
    const msg = scrubUrlCredentials(data.message);
    const stack = data.stack ? scrubUrlCredentials(data.stack) : undefined;
    const scrubbedError = new Error(msg);
    scrubbedError.name = data.name;
    if (stack) scrubbedError.stack = stack;
    return scrubbedError;
  }

  if (Array.isArray(data)) {
    return data.map(item => scrubSensitiveData(item));
  }

  if (typeof data === 'object') {
    const scrubbed: any = {};
    const sensitiveKeys = ['password', 'token', 'api_key', 'secret', 'password_hash', 'token_hash', 'authorization', 'proxy'];
    
    for (const key of Object.keys(data)) {
      const val = data[key];
      const lowerKey = key.toLowerCase();

      // Redacted outright, never passed to `scrubUrlCredentials`. For a proxy
      // URL the host is useful to an operator and only the inline `user:pass`
      // is secret, but for these fields the URL *is* the credential -- a
      // Discord webhook's token is its path, and an Apprise URL carries the
      // token in the scheme-specific part.
      if (SENSITIVE_EXACT_KEYS.has(lowerKey)) {
        scrubbed[key] = '[REDACTED]';
        continue;
      }

      if (sensitiveKeys.some(sk => lowerKey.includes(sk))) {
        if (lowerKey.includes('proxy') && typeof val === 'boolean') {
          scrubbed[key] = val;
        } else if (typeof val === 'string') {
          if (val.match(/https?:\/\//i)) {
            scrubbed[key] = scrubUrlCredentials(val);
          } else {
            scrubbed[key] = '[REDACTED]';
          }
        } else {
          scrubbed[key] = '[REDACTED]';
        }
      } else {
        scrubbed[key] = scrubSensitiveData(val);
      }
    }
    return scrubbed;
  }

  return data;
};


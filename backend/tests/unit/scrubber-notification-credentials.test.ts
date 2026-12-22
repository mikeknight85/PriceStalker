import { describe, it, expect } from 'vitest';
import { scrubSensitiveData } from '../../src/utils/system/logging/scrubber';
import {
  NOTIFICATION_CREDENTIALS,
  NOTIFICATION_CREDENTIAL_FIELDS,
} from '../../src/services/domain/user/notification-credentials';

/**
 * Every notification credential the API refuses to return must also be one the
 * logger refuses to write.
 *
 * `NOTIFICATION_CREDENTIALS` (issue #272) is the list behind the `has_<field>`
 * responses, so those ten fields are already established as "never leaves the
 * server". The log scrubber had its own, unrelated list of key substrings, and
 * six of the ten matched none of them -- including `webhook_url`, whose token
 * is its path, and `apprise_config_key`, which reads the entire stored Apprise
 * configuration back.
 *
 * Nothing had logged a settings object, so nothing noticed. #375 adds a
 * scrubbed request body to `details` on every 4xx/5xx, and
 * `logging/persistence.ts` writes `details` into `system_logs` -- so a failed
 * save of the notification settings form would have put a user's real mail
 * password into an admin-readable table in plaintext.
 *
 * The two lists are kept apart at runtime because `scrubber.ts` is a leaf that
 * the logger imports, while the catalogue reaches the models and the
 * notification providers, which import the logger. This test is the join: add a
 * credential to the catalogue without adding it to the scrubber and it fails
 * here.
 */

/** A value distinctive enough that finding it in the output proves a leak. */
const canary = (field: string) => `CANARY-${field}-do-not-log`;

describe('the log scrubber and the notification credential catalogue agree', () => {
  it('redacts every field in NOTIFICATION_CREDENTIALS', () => {
    const body = Object.fromEntries(
      NOTIFICATION_CREDENTIAL_FIELDS.map(field => [field, canary(field)])
    );

    const scrubbed = scrubSensitiveData(body) as Record<string, unknown>;

    const leaked = NOTIFICATION_CREDENTIAL_FIELDS.filter(
      field => scrubbed[field] === canary(field)
    );

    expect(
      leaked,
      `these credential fields were written verbatim: ${leaked.join(', ')}. ` +
        'Add them to SENSITIVE_EXACT_KEYS in utils/system/logging/scrubber.ts.'
    ).toEqual([]);
  });

  it('leaves no credential value anywhere in the serialised output', () => {
    // Catches a field that is "redacted" into a nested copy, or a value that
    // survives inside an array or a stringified document.
    const body = Object.fromEntries(
      NOTIFICATION_CREDENTIAL_FIELDS.map(field => [field, canary(field)])
    );

    const serialised = JSON.stringify(scrubSensitiveData(body));

    expect(serialised).not.toContain('CANARY');
  });

  it.each(NOTIFICATION_CREDENTIALS.map(c => c.field))(
    'redacts %s on its own, in a nested object, and in an array',
    (field) => {
      const value = canary(field);

      expect(JSON.stringify(scrubSensitiveData({ [field]: value }))).not.toContain('CANARY');
      expect(
        JSON.stringify(scrubSensitiveData({ settings: { notifications: { [field]: value } } }))
      ).not.toContain('CANARY');
      expect(
        JSON.stringify(scrubSensitiveData({ batch: [{ [field]: value }] }))
      ).not.toContain('CANARY');
    }
  );

  it('redacts a URL-valued credential entirely rather than only its inline userinfo', () => {
    // scrubUrlCredentials strips `user:pass@`, which is the right treatment for
    // a proxy URL and useless for these: the secret is the path.
    const scrubbed = scrubSensitiveData({
      discord_webhook_url: 'https://discord.com/api/webhooks/123456/SECRET-TOKEN-IN-PATH',
      webhook_url: 'https://example.test/hook?signature=SECRET-IN-QUERY',
      apprise_urls: 'tgram://SECRET-BOT-TOKEN/chat-id',
    }) as Record<string, unknown>;

    expect(scrubbed.discord_webhook_url).toBe('[REDACTED]');
    expect(scrubbed.webhook_url).toBe('[REDACTED]');
    expect(scrubbed.apprise_urls).toBe('[REDACTED]');
  });

  it('still shows a proxy URL host, redacting only its inline credentials', () => {
    // The pre-existing behaviour this change must not regress: an operator
    // needs to see which proxy a request used.
    const scrubbed = scrubSensitiveData({
      scraper_proxy: 'http://user:pw@proxy.internal:8888',
    }) as Record<string, unknown>;

    expect(scrubbed.scraper_proxy).toBe('http://[REDACTED]:[REDACTED]@proxy.internal:8888');
  });

  it('keeps boolean proxy flags readable', () => {
    const scrubbed = scrubSensitiveData({ use_proxy_http: true }) as Record<string, unknown>;
    expect(scrubbed.use_proxy_http).toBe(true);
  });

  it('does not redact the diagnostic fields a request log needs', () => {
    const scrubbed = scrubSensitiveData({
      product_url: 'https://shop.test/p/1',
      path: '/api/settings/notifications',
      requestId: 'REQ-abc123',
      retailer_domain: 'shop.test',
      smtp_port: 587,
      smtp_host: 'smtp.example.test',
    }) as Record<string, unknown>;

    expect(scrubbed.product_url).toBe('https://shop.test/p/1');
    expect(scrubbed.path).toBe('/api/settings/notifications');
    expect(scrubbed.requestId).toBe('REQ-abc123');
    expect(scrubbed.retailer_domain).toBe('shop.test');
    expect(scrubbed.smtp_port).toBe(587);
    expect(scrubbed.smtp_host).toBe('smtp.example.test');
  });
});

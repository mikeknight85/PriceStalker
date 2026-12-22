import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sentMail: any[] = [];
const createdTransports: any[] = [];
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (opts: any) => {
      createdTransports.push(opts);
      return {
        sendMail: async (mail: any) => {
          sentMail.push(mail);
          return {};
        },
      };
    },
  },
}));

import { buildEmailContent, interpolateTemplate } from '../../src/services/notifications/utils';
import { resolveEmailConfig } from '../../src/services/notifications/registry';
import { sendNotifications, shouldSendEmailForEvent, NotificationSettings } from '../../src/services/notifications/orchestrator';
import { sendTestNotification } from '../../src/services/notifications/testing';
import { NotificationPayload } from '../../src/services/notifications/types';

const baseSettings: NotificationSettings = {
  telegram_bot_token: null,
  telegram_chat_id: null,
  discord_webhook_url: null,
  pushover_user_key: null,
  pushover_app_token: null,
  ntfy_topic: null,
  gotify_url: null,
  gotify_app_token: null,
  webhook_url: null,
  email_enabled: true,
  smtp_host: 'smtp.example.com',
  smtp_port: 25,
  email_from: 'alerts@example.com',
  email_to: 'user@example.com',
  email_subject_template: null,
  email_body_template: null,
};

const priceDropPayload: NotificationPayload = {
  productId: 347,
  productName: 'JOSEPHINE FABRIC <Sofa>',
  productUrl: 'https://www.amartfurniture.com.au/josephine-fabric-823700001.html',
  type: 'price_drop',
  oldPrice: 2999,
  newPrice: 2499,
  currency: 'AUD',
  storeName: 'Amart Furniture',
};

describe('email notification improvements', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    sentMail.length = 0;
    createdTransports.length = 0;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('template variables and HTML builder', () => {
    it('interpolates app_url, title, headline, savings, and discount_percent', () => {
      process.env.PUBLIC_URL = 'https://track.example.com/';
      const out = interpolateTemplate(
        '{{title}} | {{savings}} ({{discount_percent}}) | {{app_url}}',
        priceDropPayload
      );
      expect(out).toBe('Price Drop Alert! | $500.00 (17%) | https://track.example.com/products/347');
    });

    it('builds escaped HTML + plain text for default emails', () => {
      process.env.PUBLIC_URL = 'https://track.example.com';
      const content = buildEmailContent(priceDropPayload);

      expect(content.subject).toBe('Price drop: JOSEPHINE FABRIC <Sofa>');
      expect(content.text).toContain('View in PriceStalker: https://track.example.com/products/347');
      expect(content.text).toContain('View at retailer: https://www.amartfurniture.com.au/josephine-fabric-823700001.html');
      expect(content.html).toBeTruthy();
      expect(content.html).toContain('JOSEPHINE FABRIC &lt;Sofa&gt;');
      expect(content.html).not.toContain('<Sofa>');
      expect(content.html).toContain('View in PriceStalker');
      expect(content.html).toContain('View at Retailer');
    });

    it('always includes a server product link even when PUBLIC_URL is unset', () => {
      delete process.env.PUBLIC_URL;
      delete process.env.FRONTEND_URL;
      delete process.env.APP_URL;
      process.env.FRONTEND_PORT = '8080';

      const content = buildEmailContent(priceDropPayload);
      expect(content.text).toContain('View in PriceStalker: http://localhost:8080/products/347');
      expect(content.html).toContain('http://localhost:8080/products/347');
    });

    it('omits HTML wrapper when a custom body template is configured', () => {
      const content = buildEmailContent(priceDropPayload, 'Custom: {{product_name}}', 'Body: {{headline}}');
      expect(content.subject).toBe('Custom: JOSEPHINE FABRIC <Sofa>');
      expect(content.text).toContain('Body: Price dropped from $2999.00 to $2499.00');
      expect(content.html).toBeUndefined();
    });
  });

  describe('resolveEmailConfig fallbacks', () => {
    it('falls back to profile_email when email_to is empty or whitespace', () => {
      const cfg = resolveEmailConfig({
        ...baseSettings,
        email_to: '   ',
        profile_email: 'profile@example.com',
      });
      expect(cfg?.emailTo).toBe('profile@example.com');
    });

    it('falls back to SMTP_FALLBACK_* env vars when per-user smtp_host is unset', () => {
      process.env.SMTP_FALLBACK_HOST = 'smtp.mailgun.org';
      process.env.SMTP_FALLBACK_PORT = '465';
      process.env.SMTP_FALLBACK_FROM = 'noreply@example.com';
      process.env.SMTP_FALLBACK_USER = 'postmaster';
      process.env.SMTP_FALLBACK_PASS = 'secret';

      const cfg = resolveEmailConfig({
        ...baseSettings,
        smtp_host: null,
        email_from: null,
        email_to: null,
        profile_email: 'profile@example.com',
      });

      expect(cfg).toEqual({
        smtpHost: 'smtp.mailgun.org',
        smtpPort: 465,
        emailFrom: 'noreply@example.com',
        emailTo: 'profile@example.com',
        smtpUser: 'postmaster',
        smtpPass: 'secret',
        tlsMode: 'auto',
        rejectUnauthorized: false,
      });
    });

    it('honours SMTP_FALLBACK_TLS_MODE and SMTP_FALLBACK_REJECT_UNAUTHORIZED when set', () => {
      process.env.SMTP_FALLBACK_HOST = 'smtp.mailgun.org';
      process.env.SMTP_FALLBACK_PORT = '587';
      process.env.SMTP_FALLBACK_FROM = 'noreply@example.com';
      process.env.SMTP_FALLBACK_TLS_MODE = 'starttls';
      process.env.SMTP_FALLBACK_REJECT_UNAUTHORIZED = 'true';

      const cfg = resolveEmailConfig({
        ...baseSettings,
        smtp_host: null,
        email_from: null,
        email_to: null,
        profile_email: 'profile@example.com',
      });

      expect(cfg?.tlsMode).toBe('starttls');
      expect(cfg?.rejectUnauthorized).toBe(true);
    });

    it('carries per-user smtp_user, smtp_pass, tlsMode, and rejectUnauthorized', async () => {
      const result = await sendNotifications(
        {
          ...baseSettings,
          smtp_host: 'mail.example.com',
          smtp_port: 587,
          smtp_user: 'steven',
          smtp_pass: 'my-pass',
          smtp_tls_mode: 'starttls',
          smtp_reject_unauthorized: true,
        },
        priceDropPayload
      );
      expect(result.channelsNotified).toEqual(['email']);
      expect(createdTransports).toHaveLength(1);
      expect(createdTransports[0]).toMatchObject({
        host: 'mail.example.com',
        port: 587,
        secure: false,
        requireTLS: true,
        auth: { user: 'steven', pass: 'my-pass' },
        tls: { rejectUnauthorized: true },
      });
    });

    /**
     * #365 bounded every notification transport with a timeout, and #339
     * replaced the hand-built nodemailer options with
     * `buildSmtpTransportOptions`. Merged naively, the second erases the first:
     * the builder had no timeout fields, so every SMTP send went back to
     * nodemailer's default of waiting forever on a socket that never answers.
     *
     * The timeouts now live in the builder, so they cannot be dropped by a
     * caller. This asserts they survive the whole path -- settings in,
     * transport options out -- rather than unit-testing the builder directly,
     * because the regression was in the wiring and not in the builder.
     */
    it('bounds every SMTP transport with connection, greeting and socket timeouts (#365)', async () => {
      const result = await sendNotifications(
        {
          ...baseSettings,
          smtp_host: 'mail.example.com',
          smtp_port: 587,
        },
        priceDropPayload
      );

      expect(result.channelsNotified).toEqual(['email']);
      expect(createdTransports).toHaveLength(1);
      expect(createdTransports[0]).toMatchObject({
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    });

    it('bounds the system mailer transport too, not just notifications (#365)', async () => {
      process.env.SMTP_FALLBACK_HOST = 'smtp.mailgun.org';
      process.env.SMTP_FALLBACK_PORT = '587';
      process.env.EMAIL_FROM = 'noreply@example.com';

      const { sendSystemEmail } = await import('../../src/utils/system/mailer');
      const outcome = await sendSystemEmail('user@example.com', 'Reset your password', 'token');

      expect(outcome.success).toBe(true);
      // The password-reset and verification mails run through `mailer.ts`, a
      // different call site that #365 patched separately and that a
      // builder-only fix has to cover as well.
      expect(createdTransports.at(-1)).toMatchObject({
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    });
  });

  describe('event filtering', () => {
    const transientUnavailable: NotificationPayload = {
      productId: 347,
      productName: 'JOSEPHINE FABRIC',
      productUrl: 'https://www.amartfurniture.com.au/josephine-fabric-823700001.html',
      type: 'not_available',
      reason: 'The retailer served a bot check instead of the product page',
      paused: false,
    };

    const pausedUnavailable: NotificationPayload = {
      ...transientUnavailable,
      reason: 'The product URL returned 404',
      paused: true,
    };

    it('suppresses transient unavailable emails by default', async () => {
      const result = await sendNotifications(baseSettings, transientUnavailable);
      expect(result.channelsNotified).toEqual([]);
      expect(sentMail).toHaveLength(0);
    });

    it('sends transient unavailable emails when explicitly enabled', async () => {
      const result = await sendNotifications(
        { ...baseSettings, email_notify_unavailable_transient: true },
        transientUnavailable
      );
      expect(result.channelsNotified).toEqual(['email']);
      expect(sentMail).toHaveLength(1);
      expect(sentMail[0].text).toContain('Still retrying.');
    });

    it('sends paused unavailable emails by default and respects opt-out', () => {
      expect(shouldSendEmailForEvent(baseSettings, pausedUnavailable)).toBe(true);
      expect(
        shouldSendEmailForEvent({ ...baseSettings, email_notify_unavailable_paused: false }, pausedUnavailable)
      ).toBe(false);
    });

    it('respects email_notify_price and email_notify_stock', () => {
      expect(shouldSendEmailForEvent({ ...baseSettings, email_notify_price: false }, priceDropPayload)).toBe(false);
      expect(
        shouldSendEmailForEvent(
          { ...baseSettings, email_notify_stock: false },
          { ...priceDropPayload, type: 'back_in_stock' }
        )
      ).toBe(false);
    });
  });

  describe('sendTestNotification for email', () => {
    it('sends a real price_drop preview email when templates are empty', async () => {
      const ok = await sendTestNotification('email', baseSettings);
      expect(ok).toBe(true);
      expect(sentMail).toHaveLength(1);
      expect(sentMail[0].subject).toBe('Price drop: Test Product');
      expect(sentMail[0].html).toContain('Price Drop Alert!');
    });
  });
});

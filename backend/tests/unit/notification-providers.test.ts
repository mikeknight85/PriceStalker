import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({
  default: { post: vi.fn().mockResolvedValue({ status: 200, data: {} }) },
}));

const sentMail: any[] = [];
const transportConfigs: any[] = [];
vi.mock('nodemailer', () => ({
  default: {
    createTransport: (config: any) => {
      transportConfigs.push(config);
      return {
        sendMail: async (mail: any) => { sentMail.push(mail); return {}; },
      };
    },
  },
}));

import axios from 'axios';
import type { NotificationPayload } from '../../src/services/notifications/types';
import { NOTIFICATION_EVENT_TYPES } from '../../src/models/types/notification';
import { describeEvent, formatMoney } from '../../src/services/notifications/events';
import { DiscordProvider } from '../../src/services/notifications/providers/discord';
import { TelegramProvider } from '../../src/services/notifications/providers/telegram';
import { PushoverProvider } from '../../src/services/notifications/providers/pushover';
import { NtfyProvider } from '../../src/services/notifications/providers/ntfy';
import { GotifyProvider } from '../../src/services/notifications/providers/gotify';
import { AppriseProvider, appriseTypeFor, isAppriseConfigured, normaliseAppriseUrls } from '../../src/services/notifications/providers/apprise';
import { PROVIDER_REGISTRY } from '../../src/services/notifications/registry';
import { WebhookProvider } from '../../src/services/notifications/providers/webhook';
import { EmailProvider } from '../../src/services/notifications/providers/email';

/**
 * Every provider carried its own if/else over the event type, and every chain
 * ended in an `else` meaning "back in stock". Six event types exist, so the
 * chains were wrong in the same way in seven places (issue #92).
 *
 * These tests run the whole matrix -- each provider against each event -- so a
 * provider that stops covering an event fails here rather than announcing a
 * dead product as back in stock in someone's Telegram.
 */

const post = axios.post as unknown as ReturnType<typeof vi.fn>;

const base: NotificationPayload = {
  productName: 'Lockere Jersey Boxershorts (3er Pack)',
  productUrl: 'https://shop.example.com/p/1',
  type: 'back_in_stock',
  productId: 409,
};

/** Every provider, driven through one uniform call. */
const PROVIDERS: { name: string; send: (p: NotificationPayload, tpl?: string | null) => Promise<boolean> }[] = [
  { name: 'telegram', send: (p, t) => new TelegramProvider('tok', 'chat', t).send(p) },
  { name: 'discord', send: (p, t) => new DiscordProvider('https://discord.example/hook', t).send(p) },
  { name: 'pushover', send: (p, t) => new PushoverProvider('user', 'app', t).send(p) },
  { name: 'ntfy', send: (p, t) => new NtfyProvider('topic', null, null, null, t).send(p) },
  { name: 'gotify', send: (p, t) => new GotifyProvider('https://gotify.example', 'tok', t).send(p) },
  { name: 'apprise', send: (p, t) => new AppriseProvider('https://apprise.example', 'homelab', null, null, t).send(p) },
  { name: 'webhook', send: (p, t) => new WebhookProvider('https://hook.example', null, t).send(p) },
];

/** Everything a provider put on the wire, as one searchable string. */
function wireText(): string {
  const bodies = post.mock.calls.map(call => JSON.stringify(call[1] ?? ''));
  const headers = post.mock.calls.map(call => JSON.stringify(call[2]?.headers ?? {}));
  return [...bodies, ...headers, ...sentMail.map(m => JSON.stringify(m))].join('\n');
}

beforeEach(() => {
  post.mockClear();
  sentMail.length = 0;
  transportConfigs.length = 0;
});

describe('every provider covers every event', () => {
  for (const type of NOTIFICATION_EVENT_TYPES) {
    describe(type, () => {
      const payload: NotificationPayload = { ...base, type, newPrice: 19.99, currency: 'CHF' };

      for (const provider of PROVIDERS) {
        it(`${provider.name} sends something non-empty`, async () => {
          // Telegram rejects an empty `text` with a 400. formatDefaultMessage
          // returned '' for product_restored and price_announced, so those two
          // events were never delivered to Telegram at all.
          await expect(provider.send(payload)).resolves.toBe(true);
          expect(post).toHaveBeenCalledTimes(1);

          const body = JSON.stringify(post.mock.calls[0][1] ?? '');
          expect(body.length).toBeGreaterThan(2);
          expect(body).toContain('Boxershorts');
        });

        if (type !== 'back_in_stock') {
          it(`${provider.name} does not call it back in stock`, async () => {
            await provider.send(payload);
            expect(wireText().toLowerCase()).not.toContain('back in stock');
          });
        }
      }

      it('email sends a subject and body that name the event', async () => {
        await new EmailProvider('smtp.example', 25, 'a@example.com', 'b@example.com', null, null).send(payload);
        expect(sentMail).toHaveLength(1);
        expect(sentMail[0].subject).toBeTruthy();
        expect(sentMail[0].text).toBeTruthy();
        if (type !== 'back_in_stock') {
          expect(`${sentMail[0].subject} ${sentMail[0].text}`.toLowerCase()).not.toContain('back in stock');
        }
      });
    });
  }
});

describe('back in stock, across the cases the issue lists', () => {
  const cases: { label: string; payload: NotificationPayload }[] = [
    { label: 'a valid price', payload: { ...base, newPrice: 49.99, currency: 'AUD' } },
    { label: 'no price at all', payload: { ...base } },
    { label: 'a price of zero', payload: { ...base, newPrice: 0, currency: 'EUR' } },
    { label: 'a currency with no symbol', payload: { ...base, newPrice: 49.99, currency: 'CHF' } },
    { label: 'a price but no currency', payload: { ...base, newPrice: 49.99 } },
    { label: 'previously out_of_stock', payload: { ...base, newPrice: 5, currency: 'EUR', oldStockStatus: 'out_of_stock' } },
    { label: 'previously pre_order', payload: { ...base, newPrice: 5, currency: 'EUR', oldStockStatus: 'pre_order' } },
    { label: 'previously not_available', payload: { ...base, newPrice: 5, currency: 'EUR', oldStockStatus: 'not_available' } },
    { label: 'previously member_only', payload: { ...base, newPrice: 5, currency: 'EUR', oldStockStatus: 'member_only' } },
  ];

  for (const { label, payload } of cases) {
    for (const provider of PROVIDERS) {
      it(`${provider.name} with ${label} contains no undefined and invents no currency`, async () => {
        await provider.send(payload);
        const wire = wireText();

        // "Product is back in stock at undefined USD" -- the report that
        // opened the issue.
        expect(wire).not.toContain('undefined');
        expect(wire).not.toContain('NaN');

        // An unknown or non-dollar currency must never render as dollars.
        if (payload.currency && payload.currency !== 'AUD') {
          expect(wire).not.toMatch(/\$\d/);
        }
        if (!payload.currency && payload.newPrice !== undefined) {
          expect(wire).not.toMatch(/[$€£]\s?\d/);
        }
      });
    }
  }
});

describe('an unavailable alert says what actually happened', () => {
  const payload: NotificationPayload = {
    ...base,
    type: 'not_available',
    reason: 'The request timed out',
    paused: false,
  };

  for (const provider of PROVIDERS) {
    it(`${provider.name} does not claim monitoring stopped when it has not`, async () => {
      // The transient-failure path notifies with paused=false and keeps
      // retrying. Every channel used to say "Monitoring has been paused"
      // regardless, and reported the cause as a 404 whatever it was.
      await provider.send(payload);
      const wire = wireText();
      expect(wire.toLowerCase()).not.toContain('monitoring has been paused');
      /*
       * Word-bounded, because the bare substring also matched the milliseconds
       * of an ISO timestamp. Discord's payload carries one
       * (`"timestamp":"2026-11-30T19:41:49.404Z"`), so this assertion failed
       * for one run in a thousand -- whenever the clock happened to land on
       * .404 -- and only for Discord, the one provider that embeds a time.
       *
       * `\b404\b` does not match `.404Z`: `.` to `4` is a boundary, but `4`
       * to `Z` is not, since both are word characters. A real "404 Not Found"
       * in the rendered reason still matches, which is what this is for.
       */
      expect(wire).not.toMatch(/\b404\b/);
    });
  }

  it('carries the real reason rather than a hardcoded one', async () => {
    await new NtfyProvider('topic', null, null, null, null).send(payload);
    expect(wireText()).toContain('The request timed out');
  });

  it('does say monitoring stopped when it has', async () => {
    await new NtfyProvider('topic', null, null, null, null).send({ ...payload, paused: true });
    expect(wireText().toLowerCase()).toContain('monitoring has been paused');
  });
});

describe('a custom template still gets the right heading', () => {
  // A template replaces the body the user writes, not the heading their client
  // shows in the notification tray -- which was 'Back in Stock!' for every
  // event that was not a price drop or a target price.
  for (const provider of PROVIDERS) {
    it(`${provider.name} does not head a restored product with "Back in Stock"`, async () => {
      await provider.send({ ...base, type: 'product_restored' }, '{{product_name}} update');
      expect(wireText().toLowerCase()).not.toContain('back in stock');
    });
  }
});

describe('the webhook payload is machine-readable', () => {
  it('carries the stock transition, not just the event name', async () => {
    await new WebhookProvider('https://hook.example').send({
      ...base, newPrice: 49.99, currency: 'AUD', oldStockStatus: 'out_of_stock', newStockStatus: 'in_stock',
    });
    expect(post.mock.calls[0][1]).toMatchObject({
      event: 'back_in_stock',
      price: 49.99,
      currency: 'AUD',
      oldStockStatus: 'out_of_stock',
      newStockStatus: 'in_stock',
    });
  });

  it('reports an unresolved currency as null rather than USD', async () => {
    // A wrong value is worse than an absent one for something being parsed.
    await new WebhookProvider('https://hook.example').send({ ...base, newPrice: 49.99 });
    expect((post.mock.calls[0][1] as any).currency).toBeNull();
  });
});

describe('the webhook payload template (issue #268)', () => {
  const template = '{"title": "{{product_name}}", "body": "Now {{price}}"}';

  it('sends valid JSON for a name containing quotes, backslashes and newlines', async () => {
    const productName = 'Monitor 27" 4K \\ Pro\nLine two';
    const ok = await new WebhookProvider('https://hook.example', null, template)
      .send({ ...base, productName, newPrice: 19.99, currency: 'USD' });
    expect(ok).toBe(true);
    expect(post.mock.calls[0][1]).toEqual({ title: productName, body: 'Now $19.99' });
  });

  it('inserts $ patterns as text rather than expanding them', async () => {
    await new WebhookProvider('https://hook.example', null, template)
      .send({ ...base, productName: 'Deal $& $1 $$' });
    expect(post.mock.calls[0][1]).toMatchObject({ title: 'Deal $& $1 $$' });
  });

  it('keeps a \\n the template wrote inside a JSON string', async () => {
    await new WebhookProvider('https://hook.example', null, '{"text": "{{product_name}}\\n{{product_url}}"}')
      .send(base);
    expect(post.mock.calls[0][1]).toMatchObject({ text: `${base.productName}\n${base.productUrl}` });
  });

  it('does not send anything when the template itself is not JSON', async () => {
    const ok = await new WebhookProvider('https://hook.example', null, '{"title": {{product_name}}')
      .send(base);
    expect(ok).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('leaves plain-text providers unescaped, with their \\n rewrite', async () => {
    await new NtfyProvider('topic', null, null, null, '{{product_name}}\\n{{product_url}}')
      .send({ ...base, productName: 'Monitor 27" $& 4K' });
    expect(post.mock.calls[0][1]).toBe(`Monitor 27" $& 4K\n${base.productUrl}`);
  });

  it('does not expand a variable named inside another variable’s value', async () => {
    // Substituting one variable at a time ran later patterns over text an
    // earlier value had inserted, so scraped retailer text could pull the
    // reason (or any other variable) into a product name.
    const productName = 'Foo {{price}} / {{reason}}';
    const withReason = { ...base, productName, newPrice: 19.99, currency: 'USD', reason: 'SECRET-REASON' };
    await new WebhookProvider('https://hook.example', null, template).send(withReason);
    expect(post.mock.calls[0][1]).toMatchObject({ title: productName });
    await new NtfyProvider('topic', null, null, null, '{{product_name}}').send(withReason);
    expect(post.mock.calls[1][1]).toBe(productName);
  });

  it('leaves a backslash-n inside a value alone in plain text', async () => {
    // The \\n rewrite used to run over the finished message, turning a value
    // such as C:\new into C: plus a line break.
    await new NtfyProvider('topic', null, null, null, '{{product_name}}\\n{{product_url}}')
      .send({ ...base, productName: 'C:\\new' });
    expect(post.mock.calls[0][1]).toBe(`C:\\new\n${base.productUrl}`);
  });

  describe('headers', () => {
    const send = (headers: string) => new WebhookProvider('https://hook.example', headers).send(base);

    it('sends the user’s headers alongside the JSON content type', async () => {
      await send('{"Authorization": "Bearer abc"}');
      expect(post.mock.calls[0][2]?.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer abc' });
    });

    it('lets a differently-cased content-type replace the default rather than sit beside it', async () => {
      await send('{"content-type": "application/vnd.api+json"}');
      expect(post.mock.calls[0][2]?.headers).toEqual({ 'content-type': 'application/vnd.api+json' });
    });

    it('does not send when the headers are not valid JSON', async () => {
      // Sending anyway dropped the user's Authorization header and the
      // receiver answered 401 with nothing pointing back at the field.
      expect(await send('{"Authorization": Bearer abc')).toBe(false);
      expect(post).not.toHaveBeenCalled();
    });

    it.each(['[1, 2]', '"x"', 'null', '42'])('does not send when the headers are %s rather than an object', async (headers) => {
      expect(await send(headers)).toBe(false);
      expect(post).not.toHaveBeenCalled();
    });
  });

  describe('plain-text bodies', () => {
    const plain = '{"Content-Type": "text/plain"}';

    it('sends the template as written when the Content-Type is not JSON', async () => {
      // JSON escaping would turn the quote in the name into \\" in a text body.
      const ok = await new WebhookProvider('https://hook.example', plain, 'Now {{product_name}}\\n{{price}}')
        .send({ ...base, productName: 'Monitor 27" 4K', newPrice: 19.99, currency: 'USD' });
      expect(ok).toBe(true);
      expect(post.mock.calls[0][1]).toBe('Now Monitor 27" 4K\n$19.99');
      expect(post.mock.calls[0][2]?.headers).toEqual({ 'Content-Type': 'text/plain' });
    });

    it('does not require the text to be JSON', async () => {
      expect(await new WebhookProvider('https://hook.example', plain, '{"title": {{product_name}}').send(base)).toBe(true);
      expect(post).toHaveBeenCalledTimes(1);
    });

    it('ignores "json" in a parameter of a plain-text Content-Type', async () => {
      const headers = JSON.stringify({ 'Content-Type': 'text/plain; profile="json"' });
      expect(await new WebhookProvider('https://hook.example', headers, 'price changed').send(base)).toBe(true);
      expect(post.mock.calls[0][1]).toBe('price changed');
    });

    it.each(['application/json; charset=utf-8', 'application/vnd.api+json', 'application/problem+json', 'APPLICATION/JSON'])(
      'still reads the template as JSON for %s',
      async (contentType) => {
        await new WebhookProvider('https://hook.example', JSON.stringify({ 'Content-Type': contentType }), template)
          .send({ ...base, productName: 'Monitor 27" 4K' });
        expect(post.mock.calls[0][1]).toMatchObject({ title: 'Monitor 27" 4K' });
      }
    );
  });
});

describe('the Apprise provider (issue #270)', () => {
  const server = 'https://apprise.example';

  it('posts to a stored configuration when a config key is set', async () => {
    await new AppriseProvider(`${server}/`, 'home lab', 'ntfys://ignored').send(base);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe(`${server}/notify/home%20lab`);
    expect(body).not.toHaveProperty('urls');
  });

  it('posts statelessly with the urls when there is no config key', async () => {
    await new AppriseProvider(server, '  ', 'ntfys://topic').send(base);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe(`${server}/notify`);
    expect(body).toMatchObject({ urls: 'ntfys://topic' });
  });

  it('does not send a tag with stateless urls, which apprise-api answers with 424', async () => {
    // A tag filters the services in a stored configuration; sent with ad-hoc
    // urls it matches none of them and nothing is delivered. Switching to
    // stateless mode and leaving the old tag behind must not break alerts.
    await new AppriseProvider(server, null, 'ntfys://topic', 'deals').send(base);
    const [url, body] = post.mock.calls[0];
    expect(url).toBe(`${server}/notify`);
    expect(body).toMatchObject({ urls: 'ntfys://topic' });
    expect(body).not.toHaveProperty('tag');
  });

  it('tidies the url list into the comma-separated form apprise-api parses cleanly', async () => {
    expect(normaliseAppriseUrls('a://1, b://2,')).toBe('a://1,b://2');
    expect(normaliseAppriseUrls('a://1\nb://2\n')).toBe('a://1,b://2');
    expect(normaliseAppriseUrls(' a://1 ,, b://2  c://3 ')).toBe('a://1,b://2,c://3');
    expect(normaliseAppriseUrls('  ')).toBe('');
    expect(normaliseAppriseUrls(null)).toBe('');

    await new AppriseProvider(server, null, 'a://1, b://2,').send(base);
    expect(post.mock.calls[0][1]).toMatchObject({ urls: 'a://1,b://2' });
  });

  it('sends the tag only when one is set', async () => {
    await new AppriseProvider(server, 'k', null, 'deals').send(base);
    await new AppriseProvider(server, 'k', null, '  ').send(base);
    expect(post.mock.calls[0][1]).toMatchObject({ tag: 'deals' });
    expect(post.mock.calls[1][1]).not.toHaveProperty('tag');
  });

  it('maps every event to an Apprise type, with not_available as a warning', () => {
    const mapped = Object.fromEntries(NOTIFICATION_EVENT_TYPES.map(type => [type, appriseTypeFor(type)]));
    expect(mapped).toEqual({
      price_drop: 'success', target_price: 'success', back_in_stock: 'success',
      product_restored: 'info', price_announced: 'info', not_available: 'warning',
    });
  });

  it('carries the event title, body and type, with the product URL in the body', async () => {
    await new AppriseProvider(server, 'k').send({ ...base, type: 'not_available', reason: 'Timed out' });
    const body = post.mock.calls[0][1] as any;
    expect(body.title).toBe('Product Unavailable');
    expect(body.type).toBe('warning');
    expect(body.body).toContain('Timed out');
    expect(body.body).toContain(base.productUrl);
  });

  it('keeps a product name with quotes intact, since the request is JSON-encoded', async () => {
    await new AppriseProvider(server, 'k', null, null, '{{product_name}}')
      .send({ ...base, productName: 'Monitor 27" 4K' });
    expect((post.mock.calls[0][1] as any).body).toBe('Monitor 27" 4K');
  });

  it('is only active with a server and somewhere to send to', () => {
    const init = PROVIDER_REGISTRY.apprise;
    const settings = { apprise_url: server, apprise_config_key: 'k', apprise_enabled: true } as any;
    expect(init(settings)).not.toBeNull();
    expect(init({ ...settings, apprise_config_key: null, apprise_urls: 'ntfys://t' })).not.toBeNull();
    expect(init({ ...settings, apprise_config_key: null })).toBeNull();
    expect(init({ ...settings, apprise_url: null })).toBeNull();
    expect(init({ ...settings, apprise_enabled: false })).toBeNull();
  });

  it('refuses a test send with nothing to send to, without calling the server', async () => {
    const { sendTestNotification } = await import('../../src/services/notifications/testing');
    const blank = { apprise_url: server, apprise_config_key: '  ', apprise_urls: '' } as any;
    expect(await sendTestNotification('apprise', blank)).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(await sendTestNotification('apprise', { ...blank, apprise_config_key: 'k' })).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does not treat whitespace-only fields as configured', () => {
    // The provider trims these, so a field of spaces sent an empty request on
    // every alert while the channel showed as active.
    const init = PROVIDER_REGISTRY.apprise;
    const settings = { apprise_url: server, apprise_config_key: '  ', apprise_urls: ' , \n', apprise_enabled: true } as any;
    expect(isAppriseConfigured(settings)).toBe(false);
    expect(init(settings)).toBeNull();
    expect(init({ ...settings, apprise_url: '   ', apprise_config_key: 'k' })).toBeNull();
    expect(isAppriseConfigured({ apprise_url: server, apprise_config_key: ' k ' })).toBe(true);
    expect(isAppriseConfigured({ apprise_url: server, apprise_urls: 'ntfys://t' })).toBe(true);
  });

  it('reports failure rather than throwing when apprise-api rejects the request', async () => {
    post.mockRejectedValueOnce(new Error('424'));
    expect(await new AppriseProvider(server, 'k').send(base)).toBe(false);
  });
});

describe('formatMoney', () => {
  it('uses a symbol where one is recognised', () => {
    expect(formatMoney(19.9, 'EUR')).toBe('€19.90');
    expect(formatMoney(19.9, 'GBP')).toBe('£19.90');
  });

  it('uses the ISO code where none is', () => {
    expect(formatMoney(19.9, 'CHF')).toBe('CHF 19.90');
    expect(formatMoney(19.9, 'PLN')).toBe('PLN 19.90');
  });

  it('returns null for a missing amount, so callers can omit price entirely', () => {
    expect(formatMoney(undefined, 'EUR')).toBeNull();
    expect(formatMoney(null, 'EUR')).toBeNull();
  });

  it('treats zero as a real price', () => {
    expect(formatMoney(0, 'EUR')).toBe('€0.00');
  });

  it('omits the currency rather than guessing one', () => {
    expect(formatMoney(19.9)).toBe('19.90');
  });
});

describe('describeEvent', () => {
  it('gives every event its own title', () => {
    const titles = NOTIFICATION_EVENT_TYPES.map(type => describeEvent({ ...base, type }).title);
    expect(new Set(titles).size).toBe(NOTIFICATION_EVENT_TYPES.length);
  });

  it('does not mention price when there is none', () => {
    const event = describeEvent({ ...base, type: 'back_in_stock' });
    expect(event.headline).toBe('This item is now available');
  });

  it('names the previous status when one is known', () => {
    const event = describeEvent({ ...base, oldStockStatus: 'member_only' });
    expect(event.detail).toBe('Previously member only.');
  });

  it('says nothing about a previous status of unknown', () => {
    expect(describeEvent({ ...base, oldStockStatus: 'unknown' }).detail).toBeUndefined();
  });
});

describe('Telegram and product names containing markup characters', () => {
  it('does not send the default message as HTML', async () => {
    // Telegram rejects unescaped &, < and > in HTML parse mode with a 400, so
    // every alert for a product named like this silently failed to arrive.
    await new TelegramProvider('tok', 'chat').send({
      ...base, productName: 'Sony WH-1000XM5 <Black> & Case',
    });
    const body = post.mock.calls[0][1] as any;
    expect(body.parse_mode).toBeUndefined();
    expect(body.text).toContain('Sony WH-1000XM5 <Black> & Case');
  });

  it('still honours HTML in a custom template, which is the user’s choice', async () => {
    await new TelegramProvider('tok', 'chat', '<b>{{product_name}}</b>').send(base);
    expect((post.mock.calls[0][1] as any).parse_mode).toBe('HTML');
  });
});

describe('ntfy authentication', () => {
  it('sends Basic auth when both username and password are provided', async () => {
    await new NtfyProvider('topic', null, 'alice', 'secret', null).send(base);
    const headers = post.mock.calls[0][2]?.headers;
    const expectedAuth = `Basic ${Buffer.from('alice:secret').toString('base64')}`;
    expect(headers?.Authorization).toBe(expectedAuth);
  });

  it('sends Bearer token when only password / access token is provided', async () => {
    await new NtfyProvider('topic', null, null, 'tk_12345', null).send(base);
    const headers = post.mock.calls[0][2]?.headers;
    expect(headers?.Authorization).toBe('Bearer tk_12345');
  });

  it('sends Bearer token when username is an empty string', async () => {
    await new NtfyProvider('topic', null, '   ', 'tk_12345', null).send(base);
    const headers = post.mock.calls[0][2]?.headers;
    expect(headers?.Authorization).toBe('Bearer tk_12345');
  });

  it('sends no Authorization header when neither username nor token is set', async () => {
    await new NtfyProvider('topic', null, null, null, null).send(base);
    const headers = post.mock.calls[0][2]?.headers;
    expect(headers?.Authorization).toBeUndefined();
  });

  // The provider has handled both modes since #305, but the username has to
  // survive the whole chain to reach it: the repository SELECT, the settings
  // type, and the registry's constructor call. The Basic mode was unreachable
  // from the application until the form gained a username input (issue #317),
  // so this pins the seam rather than the provider.
  it('carries a configured username from settings through the registry', async () => {
    const init = PROVIDER_REGISTRY.ntfy;
    const provider = init({
      ntfy_topic: 'deals',
      ntfy_server_url: null,
      ntfy_username: 'alice',
      ntfy_password: 'secret',
      ntfy_enabled: true,
      ntfy_message_template: null,
    } as any);

    expect(provider).not.toBeNull();
    await provider!.send(base);

    const headers = post.mock.calls[0][2]?.headers;
    expect(headers?.Authorization).toBe(`Basic ${Buffer.from('alice:secret').toString('base64')}`);
  });

  it('falls back to Bearer through the registry when no username is stored', async () => {
    const init = PROVIDER_REGISTRY.ntfy;
    const provider = init({
      ntfy_topic: 'deals',
      ntfy_server_url: null,
      ntfy_username: null,
      ntfy_password: 'tk_12345',
      ntfy_enabled: true,
      ntfy_message_template: null,
    } as any);

    await provider!.send(base);
    expect(post.mock.calls[0][2]?.headers?.Authorization).toBe('Bearer tk_12345');
  });
});

describe('provider timeouts', () => {
  it('EmailProvider configures bounded SMTP connection, greeting, and socket timeouts', async () => {
    await new EmailProvider('smtp.example', 25, 'a@example.com', 'b@example.com', null, null).send(base);

    expect(transportConfigs).toHaveLength(1);
    const config = transportConfigs[0];
    expect(config.connectionTimeout).toBeGreaterThan(0);
    expect(config.connectionTimeout).toBeLessThanOrEqual(15000);
    expect(config.greetingTimeout).toBeGreaterThan(0);
    expect(config.greetingTimeout).toBeLessThanOrEqual(15000);
    expect(config.socketTimeout).toBeGreaterThan(0);
    expect(config.socketTimeout).toBeLessThanOrEqual(15000);
  });

  for (const provider of PROVIDERS) {
    it(`${provider.name} passes a bounded request timeout to axios`, async () => {
      await provider.send(base);

      expect(post).toHaveBeenCalledTimes(1);
      const config = post.mock.calls[0][2];
      expect(config?.timeout).toBeGreaterThan(0);
      expect(config?.timeout).toBeLessThanOrEqual(10000);
    });
  }
});

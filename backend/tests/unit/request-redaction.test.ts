import { describe, it, expect } from 'vitest';
import { redactRequestBody, redactRequestQuery, redactUrlSecrets } from '../../src/utils/system/logging/request-redaction';

const R = '[REDACTED]';

describe('redactUrlSecrets', () => {
  it.each([
    'code', 'state', 'token', 'key', 'api_key', 'api-key', 'apikey', 'secret',
    'password', 'access_token', 'id_token', 'signature', 'API_KEY', 'token[]', 'tok%65n',
  ])('redacts %s and keeps the rest of the URL', (name) => {
    expect(redactUrlSecrets(`https://a.test/p?size=9&${name}=s3cret'x&b=2#top`))
      .toBe(`https://a.test/p?size=9&${name}=${R}&b=2#top`);
  });

  it('redacts fragments, URLs inside text, and URLs passed as a parameter', () => {
    expect(redactUrlSecrets('/done#access_token=abc&x=1')).toBe(`/done#access_token=${R}&x=1`);
    expect(redactUrlSecrets('GET https://a.test/?key=abc failed')).toBe(`GET https://a.test/?key=${R} failed`);
    expect(redactUrlSecrets('/lookup?url=https://a.test/?token=abc')).toBe(`/lookup?url=https://a.test/?token=${R}`);
    const nested = `/lookup?url=${encodeURIComponent('https://a.test/?token=abc&v=1')}&page=2`;
    expect(decodeURIComponent(redactUrlSecrets(nested))).toBe(`/lookup?url=https://a.test/?token=${R}&v=1&page=2`);
  });

  it('does not let deep nesting hide a secret', () => {
    let url = 'https://a.test/?token=s3cret';
    for (let i = 0; i < 8; i++) url = `https://a.test/?u=${encodeURIComponent(url)}`;
    expect(redactUrlSecrets(url)).not.toContain('s3cret');
  });

  it.each([
    'https://shop.test/p/shoe?sku=AB-12&color_code=00f&colour=navy%20blue&size=9.5&variant=123',
    'https://shop.test/p?keyword=lamp&barcode=5012&statement=1&tokens=3&zip_code=6000&q=a%26b',
    'https://shop.test/p?ref=https%3A%2F%2Fads.test%2F%3Fsku%3D1%26color_code%3Dred',
    'https://shop.test/p/100%-cotton?discount=50%&dp=1#reviews',
    'https://shop.test/@brand/item',
  ])('leaves %s unchanged', (url) => {
    expect(redactUrlSecrets(url)).toBe(url);
    expect(redactRequestBody({ url }, '/api/products')).toEqual({ url });
  });
});

describe('redactRequestBody', () => {
  it('redacts identifiers at any depth and keeps field names and empty values', () => {
    expect(redactRequestBody({
      list: [{ email: 'a@b.test', emailTo: 'a@b.test, c@d.test', login: ' me@b.test ' }],
      telegram_chat_id: 12345, ntfy_topic: '', smtp_user: null, smtp_port: 99999,
    }, '/api/settings/notifications')).toEqual({
      list: [{ email: R, emailTo: R, login: R }],
      telegram_chat_id: R, ntfy_topic: '', smtp_user: null, smtp_port: 99999,
    });
  });

  it('redacts name only where it is a person', () => {
    expect(redactRequestBody({ name: 'Ada' }, '/api/profile')).toEqual({ name: R });
    expect(redactRequestBody({ name: 'Ada' }, '/api/admin/users/3')).toEqual({ name: R });
    expect(redactRequestBody({ name: 'Desk lamp' }, '/api/products/3')).toEqual({ name: 'Desk lamp' });
  });
});

it('redactRequestQuery hides the parameters the URL hides', () => {
  expect(redactRequestQuery({ code: 'x', state: ['y'], sku: '1' })).toEqual({ code: R, state: R, sku: '1' });
});

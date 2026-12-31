import { describe, expect, it } from 'vitest';
import { apiErrorAdminLink } from './adminLink';
import { ApiError } from './error';

const linkIn = (body: unknown) => apiErrorAdminLink(new ApiError('x', 400, body, 'POST', '/products'));

describe('apiErrorAdminLink', () => {
  it('points at the retailer, the retailer list or the system settings', () => {
    expect(linkIn({ adminLink: { section: 'retailers', retailer: 'shop.test' } }))
      .toEqual({ to: '/admin/retailers', search: { retailer: 'shop.test' }, label: 'Open shop.test' });
    expect(linkIn({ adminLink: { section: 'retailers' } })?.label).toBe('Open Retailers');
    expect(linkIn({ adminLink: { section: 'system' } })?.to).toBe('/admin/system');
  });

  it('is absent for anything else', () => {
    for (const body of [null, 'text', {}, { adminLink: null }, { adminLink: { section: 'users' } }]) expect(linkIn(body)).toBeNull();
    expect(apiErrorAdminLink(new Error('x'))).toBeNull();
  });
});

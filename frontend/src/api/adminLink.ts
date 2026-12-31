import { isApiError } from './error';

/** The admin page that has the setting an error is about. The backend sends it only to admins. */
export interface AdminLink {
  to: '/admin/system' | '/admin/retailers';
  search: { retailer?: string };
  label: string;
}

export function apiErrorAdminLink(error: unknown): AdminLink | null {
  if (!isApiError(error) || !error.body || typeof error.body !== 'object') return null;
  const { adminLink } = error.body as { adminLink?: { section?: unknown; retailer?: unknown } };
  if (adminLink?.section === 'system') return { to: '/admin/system', search: {}, label: 'Open System settings' };
  if (adminLink?.section !== 'retailers') return null;
  const retailer = typeof adminLink.retailer === 'string' ? adminLink.retailer : undefined;
  return { to: '/admin/retailers', search: { retailer }, label: retailer ? `Open ${retailer}` : 'Open Retailers' };
}

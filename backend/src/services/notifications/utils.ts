import { NotificationPayload } from './types';
import { logger } from '../../utils/system/logger';
import { describeEvent, eventBody, formatMoney, humaniseStockStatus } from './events';

/**
 * Kept for callers that want a bare symbol.
 *
 * It no longer falls back to '$'. Defaulting an unresolved currency to dollars
 * is how a CHF price arrived in a notification reading "$49.90"; the rest of
 * the app stopped guessing when unresolved currencies moved to manual
 * confirmation, and `formatMoney` shows the ISO code instead.
 */
export function getCurrencySymbol(currency?: string): string {
  switch (currency) {
    case 'USD': case 'AUD': case 'NZD': case 'CAD': case 'SGD': case 'HKD': return '$';
    case 'EUR': return '€';
    case 'GBP': return '£';
    case 'CHF': return 'CHF ';
    case 'JPY': case 'CNY': return '¥';
    case 'INR': return '₹';
    case 'KRW': return '₩';
    case 'THB': return '฿';
    case 'ZAR': return 'R';
    case 'BRL': return 'R$';
    case 'SEK': case 'NOK': case 'DKK': return 'kr';
    default: return '';
  }
}

/** "out_of_stock" reads badly in a notification; "Out of stock" does not. */
function formatStockStatus(status?: string): string {
  const words = humaniseStockStatus(status);
  if (!words) return 'unknown';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export interface InterpolateOptions {
  /**
   * The template is JSON. Each value is escaped as the inside of a JSON string
   * before it is substituted, so a product named `Monitor 27" 4K` cannot close
   * the string early (issue #268). Templates are written as `"{{product_name}}"`,
   * so the quotes belong to the template and only the contents are escaped.
   */
  json?: boolean;
}

/**
 * Builds the PriceStalker web UI URL for a product. Uses PUBLIC_URL (or
 * FRONTEND_URL / APP_URL) when configured, falling back to localhost with
 * FRONTEND_PORT (default 8080) so default emails always include a server link.
 */
export function getAppProductUrl(productId?: number): string {
  const configured = (
    process.env.PUBLIC_URL ||
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    ''
  ).trim();
  const rawPort = process.env.VITE_PORT || process.env.FRONTEND_PORT || '8080';
  const port = parseInt(rawPort, 10) || 8080;
  const base = (
    configured || `http://localhost:${port}`
  ).replace(/\/+$/, '');
  return productId !== undefined ? `${base}/products/${productId}` : base;
}

/**
 * Simple template engine to replace {{variable}} with real data.
 */
export function interpolateTemplate(
  template: string,
  payload: NotificationPayload,
  options: InterpolateOptions = {}
): string {
  const currencySymbol = getCurrencySymbol(payload.currency);
  const event = describeEvent(payload);
  const hasSavings =
    payload.type === 'price_drop' &&
    payload.oldPrice !== undefined &&
    payload.oldPrice !== null &&
    payload.newPrice !== undefined &&
    payload.newPrice !== null &&
    payload.oldPrice > payload.newPrice;
  const savings = hasSavings
    ? formatMoney(payload.oldPrice! - payload.newPrice!, payload.currency) ?? ''
    : '';
  const discountPercent =
    hasSavings && payload.oldPrice! > 0
      ? `${Math.round(((payload.oldPrice! - payload.newPrice!) / payload.oldPrice!) * 100)}%`
      : '';

  const variables: Record<string, string> = {
    'product_name': payload.productName,
    'product_url': payload.productUrl,
    'app_url': getAppProductUrl(payload.productId),
    'product_id': payload.productId ? String(payload.productId) : 'N/A',
    'current_price': payload.newPrice !== undefined && payload.newPrice !== null
      ? payload.newPrice.toFixed(2)
      : 'unavailable',
    'old_price': payload.oldPrice !== undefined && payload.oldPrice !== null
      ? payload.oldPrice.toFixed(2)
      : 'unavailable',
    // An unknown currency must not masquerade as USD. The rest of the app
    // stopped doing this when unresolved currencies moved to manual
    // confirmation; the notification path was still guessing.
    'currency': payload.currency || '',
    'currency_symbol': currencySymbol,
    'type': payload.type.replace(/_/g, ' '),
    'title': event.title,
    'headline': event.headline,
    'detail': event.detail ?? '',
    'old_stock_status': formatStockStatus(payload.oldStockStatus),
    'new_stock_status': formatStockStatus(payload.newStockStatus),
    // A price with its currency attached, so a template does not have to
    // assemble one and get the unknown-currency case wrong.
    'price': formatMoney(payload.newPrice, payload.currency) ?? 'unavailable',
    'savings': savings,
    'discount_percent': discountPercent,
    'reason': payload.reason || '',
    // Empty for a single-store product, so a template using it reads naturally
    // either way rather than rendering a stray label.
    'store': payload.storeName || '',
  };

  // One pass over the template, not one pass per variable. Substituting
  // variable by variable ran each later pattern over text an earlier value had
  // already put there, so a product named `Foo {{reason}}` had the reason
  // spliced into its name: scraped retailer text could pull other variables
  // into the message. The replacement is also a function, because as a string
  // `$&`, `$1` and `$$` in a product name would be expanded instead of inserted.
  // In a JSON template `\n` is already a valid escape; turning it into a real
  // newline inside a string is what makes the document unparseable. In plain
  // text it is rewritten in the template, before values go in, so a value that
  // happens to contain a backslash and an `n` is left as it is.
  const source = options.json ? template : template.replace(/\\n/g, '\n');

  return source.replace(/\{\{\s*(\w+)\s*\}\}/g, (token, key: string) => {
    if (!Object.hasOwn(variables, key)) return token;
    return options.json ? JSON.stringify(variables[key]).slice(1, -1) : variables[key];
  });
}

/**
 * The default message for channels that send plain prose (Telegram).
 *
 * This used to be an if/else chain over the event type with no branch for
 * `product_restored` or `price_announced`, falling through to `return ''`.
 * Telegram's API rejects an empty `text`, so those two events were never
 * delivered to Telegram at all -- they were logged as a send failure with no
 * indication that the message itself was the problem.
 */
export function formatDefaultMessage(payload: NotificationPayload): string {
  const event = describeEvent(payload);
  return `${event.emoji} ${event.title}\n\n` +
    `📦 ${payload.productName}\n\n` +
    `${event.headline}` + (event.detail ? `\n${event.detail}` : '') + `\n\n` +
    `🔗 ${payload.productUrl}`;
}

export async function executeProviderRequest(providerName: string, requestFn: () => Promise<void>): Promise<boolean> {
  try {
    await requestFn();
    logger.info(`Notify | ${providerName} | Sent`, 'Notifications');
    return true;
  } catch (error) {
    logger.error(`Notify | ${providerName} | Failed: ${error}`, 'Notifications', error);
    return false;
  }
}

/**
 * Title and body for the channels that send a title/message pair (Pushover,
 * Gotify).
 *
 * The title used to come from a ternary chain whose final branch was
 * 'Back in Stock!', so a restored product and an announced price were both
 * announced as back in stock -- on the custom-template path too, where the
 * user's own wording arrived under a title contradicting it.
 */
export function getNotificationContent(payload: NotificationPayload, template?: string | null): { title: string, message: string } {
  const event = describeEvent(payload);
  return {
    title: event.title,
    message: template ? interpolateTemplate(template, payload) : eventBody(payload),
  };
}

/**
 * Default email wording per event, used only when the user has not configured
 * their own template.
 *
 * The single default was `Product: {{product_name}} / Price: {{current_price}}`
 * for every event, so a back-in-stock alert arrived as a bare price line saying
 * nothing about stock, and an unavailable alert reported a price for a product
 * that could not be reached (issue #92).
 *
 * A user's own template is never overridden -- it is their choice, and the
 * variables to make one event-aware (`{{type}}`, `{{new_stock_status}}`) now
 * exist for exactly that.
 */
export function defaultEmailTemplate(type: NotificationPayload['type']): { subject: string; body: string } {
  switch (type) {
    case 'price_drop':
      return {
        subject: 'Price drop: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    case 'target_price':
      return {
        subject: 'Target price reached: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    case 'price_announced':
      return {
        subject: 'Price announced: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    case 'back_in_stock':
      return {
        subject: 'Back in stock: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    case 'not_available':
      return {
        subject: 'Unavailable: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n{{detail}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    case 'product_restored':
      return {
        subject: 'Available again: {{product_name}}',
        body: '{{product_name}}\n{{headline}}\n{{detail}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
    default:
      return {
        subject: 'PriceStalker alert: {{product_name}}',
        body: '{{product_name}}\n\nView in PriceStalker: {{app_url}}\nView at retailer: {{product_url}}',
      };
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHref(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Fall through
  }
  return '#';
}

/**
 * Builds the subject, plain-text body, and optional HTML body for an email
 * notification. Custom body templates render as plain text so user wording is
 * never wrapped unexpectedly; default emails render both plain text and a
 * clean, responsive HTML card driven by `describeEvent`.
 */
export function buildEmailContent(
  payload: NotificationPayload,
  subjectTemplate?: string | null,
  bodyTemplate?: string | null
): { subject: string; text: string; html?: string } {
  const defaults = defaultEmailTemplate(payload.type);
  const subject = interpolateTemplate(subjectTemplate || defaults.subject, payload);

  if (bodyTemplate) {
    return {
      subject,
      text: interpolateTemplate(bodyTemplate, payload),
    };
  }

  const event = describeEvent(payload);
  const appUrl = getAppProductUrl(payload.productId);
  const lines = [
    event.title,
    '',
    payload.storeName ? `${payload.productName} (${payload.storeName})` : payload.productName,
    event.headline,
    event.detail,
    '',
    appUrl ? `View in PriceStalker: ${appUrl}` : undefined,
    `View at retailer: ${payload.productUrl}`,
  ].filter((line): line is string => line !== undefined);

  const accent = `#${event.color.toString(16).padStart(6, '0')}`;
  const accentR = (event.color >> 16) & 0xff;
  const accentG = (event.color >> 8) & 0xff;
  const accentB = event.color & 0xff;
  const accentTint = `rgba(${accentR}, ${accentG}, ${accentB}, 0.12)`;
  const safeName = escapeHtml(payload.productName);
  const safeStore = payload.storeName ? escapeHtml(payload.storeName) : '';
  const safeTitle = escapeHtml(event.title);
  const safeHeadline = escapeHtml(event.headline);
  const safeDetail = event.detail ? escapeHtml(event.detail) : '';
  const safeProductUrl = escapeHtml(sanitizeHref(payload.productUrl));
  const safeAppUrl = appUrl ? escapeHtml(sanitizeHref(appUrl)) : '';

  const fieldsHtml = event.fields
    .map(
      f =>
        `<td style="padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;">` +
        `<div style="font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#64748b;margin-bottom:4px;">${escapeHtml(f.name)}</div>` +
        `<div style="font-size:15px;font-weight:600;color:#0f172a;">${escapeHtml(f.value)}</div>` +
        `</td>`
    )
    .join('<td style="width:10px;"></td>');

  const ctaHtml = [
    safeAppUrl
      ? `<a href="${safeAppUrl}" style="display:inline-block;padding:10px 18px;background:${accent};color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;margin-right:10px;margin-bottom:8px;">View in PriceStalker</a>`
      : '',
    `<a href="${safeProductUrl}" style="display:inline-block;padding:10px 18px;background:#f1f5f9;color:#0f172a;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600;border:1px solid #cbd5e1;margin-bottom:8px;">View at Retailer</a>`,
  ]
    .filter(Boolean)
    .join('');

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px 16px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0;">
    <tr>
      <td style="height:5px;background:${accent};"></td>
    </tr>
    <tr>
      <td style="padding:24px;">
        <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:${accentTint};color:${accent};font-size:12px;font-weight:700;letter-spacing:0.02em;margin-bottom:14px;">${safeTitle}</div>
        <h1 style="margin:0 0 6px;font-size:20px;line-height:1.3;color:#0f172a;">${safeName}</h1>
        ${safeStore ? `<div style="font-size:13px;color:#64748b;margin-bottom:14px;">Store: ${safeStore}</div>` : '<div style="margin-bottom:14px;"></div>'}
        <p style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#1e293b;">${safeHeadline}</p>
        ${safeDetail ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#475569;">${safeDetail}</p>` : '<div style="margin-bottom:16px;"></div>'}
        ${fieldsHtml ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin-bottom:20px;"><tr>${fieldsHtml}</tr></table>` : ''}
        <div style="margin-top:8px;">${ctaHtml}</div>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return {
    subject,
    text: lines.join('\n'),
    html,
  };
}

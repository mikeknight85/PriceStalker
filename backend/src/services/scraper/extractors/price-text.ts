import type { CheerioAPI } from 'cheerio';
import { isMarkedFormer, withoutPercentages } from './former-price';

type Selection = ReturnType<CheerioAPI>;
type AnyNode = Selection[number];

/** Attributes shops use to publish a price beside the text they show. */
const PRICE_ATTRS = ['content', 'data-price-amount', 'data-price', 'data-product-price', 'data-amount', 'data-value', 'value'];

const SKIPPED_TAGS = new Set(['script', 'style', 'noscript']);

/** Tags that style part of a line. A block, a list entry or a struck-through price is a number of its own. */
const INLINE_TAGS = new Set(['span', 'sup', 'sub', 'small', 'b', 'strong', 'i', 'em', 'font']);

/** "decimal-place", "a-price-fraction", "priceCents", but not "percent", "accent" or "center". */
const DECIMAL_NAME = /[Dd]ecimal|[Ff]raction|(?:(?<![A-Za-z])[Cc]|(?<=[a-z])C)ent(?:s|imes?|imos?|avos?)?(?![a-z])/;

const CURRENCY = /AUD|USD|GBP|EUR|CAD|JPY|INR|NZD|SGD|HKD|CHF|Fr\.|[$€£¥₹]/i;

const GROUP_SEPARATOR = String.raw`[.,'’\s]`;
const WHOLE_NUMBER = new RegExp(String.raw`^(?:\d+|\d{1,3}(?:${GROUP_SEPARATOR}\d{3})+)$`);

/** A published price, split at its decimal point. Null when the value is anything but one price. */
function parsePublishedPrice(raw: string): { whole: string; cents: string } | null {
  const value = raw.replace(CURRENCY, '').trim();
  // Three decimals are left out: "1.299" may be a grouped 1299.
  const match =
    value.match(/^(\d+)(?:[.,](\d{1,2})|\.(\d{2})0{2,})?$/) ||
    value.match(/^(\d{1,3}(?:,\d{3})+)\.(\d{1,2})$/) ||
    value.match(/^(\d{1,3}(?:[.'’\s]\d{3})+),(\d{1,2})$/) ||
    value.match(/^(\d{1,3}(?:['’\s]\d{3})+)\.(\d{1,2})$/);
  // Zero is a placeholder, never the price.
  if (!match || !/[1-9]/.test(value)) return null;
  return { whole: match[1].replace(/\D/g, ''), cents: match[2] || match[3] || '' };
}

/** Finds the digits of a published price in the text, wherever the text puts its separators. */
function findShownPrice(text: string, whole: string, cents: string): { start: number; end: number } | null {
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, `${GROUP_SEPARATOR}?`);
  const shownCents = cents.length === 1 ? `${cents}0?` : cents.endsWith('0') ? `${cents[0]}0?` : cents;
  const pattern = new RegExp(String.raw`(?<!\d[.,'’]?)${grouped}${GROUP_SEPARATOR}*${shownCents}(?![.,'’]?\d)`);
  const match = pattern.exec(text);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

/**
 * Restores the decimal point from the price an element publishes about itself.
 *
 * An attribute is only believed when the text shows the same digits, because
 * `content` or `data-value` may as well be an item number or a quantity. The one
 * exception is `itemprop="price"`, where `content` is the price by definition.
 */
function applyPublishedPrice($el: Selection, text: string): string {
  if (!/\d/.test(text)) return text;

  for (const attr of PRICE_ATTRS) {
    const raw = $el.attr(attr);
    const published = raw ? parsePublishedPrice(raw) : null;
    if (!published) continue;
    const { whole, cents } = published;

    if (cents) {
      const shown = findShownPrice(text, whole, cents);
      if (shown) {
        const before = text.slice(0, shown.start).match(/\D*$/)![0];
        return `${before}${whole}.${cents}${text.slice(shown.end)}`;
      }
    }

    const isDeclared = attr === 'content' && /(?:^|\s)(?:price|lowPrice)(?:\s|$)/i.test($el.attr('itemprop') || '');
    // A value without decimals adds nothing to a text that shows the same digits.
    if (isDeclared && (cents || !text.replace(/\D/g, '').includes(whole))) {
      const currency = text.match(CURRENCY)?.[0] ?? '';
      return `${currency} ${whole}${cents ? `.${cents}` : ''}`.trim();
    }
  }
  return text;
}

function isNamedDecimal($: CheerioAPI, el: AnyNode): boolean {
  return [el, ...$(el).find('*').toArray()].some(node => {
    const $node = $(node);
    return ['class', 'id', 'data-testid', 'data-test'].some(name => DECIMAL_NAME.test($node.attr(name) || ''));
  });
}

/**
 * Joins `before` and a decimal part that has its own element, or returns null
 * when the two are not one price.
 *
 * Without a name that says so, only two digits that touch the whole number
 * count: "20<sup>95</sup>" is one price, "2 <b>95</b>" and "2<span>095</span>"
 * may be anything.
 */
function joinDecimals($: CheerioAPI, before: string, el: AnyNode, raw: string, touchesNext: boolean): string | null {
  const decimals = raw.trim().match(/^([.,]?)(\d{1,2})$/);
  if (!decimals) return null;

  const run = before.match(/\d[\d.,'’\s]*$/)?.[0];
  if (!run) return null;
  const number = run.trim().replace(/[.,]$/, '').trim();
  const whole = WHOLE_NUMBER.test(number) ? number : number.split(/\s+/).pop()!;
  if (!WHOLE_NUMBER.test(whole)) return null;

  if (!isNamedDecimal($, el)) {
    const hasPoint = Boolean(decimals[1]) || /[.,]\s*$/.test(run);
    const touches = !/\s$/.test(before) && !/^\s/.test(raw) && !touchesNext;
    const isInline = 'name' in el && INLINE_TAGS.has(el.name);
    if (decimals[2].length !== 2 || !isInline || (!hasPoint && !touches)) return null;
  }

  const wholeStart = before.length - run.length + run.lastIndexOf(whole);
  return `${before.slice(0, wholeStart)}${whole.replace(/\D/g, '')}.${decimals[2]}`;
}

function renderPriceText($: CheerioAPI, node: AnyNode, isSkipped?: (node: AnyNode) => boolean): string {
  if (node.type === 'text') return node.data;
  if (!('children' in node)) return '';
  if ('name' in node && SKIPPED_TAGS.has(node.name)) return '';
  // A gap, so that the numbers around it do not run together.
  if (isSkipped?.(node)) return ' ';

  let text = '';
  // Numbers that touch without being one price, such as the digits of a counter.
  let isRunOfNumbers = false;
  const parts = node.children.map(child => ({ child, raw: renderPriceText($, child, isSkipped) })).filter(part => part.raw !== '');
  parts.forEach(({ child, raw }, i) => {
    if (child.type !== 'text') {
      const next = parts[i + 1]?.raw ?? '';
      const touchesNext = /^\d/.test(next) || isRunOfNumbers;
      const joined = joinDecimals($, text, child, raw, touchesNext);
      if (joined !== null) {
        // Keeps the digits of whatever follows out of the cents.
        text = /^[\d.,]/.test(next) ? `${joined} ` : joined;
        return;
      }
      isRunOfNumbers = /\d$/.test(text) && /^\d+$/.test(raw) && /^\d/.test(next);
    }
    text += raw;
  });

  return 'attribs' in node ? applyPublishedPrice($(node) as Selection, text) : text;
}

/**
 * The text of an element, for reading a price from it.
 *
 * The same as Cheerio's `.text()`, except where that loses the decimal point.
 * Shops that style the cents apart, `<span>20</span><span class="cents">95</span>`,
 * separate the two with CSS alone, so the joined text reads 2095.
 */
export function readPriceText($: CheerioAPI, el: AnyNode): string {
  return renderPriceText($, el).trim();
}

/**
 * `readPriceText` without the prices inside the element that are marked as former.
 * Empty when the only number left is a discount such as "-60%".
 */
export function readCurrentPriceText($: CheerioAPI, el: AnyNode): string {
  let hasFormer = false;
  const text = renderPriceText($, el, node => {
    const isFormer = isMarkedFormer($, node);
    hasFormer ||= isFormer;
    return isFormer;
  }).trim();
  const amounts = withoutPercentages(text).trim();
  if (!/\d/.test(amounts)) return '';
  // The discount beside a former price would now be the first number.
  return hasFormer ? amounts : text;
}

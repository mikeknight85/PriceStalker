import type { CheerioAPI } from 'cheerio';

type AnyNode = ReturnType<CheerioAPI>[number];

const STRUCK_TAGS = new Set(['s', 'del', 'strike']);
const NAME_ATTRS = ['class', 'id', 'data-testid', 'data-test'];

/** The same meanings as the default original-price selectors, but as whole words. */
const FORMER_WORDS = new Set([
  'former', 'old', 'was', 'previous', 'original', 'rrp', 'msrp', 'uvp', 'strike', 'striked', 'strikethrough', 'crossed',
]);
const PRICE_WORDS = new Set(['price', 'prices', 'pricing', 'preis', 'prix', 'prezzo', 'precio', 'prijs', 'amount']);
/** "has-old-price" and "was-now-price" name something that also holds the current price. */
const OTHER_WORDS = new Set(['has', 'with', 'without', 'no', 'not', 'non', 'hide', 'new', 'now', 'current', 'hover', 'focus']);
/** Enough on their own, as in `class="price former"`. */
const FORMER_NAMES = /^(?:former|old|was|striked?|crossed(?: out)?)$/;
const STRUCK_NAME = /\b(?:strikethrough|strike through|line through)\b/;

/** Longer than any price with its label. A marked element with more text is a layout, not a price. */
const MAX_PRICE_TEXT = 100;

/** "priceOld", "price--old" and "oldprice" all become "price old" or "old price". */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^(old|was|former|original)(price)$|^(price)(old|was|former|original)$/, '$1$3 $2$4')
    .split(/[^a-z\d]+/)
    .filter(Boolean);
}

function isFormerName(name: string): boolean {
  // Tailwind's `[&_s]:line-through` styles the children, not the element.
  if (name.includes('&')) return false;
  const words = wordsOf(name);
  if (words.some(word => OTHER_WORDS.has(word))) return false;
  const joined = words.join(' ');
  return FORMER_NAMES.test(joined)
    || STRUCK_NAME.test(joined)
    || (words.some(word => FORMER_WORDS.has(word)) && words.some(word => PRICE_WORDS.has(word)));
}

/** Drops discounts such as "-60%". */
export function withoutPercentages(text: string): string {
  return text.replace(/[-–−]?\s*\d+(?:[.,]\d+)?\s*%/g, ' ');
}

function textOutsideStruckTags(node: AnyNode): string {
  if (node.type === 'text') return node.data;
  if (!('children' in node) || ('name' in node && STRUCK_TAGS.has(node.name))) return ' ';
  return node.children.map(textOutsideStruckTags).join('');
}

/** Whether the element itself, by its tag, name or style, says that it holds a former price. */
export function isMarkedFormer($: CheerioAPI, el: AnyNode): boolean {
  if (!('name' in el) || !('attribs' in el)) return false;
  const isStruckTag = STRUCK_TAGS.has(el.name);
  const isMarked = isStruckTag
    || /text-decoration[^;]*line-through/i.test(el.attribs.style || '')
    || NAME_ATTRS.some(attr => (el.attribs[attr] || '').split(/\s+/).some(name => name !== '' && isFormerName(name)));
  if (!isMarked) return false;

  const $el = $(el);
  if ($el.text().replace(/\s+/g, ' ').trim().length > MAX_PRICE_TEXT) return false;
  // A box named after the old price, with another price beside the struck-through one.
  return isStruckTag || $el.find('s, del, strike').length === 0 || !/\d/.test(withoutPercentages(textOutsideStruckTags(el)));
}

/** Whether the element, or anything around it, says that it holds a former price. */
export function isFormerPrice($: CheerioAPI, el: AnyNode): boolean {
  return isMarkedFormer($, el) || $(el).parents().toArray().some(parent => isMarkedFormer($, parent));
}

import { CheerioAPI } from 'cheerio';
import type { DomVariantConfig, ExtractedVariant } from '../../../../types/variants';
import { splitOptionTokens } from '../../../../types/variants';
import { readPriceText } from '../price-text';
import { parsePrice } from '../../../../utils/scraping/priceParser';

function parseSelectorAndAttr(spec: string): { selector?: string; attr?: string } {
  const trimmed = spec.trim();
  if (!trimmed) return {};

  const attrFnMatch = trimmed.match(/^(.*?)::attr\(([^)]+)\)\s*$/i);
  if (attrFnMatch) {
    return {
      selector: attrFnMatch[1].trim() || undefined,
      attr: attrFnMatch[2].trim() || undefined,
    };
  }

  if (trimmed.startsWith('|')) {
    const attr = trimmed.slice(1).trim();
    return attr ? { attr } : {};
  }

  const pipeIdx = trimmed.lastIndexOf('|');
  if (pipeIdx > 0) {
    const candidateAttr = trimmed.slice(pipeIdx + 1).trim();
    if (candidateAttr && !/[\s.#[\]>+~]/.test(candidateAttr)) {
      return {
        selector: trimmed.slice(0, pipeIdx).trim() || undefined,
        attr: candidateAttr,
      };
    }
  }

  return { selector: trimmed };
}

function readDomField($: CheerioAPI, $el: ReturnType<CheerioAPI>, spec?: string, asPrice = false): string | undefined {
  if (!spec || !spec.trim()) {
    const text = $el.text().replace(/\s+/g, ' ').trim();
    return text || undefined;
  }

  const { selector, attr } = parseSelectorAndAttr(spec);
  const $target = selector ? ($el.is(selector) ? $el : $el.find(selector).first()) : $el;
  if ($target.length === 0) return undefined;

  if (attr) {
    const val = $target.attr(attr);
    return val !== undefined ? val.trim() || undefined : undefined;
  }

  const text = (asPrice ? readPriceText($, $target[0]) : $target.text()).replace(/\s+/g, ' ').trim();
  return text || undefined;
}

function isDomVariantOutOfStock($: CheerioAPI, $el: ReturnType<CheerioAPI>, oosRule?: string): boolean {
  if (!oosRule || !oosRule.trim()) return false;
  const trimmed = oosRule.trim();

  const { selector, attr } = parseSelectorAndAttr(trimmed);
  if (attr) {
    const $target = selector ? ($el.is(selector) ? $el : $el.find(selector).first()) : $el;
    if ($target.length === 0) return false;
    const attrVal = $target.attr(attr);
    if (attrVal === undefined) return false;
    // Attribute presence marks out-of-stock, ignoring explicit "false" (e.g. aria-disabled="false")
    return attrVal.trim().toLowerCase() !== 'false';
  }

  if (!selector) return false;
  try {
    return $el.is(selector) || $el.find(selector).length > 0;
  } catch {
    return false;
  }
}

export function extractDomVariants(
  $: CheerioAPI,
  config: DomVariantConfig,
  currencyHint?: string,
  localeHint?: string
): ExtractedVariant[] {
  const elementSelector = config.elementSelector?.trim();
  if (!elementSelector) return [];

  const variants: ExtractedVariant[] = [];
  try {
    $(elementSelector).each((_, el) => {
      const $el = $(el);
      const label = readDomField($, $el, config.labelSelector);
      const id = config.idSelector ? readDomField($, $el, config.idSelector) : undefined;

      if (!label && !id) return;

      const outOfStock = isDomVariantOutOfStock($, $el, config.outOfStockRule);
      const stockStatus = outOfStock ? 'out_of_stock' : 'in_stock';

      let price: number | null = null;
      let currency: string | null = currencyHint || null;
      if (config.priceSelector) {
        const rawPrice = readDomField($, $el, config.priceSelector, true);
        if (rawPrice) {
          const parsed = parsePrice(rawPrice, currencyHint, localeHint);
          if (parsed && parsed.price > 0) {
            price = parsed.price;
            currency = parsed.currency || currency;
          }
        }
      }

      const options = label ? splitOptionTokens(label) : [];
      variants.push({
        id,
        label: label || id || 'Variant',
        options,
        stockStatus,
        inStock: !outOfStock,
        price,
        currency,
      });
    });
  } catch {
    return [];
  }

  return variants;
}

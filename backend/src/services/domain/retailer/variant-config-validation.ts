import * as cheerio from 'cheerio';
import type { RetailerVariantConfig } from '../../../types/variants';

const MAX_TEXT = 1000;
const MAX_OPTION_PATHS = 20;

function invalid(message: string): Error & { statusCode?: number } {
  return Object.assign(new Error(`Variant tracking: ${message}`), { statusCode: 400 });
}

function text(value: unknown, field: string, required = false): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`${field} is required.`);
    return undefined;
  }
  if (typeof value !== 'string') throw invalid(`${field} must be text.`);
  if (value.length > MAX_TEXT) throw invalid(`${field} is longer than ${MAX_TEXT} characters.`);
  if (required && !value.trim()) throw invalid(`${field} is required.`);
  return value;
}

function selector(value: unknown, field: string): void {
  const spec = text(value, field, true)!;
  const css = spec.replace(/::attr\([^)]+\)\s*$/i, '').replace(/\|[^\s.#[\]>+~|]+\s*$/, '');
  if (!css.trim()) return;
  try {
    cheerio.load('')(css);
  } catch {
    throw invalid(`${field} is not a valid CSS selector.`);
  }
}

function regex(value: string): void {
  const literal = value.startsWith('/') && value.lastIndexOf('/') > 0;
  const end = value.lastIndexOf('/');
  try {
    if (literal) new RegExp(value.slice(1, end), value.slice(end + 1) || 's');
    else new RegExp(value.length > 2 && value.startsWith('~') && value.endsWith('~') ? value.slice(1, -1) : value, 's');
  } catch {
    throw invalid('the source is not a valid regular expression.');
  }
}

/**
 * Rejects a variant configuration the scraper could not use. It would otherwise
 * be saved and simply never find a variant, with nothing saying why.
 */
export function assertValidVariantConfig(config: unknown): asserts config is RetailerVariantConfig | null | undefined {
  if (config === undefined || config === null) return;
  if (typeof config !== 'object' || Array.isArray(config)) throw invalid('the configuration must be an object.');
  const { mode, json, dom } = config as Partial<Record<keyof RetailerVariantConfig, unknown>>;

  if (mode === 'schema') return;
  if (mode === 'dom') {
    const d = (dom ?? {}) as Record<string, unknown>;
    selector(d.elementSelector, 'the option element selector');
    for (const field of ['labelSelector', 'outOfStockRule', 'priceSelector', 'idSelector']) text(d[field], field);
    return;
  }
  if (mode !== 'json') throw invalid('mode must be schema, json or dom.');

  const j = (json ?? {}) as Record<string, unknown>;
  if (j.sourceType === 'css') selector(j.source, 'the JSON source selector');
  else if (j.sourceType === 'regex') regex(text(j.source, 'the JSON source pattern', true)!);
  else if (j.sourceType !== 'raw') throw invalid('the JSON source must be css, regex or raw.');

  if (!Array.isArray(j.optionPaths) || j.optionPaths.length > MAX_OPTION_PATHS) {
    throw invalid(`option paths must be a list of at most ${MAX_OPTION_PATHS}.`);
  }
  for (const path of j.optionPaths) text(path, 'an option path');
  if (!j.idPath && !j.optionPaths.some(path => typeof path === 'string' && path.trim())) {
    throw invalid('an option path or an ID path is required to tell the variants apart.');
  }
  for (const field of ['variantsPath', 'availabilityPath', 'pricePath', 'priceMapPath', 'priceKeyPath', 'idPath']) text(j[field], field);
  if (j.priceDivisor !== undefined && j.priceDivisor !== null && !(typeof j.priceDivisor === 'number' && j.priceDivisor > 0)) {
    throw invalid('the price divisor must be a number above 0.');
  }
}

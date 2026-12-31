import { describe, it, expect } from 'vitest';
import { assertValidVariantConfig } from '../../src/services/domain/retailer/variant-config-validation';

const json = (over: object = {}) => ({
  mode: 'json',
  json: { sourceType: 'css', source: 'form.variations_form|data-product_variations', optionPaths: ['attributes.*'], availabilityPath: 'stock', ...over },
});

describe('variant_config is checked before it is saved', () => {
  it.each([
    ['nothing', undefined],
    ['cleared', null],
    ['schema', { mode: 'schema' }],
    ['json from an attribute', json()],
    ['json by pattern', json({ sourceType: 'regex', source: '/window\\.X = (\\{.*?\\});/s' })],
    ['raw json', json({ sourceType: 'raw', source: undefined })],
    ['json with IDs only', json({ optionPaths: [], idPath: 'id' })],
    ['dom', { mode: 'dom', dom: { elementSelector: '.size button::attr(data-x)', outOfStockRule: '|disabled' } }],
  ])('accepts %s', (_name, config) => {
    expect(() => assertValidVariantConfig(config)).not.toThrow();
  });

  it.each([
    ['an unknown mode', { mode: 'eval' }],
    ['a list', []],
    ['a broken pattern', json({ sourceType: 'regex', source: '(' })],
    ['a broken selector', json({ source: 'div[' })],
    ['no source', json({ source: '' })],
    ['nothing that tells variants apart', json({ optionPaths: [' '] })],
    ['a path that is not text', json({ optionPaths: [{}] })],
    ['a huge pattern', json({ sourceType: 'regex', source: 'a'.repeat(1001) })],
    ['a zero divisor', json({ priceDivisor: 0 })],
    ['dom without a selector', { mode: 'dom', dom: {} }],
  ])('refuses %s', (_name, config) => {
    expect(() => assertValidVariantConfig(config)).toThrow(expect.objectContaining({ statusCode: 400 }));
  });
});

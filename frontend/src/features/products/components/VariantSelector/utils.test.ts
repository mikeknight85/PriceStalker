import { describe, it, expect } from 'vitest';
import {
  clearVariantIdOnUrlChange,
  parseTypedOptions,
  selectDiscoveredVariant,
  type VariantSelectionValue,
} from './utils';

describe('VariantSelector helpers', () => {
  it('parses typed comma/slash-separated options and returns null when empty', () => {
    expect(parseTypedOptions('Small, Black')).toEqual(['Small', 'Black']);
    expect(parseTypedOptions('X-Large / Navy')).toEqual(['X-Large', 'Navy']);
    expect(parseTypedOptions('   ')).toBeNull();
  });

  it('binds variant_id and preserves option values for fallback when selecting an auto-detected variant with an ID', () => {
    const selected = selectDiscoveredVariant({
      id: 'SKU-123',
      label: 'Small / Black',
      options: ['Small', 'Black'],
      stockStatus: 'in_stock',
      inStock: true,
      price: 49.99,
      currency: 'USD',
    });

    expect(selected).toEqual({
      variant_options: ['Small', 'Black'],
      variant_id: 'SKU-123',
      variant_label: 'Small / Black',
    });
  });

  it('clears cached detections and saved variant_id when the URL changes', () => {
    const current: VariantSelectionValue = {
      variant_options: null,
      variant_id: 'SKU-123',
      variant_label: 'Small / Black',
    };

    const unchanged = clearVariantIdOnUrlChange('https://shop.test/a', 'https://shop.test/a', current);
    expect(unchanged.shouldClearCache).toBe(false);
    expect(unchanged.nextValue.variant_id).toBe('SKU-123');

    const changed = clearVariantIdOnUrlChange('https://shop.test/a', 'https://shop.test/b', current);
    expect(changed.shouldClearCache).toBe(true);
    expect(changed.nextValue.variant_id).toBeNull();
    expect(changed.nextValue.variant_label).toBeNull();
  });
});

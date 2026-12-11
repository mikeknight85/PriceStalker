import { describe, it, expect } from 'vitest';
import { isGenericName, sanitizeProductName, sanitizeProductImage } from '../../src/services/domain/product/utils/metadata';

describe('Product Metadata Utilities', () => {
  describe('isGenericName', () => {
    it('should identify blacklisted names', () => {
      expect(isGenericName('Loading...')).toBe(true);
      expect(isGenericName('Enable Javascript')).toBe(true);
      expect(isGenericName('Checkout')).toBe(true);
      expect(isGenericName(null)).toBe(true);
    });

    it('should identify names containing blacklisted phrases', () => {
      expect(isGenericName('Your Cart is Empty')).toBe(true);
      expect(isGenericName('Cart limit reached')).toBe(true);
      expect(isGenericName('Account limit reached')).toBe(true);
      expect(isGenericName('Limited stock available')).toBe(true);
      expect(isGenericName('Notifications Red Dot')).toBe(true);
      expect(isGenericName('Cart')).toBe(true);
      expect(isGenericName('Shopping Cart')).toBe(true);
      expect(isGenericName('Checkout')).toBe(true);
    });

    it('should allow valid names', () => {
      expect(isGenericName('Apple iPhone 15 Pro')).toBe(false);
      expect(isGenericName('Sony WH-1000XM5')).toBe(false);
      expect(isGenericName('HP 67 Black Ink Cartridge')).toBe(false);
      expect(isGenericName('Cartier Tank Must Watch')).toBe(false);
      expect(isGenericName('Golf Cart Battery')).toBe(false);
      expect(isGenericName('Utility Cart')).toBe(false);
      expect(isGenericName('Folding Shopping Cart Trolley')).toBe(false);
      expect(isGenericName('Checkout Counter Shelf')).toBe(false);
    });
  });

  describe('sanitizeProductName', () => {
    it('should return null for generic names', () => {
      expect(sanitizeProductName('Loading...')).toBe(null);
    });

    it('should trim and truncate valid names', () => {
      const longName = 'A'.repeat(300);
      const sanitized = sanitizeProductName('  ' + longName + '  ');
      expect(sanitized).toHaveLength(255);
      expect(sanitized?.startsWith('A')).toBe(true);
    });
  });

  describe('sanitizeProductImage', () => {
    it('should return null for placeholder images', () => {
      expect(sanitizeProductImage('http://example.com/placeholder.png', null)).toBe(null);
    });

    it('should return the image URL if current is placeholder', () => {
      expect(sanitizeProductImage('http://example.com/real.jpg', 'placeholder.png')).toBe('http://example.com/real.jpg');
    });

    it('should replace a differing stored image (retailers rotate CDN asset URLs)', () => {
      expect(sanitizeProductImage('http://example.com/new.jpg', 'http://example.com/old.jpg')).toBe('http://example.com/new.jpg');
    });

    it('should return null when the scraped image is unchanged', () => {
      expect(sanitizeProductImage('http://example.com/same.jpg', 'http://example.com/same.jpg')).toBe(null);
    });
  });
});

/**
 * `GENERIC_NAME_BLACKLIST` used to carry bare `'cart'` and `'checkout'`, matched
 * with `includes()`. Every product whose title merely contained those letters was
 * therefore classed as a generic name -- and `sanitizeProductName` gates the
 * persistence path in `ProductPersistenceService`, so a correctly scraped title
 * was discarded and the stored one was treated as junk.
 *
 * Ink and toner cartridges are the case that matters: "cartridge" contains "cart",
 * and they are among the most commonly price-tracked products there are. These
 * names must survive; the exact-match terms below must not.
 */
describe('generic-name matching does not swallow real product titles', () => {
  const realProducts = [
    'HP 302 Black Ink Cartridge',
    'Canon PG-545 Ink Cartridge Twin Pack',
    'Brother TN-2420 Toner Cartridge',
    'Cartier Santos',
    'Shopping Cart Organiser Bin',
    'Checkout Counter Lamp',
  ];

  it.each(realProducts)('keeps %s', (name) => {
    expect(isGenericName(name)).toBe(false);
    expect(sanitizeProductName(name)).toBe(name);
  });

  const noise = ['cart', 'Checkout', '  shopping cart  ', 'Add to Cart', 'your cart is empty', 'Overview', 'Specifications'];

  it.each(noise)('still rejects %s', (name) => {
    expect(isGenericName(name)).toBe(true);
    expect(sanitizeProductName(name)).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ProductBadges from './ProductBadges';
import type { Product } from '../../../../types/api';

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1,
    user_id: 1,
    url: 'https://example.com/product/1',
    name: 'Test Product',
    image_url: null,
    refresh_interval: 43200,
    last_checked: null,
    next_check_at: null,
    stock_status: 'in_stock',
    price_drop_threshold: null,
    target_price: null,
    notify_back_in_stock: false,
    ai_verification_disabled: false,
    ai_extraction_disabled: false,
    checking_paused: false,
    category: null,
    created_at: '2026-01-01T00:00:00Z',
    current_price: 49.99,
    member_price: null,
    original_price: null,
    currency: 'AUD',
    converted_price: null,
    converted_currency: null,
    ai_status: null,
    ...overrides,
  };
}

describe('ProductBadges fulfillment badges (#261)', () => {
  it('renders only Online Only badge when is_online_only is true and is_marketplace is false', () => {
    const html = renderToStaticMarkup(
      <ProductBadges product={makeProduct({ is_online_only: true, is_marketplace: false })} />
    );

    expect(html).toContain('Online Only');
    expect(html).toContain('badge-outline');
    expect(html).not.toContain('Marketplace');
    expect(html).not.toContain('badge-neutral');
  });

  it('renders only Marketplace badge when is_marketplace is true and is_online_only is false', () => {
    const html = renderToStaticMarkup(
      <ProductBadges product={makeProduct({ is_online_only: false, is_marketplace: true })} />
    );

    expect(html).toContain('Marketplace');
    expect(html).toContain('badge-neutral');
    expect(html).not.toContain('Online Only');
  });

  it('renders both Online Only and Marketplace badges alongside Sale, Low, and In Stock badges', () => {
    const html = renderToStaticMarkup(
      <ProductBadges
        product={makeProduct({
          is_online_only: true,
          is_marketplace: true,
          original_price: 79.99,
          current_price: 49.99,
          min_price: 49.99,
          stock_status: 'in_stock',
        })}
        showInStock={true}
      />
    );

    expect(html).toContain('Sale');
    expect(html).toContain('Low');
    expect(html).toContain('In Stock');
    expect(html).toContain('Online Only');
    expect(html).toContain('Marketplace');
  });

  it('renders fulfillment badges alongside Pre-Order and Out of Stock statuses', () => {
    const preOrderHtml = renderToStaticMarkup(
      <ProductBadges product={makeProduct({ stock_status: 'pre_order', is_online_only: true })} />
    );
    expect(preOrderHtml).toContain('Pre-Order');
    expect(preOrderHtml).toContain('Online Only');

    const oosHtml = renderToStaticMarkup(
      <ProductBadges product={makeProduct({ stock_status: 'out_of_stock', is_marketplace: true })} />
    );
    expect(oosHtml).toContain('Out of Stock');
    expect(oosHtml).toContain('Marketplace');
  });

  it('does not render Online Only or Marketplace badges when flags are false or omitted', () => {
    const htmlFalse = renderToStaticMarkup(
      <ProductBadges product={makeProduct({ is_online_only: false, is_marketplace: false })} />
    );
    expect(htmlFalse).not.toContain('Online Only');
    expect(htmlFalse).not.toContain('Marketplace');

    const htmlUndefined = renderToStaticMarkup(<ProductBadges product={makeProduct()} />);
    expect(htmlUndefined).not.toContain('Online Only');
    expect(htmlUndefined).not.toContain('Marketplace');
  });
});

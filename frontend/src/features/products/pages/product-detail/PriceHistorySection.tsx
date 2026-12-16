import React from 'react';
import PriceChart from '../../components/PriceChart';
import PriceHistoryList from '../../components/PriceHistoryList';

interface PriceHistorySectionProps {
  product: any;
  prices: any[];
  handleRangeChange: (days: number | undefined) => void;
  /** The range `prices` holds, so the picker survives leaving the tab. */
  rangeDays: number;
  user?: any;
}

const PriceHistorySection: React.FC<PriceHistorySectionProps> = ({
  product,
  prices,
  handleRangeChange,
  rangeDays,
  user
}) => {
  const variantDisplay =
    product?.variant_label ||
    (Array.isArray(product?.variant_options) && product.variant_options.length > 0
      ? product.variant_options.join(' / ')
      : null) ||
    product?.variant_id ||
    null;

  return (
    <div className="price-history-section">
      {variantDisplay && (
        <div style={{ marginBottom: '0.75rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          Tracked variant: <span className="pb-card-tag">{variantDisplay}</span>
        </div>
      )}
      <PriceChart
        prices={prices}
        currency={product.currency || 'USD'}
        targetPrice={product.target_price}
        onRangeChange={handleRangeChange}
        rangeDays={rangeDays}
      />
      
      <PriceHistoryList 
        history={prices} 
        currency={product.currency || 'USD'} 
        locale={user?.locale}
      />
    </div>
  );
};

export default PriceHistorySection;

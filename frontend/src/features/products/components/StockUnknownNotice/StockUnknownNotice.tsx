import React, { useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Product } from '../../../../types/api';
import { stockUnknownReason } from '../../../../utils/availability';
import { useAuth } from '../../../auth';
import Badge from '../../../../components/Badge';
import Icon from '../../../../components/Icon';
import './StockUnknownNotice.css';

interface StockUnknownNoticeProps {
  product: Product;
  /** Start with the explanation showing, where there is room for it. */
  defaultOpen?: boolean;
}

const EXPLANATIONS = {
  stock_not_found:
    'The last check found no stock information on this store’s page, so we cannot tell whether the item is available.',
  stock_unrecognised:
    'This store’s page does state a stock status, but not in a form we recognise, so we cannot tell whether the item is available.',
  unspecified:
    'The last check could not tell whether the item is available. The next check will record the reason.',
};

/**
 * Says that a store's stock is unknown, and why (issue #391).
 *
 * A button that opens the explanation in place rather than a tooltip, so it
 * works by touch and keyboard as well as by mouse. Being a button is also why
 * the cards render it beside their link and not among the badges inside it.
 */
const StockUnknownNotice: React.FC<StockUnknownNoticeProps> = ({ product, defaultOpen = false }) => {
  const { user } = useAuth();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const panelId = useId();

  const reason = stockUnknownReason(product);
  if (!reason) return null;

  const domain = domainOf(product.url);

  return (
    <div className="stock-unknown">
      <button
        type="button"
        className="stock-unknown-toggle"
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label={`Stock unknown at ${product.retailer_name || domain}, explanation`}
        onClick={() => setIsOpen(open => !open)}
      >
        <Badge variant="info" size="small" icon={<Icon name="info" />}>Stock unknown</Badge>
      </button>

      <div id={panelId} className="stock-unknown-panel" hidden={!isOpen}>
        <p>{EXPLANATIONS[reason]}</p>
        {user?.is_admin && reason === 'stock_not_found' && (
          <p>
            If the page shows a stock status in a browser, set Stock from Browser to Always on for {domain}, or add a
            stock selector for it. <Link to="/admin/retailers" search={{ retailer: domain }}>Open retailer settings</Link>
          </p>
        )}
        {user?.is_admin && reason === 'stock_unrecognised' && (
          <p>
            The value the page used is in the extraction log. If a stock selector found it, add that wording to the
            retailer’s stock phrases. <Link to="/admin/logs">Open logs</Link>
          </p>
        )}
      </div>
    </div>
  );
};

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export default StockUnknownNotice;

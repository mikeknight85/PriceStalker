import React, { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { itemListQuery } from '../../../../api/queries';
import { ItemWithListings } from '../../../../types/api';
import { formatPrice } from '../../../../utils/format';
import Icon from '../../../../components/Icon';
import LoadingSpinner from '../../../../components/LoadingSpinner';
import './ItemDetail.css';

interface AttachStoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemId: number;
  itemName: string;
  userLocale?: string | null;
  onAttach: (sourceItemId: number) => Promise<void>;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const AttachStoreModal: React.FC<AttachStoreModalProps> = ({
  isOpen,
  onClose,
  itemId,
  itemName,
  userLocale,
  onAttach,
}) => {
  const [search, setSearch] = useState('');
  const [attachingId, setAttachingId] = useState<number | null>(null);
  const [brokenImageIds, setBrokenImageIds] = useState<Set<number>>(new Set());
  const itemsQuery = useQuery({ ...itemListQuery(), enabled: isOpen });

  useEffect(() => {
    if (!isOpen) {
      setSearch('');
      setBrokenImageIds(new Set());
    }
  }, [isOpen]);

  const candidates = useMemo(() => {
    const all: ItemWithListings[] = Array.isArray(itemsQuery.data) ? itemsQuery.data : [];
    return all
      .filter(item => item.id !== itemId)
      .filter(item => {
        if (!search) return true;
        const q = search.toLowerCase();
        const matchesName = (item.name || '').toLowerCase().includes(q);
        const matchesListing = item.listings?.some(
          l => (l.name || '').toLowerCase().includes(q) ||
               (l.retailer_name || '').toLowerCase().includes(q) ||
               l.url.toLowerCase().includes(q)
        );
        return matchesName || matchesListing;
      });
  }, [itemsQuery.data, itemId, search]);

  if (!isOpen) return null;

  const handleSelect = async (sourceItemId: number) => {
    setAttachingId(sourceItemId);
    try {
      await onAttach(sourceItemId);
      onClose();
    } finally {
      setAttachingId(null);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="item-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '640px' }}>
        <h2 className="item-modal-title">Attach Products / Stores</h2>
        <p className="item-modal-subtitle">
          Merge another tracked product and all its store listings into <strong>{itemName}</strong> to compare prices together.
        </p>

        <div className="search-container" style={{ margin: '1rem 0' }}>
          <span className="search-icon"><Icon name="search" /></span>
          <input
            type="text"
            className="search-input"
            placeholder="Search tracked products by name, store or URL..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            autoFocus
          />
        </div>

        <div className="link-item-list attach-store-list">
          {itemsQuery.isLoading ? (
            <LoadingSpinner centered />
          ) : candidates.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-muted)' }}>
              No other products found to attach.
            </div>
          ) : (
            candidates.map(candidate => {
              const storeListText = (candidate.listings || [])
                .map(l => l.retailer_name || hostOf(l.url))
                .filter(Boolean)
                .slice(0, 3)
                .join(', ');
              const storeCount = candidate.store_count || (candidate.listings?.length ?? 1);
              const thumbUrl = candidate.image_url || candidate.listings?.find(l => l.image_url)?.image_url || null;

              return (
                <div key={candidate.id} className="link-item-row attach-store-row">
                  <div className="attach-store-main">
                    <div className="attach-store-thumb">
                      {thumbUrl && !brokenImageIds.has(candidate.id) ? (
                        <img
                          src={thumbUrl}
                          alt=""
                          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          onError={() => {
                            setBrokenImageIds(prev => {
                              const next = new Set(prev);
                              next.add(candidate.id);
                              return next;
                            });
                          }}
                        />
                      ) : (
                        <Icon name="package" size="1.2rem" />
                      )}
                    </div>

                    <div className="attach-store-text">
                      <div className="attach-store-name" title={candidate.name}>
                        {candidate.name}
                      </div>
                      <div className="attach-store-meta">
                        {storeCount} {storeCount === 1 ? 'store' : 'stores'}{storeListText ? ` (${storeListText})` : ''}
                      </div>
                    </div>
                  </div>

                  <div className="attach-store-actions">
                    <span className="attach-store-price">
                      {candidate.best_price !== null && candidate.best_price !== undefined
                        ? formatPrice(candidate.best_price, candidate.best_price_currency, userLocale)
                        : '—'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => handleSelect(candidate.id)}
                      disabled={attachingId !== null}
                    >
                      {attachingId === candidate.id
                        ? 'Merging...'
                        : storeCount > 1
                        ? `Merge ${storeCount} stores`
                        : 'Attach store'}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="item-modal-actions" style={{ marginTop: '1rem', display: 'flex', justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
};

export default AttachStoreModal;

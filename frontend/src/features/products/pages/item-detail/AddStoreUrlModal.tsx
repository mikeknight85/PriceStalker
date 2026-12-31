import React, { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { apiErrorAdminLink } from '../../../../api/adminLink';
import { apiErrorMessage } from '../../../../api/error';
import { ProductService } from '../../services/ProductService';
import PriceSelectionModal from '../../components/PriceSelectionModal';
import { PriceReviewResponse } from '../../../../types/api';
import { reviewedStock, type CandidateVariant } from '../../components/PriceSelectionModal/utils';
import { useToast } from '../../../../context/ToastContext';
import { VariantSelector, type VariantSelectionValue } from '../../components/VariantSelector';
import { useAuth } from '../../../auth';
import './ItemDetail.css';

interface AddStoreUrlModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemId: number;
  itemName: string;
  onSuccess: () => void;
}

export const AddStoreUrlModal: React.FC<AddStoreUrlModalProps> = ({
  isOpen,
  onClose,
  itemId,
  itemName,
  onSuccess,
}) => {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [url, setUrl] = useState('');
  const [variantSelection, setVariantSelection] = useState<VariantSelectionValue>({
    variant_options: null,
    variant_id: null,
    variant_label: null,
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [priceReviewData, setPriceReviewData] = useState<PriceReviewResponse | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;

    setIsSubmitting(true);
    try {
      const res = await ProductService.create({
        url: url.trim(),
        itemId,
        variant_options: variantSelection.variant_options,
        variant_id: variantSelection.variant_id,
        variant_label: variantSelection.variant_label,
      });

      if ('needsReview' in res && res.needsReview) {
        setPriceReviewData(res as PriceReviewResponse);
        return;
      }

      showToast('Store added to product successfully!', 'success');
      setUrl('');
      setVariantSelection({ variant_options: null, variant_id: null, variant_label: null });
      onSuccess();
      onClose();
    } catch (err) {
      const adminLink = apiErrorAdminLink(err);
      showToast(
        apiErrorMessage(err, 'Failed to add store URL'),
        'error',
        undefined,
        adminLink ? { label: adminLink.label, onClick: () => void navigate({ to: adminLink.to, search: adminLink.search }) } : undefined
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePriceSelected = async (
    selectedPrice: number,
    selectedMethod: string,
    selectedCurrency: string,
    category: string | null,
    selector?: string,
    variant?: CandidateVariant
  ) => {
    if (!priceReviewData) return;
    try {
      await ProductService.create({
        url: priceReviewData.url,
        itemId,
        selectedPrice,
        selectedMethod,
        selectedCurrency,
        name: priceReviewData.name,
        imageUrl: priceReviewData.imageUrl,
        ...reviewedStock(priceReviewData, variant),
        isMarketplace: priceReviewData.isMarketplace,
        isOnlineOnly: priceReviewData.isOnlineOnly,
        category,
        selector,
        variant_options: (variant ?? priceReviewData).variant_options ?? null,
        variant_id: (variant ?? priceReviewData).variant_id ?? null,
        variant_label: (variant ?? priceReviewData).variant_label ?? null,
      });
      showToast('Store added to product successfully!', 'success');
      setPriceReviewData(null);
      setUrl('');
      setVariantSelection({ variant_options: null, variant_id: null, variant_label: null });
      onSuccess();
      onClose();
    } catch (err: any) {
      showToast(err?.response?.data?.error || err?.message || 'Failed to confirm store price', 'error');
    }
  };

  return (
    <>
      <div className="modal-overlay" onClick={onClose}>
        <div className="item-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: '520px' }}>
          <h2 className="item-modal-title">Add Store to Product</h2>
          <p className="item-modal-subtitle">
            Paste a retailer URL selling <strong>{itemName}</strong> to compare its pricing and stock.
          </p>

          <form onSubmit={handleSubmit} className="item-modal-form">
            <div className="form-group">
              <label htmlFor="store-url" style={{ fontWeight: 600, display: 'block', marginBottom: '0.4rem', color: 'var(--text)' }}>
                Store URL
              </label>
              <input
                id="store-url"
                type="url"
                className="form-control"
                placeholder="https://retailer.example.com/product/..."
                value={url}
                onChange={e => setUrl(e.target.value)}
                required
                autoFocus
                style={{ width: '100%' }}
              />
            </div>

            <div className="form-group">
              <VariantSelector
                url={url}
                value={variantSelection}
                onChange={setVariantSelection}
                userLocale={user?.locale}
                compact
              />
            </div>

            <div className="item-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose} disabled={isSubmitting}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={isSubmitting || !url.trim()}>
                {isSubmitting ? 'Adding...' : 'Add Store'}
              </button>
            </div>
          </form>
        </div>
      </div>

      <PriceSelectionModal
        isOpen={priceReviewData !== null}
        onClose={() => setPriceReviewData(null)}
        onSelect={handlePriceSelected}
        productName={priceReviewData?.name || null}
        imageUrl={priceReviewData?.imageUrl || null}
        candidates={priceReviewData?.priceCandidates || []}
        url={priceReviewData?.url || ''}
        category={priceReviewData?.category || null}
        reviewReason={priceReviewData?.reviewReason}
      />
    </>
  );
};

export default AddStoreUrlModal;

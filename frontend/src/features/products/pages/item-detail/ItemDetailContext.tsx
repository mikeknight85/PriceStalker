import React, { createContext, useContext, useState, useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { itemDetailQuery, itemPriceHistoryQuery, queryKeys } from '../../../../api/queries';
import { queryClient } from '../../../../api/queryClient';
import { useAuth } from '../../../auth';
import { ProductService } from '../../services/ProductService';
import { useToast, truncateToastLabel } from '../../../../context/ToastContext';
import { apiErrorMessage } from '../../../../api/error';
import { ItemWithListings } from '../../../../types/api';

interface ItemDetailContextValue {
  itemId: number;
  item: ItemWithListings | null;
  isLoading: boolean;
  error: string | null;
  historySeries: Array<{
    productId: number;
    retailerName: string;
    url: string;
    currency: string;
    prices: any[];
  }>;
  historyDays: number | undefined;
  setHistoryDays: (days: number | undefined) => void;
  refetchItem: () => void;
  handleRefreshListing: (productId: number) => Promise<void>;
  handleRefreshAll: () => Promise<void>;
  handleDetachListing: (productId: number) => Promise<void>;
  handleDeleteListing: (productId: number) => void;
  handleAttachStore: (productId: number) => Promise<void>;
  handleSaveName: (name: string) => Promise<void>;
  handleSaveImage: (imageUrl: string | null) => Promise<void>;
  handleSaveTags: (tags: string[]) => Promise<void>;
  handleSaveNotifications: (updates: {
    target_price?: number | null;
    price_drop_threshold?: number | null;
    notify_back_in_stock?: boolean;
  }) => Promise<void>;
  listingToDelete: number | null;
  setListingToDelete: (id: number | null) => void;
  handleConfirmDeleteListing: () => Promise<void>;
  user: ReturnType<typeof useAuth>['user'];
}

const ItemDetailContext = createContext<ItemDetailContextValue | undefined>(undefined);

export const ItemDetailProvider: React.FC<{ itemId: number; children: React.ReactNode }> = ({
  itemId,
  children,
}) => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [historyDays, setHistoryDays] = useState<number | undefined>(30);
  const [listingToDelete, setListingToDelete] = useState<number | null>(null);

  const detailQuery = useQuery(itemDetailQuery(itemId));
  const historyQuery = useQuery(itemPriceHistoryQuery(itemId, historyDays));

  const item = detailQuery.data || null;
  const isLoading = detailQuery.isLoading;
  const error = detailQuery.isError ? 'Failed to load product' : null;

  const historySeries = useMemo(() => {
    return historyQuery.data?.series || [];
  }, [historyQuery.data]);

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.products.itemDetail(itemId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.products.items });
    void queryClient.invalidateQueries({ queryKey: queryKeys.products.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.products.itemPriceHistory(itemId) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.products.itemStockHistory(itemId) });
  };

  const listingLabel = (productId: number) => {
    const listing = item?.listings?.find(l => l.id === productId);
    return listing?.retailer_name ? truncateToastLabel(listing.retailer_name, 30) : null;
  };

  const handleRefreshListing = async (productId: number) => {
    const store = listingLabel(productId);
    try {
      await ProductService.refreshPrice(productId);
      showToast(store ? `${store} price checked` : 'Store price checked', 'success');
      invalidateAll();
    } catch (err: unknown) {
      showToast(store ? `Failed to refresh ${store}` : 'Failed to refresh price', 'error', apiErrorMessage(err));
    }
  };

  const handleRefreshAll = async () => {
    if (!item?.listings?.length) return;
    const total = item.listings.length;
    const results = await Promise.allSettled(item.listings.map(l => ProductService.refreshPrice(l.id)));
    const failed = results
      .map((res, idx) => ({ res, listing: item.listings[idx] }))
      .filter((entry): entry is { res: PromiseRejectedResult; listing: typeof item.listings[number] } => entry.res.status === 'rejected');

    if (failed.length === 0) {
      showToast(total === 1 ? 'Store refreshed' : `All ${total} stores refreshed`, 'success');
    } else {
      const details = failed
        .map(({ listing, res }) => `${listing.retailer_name || `Store #${listing.id}`}: ${apiErrorMessage(res.reason)}`)
        .join('\n');
      if (failed.length === total) {
        showToast(total === 1 ? 'Failed to refresh store' : `Failed to refresh all ${total} stores`, 'error', details);
      } else {
        showToast(`${total - failed.length} of ${total} stores refreshed`, 'info', details);
      }
    }
    invalidateAll();
  };

  const handleDetachListing = async (productId: number) => {
    const store = listingLabel(productId);
    try {
      await ProductService.detachFromItem(productId);
      showToast(store ? `Separated ${store} into its own product` : 'Separated store into its own product', 'success');
      invalidateAll();
    } catch (err: unknown) {
      showToast(store ? `Could not separate ${store}` : 'Could not separate store', 'error', apiErrorMessage(err));
    }
  };

  const handleDeleteListing = (productId: number) => {
    setListingToDelete(productId);
  };

  const handleConfirmDeleteListing = async () => {
    if (!listingToDelete) return;
    const store = listingLabel(listingToDelete);
    const isLastListing = (item?.listings?.length ?? 0) <= 1;
    try {
      await ProductService.delete(listingToDelete);
      showToast(store ? `Removed ${store} from tracking` : 'Store removed from tracking', 'success');
      setListingToDelete(null);
      if (isLastListing) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.products.items });
        void queryClient.invalidateQueries({ queryKey: queryKeys.products.all });
        navigate({ to: '/products', search: { view: 'items' } });
      } else {
        invalidateAll();
      }
    } catch (err: unknown) {
      showToast(store ? `Failed to delete ${store}` : 'Failed to delete store', 'error', apiErrorMessage(err));
    }
  };

  const handleAttachStore = async (sourceItemId: number) => {
    try {
      const result = await ProductService.mergeItems(itemId, sourceItemId);
      if (result.discardedAlertSettings) {
        showToast(
          `Merged ${result.movedCount} store(s). Alert settings replaced.`,
          'info',
          "Alert settings on the merged product were replaced by this product's settings."
        );
      } else {
        showToast(`Merged ${result.movedCount} store(s) into this product.`, 'success');
      }
      invalidateAll();
    } catch (err: unknown) {
      showToast('Failed to merge products.', 'error', apiErrorMessage(err));
    }
  };

  const handleSaveName = async (name: string) => {
    try {
      await ProductService.updateItem(itemId, { name });
      showToast('Product name updated.', 'success');
      invalidateAll();
    } catch (err: unknown) {
      showToast('Failed to update product name.', 'error', apiErrorMessage(err));
      throw err;
    }
  };

  const handleSaveImage = async (imageUrl: string | null) => {
    try {
      await ProductService.updateItem(itemId, { image_url: imageUrl });
      showToast('Product image updated.', 'success');
      invalidateAll();
    } catch (err: unknown) {
      showToast('Failed to update product image.', 'error', apiErrorMessage(err));
      throw err;
    }
  };

  const handleSaveTags = async (tags: string[]) => {
    try {
      await ProductService.updateItem(itemId, { category: tags.join(', ') });
      showToast('Product tags updated.', 'success');
      invalidateAll();
    } catch (err: unknown) {
      showToast('Failed to update product tags.', 'error', apiErrorMessage(err));
      throw err;
    }
  };

  const handleSaveNotifications = async (updates: {
    target_price?: number | null;
    price_drop_threshold?: number | null;
    notify_back_in_stock?: boolean;
  }) => {
    await ProductService.updateItem(itemId, updates);
    invalidateAll();
  };

  return (
    <ItemDetailContext.Provider
      value={{
        itemId,
        item,
        isLoading,
        error,
        historySeries,
        historyDays,
        setHistoryDays,
        refetchItem: invalidateAll,
        handleRefreshListing,
        handleRefreshAll,
        handleDetachListing,
        handleDeleteListing,
        handleAttachStore,
        handleSaveName,
        handleSaveImage,
        handleSaveTags,
        handleSaveNotifications,
        listingToDelete,
        setListingToDelete,
        handleConfirmDeleteListing,
        user,
      }}
    >
      {children}
    </ItemDetailContext.Provider>
  );
};

export function useItemDetail() {
  const ctx = useContext(ItemDetailContext);
  if (!ctx) throw new Error('useItemDetail must be used within ItemDetailProvider');
  return ctx;
}

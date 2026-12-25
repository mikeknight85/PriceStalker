import React, { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { productsRoute } from '../../../../routes/-products-api';
import Layout from '../../../../layouts/Layout';
import PriceSelectionModal from '../../components/PriceSelectionModal';
import ConfirmationModal from '../../../../components/ConfirmationModal';
import ErrorBoundary from '../../../../components/ErrorBoundary';
import { useDashboardState } from '../../hooks/useDashboardState';
import DashboardControls from './DashboardControls';
import ProductList from './ProductList';
import ItemList from './ItemList';
import './Dashboard.css';

type DashboardView = 'items' | 'all';

/**
 * Which view the dashboard opens on, remembered per browser (issue #143).
 *
 * Flat is the default, not grouped: today every item has exactly one listing,
 * so the grouped view has nothing extra to show until a user attaches a second
 * store. It earns the default once that exists.
 */
const VIEW_STORAGE_KEY = 'pricestalker.dashboard.view';

function loadView(): DashboardView {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'items' ? 'items' : 'all';
  } catch {
    // Private windows and blocked site data throw on access rather than
    // returning null, and a dashboard that will not render is worse than one
    // that forgets a preference.
    return 'all';
  }
}

const Dashboard: React.FC = () => {
  const [view, setView] = React.useState<DashboardView>(loadView);

  const changeView = (next: DashboardView) => {
    setView(next);
    try { localStorage.setItem(VIEW_STORAGE_KEY, next); } catch { /* preference is optional */ }
    navigate({
      to: '/products',
      search: (prev: any) => ({
        ...prev,
        view: next === 'items' ? 'items' : undefined,
      }),
      replace: true,
    });
  };

  const {
    products,
    isLoading,
    loadError,
    retryLoad,
    searchQuery,
    setSearchQuery,
    trackingFilter,
    setTrackingFilter,
    stockFilter,
    setStockFilter,
    sortBy,
    setSortBy,
    sortOrder,
    setSortOrder,
    activeTag,
    setActiveTag,
    tags,
    filteredAndSortedProducts,
    showPriceModal,
    priceReviewData,
    handlePriceSelected,
    handlePriceModalClose,
    handleDeleteProduct,
    handleRefreshProduct,
    handlePauseToggle,
    productToDelete,
    setProductToDelete,
    isRefreshingProduct,
  } = useDashboardState();

  const navigate = useNavigate();
  const { tag, view: queryView } = productsRoute.useSearch();

  useEffect(() => {
    if (queryView && queryView !== view) {
      setView(queryView);
      try { localStorage.setItem(VIEW_STORAGE_KEY, queryView); } catch {}
    }
  }, [queryView]);

  /*
   * The route's tag outranks the remembered one -- but only when the route says
   * something. A bare `/products` is "no instruction", not "no filter", so the
   * remembered tag survives a back-navigation the way the search box and the
   * stock filter do. `useProductFilters` drops it if no product carries it any
   * more (issue #259), which is what stops a stale tag stranding anyone on an
   * empty list.
   *
   * `activeTag` is deliberately absent from the dependency list. With it there,
   * this effect and that guard fight each other for as long as the page is
   * open: the guard clears a tag no product carries, this one restores it from
   * the route, and neither wins. Measured on `/products?tag=<removed>`, that is
   * ~5,000 DOM mutations a second with the filter bar flickering between the
   * stale pill and All.
   */
  useEffect(() => {
    if (tag !== undefined) {
      setActiveTag(tag);
    }
  }, [tag, setActiveTag]);

  /*
   * The guard clears the filter state but cannot reach the address bar, so the
   * route keeps naming a tag that no longer exists -- and a reload, a shared
   * link or the back button feeds it straight back in. Drop it, replacing the
   * entry rather than pushing one, so Back does not land on the stale address
   * it was just rescued from.
   *
   * A tag badge on a detail page links to `?tag=<name>`; removing that tag is
   * all it takes for the link to outlive it.
   */
  useEffect(() => {
    if (tag !== undefined && products.length > 0 && !tags.includes(tag)) {
      navigate({
        to: '/products',
        search: (prev: any) => ({ ...prev, tag: undefined }),
        replace: true,
      });
    }
  }, [tag, products.length, tags, navigate]);

  const handleTagClick = (next: string | null) => {
    setActiveTag(next);
    setSearchQuery('');
    setTrackingFilter('all');
    setStockFilter('all');
    setSortBy('date_added');
    setSortOrder('desc');

    navigate({ to: '/products', search: { tag: next || undefined } });
  };

  const handleResetFilters = () => {
    setActiveTag(null);
    setSearchQuery('');
    setTrackingFilter('all');
    setStockFilter('all');
    setSortBy('date_added');
    setSortOrder('desc');
    navigate({ to: '/products', search: {} });
  };

  return (
    <Layout>
      <ConfirmationModal
        isOpen={!!productToDelete}
        onClose={() => setProductToDelete(null)}
        onConfirm={() => {
          if (productToDelete) {
            return handleDeleteProduct(productToDelete.id, productToDelete.name);
          }
        }}
        isLoading={isRefreshingProduct}
        title="Delete Product"
        message={`Are you sure you want to stop tracking "${productToDelete?.name || 'this product'}"? This will permanently delete its history.`}
        confirmText="Stop Tracking"
        isDanger={true}
      />

      <PriceSelectionModal
        isOpen={showPriceModal}
        onClose={handlePriceModalClose}
        onSelect={handlePriceSelected}
        productName={priceReviewData?.name || null}
        imageUrl={priceReviewData?.imageUrl || null}
        candidates={priceReviewData?.priceCandidates || []}
        url={priceReviewData?.url || ''}
        category={priceReviewData?.category || null}
        reviewReason={priceReviewData?.reviewReason}
      />

      <div className="section-container">
        <main className="dashboard-main">
          {loadError ? (
            <div className="alert alert-error">
              <span>Failed to load products. Please try again.</span>
              <button type="button" className="btn btn-secondary" onClick={() => void retryLoad()}>
                Retry
              </button>
            </div>
          ) : <>
                {!isLoading && products.length > 0 && (
                  <DashboardControls
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    trackingFilter={trackingFilter}
                    onTrackingFilterChange={setTrackingFilter}
                    stockFilter={stockFilter}
                    onStockFilterChange={setStockFilter}
                    sortBy={sortBy}
                    onSortByChange={setSortBy}
                    sortOrder={sortOrder}
                    onSortOrderToggle={() => setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc')}
                    activeTag={activeTag}
                    tags={tags}
                    onTagSelect={handleTagClick}
                  />
                )}

                {!isLoading && products.length > 0 && (
                  <div className="dashboard-view-toggle" role="group" aria-label="Dashboard view">
                    <button
                      type="button"
                      className={`view-toggle-btn ${view === 'all' ? 'active' : ''}`}
                      aria-pressed={view === 'all'}
                      onClick={() => changeView('all')}
                    >
                      All stores
                    </button>
                    <button
                      type="button"
                      className={`view-toggle-btn ${view === 'items' ? 'active' : ''}`}
                      aria-pressed={view === 'items'}
                      onClick={() => changeView('items')}
                    >
                      By product
                    </button>
                  </div>
                )}

                {/*
                  Both views are handed every piece of filter and sort state.
                  The grouped view silently ignoring some of it is the bug
                  behind #241 and #248, so nothing is passed to one list and
                  withheld from the other.
                */}
                {view === 'items' ? (
                  <ErrorBoundary section="the product list">
                    <ItemList
                      searchQuery={searchQuery}
                      activeTag={activeTag}
                      trackingFilter={trackingFilter}
                      stockFilter={stockFilter}
                      sortBy={sortBy}
                      sortOrder={sortOrder}
                      onResetFilters={handleResetFilters}
                    />
                  </ErrorBoundary>
                ) : (
                <ErrorBoundary section="the store list">
                <ProductList
                  products={filteredAndSortedProducts}
                  isLoading={isLoading}
                  activeTag={activeTag}
                  onDelete={(id) => {
                    const p = products.find(prod => prod.id === id);
                    if (p) setProductToDelete(p);
                  }}
                  onRefresh={handleRefreshProduct}
                  onTogglePause={handlePauseToggle}
                  onAddClick={() => navigate({ to: '/products/new' })}
                  hasAnyProducts={products.length > 0}
                  onSelect={(id) => navigate({ to: '/products/$productId', params: { productId: String(id) } })}
                  onResetFilters={handleResetFilters}
                />
                </ErrorBoundary>
                )}
          </>}
        </main>
      </div>
    </Layout>
  );
};

export default Dashboard;

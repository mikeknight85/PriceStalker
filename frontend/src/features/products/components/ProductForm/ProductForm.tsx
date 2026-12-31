import React, { useState, FormEvent, ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import LoadingSpinner from '../../../../components/LoadingSpinner';
import { ProductService } from '../../services/ProductService';
import { SearchResult } from '../../../../types/api';
import { VariantSelector, type VariantSelectionValue } from '../VariantSelector';
import { useAuth } from '../../../auth';
import './ProductForm.css';

interface ProductFormProps {
  /**
   * `tags` arrives as the comma-separated string the API stores in its
   * `category` field -- the UI-to-wire mapping lives in the dashboard state
   * hook and ProductService, not here. See the note in types/api.ts (#147).
   */
  onSubmit: (url: string, refreshInterval: number, tags: string, variant?: VariantSelectionValue) => Promise<void | boolean>;
  availableTags?: string[];
}

import { REFRESH_INTERVALS } from '../../constants';
import Icon from '../../../../components/Icon';
import { isApiError } from '../../../../api/error';
import { apiErrorAdminLink } from '../../../../api/adminLink';
import { discoveryStatusQuery, productDefaultsQuery } from '../../../../api/queries';
import { snapToOfferedInterval } from '../../../../utils/refreshInterval';

const ProductForm: React.FC<ProductFormProps> = ({ onSubmit, availableTags }) => {
  const { user } = useAuth();
  const [url, setUrl] = useState('');
  const [showVariantSection, setShowVariantSection] = useState(false);
  const [variantSelection, setVariantSelection] = useState<VariantSelectionValue>({
    variant_options: null,
    variant_id: null,
    variant_label: null,
  });
  const [mode, setMode] = useState<'url' | 'search'>('url');
  const discoveryStatus = useQuery(discoveryStatusQuery());
  const isSearchEnabled = discoveryStatus.data?.enabled ?? false;
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  /**
   * The check interval, or null for "whatever the default is" (issue #239).
   *
   * Null rather than a number so the field follows the default as soon as it
   * arrives, without an effect racing the user's first click -- and so clearing
   * it after a successful add returns it to the default rather than to a
   * hardcoded 12 hours.
   */
  const [refreshInterval, setRefreshInterval] = useState<number | null>(null);
  const productDefaults = useQuery(productDefaultsQuery());
  // Snapped because the stored default need not be one of the offered options,
  // and a select whose value matches no option renders blank. An unmocked or
  // failed request answers with no number at all, which snaps to 12 hours --
  // exactly what this field did before the setting existed.
  const defaultRefreshInterval = snapToOfferedInterval(productDefaults.data?.refresh_interval);
  const effectiveRefreshInterval = refreshInterval ?? defaultRefreshInterval;
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<ReactNode>('');
  // Which search result is being tracked, so only that row shows a spinner.
  const [trackingUrl, setTrackingUrl] = useState<string | null>(null);

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;

    setIsSearching(true);
    setError('');
    try {
      const res = await ProductService.search(searchQuery);
      setSearchResults(res);
    } catch (err) {
      setError('Search failed: ' + (err instanceof Error ? err.message : 'Request failed'));
    } finally {
      setIsSearching(false);
    }
  };

  const handleAddTag = (e?: React.KeyboardEvent | React.FocusEvent) => {
    if (e && 'key' in e && e.key !== 'Enter' && e.key !== ',') return;
    if (e) e.preventDefault();

    const val = tagInput.trim().replace(/,$/, '');
    if (val && !tags.includes(val)) {
      setTags([...tags, val]);
      setTagInput('');
    } else {
      setTagInput('');
    }
  };

  const removeTag = (tag: string) => {
    setTags(tags.filter(t => t !== tag));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    await submitUrl(url);
  };

  /**
   * Tracks a search result immediately with the current defaults.
   *
   * Choosing a result used to drop the user back into the URL form with the
   * field filled in, so tracking something with default settings took an extra
   * step for no decision. Configure still opens that form for anyone who wants
   * to set an interval or tags first.
   */
  const handleQuickTrack = async (resultUrl: string) => {
    // A second click while the first is in flight would add the product twice.
    if (isLoading) return;
    setTrackingUrl(resultUrl);
    try {
      await submitUrl(resultUrl);
    } finally {
      setTrackingUrl(null);
    }
  };

  const submitUrl = async (rawUrl: string) => {
    if (isLoading) return;
    setError('');

    let processedUrl = rawUrl.trim();

    if (!/^https?:\/\//i.test(processedUrl)) {
      processedUrl = 'https://' + processedUrl;
    }

    setIsLoading(true);

    try {
      const finalTags = [...tags];
      if (tagInput.trim()) {
        const val = tagInput.trim().replace(/,$/, '');
        if (val && !finalTags.includes(val)) finalTags.push(val);
      }
      
      const tagString = finalTags.join(', ');
      
      const result = await onSubmit(processedUrl, effectiveRefreshInterval, tagString, variantSelection);
      
      if (result !== false) {
        setUrl('');
        setTags([]);
        setTagInput('');
        setRefreshInterval(null);
        setVariantSelection({ variant_options: null, variant_id: null, variant_label: null });
        setShowVariantSection(false);
      }
    } catch (err) {
      if (err instanceof Error) {
        const apiError = isApiError(err) ? err : undefined;
        const status = apiError?.status;
        const body = apiError?.body as { error?: string; message?: string; existingProductId?: number } | undefined;
        const serverError = body?.error;
        const message = body?.message;

        if (status === 409) {
          const id = body?.existingProductId;
          setError(
            <span>
              {message || 'You are already tracking this product.'}{' '}
              <Link to="/products/$productId" params={{ productId: String(id) }} style={{ color: 'inherit', textDecoration: 'underline' }}>
                Click here to view it.
              </Link>
            </span>
          );
        } else if (status === 403) {
          setError('Access Denied: The retailer is blocking our scraper. Try enabling the Browser Scraper or a Proxy for this retailer under Admin -> Retailers.');
        } else if (status === 400) {
          const adminLink = apiErrorAdminLink(err);
          setError(
            <span>
              {serverError || 'Scraping Failed: We could not find a price on this page. Check your selectors in Retailer Settings.'}
              {adminLink && (
                <>
                  {' '}
                  <Link to={adminLink.to} search={adminLink.search} style={{ color: 'inherit', textDecoration: 'underline' }}>
                    {adminLink.label}
                  </Link>
                </>
              )}
            </span>
          );
        } else if (status === 500) {
          setError('Server Error: Something went wrong on the backend. Please check the logs.');
        } else {
          setError(serverError || 'Failed to add product. Please try again.');
        }
      } else {
        setError('Failed to add product');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="product-form">
      <h2>Track a New Product</h2>
      
      {isSearchEnabled && (
        <div className="mode-switch mb-4">
          <button 
            type="button"
            className={`mode-switch-btn ${mode === 'url' ? 'active' : ''}`}
            onClick={() => setMode('url')}
          >
            <Icon name="link" /> Direct URL
          </button>
          <button 
            type="button"
            className={`mode-switch-btn ${mode === 'search' ? 'active' : ''}`}
            onClick={() => setMode('search')}
          >
            <Icon name="search" /> Product Search
          </button>
        </div>
      )}

      {mode === 'url' ? (
        <>
          <p className="text-muted mb-4" style={{ fontSize: '0.875rem', marginTop: '-0.5rem' }}>
            Enter the URL of the product you want to track. We'll automatically fetch the price and notify you of any drops.
          </p>

          {error && <div className="alert alert-error mb-3">{error}</div>}

          <form onSubmit={handleSubmit}>
            <div className="form-group mb-4">
              <label htmlFor="product-url">Product URL</label>
              <input
                type="url"
                id="product-url"
                className="form-control"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://www.example.com/product"
                required
                style={{ width: '100%' }}
              />
            </div>

            <div className="mb-4">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowVariantSection(prev => !prev)}
                style={{ fontSize: '0.8rem', marginBottom: showVariantSection ? '0.65rem' : 0 }}
              >
                {showVariantSection ? 'Hide variant options' : 'Track specific variant (optional)'}
              </button>
              {showVariantSection && (
                <VariantSelector
                  url={url}
                  value={variantSelection}
                  onChange={setVariantSelection}
                  userLocale={user?.locale}
                />
              )}
            </div>

            <div className="product-form-row">
              <div className="form-group" style={{ margin: 0 }}>
                <label htmlFor="product-tags">Tags (optional)</label>
                <div className="tag-field">
                  {tags.map(tag => (
                    <span key={tag} className="tag-pill">
                      {tag}
                      <button type="button" className="tag-close" aria-label={`Remove tag ${tag}`} onClick={() => removeTag(tag)}>×</button>
                    </span>
                  ))}
                  <input
                    id="product-tags"
                    className="tag-input"
                    list="form-existing-tags"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={handleAddTag}
                    onBlur={() => handleAddTag()}
                    placeholder={tags.length === 0 ? "e.g. xmas presents, living room" : "Add..."}
                  />
                  <datalist id="form-existing-tags">
                    {(availableTags || []).map(tag => <option key={tag} value={tag} />)}
                  </datalist>
                </div>
              </div>

              <div className="form-group" style={{ margin: 0 }}>
                <label htmlFor="refresh-interval">Check Every</label>
                <select
                  id="refresh-interval"
                  className="form-control"
                  value={effectiveRefreshInterval}
                  onChange={(e) => setRefreshInterval(parseInt(e.target.value, 10))}
                  style={{ height: '46px' }}
                >
                  {REFRESH_INTERVALS.map((interval) => (
                    <option key={interval.value} value={interval.value}>
                      {interval.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                disabled={isLoading}
                style={{ height: '46px' }}
              >
                {isLoading ? <LoadingSpinner size="1rem" /> : 'Add Product'}
              </button>
            </div>
          </form>
        </>
      ) : (
        <div className="search-mode-container">
          <p className="text-muted mb-4" style={{ fontSize: '0.875rem', marginTop: '-0.5rem' }}>
            Search for products by name across supported and external retailers.
          </p>

          {error && <div className="alert alert-error mb-3">{error}</div>}

          <form onSubmit={handleSearch} className="search-form mb-4">
            <div className="search-input-group">
              <input
                type="text"
                className="form-control search-input-field"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by product name, model or brand..."
                required
                autoFocus
              />
              <button type="submit" className="btn btn-primary search-submit-btn" disabled={isSearching}>
                {isSearching ? <LoadingSpinner size="1rem" /> : 'Search'}
              </button>
            </div>
          </form>

          {searchResults.length > 0 ? (
            <div className="search-results-list">
              {searchResults.map((result, idx) => (
                <div key={idx} className="search-result-item">
                  <div className="result-main">
                    <h3 className="result-title">{result.title}</h3>
                    <div className="result-meta">
                      <span className="result-domain">{result.domain}</span>
                      {result.isSupported ? (
                        <span className="badge status-in_stock ml-2" style={{ fontSize: '0.6rem' }}>Supported</span>
                      ) : (
                        <span className="badge method-badge ml-2" style={{ fontSize: '0.6rem' }}>Generic</span>
                      )}
                    </div>
                    <p className="result-content">{result.content}</p>
                  </div>
                  <div className="result-actions">
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={isLoading}
                      onClick={() => void handleQuickTrack(result.url)}
                    >
                      {trackingUrl === result.url ? <LoadingSpinner size="1rem" /> : 'Track'}
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      disabled={isLoading}
                      onClick={() => {
                        setUrl(result.url);
                        setMode('url');
                      }}
                    >
                      Configure
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : !isSearching && searchQuery && (
            <div className="empty-search-state">
              <p>No results found. Try a different query or use a direct URL.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ProductForm;

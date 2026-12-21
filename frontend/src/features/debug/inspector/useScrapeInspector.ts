import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiErrorMessage } from '../../../api/error';
import { useToast } from '../../../context/ToastContext';
import {
  DebugExtractResponse,
  RetailerConfig,
  SelectorDiagnosticCategory,
  SingleSelectorEvalResult,
} from '../../../types/api';
import { AdminSystemService, RetailerAdminService } from '../../admin';
import { ProductService } from '../../products/services/ProductService';
import {
  CATEGORY_TO_FIELD,
  computeConfigDiff,
  getEffectiveSelectorList,
} from './inspectorUtils';

export interface InspectorFetchOptions {
  enabled: boolean;
  useBrowserScraper: boolean;
  useProxyHttp: boolean;
  useProxyBrowser: boolean;
}

export interface RecentInspectItem {
  url: string;
  domain: string;
  timestamp: number;
}

const HISTORY_STORAGE_KEY = 'scrape_inspector_history';

export function useScrapeInspector() {
  const { showToast } = useToast();

  const [isEnabled, setIsEnabled] = useState<boolean | null>(null);
  const [input, setInput] = useState('');
  const [resolvedUrl, setResolvedUrl] = useState('');
  const [fetchOptions, setFetchOptions] = useState<InspectorFetchOptions>({
    enabled: false,
    useBrowserScraper: false,
    useProxyHttp: false,
    useProxyBrowser: false,
  });

  const [baselineConfig, setBaselineConfig] = useState<RetailerConfig | null>(null);
  const [draftChanges, setDraftChanges] = useState<Partial<RetailerConfig>>({});
  const [result, setResult] = useState<DebugExtractResponse | null>(null);
  const [debugSessionId, setDebugSessionId] = useState<string | null>(null);
  const [cachedHtml, setCachedHtml] = useState('');
  const [isFetching, setIsFetching] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [recentUrls, setRecentUrls] = useState<RecentInspectItem[]>([]);

  useEffect(() => {
    AdminSystemService.getDebugStatus()
      .then((res) => setIsEnabled(res.enabled))
      .catch(() => setIsEnabled(false));

    try {
      const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setRecentUrls(parsed);
      }
    } catch {
      // Ignore malformed local storage
    }
  }, []);

  const recordHistory = useCallback((url: string) => {
    try {
      const domain = new URL(url).hostname.replace(/^www\./, '');
      setRecentUrls((prev) => {
        const next = [
          { url, domain, timestamp: Date.now() },
          ...prev.filter((item) => item.url !== url),
        ].slice(0, 8);
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
        return next;
      });
    } catch {
      // Ignore invalid URL
    }
  }, []);

  const reEvaluateCached = useCallback(
    async (nextDraft: Partial<RetailerConfig>, targetUrl = resolvedUrl, sessionId = debugSessionId, htmlFallback = cachedHtml) => {
      if (!targetUrl || (!sessionId && !htmlFallback)) return;
      setIsEvaluating(true);
      try {
        const evalPayload = {
          url: targetUrl,
          debugSessionId: sessionId,
          html: sessionId ? undefined : htmlFallback,
          config: Object.keys(nextDraft).length > 0 ? nextDraft : undefined,
        };
        const res = await RetailerAdminService.debugEvaluate(evalPayload);
        setResult((prev) => ({
          ...res,
          debugFileUrl: res.debugFileUrl ?? prev?.debugFileUrl ?? null,
          debugSessionId: res.debugSessionId ?? prev?.debugSessionId ?? sessionId,
        }));
      } catch (err) {
        showToast(apiErrorMessage(err, 'Failed to re-evaluate cached HTML'), 'error');
      } finally {
        setIsEvaluating(false);
      }
    },
    [cachedHtml, debugSessionId, resolvedUrl, showToast]
  );

  const inspectUrl = useCallback(
    async (overrideInput?: string) => {
      const raw = (overrideInput ?? input).trim();
      if (!raw) return;

      setIsFetching(true);
      try {
        let targetUrl = raw;

        if (/^\d+$/.test(raw)) {
          const product = await ProductService.getById(Number(raw));
          if (!product?.url) {
            showToast(`Product #${raw} has no URL`, 'error');
            return;
          }
          targetUrl = product.url;
          setInput(targetUrl);
        } else if (!/^https?:\/\//i.test(targetUrl)) {
          targetUrl = `https://${targetUrl}`;
        }

        // Validate URL syntax before sending
        new URL(targetUrl);

        const fetchOverride: Partial<RetailerConfig> | undefined = fetchOptions.enabled
          ? {
              use_browser_scraper: fetchOptions.useBrowserScraper,
              use_proxy_http: fetchOptions.useProxyHttp,
              use_proxy_browser: fetchOptions.useProxyBrowser,
              use_proxy: fetchOptions.useProxyHttp || fetchOptions.useProxyBrowser,
            }
          : undefined;

        const res = (await RetailerAdminService.debugExtract(
          targetUrl,
          fetchOverride,
          'normal',
          true,
          false,
          false
        )) as DebugExtractResponse;

        setResolvedUrl(targetUrl);
        setResult(res);
        setDebugSessionId(res.debugSessionId ?? null);
        setCachedHtml(typeof res.html === 'string' ? res.html : '');
        setBaselineConfig(res.storedConfig ?? null);
        setDraftChanges({});
        recordHistory(targetUrl);
      } catch (err) {
        showToast(apiErrorMessage(err, 'Failed to inspect URL'), 'error');
      } finally {
        setIsFetching(false);
      }
    },
    [fetchOptions, input, recordHistory, showToast]
  );

  const removeSelector = useCallback(
    (category: SelectorDiagnosticCategory, selector: string) => {
      const field = CATEGORY_TO_FIELD[category];
      const current = getEffectiveSelectorList(baselineConfig, draftChanges, category);
      const nextList = current.filter((s) => s !== selector);
      const nextDraft: Partial<RetailerConfig> = {
        ...draftChanges,
        [field]: nextList,
      };
      setDraftChanges(nextDraft);
      void reEvaluateCached(nextDraft);
    },
    [baselineConfig, draftChanges, reEvaluateCached]
  );

  const addSelector = useCallback(
    (category: SelectorDiagnosticCategory, selector: string, prioritize = false) => {
      const trimmed = selector.trim();
      if (!trimmed) return;
      const field = CATEGORY_TO_FIELD[category];
      const current = getEffectiveSelectorList(baselineConfig, draftChanges, category);
      const filtered = current.filter((s) => s !== trimmed);
      const nextList = prioritize ? [trimmed, ...filtered] : [...filtered, trimmed];
      const nextDraft: Partial<RetailerConfig> = {
        ...draftChanges,
        [field]: nextList,
      };
      setDraftChanges(nextDraft);
      void reEvaluateCached(nextDraft);
    },
    [baselineConfig, draftChanges, reEvaluateCached]
  );

  const resetDraft = useCallback(() => {
    setDraftChanges({});
    void reEvaluateCached({});
  }, [reEvaluateCached]);

  const saveChanges = useCallback(async () => {
    if (!resolvedUrl) return;
    const diff = computeConfigDiff(baselineConfig, draftChanges);
    if (!diff.hasChanges) return;

    setIsSaving(true);
    try {
      const domain =
        baselineConfig?.domain ||
        result?.resolvedDomain ||
        new URL(resolvedUrl).hostname.replace(/^www\./, '').toLowerCase();

      const payload: Partial<RetailerConfig> = {
        domain,
        ...draftChanges,
      };
      if (!baselineConfig) {
        payload.active = true;
      }

      const saved = await RetailerAdminService.upsertRetailer(payload);
      setBaselineConfig(saved);
      setDraftChanges({});
      showToast(`Saved changes to ${domain}`, 'success');
      await reEvaluateCached({});
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to save retailer config'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [baselineConfig, draftChanges, reEvaluateCached, resolvedUrl, result?.resolvedDomain, showToast]);

  const testSingleSelector = useCallback(
    async (selector: string): Promise<SingleSelectorEvalResult> => {
      return RetailerAdminService.debugEvaluateSelector({
        url: resolvedUrl,
        selector,
        debugSessionId,
        html: debugSessionId ? undefined : cachedHtml,
        config: Object.keys(draftChanges).length > 0 ? draftChanges : undefined,
      });
    },
    [cachedHtml, debugSessionId, draftChanges, resolvedUrl]
  );

  const diffSummary = useMemo(
    () => computeConfigDiff(baselineConfig, draftChanges),
    [baselineConfig, draftChanges]
  );

  return {
    state: {
      isEnabled,
      input,
      setInput,
      resolvedUrl,
      fetchOptions,
      setFetchOptions,
      baselineConfig,
      draftChanges,
      diffSummary,
      result,
      cachedHtml,
      isFetching,
      isEvaluating,
      isSaving,
      recentUrls,
    },
    actions: {
      inspectUrl,
      removeSelector,
      addSelector,
      resetDraft,
      saveChanges,
      testSingleSelector,
    },
  };
}

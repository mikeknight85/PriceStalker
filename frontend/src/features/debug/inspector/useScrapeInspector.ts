import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiErrorMessage, isApiError } from '../../../api/error';
import { useToast } from '../../../context/ToastContext';
import {
  InspectFetchOverride,
  InspectResponse,
  RetailerConfig,
  SelectorDiagnosticCategory,
} from '../../../types/api';
import { AdminSystemService, RetailerAdminService } from '../../admin';
import { ProductService } from '../../products/services/ProductService';
import {
  CATEGORY_TO_FIELD,
  SelectorDraft,
  changedLists,
  computeConfigDiff,
  getEffectiveSelectorList,
  rebaseDraft,
  toSelectorChanges,
} from './inspectorUtils';

export interface RecentInspectItem {
  url: string;
  domain: string;
  timestamp: number;
}

/** What was inspected last. For a tracked product, with the option it tracks. */
type InspectTarget = Omit<Parameters<typeof RetailerAdminService.inspectPage>[0], 'fetch'>;

// The key the old debug page used, so its history carries over.
const HISTORY_STORAGE_KEY = 'debug_history';
const MAX_HISTORY = 10;

function loadHistory(): RecentInspectItem[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((i): i is RecentInspectItem => typeof i?.url === 'string' && typeof i?.domain === 'string').slice(0, MAX_HISTORY);
  } catch {
    return [];
  }
}

export function useScrapeInspector() {
  const { showToast } = useToast();

  const [isEnabled, setIsEnabled] = useState<boolean | null>(null);
  const [input, setInput] = useState('');
  const [target, setTarget] = useState<InspectTarget | null>(null);
  /** Null: fetch the way the retailer is configured. */
  const [fetchOverride, setFetchOverride] = useState<InspectFetchOverride | null>(null);

  const [baselineConfig, setBaselineConfig] = useState<RetailerConfig | null>(null);
  const [draft, setDraft] = useState<SelectorDraft>({});
  const [result, setResult] = useState<InspectResponse | null>(null);
  const [html, setHtml] = useState('');
  const [isFetching, setIsFetching] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [recentUrls, setRecentUrls] = useState<RecentInspectItem[]>(loadHistory);

  const debugSessionId = result?.debugSessionId ?? null;

  useEffect(() => {
    AdminSystemService.getDebugStatus()
      .then((res) => setIsEnabled(res.enabled))
      .catch(() => setIsEnabled(false));
  }, []);

  const recordHistory = useCallback((url: string) => {
    const domain = new URL(url).hostname.replace(/^www\./, '');
    setRecentUrls((prev) => {
      const next = [{ url, domain, timestamp: Date.now() }, ...prev.filter((item) => item.url !== url)].slice(0, MAX_HISTORY);
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage is full or blocked. The list still works until the page closes.
      }
      return next;
    });
  }, []);

  /** Repeats the extraction on the fetched page. False when that was not possible. */
  const evaluate = useCallback(async (lists: SelectorDraft): Promise<boolean> => {
    if (!debugSessionId) {
      showToast('There is no fetched page to try this on. Inspect it again.', 'error');
      return false;
    }
    setIsEvaluating(true);
    try {
      const res = await RetailerAdminService.evaluateDraft(debugSessionId, lists);
      setResult((prev) => ({
        ...res,
        debugFileUrl: prev?.debugFileUrl,
        debugSessionId: prev?.debugSessionId,
        resolvedDomain: prev?.resolvedDomain,
      }));
      return true;
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to try this on the fetched page'), 'error');
      return false;
    } finally {
      setIsEvaluating(false);
    }
  }, [debugSessionId, showToast]);

  const inspect = useCallback(async (next: InspectTarget) => {
    setIsFetching(true);
    try {
      const { html: pageHtml, ...res } = await RetailerAdminService.inspectPage({ ...next, fetch: fetchOverride ?? undefined });
      setTarget(next);
      setResult(res);
      setHtml(pageHtml ?? '');
      setBaselineConfig(res.storedConfig ?? null);
      setDraft({});
      recordHistory(next.url);
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to inspect the page'), 'error');
    } finally {
      setIsFetching(false);
    }
  }, [fetchOverride, recordHistory, showToast]);

  /** Inspects what was typed: an address, or the ID of a tracked product. */
  const inspectInput = useCallback(async (value: string) => {
    const raw = value.trim();
    if (!raw) return;

    if (/^\d+$/.test(raw)) {
      setIsFetching(true);
      let product;
      try {
        product = await ProductService.getById(Number(raw));
      } catch (err) {
        showToast(apiErrorMessage(err, `Could not load product #${raw}`), 'error');
      } finally {
        setIsFetching(false);
      }
      if (!product?.url) return;
      await inspect({
        url: product.url,
        productId: product.id,
        variant_id: product.variant_id,
        variant_options: product.variant_options,
        variant_label: product.variant_label,
      });
      return;
    }

    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!URL.canParse(url)) {
      showToast('Enter a product URL or the ID of a tracked product', 'error');
      return;
    }
    await inspect({ url });
  }, [inspect, showToast]);

  const editList = useCallback(async (category: SelectorDiagnosticCategory, edit: (list: string[]) => string[]) => {
    const list = edit(getEffectiveSelectorList(baselineConfig, draft, category));
    const next = changedLists(baselineConfig, { ...draft, [CATEGORY_TO_FIELD[category]]: list });
    // Kept only if the server could run it. A selector it refused must not be saved.
    if (await evaluate(next)) setDraft(next);
  }, [baselineConfig, draft, evaluate]);

  const removeSelector = useCallback(
    (category: SelectorDiagnosticCategory, selector: string) => editList(category, (list) => list.filter((s) => s !== selector)),
    [editList]
  );

  const addSelector = useCallback((category: SelectorDiagnosticCategory, selector: string) => {
    const trimmed = selector.trim();
    if (!trimmed) return Promise.resolve();
    return editList(category, (list) => {
      const others = list.filter((s) => s !== trimmed);
      return category === 'exclusion' ? [...others, trimmed] : [trimmed, ...others];
    });
  }, [editList]);

  const resetDraft = useCallback(async () => {
    if (await evaluate({})) setDraft({});
  }, [evaluate]);

  const saveChanges = useCallback(async () => {
    const domain = baselineConfig?.domain ?? result?.resolvedDomain;
    const changes = toSelectorChanges(baselineConfig, draft);
    if (!target || !domain || Object.keys(changes).length === 0) return;

    setIsSaving(true);
    try {
      const saved = await RetailerAdminService.saveSelectorChanges({ domain, name: result?.retailerName, changes });
      setBaselineConfig(saved);
      setDraft({});
      showToast(`Saved changes to ${domain}`, 'success');
      await evaluate({});
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to save the selectors'), 'error');
      if (isApiError(err) && err.status === 409) {
        const fresh = await RetailerAdminService.lookupRetailerByUrl(target.url).catch(() => null);
        if (fresh) {
          const rebased = rebaseDraft(baselineConfig, draft, fresh);
          setBaselineConfig(fresh);
          setDraft(rebased);
          showToast('Your changes were moved onto the current version. Check them, then save again.', 'info');
          await evaluate(rebased);
        }
      }
    } finally {
      setIsSaving(false);
    }
  }, [baselineConfig, draft, evaluate, result?.resolvedDomain, result?.retailerName, showToast, target]);

  const testSelector = useCallback((selector: string, category: SelectorDiagnosticCategory) => {
    if (!debugSessionId) return Promise.reject(new Error('There is no fetched page to try this on. Inspect it again.'));
    return RetailerAdminService.testSelector({ debugSessionId, selector, category, config: draft });
  }, [debugSessionId, draft]);

  const diff = useMemo(() => computeConfigDiff(baselineConfig, draft), [baselineConfig, draft]);

  return {
    state: {
      isEnabled, input, target, fetchOverride, baselineConfig, draft, diff, result, html, recentUrls,
      isFetching, isSaving, isBusy: isFetching || isEvaluating || isSaving,
    },
    actions: {
      setInput, setFetchOverride, inspectInput, inspect, removeSelector, addSelector, resetDraft, saveChanges, testSelector,
    },
  };
}

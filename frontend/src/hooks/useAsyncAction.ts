import { useState, useCallback } from 'react';
import { apiErrorMessage } from '../api/error';
import { useToast } from '../context/ToastContext';

interface UseAsyncActionOptions<T = unknown> {
  onSuccessMessage?: string | ((result: T) => string);
  onSuccessDetails?: string | ((result: T) => unknown);
  onErrorMessage?: string;
  onErrorFallback?: string;
  throwError?: boolean;
}

export function useAsyncAction(initialLoadingState = false) {
  const { showToast } = useToast();
  const [isLoading, setIsLoading] = useState(initialLoadingState);
  const [error, setError] = useState<string | null>(null);

  const execute = useCallback(async <T,>(
    action: () => Promise<T>,
    options?: UseAsyncActionOptions<T>
  ): Promise<T | undefined> => {
    setIsLoading(true);
    setError(null);
    try {
      const result = await action();
      if (options?.onSuccessMessage) {
        const msg = typeof options.onSuccessMessage === 'function'
          ? options.onSuccessMessage(result)
          : options.onSuccessMessage;
        if (msg) {
          const details = typeof options.onSuccessDetails === 'function'
            ? options.onSuccessDetails(result)
            : options.onSuccessDetails;
          if (details !== undefined) {
            showToast(msg, 'success', details);
          } else {
            showToast(msg, 'success');
          }
        }
      }
      return result;
    } catch (err: unknown) {
      const errorStr = apiErrorMessage(err);
      const msg = options?.onErrorMessage || options?.onErrorFallback || 'An error occurred';

      setError(options?.onErrorMessage ? `${options.onErrorMessage}: ${errorStr}` : msg);

      if (options?.onErrorMessage || options?.onErrorFallback) {
        showToast(msg, 'error', errorStr);
      }

      if (options?.throwError) {
        throw err;
      }
      return undefined;
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  return { execute, isLoading, setIsLoading, error, setError };
}

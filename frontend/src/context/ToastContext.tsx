import { createContext, useContext, useState, useCallback, ReactNode, useRef, useEffect } from 'react';

const AUTO_DISMISS_MS = 6000;
const ERROR_AUTO_DISMISS_MS = 12000;
const TIMER_TICK_MS = 100;
const MAX_VISIBLE_TOASTS = 3;
const MAX_QUEUED_TOASTS = 10;

export function selectVisibleToasts<T>(toasts: T[], maxVisible = MAX_VISIBLE_TOASTS): T[] {
  return toasts.slice(-maxVisible);
}

function hasOpenDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[role="dialog"], [aria-modal="true"], .modal-overlay'));
}

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface Toast {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
  details?: unknown;
  action?: ToastAction;
}

interface ToastContextType {
  showToast: (message: string, type?: 'success' | 'error' | 'info', details?: unknown, action?: ToastAction) => void;
  isDrawerOpen: boolean;
  setDrawerOpen: (open: boolean) => void;
}

const ToastContext = createContext<ToastContextType | null>(null);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}

export function formatToastDetails(details: unknown): string | null {
  if (details === null || details === undefined || details === '') {
    return null;
  }
  if (typeof details === 'string') {
    return details;
  }
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

export function truncateToastLabel(text: string, maxLength = 40): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.substring(0, maxLength - 3)}...`;
}

interface ToastProviderProps {
  children: ReactNode;
  resetKey?: string | number | null;
}

export function ToastProvider({ children, resetKey }: ToastProviderProps) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [isDrawerOpen, setDrawerOpen] = useState(false);
  const nextIdRef = useRef(0);
  const prevResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      setToasts([]);
      setDrawerOpen(false);
    }
  }, [resetKey]);

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'success', details?: unknown, action?: ToastAction) => {
    nextIdRef.current += 1;
    const id = Date.now() * 1000 + (nextIdRef.current % 1000);

    // Queue up to MAX_QUEUED_TOASTS; ToastContainer displays MAX_VISIBLE_TOASTS
    // at a time so background bursts aren't lost before the user returns.
    setToasts((prev) => {
      const next = [...prev, { id, message, type, details, action }];
      if (next.length <= MAX_QUEUED_TOASTS) {
        return next;
      }
      const nonErrorIdx = next.findIndex((t) => t.type !== 'error');
      const dropIdx = nonErrorIdx !== -1 ? nonErrorIdx : 0;
      return next.filter((_, idx) => idx !== dropIdx);
    });
  }, []);

  const removeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);

  const visibleToasts = selectVisibleToasts(toasts, MAX_VISIBLE_TOASTS);

  useEffect(() => {
    if (visibleToasts.length === 0 || isDrawerOpen || typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented || hasOpenDialog()) {
          return;
        }
        const newestVisible = visibleToasts[visibleToasts.length - 1];
        if (newestVisible) {
          removeToast(newestVisible.id);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [visibleToasts, isDrawerOpen, removeToast]);

  return (
    <ToastContext.Provider value={{ showToast, isDrawerOpen, setDrawerOpen }}>
      {children}
      <ToastContainer toasts={visibleToasts} onRemove={removeToast} />
    </ToastContext.Provider>
  );
}

interface ToastItemProps {
  toast: Toast;
  onRemove: (id: number) => void;
}

function ToastItem({ toast, onRemove }: ToastItemProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isTabVisible, setIsTabVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const [isWindowFocused, setIsWindowFocused] = useState(() =>
    typeof document === 'undefined' ? true : document.hasFocus()
  );
  const dismissMs = toast.type === 'error' ? ERROR_AUTO_DISMISS_MS : AUTO_DISMISS_MS;
  const [remainingMs, setRemainingMs] = useState(dismissMs);

  const formattedDetails = formatToastDetails(toast.details);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const handleVisibilityChange = () => {
      setIsTabVisible(document.visibilityState === 'visible');
    };
    const handleFocus = () => setIsWindowFocused(true);
    const handleBlur = () => setIsWindowFocused(false);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  useEffect(() => {
    if (remainingMs <= 0) {
      onRemove(toast.id);
    }
  }, [remainingMs, onRemove, toast.id]);

  // Pause auto-dismiss while the tab is hidden, window is unfocused, hovered, or
  // expanded so backgrounded scrapes aren't missed before returning.
  useEffect(() => {
    if (isHovered || isExpanded || !isTabVisible || !isWindowFocused || remainingMs <= 0) {
      return;
    }
    const interval = setInterval(() => {
      setRemainingMs((prev) => Math.max(0, prev - TIMER_TICK_MS));
    }, TIMER_TICK_MS);
    return () => clearInterval(interval);
  }, [isHovered, isExpanded, isTabVisible, isWindowFocused, remainingMs]);

  const progressPercent = Math.max(0, Math.min(100, (remainingMs / dismissMs) * 100));

  return (
    <div
      className={`toast toast-${toast.type}`}
      role={toast.type === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="toast-main">
        <div className="toast-icon">
          {toast.type === 'success' && (
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          )}
          {toast.type === 'error' && (
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          )}
          {toast.type === 'info' && (
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
          )}
        </div>
        <span className="toast-message">{toast.message}</span>
        {formattedDetails && (
          <button
            type="button"
            className="toast-details-btn"
            onClick={() => setIsExpanded((prev) => !prev)}
            aria-expanded={isExpanded}
          >
            {isExpanded ? 'Hide' : 'Details'}
          </button>
        )}
        {toast.action && (
          <button
            type="button"
            className="toast-action-btn"
            onClick={() => {
              toast.action?.onClick();
              onRemove(toast.id);
            }}
          >
            {toast.action.label}
          </button>
        )}
        <button type="button" className="toast-close" onClick={() => onRemove(toast.id)} aria-label="Close">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
      {isExpanded && formattedDetails && (
        <pre className="toast-details">{formattedDetails}</pre>
      )}
      <div
        className="toast-progress"
        style={{ width: `${progressPercent}%` }}
      />
    </div>
  );
}

interface ToastContainerProps {
  toasts: Toast[];
  onRemove: (id: number) => void;
}

function ToastContainer({ toasts, onRemove }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <>
      <style>{`
        .toast-container {
          position: fixed;
          bottom: 1.5rem;
          left: 50%;
          transform: translateX(-50%);
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 0.75rem;
          z-index: 9999;
          pointer-events: none;
        }

        .toast {
          display: flex;
          flex-direction: column;
          padding: 0.875rem 1.125rem 0.875rem 1.375rem;
          border-radius: 0.75rem;
          box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1);
          font-size: 0.9375rem;
          font-weight: 500;
          pointer-events: auto;
          animation: toast-slide-in 0.3s cubic-bezier(0.16, 1, 0.3, 1);
          max-width: 400px;
          background: var(--surface);
          border: 1px solid var(--border);
          color: var(--text);
          position: relative;
          overflow: hidden;
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
        }

        .toast-main {
          display: flex;
          align-items: center;
          gap: 0.75rem;
        }

        .toast::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0;
          bottom: 0;
          width: 4px;
        }

        .toast.toast-success::before {
          background: var(--secondary);
        }

        .toast.toast-error::before {
          background: var(--danger);
        }

        .toast.toast-info::before {
          background: var(--primary);
        }

        @keyframes toast-slide-in {
          from {
            transform: translateY(100%);
            opacity: 0;
          }
          to {
            transform: translateY(0);
            opacity: 1;
          }
        }

        .toast-icon {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 28px;
          height: 28px;
          border-radius: 50%;
          flex-shrink: 0;
        }

        .toast-success .toast-icon {
          color: var(--secondary);
          background: rgba(16, 185, 129, 0.1);
        }

        .toast-error .toast-icon {
          color: var(--danger);
          background: rgba(239, 68, 68, 0.1);
        }

        .toast-info .toast-icon {
          color: var(--primary);
          background: rgba(99, 102, 241, 0.1);
        }

        .toast-message {
          flex: 1;
          line-height: 1.4;
          word-break: break-word;
        }

        .toast-details-btn {
          background: transparent;
          color: var(--text-muted);
          border: 1px solid var(--border);
          padding: 0.25rem 0.5rem;
          border-radius: 0.375rem;
          font-size: 0.75rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.2s, color 0.2s;
          white-space: nowrap;
        }

        .toast-details-btn:hover {
          background: var(--background);
          color: var(--text);
        }

        .toast-details {
          margin: 0.625rem 0 0;
          padding: 0.5rem 0.625rem;
          background: var(--background);
          border: 1px solid var(--border);
          border-radius: 0.375rem;
          font-size: 0.75rem;
          line-height: 1.4;
          color: var(--text-muted);
          max-height: 150px;
          overflow: auto;
          white-space: pre-wrap;
          word-break: break-word;
        }

        .toast-progress {
          position: absolute;
          left: 4px;
          bottom: 0;
          height: 2px;
          transition: width 100ms linear;
          opacity: 0.65;
        }

        .toast-success .toast-progress {
          background: var(--secondary);
        }

        .toast-info .toast-progress {
          background: var(--primary);
        }

        .toast-error .toast-progress {
          background: var(--danger);
        }

        .toast-action-btn {
          background: var(--primary);
          color: white;
          border: none;
          padding: 0.375rem 0.75rem;
          border-radius: 0.375rem;
          font-size: 0.75rem;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.2s;
          white-space: nowrap;
        }

        .toast-action-btn:hover {
          background: var(--primary-dark);
        }

        .toast-close {
          background: transparent;
          border: none;
          color: var(--text-muted);
          cursor: pointer;
          padding: 0;
          width: 24px;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
          border-radius: 0.375rem;
          flex-shrink: 0;
          transition: background 0.2s, color 0.2s;
        }

        .toast-close:hover {
          background: var(--background);
          color: var(--text);
        }

        @media (max-width: 480px) {
          .toast-container {
            left: 1rem;
            right: 1rem;
            bottom: 1rem;
            transform: none;
            align-items: stretch;
          }

          .toast {
            max-width: none;
          }
        }
      `}</style>
      <div className="toast-container" aria-live="polite">
        {toasts.map((toast) => (
          <ToastItem key={toast.id} toast={toast} onRemove={onRemove} />
        ))}
      </div>
    </>
  );
}

import { describe, expect, it } from 'vitest';
import { formatToastDetails, selectVisibleToasts, truncateToastLabel } from './ToastContext';

describe('formatToastDetails', () => {
  it('returns null for empty values', () => {
    expect(formatToastDetails(null)).toBeNull();
    expect(formatToastDetails(undefined)).toBeNull();
    expect(formatToastDetails('')).toBeNull();
  });

  it('returns string details as-is', () => {
    expect(formatToastDetails('Request timed out')).toBe('Request timed out');
  });

  it('pretty-prints object details as JSON', () => {
    expect(formatToastDetails({ code: 502, retry: true })).toBe(
      JSON.stringify({ code: 502, retry: true }, null, 2),
    );
  });
});

describe('truncateToastLabel', () => {
  it('returns strings within the limit unchanged', () => {
    expect(truncateToastLabel('Short Name', 40)).toBe('Short Name');
  });

  it('truncates long strings with an ellipsis to maxLength', () => {
    const long = 'A'.repeat(50);
    const result = truncateToastLabel(long, 40);
    expect(result).toHaveLength(40);
    expect(result.endsWith('...')).toBe(true);
  });
});

describe('selectVisibleToasts', () => {
  it('returns the newest toasts when more than maxVisible exist', () => {
    const toasts = [
      { id: 1, type: 'error' },
      { id: 2, type: 'error' },
      { id: 3, type: 'error' },
      { id: 4, type: 'success' },
    ];
    expect(selectVisibleToasts(toasts, 3).map((t) => t.id)).toEqual([2, 3, 4]);
  });

  it('returns all toasts when count is within maxVisible', () => {
    const toasts = [{ id: 1 }, { id: 2 }];
    expect(selectVisibleToasts(toasts, 3).map((t) => t.id)).toEqual([1, 2]);
  });
});

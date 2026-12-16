import type { DiscoveredVariant } from '../../../../types/api';

export interface VariantSelectionValue {
  variant_options: string[] | null;
  variant_id: string | null;
  variant_label: string | null;
}

export function parseTypedOptions(raw: string): string[] | null {
  const parts = raw
    .split(/[,/|]+/)
    .map(p => p.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : null;
}

export function selectDiscoveredVariant(variant: DiscoveredVariant): VariantSelectionValue {
  if (variant.id) {
    return {
      variant_options: null,
      variant_id: variant.id,
      variant_label: variant.label || variant.id,
    };
  }
  if (Array.isArray(variant.options) && variant.options.length > 0) {
    return {
      variant_options: variant.options,
      variant_id: null,
      variant_label: variant.label || variant.options.join(' / '),
    };
  }
  return {
    variant_options: null,
    variant_id: null,
    variant_label: null,
  };
}

export function clearVariantIdOnUrlChange(
  lastDiscoveredUrl: string | null,
  currentUrl: string,
  value: VariantSelectionValue
): { shouldClearCache: boolean; nextValue: VariantSelectionValue } {
  const trimmed = currentUrl.trim();
  if (lastDiscoveredUrl !== null && lastDiscoveredUrl !== trimmed) {
    return {
      shouldClearCache: true,
      nextValue: value.variant_id
        ? {
            variant_options: value.variant_options,
            variant_id: null,
            variant_label: value.variant_options?.length ? value.variant_options.join(' / ') : null,
          }
        : value,
    };
  }
  return { shouldClearCache: false, nextValue: value };
}

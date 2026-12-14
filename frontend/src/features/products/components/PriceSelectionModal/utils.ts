export interface ModalPriceCandidate {
  price: number;
  currency: string;
  method: string;
  context?: string;
  confidence: number;
  selector?: string;
}

export const METHOD_TIERS: Record<string, number> = {
  'deal-price': 1,
  'member-price': 1,
  'pre-order-price': 1,
  'original-price': 1,
  'custom-css': 2,
  'custom-regex': 2,
  'json-ld': 3,
  'ai': 4,
  'standard-css': 4,
  'generic-css': 5,
};

export const REVIEW_REASON_COPY: Record<string, string> = {
  no_consensus: 'Our scrapers found multiple conflicting prices. Please confirm the correct price.',
  missing_currency: 'We found a price but could not determine its currency. Please confirm the price and select its currency.',
  ai_correction: 'Our AI suggested a different price from the raw layout. Please review and confirm.',
  oos_guardrail: 'This item appears to be out of stock. Please confirm the last known price.',
  manual_rescan: 'You requested a manual re-scan. Please verify the current price.',
  first_scan: 'This is the first scan for this product. Please select the correct price to track.',
  multiple_options: 'This page offers multiple product tiers or configurations. Select which one you want to track:',
};

export function getModalTitle(reviewReason: string | undefined, uniqueCandidateCount: number): string {
  if (reviewReason === 'multiple_options') return 'Select Product Option';
  return uniqueCandidateCount > 1 ? 'Multiple Prices Found' : 'Confirm Price';
}

export function prepareModalCandidates<T extends ModalPriceCandidate>(candidates: T[]): T[] {
  const sorted = [...candidates].sort((a, b) => {
    const tierA = METHOD_TIERS[a.method] ?? 99;
    const tierB = METHOD_TIERS[b.method] ?? 99;
    if (tierA !== tierB) return tierA - tierB;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.price - b.price;
  });

  const result: T[] = [];
  const seen = new Map<string, number>();

  for (const c of sorted) {
    const tier = METHOD_TIERS[c.method] ?? 99;
    const key = `${c.price.toFixed(2)}_${tier}`;
    const existingIdx = seen.get(key);

    if (existingIdx === undefined) {
      seen.set(key, result.length);
      result.push({ ...c });
    } else if (!result[existingIdx].context && c.context) {
      result[existingIdx] = { ...result[existingIdx], context: c.context };
    }
  }

  return result;
}

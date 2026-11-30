/**
 * The preference comparator used to mix criteria per pair -- comparing drift only
 * when the count difference was small -- which is not a total order. Three groups
 * (380 x5, 420 x8, 500 x11 against an anchor of 378) formed a cycle and produced
 * three different winners depending on the order candidates arrived from the DOM.
 *
 * These cases brute-force every permutation: a comparator that defines one total
 * order must return the same winner for all of them.
 */
import { describe, it, expect } from 'vitest';
import { selectPreferredCandidate } from '../../src/services/scraper/arbitrators/preference';

const mk = (price: number, n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => ({
    price, method: 'custom-css', selector: `${tag}-${i}`, confidence: 0.8, currency: 'USD',
  })) as any[];

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map(r => [x, ...r]));
}

describe('comparator defines a single total order (issue #236 cycle)', () => {
  it('picks the same winner for every input permutation', () => {
    const groups = [mk(380, 5, 'A'), mk(420, 8, 'B'), mk(500, 11, 'C')];
    const winners = new Set<number>();
    for (const perm of permutations(groups)) {
      const out: any = selectPreferredCandidate(perm.flat(), 'custom-css', 378);
      winners.add(out.selection.candidate.price);
    }
    expect([...winners]).toEqual([500]);
  });

  it('breaks an equal-count tie by proximity to the anchor, stably', () => {
    const groups = [mk(600, 4, 'X'), mk(390, 4, 'Y'), mk(900, 4, 'Z')];
    const winners = new Set<number>();
    for (const perm of permutations(groups)) {
      const out: any = selectPreferredCandidate(perm.flat(), 'custom-css', 378);
      winners.add(out.selection.candidate.price);
    }
    expect([...winners]).toEqual([390]);
  });

  it('an implausible-drift group never beats a plausible one even with a far larger count', () => {
    const groups = [mk(399, 2, 'real'), mk(19, 40, 'carousel')];
    const winners = new Set<number>();
    for (const perm of permutations(groups)) {
      const out: any = selectPreferredCandidate(perm.flat(), 'custom-css', 378);
      winners.add(out.selection.candidate.price);
    }
    expect([...winners]).toEqual([399]);
  });
});

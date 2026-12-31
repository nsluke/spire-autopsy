/**
 * evidence.test.ts — the tests that cap strength labels.
 *
 * Reference values are from R (fisher.test, two-sided) and from exact
 * enumeration, not from this implementation.
 */
import { describe, expect, it } from 'vitest';
import {
  P_MODERATE,
  P_STRONG,
  capStrength,
  chanceLabel,
  fisherTwoSided,
  permutationP,
  smallestP,
} from '../src/lib/leaks/evidence';

describe('fisherTwoSided', () => {
  it.each([
    // a, b, c, d, R's two-sided p
    [3, 1, 1, 3, 0.4857],
    [8, 2, 1, 5, 0.03497],
    [10, 28, 8, 59, 0.1036], // the demo corpus's boss-entry table
    [14, 42, 0, 14, 0.0568], // leaks.test.ts upgrade-tempo corpus
    [10, 14, 4, 42, 0.0031], // leaks.test.ts boss-entry corpus
  ])('[%i %i / %i %i] → %f', (a, b, c, d, expected) => {
    expect(fisherTwoSided(a, b, c, d)).toBeCloseTo(expected, 3);
  });

  it('is symmetric in rows and in columns', () => {
    const p = fisherTwoSided(8, 2, 1, 5);
    expect(fisherTwoSided(1, 5, 8, 2)).toBeCloseTo(p, 12);
    expect(fisherTwoSided(2, 8, 5, 1)).toBeCloseTo(p, 12);
  });

  it('returns 1 when a margin is empty — there is nothing to compare', () => {
    expect(fisherTwoSided(0, 5, 0, 5)).toBe(1); // nobody died
    expect(fisherTwoSided(5, 0, 5, 0)).toBe(1); // everybody died
    expect(fisherTwoSided(0, 0, 3, 4)).toBe(1); // one cohort is empty
  });

  it('is 1 for identical rates and never exceeds 1', () => {
    expect(fisherTwoSided(5, 5, 5, 5)).toBeCloseTo(1, 10);
    expect(fisherTwoSided(50, 50, 50, 50)).toBeLessThanOrEqual(1);
  });

  it('stays finite on tables far larger than any history', () => {
    const p = fisherTwoSided(400, 4600, 300, 4700);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(0.001);
  });
});

describe('permutationP', () => {
  it('is undefined with an empty cohort and 1 with no gap', () => {
    expect(permutationP([], [1, 2])).toBeUndefined();
    expect(permutationP([1, 2], [])).toBeUndefined();
    expect(permutationP([1, 2, 3], [3, 2, 1])).toBe(1);
  });

  it('matches exact enumeration on a tiny case', () => {
    // 3 vs 3, fully separated: 2 of the 20 splits are this extreme → 0.10.
    expect(permutationP([1, 2, 3], [7, 8, 9])).toBeCloseTo(0.1, 1);
  });

  it('is small for separated cohorts and large for interleaved ones', () => {
    const low = Array.from({ length: 12 }, (_, i) => i);
    const high = Array.from({ length: 12 }, (_, i) => i + 30);
    expect(permutationP(low, high)).toBeLessThan(P_STRONG);
    const even = Array.from({ length: 12 }, (_, i) => i * 2);
    const odd = Array.from({ length: 12 }, (_, i) => i * 2 + 1);
    expect(permutationP(even, odd)).toBeGreaterThan(0.5);
  });

  it('cannot call three runs against three significant, however far apart', () => {
    // The floor for 3 v 3 is 0.10: no gap in six runs can earn "moderate".
    expect(permutationP([0, 0, 0], [100, 100, 100])).toBeGreaterThan(P_MODERATE);
  });

  it('is deterministic and does not reorder its inputs', () => {
    const x = [1, 5, 2, 8, 3];
    const y = [4, 4, 9, 7, 6, 2];
    const first = permutationP(x, y);
    expect(permutationP(x, y)).toBe(first);
    expect(x).toEqual([1, 5, 2, 8, 3]);
    expect(y).toEqual([4, 4, 9, 7, 6, 2]);
  });

  it('is the same whichever cohort is listed first', () => {
    const x = [2, 3, 3, 4, 9, 1, 0];
    const y = [5, 6, 4, 7, 8, 6, 9, 5];
    // Same test, different random draws: equal within Monte-Carlo error.
    expect(permutationP(x, y)!).toBeCloseTo(permutationP(y, x)!, 1);
  });
});

describe('capStrength', () => {
  it('lowers a label to what the test supports', () => {
    expect(capStrength('strong', 0.2)).toBe('weak');
    expect(capStrength('strong', 0.03)).toBe('moderate');
    expect(capStrength('strong', 0.001)).toBe('strong');
    expect(capStrength('moderate', 0.2)).toBe('weak');
  });

  it('never raises one — a tiny p on a thin sample is still what the counts allow', () => {
    expect(capStrength('weak', 0.0001)).toBe('weak');
    expect(capStrength('moderate', 0.0001)).toBe('moderate');
  });

  it('uses strict thresholds: exactly 0.05 is not moderate, exactly 0.01 is not strong', () => {
    expect(capStrength('strong', P_MODERATE)).toBe('weak');
    expect(capStrength('strong', P_STRONG)).toBe('moderate');
  });

  it('treats a comparison that could not be made as supporting nothing', () => {
    expect(capStrength('strong', undefined)).toBe('weak');
  });
});

describe('smallestP', () => {
  it('pays for each comparison tried', () => {
    expect(smallestP(0.02, 0.4)).toBeCloseTo(0.04, 10);
    expect(smallestP(0.02, undefined)).toBeCloseTo(0.02, 10); // one made, one not
    expect(smallestP(0.6, 0.7)).toBe(1);
    expect(smallestP(undefined, undefined)).toBeUndefined();
  });
});

describe('chanceLabel', () => {
  it('speaks in whole odds out of 100', () => {
    expect(chanceLabel(0.1036)).toBe('a gap this size by chance: about 10 in 100');
    expect(chanceLabel(0.004)).toBe('a gap this size by chance: under 1 in 100');
    expect(chanceLabel(1)).toBe('a gap this size by chance: near certain');
    expect(chanceLabel(undefined)).toBeUndefined();
  });
});

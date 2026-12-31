/**
 * How much a gap between two cohorts is worth — the check the strength labels
 * were missing.
 *
 * Every detector used to grade its own evidence from sample COUNTS alone
 * ("20+ fights on each side → strong"). Counts say how much data there is, not
 * whether the gap in it is distinguishable from chance: on the 57-run demo
 * corpus boss-entry-hp read "strong" on a 26%-vs-12% split that a plain
 * exact test puts at about 1 in 10 to arise with no real difference.
 *
 * So each detector now also asks how often chance alone would produce a gap
 * at least this large, and that answer CAPS the label:
 *   strong   needs p < 0.01
 *   moderate needs p < 0.05
 * The count-based rules still apply underneath — a test can lower a label,
 * never raise one — and the p-value travels on the result (LeakResult.chance)
 * so the UI can print why a card says "weak".
 *
 * Two tests, matched to the two shapes of evidence the detectors have:
 *  - fisherTwoSided: a 2×2 table (died / survived × cohort A / cohort B).
 *  - permutationP:   a difference of means between two lists of per-run
 *                    numbers, with no distributional assumption — cohorts
 *                    here are as small as three runs and heavily tied.
 *
 * Limits, stated because the cap is a ceiling and not a guarantee: fights from
 * one run are not independent, so the per-fight tables overstate their own
 * sample; and a dozen detectors run on every corpus, so one "moderate" by
 * chance is expected now and then. Neither is corrected for here.
 */
import type { EvidenceStrength } from '../types';

export const P_STRONG = 0.01;
export const P_MODERATE = 0.05;

const logFactorialCache: number[] = [0, 0];
function logFactorial(n: number): number {
  for (let i = logFactorialCache.length; i <= n; i += 1) {
    logFactorialCache[i] = logFactorialCache[i - 1] + Math.log(i);
  }
  return logFactorialCache[n];
}

/**
 * Fisher's exact test, two-sided, for the table
 *     [ a  b ]      e.g. low-HP entries:     died a, survived b
 *     [ c  d ]           healthy entries:    died c, survived d
 * Returns the probability of a table at least as unlikely as this one when the
 * two rows share one underlying rate. 1 for a degenerate table.
 */
export function fisherTwoSided(a: number, b: number, c: number, d: number): number {
  const cells = [a, b, c, d].map((v) => Math.max(0, Math.round(v)));
  const [a0, b0, c0, d0] = cells;
  const row1 = a0 + b0;
  const row2 = c0 + d0;
  const col1 = a0 + c0;
  const n = row1 + row2;
  if (row1 === 0 || row2 === 0 || col1 === 0 || col1 === n) return 1;

  const constant = logFactorial(row1) + logFactorial(row2) + logFactorial(col1) + logFactorial(n - col1) - logFactorial(n);
  const probability = (x: number): number =>
    Math.exp(
      constant - logFactorial(x) - logFactorial(row1 - x) - logFactorial(col1 - x) - logFactorial(row2 - col1 + x),
    );

  const observed = probability(a0);
  let total = 0;
  for (let x = Math.max(0, col1 - row2); x <= Math.min(row1, col1); x += 1) {
    const p = probability(x);
    // The tolerance keeps tables exactly as likely as the observed one in the
    // tail despite floating-point noise.
    if (p <= observed * (1 + 1e-9)) total += p;
  }
  return Math.min(1, total);
}

/** Small fast PRNG (mulberry32). Seeded, so the same corpus always gets the same p. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Total shuffled elements per test — bounds the cost on a very large history. */
const PERMUTATION_BUDGET = 400_000;
const MAX_PERMUTATIONS = 4000;
const MIN_PERMUTATIONS = 200;

/**
 * Two-sided permutation test on the difference of means. Returns the share of
 * random relabelings whose gap is at least as large as the observed one,
 * with the usual +1 correction so the answer is never exactly 0. Undefined
 * when either list is empty.
 *
 * Deterministic: the shuffle is seeded from the list sizes, so a card's label
 * never flickers between two renders of the same history.
 */
export function permutationP(x: readonly number[], y: readonly number[]): number | undefined {
  if (x.length === 0 || y.length === 0) return undefined;
  const pooled = [...x, ...y];
  const n = pooled.length;
  const total = pooled.reduce((sum, v) => sum + v, 0);
  const sumX = x.reduce((sum, v) => sum + v, 0);
  const gapOf = (s: number): number => Math.abs(s / x.length - (total - s) / y.length);
  const observed = gapOf(sumX);
  if (observed === 0) return 1;

  const iterations = Math.max(MIN_PERMUTATIONS, Math.min(MAX_PERMUTATIONS, Math.floor(PERMUTATION_BUDGET / n)));
  const random = seeded(0x51a7e + x.length * 7919 + y.length);
  let atLeast = 0;
  for (let i = 0; i < iterations; i += 1) {
    // Partial Fisher–Yates: only the first x.length slots need to be drawn.
    let s = 0;
    for (let k = 0; k < x.length; k += 1) {
      const j = k + Math.floor(random() * (n - k));
      const picked = pooled[j];
      pooled[j] = pooled[k];
      pooled[k] = picked;
      s += picked;
    }
    if (gapOf(s) >= observed - 1e-12) atLeast += 1;
  }
  return (atLeast + 1) / (iterations + 1);
}

/**
 * The combined p for a card resting on several independent-ish comparisons:
 * the smallest, multiplied by how many were tried (Bonferroni). Undefined
 * entries are comparisons that could not be made and are ignored.
 */
export function smallestP(...ps: (number | undefined)[]): number | undefined {
  const made = ps.filter((p): p is number => p !== undefined);
  if (made.length === 0) return undefined;
  return Math.min(1, Math.min(...made) * made.length);
}

const ORDER: EvidenceStrength[] = ['weak', 'moderate', 'strong'];

/**
 * Lower a count-based label to what the test supports. An undefined p means no
 * comparison was possible, which supports nothing beyond 'weak'.
 */
export function capStrength(strength: EvidenceStrength, p: number | undefined): EvidenceStrength {
  const ceiling: EvidenceStrength = p === undefined ? 'weak' : p < P_STRONG ? 'strong' : p < P_MODERATE ? 'moderate' : 'weak';
  return ORDER[Math.min(ORDER.indexOf(strength), ORDER.indexOf(ceiling))];
}

/**
 * LeakResult.chance as words, printed beside the strength label. Whole numbers
 * out of 100 — a player reads odds, not p-values.
 */
export function chanceLabel(p: number | undefined): string | undefined {
  if (p === undefined) return undefined;
  const per100 = Math.round(p * 100);
  const odds = per100 < 1 ? 'under 1 in 100' : per100 >= 100 ? 'near certain' : `about ${per100} in 100`;
  return `a gap this size by chance: ${odds}`;
}

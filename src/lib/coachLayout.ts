/**
 * Where every detector result lands on the Coach page — pure, so the two
 * states that used to go wrong can be tested without a DOM:
 *
 *  - EMPTY STATE. "No glaring leak" is a verdict, and it used to print
 *    whenever there were no cards — including for a player with five runs,
 *    when not one detector had been able to run. An empty board now says
 *    which of four things it is (see CoachEmptyState).
 *
 *  - STRANDED DRILL. One drill is active at a time, and its only Clear button
 *    lived on the drilled leak's card. When that card left the board — the
 *    habit got fixed, the player demoted it, the check locked — the drill
 *    stayed active with no way to end it and every other drill blocked. The
 *    layout reports that case so the view can render the drill on its own.
 */
import type { LeakResult } from './types';

export const MAX_LEAK_CARDS = 3;

/**
 * Why the board has no cards:
 *  - 'too-early':   no leak check has enough runs to speak — not a verdict
 *  - 'some-locked': the checks that could run found nothing; others still can't
 *  - 'all-demoted': leaks were found, and the player demoted every one
 *  - 'clear':       every leak check ran and found nothing
 */
export type CoachEmptyState = 'too-early' | 'some-locked' | 'all-demoted' | 'clear';

/** Why the active drill's card is not on the board. */
export type StrandedDrillReason = 'healthy' | 'demoted' | 'locked' | 'retired';

export interface CoachLayout {
  /** every undemoted leak-tier problem, ranked, the active drill's pinned first */
  rankedLeaks: LeakResult[];
  /** the first MAX_LEAK_CARDS of rankedLeaks */
  cards: LeakResult[];
  /** overflow leaks, observations, then clean bills of health */
  drawerItems: LeakResult[];
  /** not enough data to run */
  locked: LeakResult[];
  /** demoted by the player */
  demoted: LeakResult[];
  /** leak-tier checks that had enough data to run / that did not */
  leakChecksRun: number;
  leakChecksLocked: number;
  /** set exactly when cards is empty */
  emptyState?: CoachEmptyState;
  /** set when a drill is active and no card on the board can clear it */
  strandedDrill?: StrandedDrillReason;
}

export function layoutCoach(leaks: LeakResult[], dismissedIds: readonly string[], activeDrillLeakId?: string): CoachLayout {
  const dismissed = new Set(dismissedIds);
  const applicable = leaks.filter((l) => l.applicable);
  const locked = leaks.filter((l) => !l.applicable);
  // Healthy = the detector ran and found nothing to fix. Never a leak card,
  // never "locked" — it reads as a clean bill of health in the drawer.
  const healthy = applicable.filter((l) => l.healthy && !dismissed.has(l.id));
  const demoted = applicable.filter((l) => dismissed.has(l.id));
  const active = applicable.filter((l) => !dismissed.has(l.id) && !l.healthy);
  const rankedLeaks = active.filter((l) => l.tier === 'leak').sort((a, b) => b.expectedWinsLost - a.expectedWinsLost);

  // The active drill's leak is pinned: a new pattern can't displace the thing
  // the player is mid-way through practicing.
  if (activeDrillLeakId) {
    const i = rankedLeaks.findIndex((l) => l.id === activeDrillLeakId);
    if (i > 0) rankedLeaks.unshift(rankedLeaks.splice(i, 1)[0]);
  }

  const cards = rankedLeaks.slice(0, MAX_LEAK_CARDS);
  const drawerItems = [
    ...rankedLeaks.slice(MAX_LEAK_CARDS),
    ...active.filter((l) => l.tier === 'observation'),
    ...healthy,
  ];

  const leakTier = leaks.filter((l) => l.tier === 'leak');
  const leakChecksRun = leakTier.filter((l) => l.applicable).length;
  const leakChecksLocked = leakTier.length - leakChecksRun;

  let emptyState: CoachEmptyState | undefined;
  if (cards.length === 0) {
    if (leakChecksRun === 0) emptyState = 'too-early';
    else if (demoted.some((l) => l.tier === 'leak' && !l.healthy)) emptyState = 'all-demoted';
    else if (leakChecksLocked > 0) emptyState = 'some-locked';
    else emptyState = 'clear';
  }

  let strandedDrill: StrandedDrillReason | undefined;
  if (activeDrillLeakId && !cards.some((l) => l.id === activeDrillLeakId)) {
    const leak = leaks.find((l) => l.id === activeDrillLeakId);
    if (!leak) strandedDrill = 'retired';
    else if (!leak.applicable) strandedDrill = 'locked';
    else if (dismissed.has(leak.id)) strandedDrill = 'demoted';
    else if (leak.healthy) strandedDrill = 'healthy';
    // Applicable, undemoted, unhealthy and still not a card: an
    // observation-tier result, which never gets a card of its own.
    else strandedDrill = 'retired';
  }

  return { rankedLeaks, cards, drawerItems, locked, demoted, leakChecksRun, leakChecksLocked, emptyState, strandedDrill };
}

/** The empty board's one line. Curt on the surface; the locked list below carries the detail. */
export function emptyStateLine(layout: CoachLayout): string {
  const run = layout.leakChecksRun;
  const waiting = layout.leakChecksLocked;
  switch (layout.emptyState) {
    case 'too-early':
      return 'Too early to call. None of the leak checks has enough finished runs yet — what each one needs is listed below.';
    case 'some-locked':
      return `Nothing found in the ${run} leak ${run === 1 ? 'check' : 'checks'} that could run. ${waiting} more ${waiting === 1 ? 'is' : 'are'} waiting on runs — listed below.`;
    case 'all-demoted':
      return 'Nothing left on the board — every leak found is one you demoted. They are in the drawer below if you want one back.';
    default:
      return 'No glaring leak. Nothing in your runs reads like a habit costing you wins. Keep climbing — the coach speaks when the evidence does.';
  }
}

/** One sentence on why the drill is standing alone, and what clearing it does. */
export function strandedDrillLine(reason: StrandedDrillReason): string {
  switch (reason) {
    case 'healthy':
      return 'This habit no longer reads as a leak, so its card left the board. Clear the drill to start another.';
    case 'demoted':
      return 'You demoted this leak, so its card left the board. Clear the drill to start another, or restore the card below.';
    case 'locked':
      return 'This check cannot run on your current history. Clear the drill to start another.';
    default:
      return 'This drill no longer has a card on the board. Clear it to start another.';
  }
}

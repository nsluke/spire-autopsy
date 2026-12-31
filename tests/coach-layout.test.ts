/**
 * coach-layout.test.ts — where detector results land on the Coach page.
 *
 * Covers the two states that used to be wrong: an empty board that claimed
 * "No glaring leak" before any detector could run, and an active drill whose
 * card had left the board, leaving it impossible to clear.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emptyStateLine, layoutCoach, MAX_LEAK_CARDS, strandedDrillLine } from '../src/lib/coachLayout';
import { detectLeaks } from '../src/lib/leaks';
import { normalizeRun } from '../src/lib/normalize';
import type { LeakResult, NormalizedRun } from '../src/lib/types';

function result(id: string, over: Partial<LeakResult> = {}): LeakResult {
  return {
    id,
    tier: 'leak',
    title: id,
    body: `${id} body.`,
    receiptLines: [],
    runReceipts: [],
    strength: 'weak',
    expectedWinsLost: 1,
    applicable: true,
    ...over,
  };
}
const locked = (id: string, over: Partial<LeakResult> = {}) => result(id, { applicable: false, expectedWinsLost: 0, ...over });
const healthy = (id: string, over: Partial<LeakResult> = {}) => result(id, { healthy: true, expectedWinsLost: 0, ...over });

function fixture(name: string): NormalizedRun {
  const path = fileURLToPath(new URL(`./fixtures/${name}.run`, import.meta.url));
  return normalizeRun(JSON.parse(readFileSync(path, 'utf8')), `${name}.run`);
}

describe('empty board', () => {
  it("is 'too-early', not a clean bill of health, on a real corpus under every gate", () => {
    const runs = ['1779248265', '1776190046', '1785858459', '1774194024', '1778212793'].map(fixture);
    const leaks = detectLeaks(runs);
    // Precondition: this is the cold-start case — nothing has been able to run.
    expect(leaks.every((l) => !l.applicable)).toBe(true);
    const layout = layoutCoach(leaks, []);
    expect(layout.cards).toEqual([]);
    expect(layout.emptyState).toBe('too-early');
    expect(layout.leakChecksRun).toBe(0);
    expect(emptyStateLine(layout)).toMatch(/^Too early to call/);
    expect(emptyStateLine(layout)).not.toMatch(/No glaring leak/);
  });

  it("is 'too-early' while only observations have unlocked", () => {
    const layout = layoutCoach([locked('a'), locked('b'), result('obs', { tier: 'observation' })], []);
    expect(layout.emptyState).toBe('too-early');
    expect(layout.drawerItems.map((l) => l.id)).toEqual(['obs']);
  });

  it("is 'some-locked' when the checks that ran were clean and others are waiting", () => {
    const layout = layoutCoach([healthy('a'), healthy('b'), locked('c')], []);
    expect(layout.emptyState).toBe('some-locked');
    expect(emptyStateLine(layout)).toBe(
      'Nothing found in the 2 leak checks that could run. 1 more is waiting on runs — listed below.',
    );
  });

  it("is 'clear' only when every leak check ran and found nothing", () => {
    const layout = layoutCoach([healthy('a'), healthy('b'), locked('obs', { tier: 'observation' })], []);
    expect(layout.emptyState).toBe('clear');
    expect(emptyStateLine(layout)).toMatch(/^No glaring leak/);
  });

  it("is 'all-demoted' when the player vetoed every leak that fired", () => {
    const layout = layoutCoach([result('a'), result('b'), healthy('c')], ['a', 'b']);
    expect(layout.cards).toEqual([]);
    expect(layout.emptyState).toBe('all-demoted');
    expect(layout.demoted.map((l) => l.id)).toEqual(['a', 'b']);
  });

  it('demoting a healthy result does not count as demoting a leak', () => {
    expect(layoutCoach([healthy('a'), healthy('b')], ['a']).emptyState).toBe('clear');
  });

  it('is unset whenever there is a card', () => {
    expect(layoutCoach([result('a'), locked('b')], []).emptyState).toBeUndefined();
  });
});

describe('ranking and the drawer', () => {
  const leaks = [
    result('low', { expectedWinsLost: 1 }),
    result('top', { expectedWinsLost: 9 }),
    result('mid', { expectedWinsLost: 5 }),
    result('fourth', { expectedWinsLost: 0.5 }),
    result('obs', { tier: 'observation', expectedWinsLost: 99 }),
    healthy('fine'),
    locked('later'),
  ];

  it('shows the top three leaks by score; overflow, observations and healthy go to the drawer', () => {
    const layout = layoutCoach(leaks, []);
    expect(layout.cards.map((l) => l.id)).toEqual(['top', 'mid', 'low']);
    expect(layout.cards).toHaveLength(MAX_LEAK_CARDS);
    expect(layout.drawerItems.map((l) => l.id)).toEqual(['fourth', 'obs', 'fine']);
    expect(layout.locked.map((l) => l.id)).toEqual(['later']);
  });

  it("pins the active drill's leak first even when it ranks fourth", () => {
    const layout = layoutCoach(leaks, [], 'fourth');
    expect(layout.cards.map((l) => l.id)).toEqual(['fourth', 'top', 'mid']);
    expect(layout.strandedDrill).toBeUndefined();
  });
});

describe('stranded drill', () => {
  it('is unset with no drill, and when the drilled leak has a card', () => {
    expect(layoutCoach([result('a')], []).strandedDrill).toBeUndefined();
    expect(layoutCoach([result('a')], [], 'a').strandedDrill).toBeUndefined();
  });

  it("is 'healthy' when the habit got fixed — the success case that used to lock every drill", () => {
    const layout = layoutCoach([healthy('a'), result('b')], [], 'a');
    expect(layout.strandedDrill).toBe('healthy');
    expect(layout.cards.map((l) => l.id)).toEqual(['b']);
  });

  it("is 'demoted' when the player demoted the drilled leak", () => {
    expect(layoutCoach([result('a'), result('b')], ['a'], 'a').strandedDrill).toBe('demoted');
  });

  it("is 'locked' when the check can no longer run", () => {
    expect(layoutCoach([locked('a'), result('b')], [], 'a').strandedDrill).toBe('locked');
  });

  it("is 'retired' when no detector carries that id, or it is an observation with no card", () => {
    expect(layoutCoach([result('b')], [], 'gone').strandedDrill).toBe('retired');
    expect(layoutCoach([result('obs', { tier: 'observation' })], [], 'obs').strandedDrill).toBe('retired');
  });

  it('explains each reason and always says how to get unstuck', () => {
    for (const reason of ['healthy', 'demoted', 'locked', 'retired'] as const) {
      expect(strandedDrillLine(reason)).toMatch(/Clear (the drill|it) to start another/);
    }
    expect(strandedDrillLine('demoted')).toMatch(/restore the card/);
  });
});

/**
 * Detector — potion-hoarding (tier 'leak'; promoted from observation, Aug 2026).
 *
 * Thesis (Gannon, Baalorlord, and every death screen ever): a potion in the
 * belt when the run ends is a card you never played. Potions are the cheapest
 * insurance in the game and the only resource that expires worthless.
 *
 * What the data CAN say, and nothing more:
 *  - the belt entering the run's LAST node is exact: player.potions is the
 *    end-of-run belt, and the last node's own gains/uses/discards reverse it.
 *    For a loss that node is the death fight.
 * What it CANNOT say: the belt at any earlier fight. Rebuilding it forward
 * from potion_choices + bought_potions disagrees with the recorded end belt on
 * 3 of the 6 reference runs (slot overflow and event costs are not logged), so
 * this detector never claims to know what you were holding at floor 12.
 *
 * ONE piece of evidence: HOARDING DEATHS — runs that entered the ELITE OR BOSS
 * fight that killed them holding 2+ potions and threw none. Both sides of that
 * fraction are restricted to elite/boss deaths — a player who died in a hallway
 * with a full belt must not sit in the denominator of a count that excluded him.
 *
 * WHAT WAS REMOVED, and why. This detector also used to compare the share of
 * elite/boss fights that got a potion in wins against losses, and ranked on
 * the win rate of runs that "armed" most hard fights. Tested on 20,897 solo
 * community runs (Spire Codex bulk export, three patches, Dec 2026), both
 * point the wrong way: among runs that reached act 3, the ones that threw a
 * potion in most hard fights LOST more often (44% against 28%), and per fight
 * the death rate is about the same with a potion as without (act-1 boss: 19%
 * against 17%). Players reach for the belt when a fight is already going
 * badly, so a thrown potion marks a hard fight more than it marks a habit.
 * This log cannot show a potion helping, and the card no longer pretends to.
 * For scale: 5.7% of elite/boss deaths in that data are hoarding deaths — the
 * 25% bar below is far from where a typical player sits.
 */
import { displayName } from '../idFormat';
import { deathNode, hasRoom } from '../normalize';
import type { EvidenceStrength, LeakResult, NodeVisit, NormalizedRun } from '../types';
import { healthyResult, mostRecent, notYetApplicable, pctLabel, rankScore, runTag } from './helpers';

const ID = 'potion-hoarding';
const TITLE = 'Potions saved for a day that never came';
const MIN_COMPLETED = 20;

/** A belt this full makes "threw none" a choice rather than an empty pocket. */
export const HELD_BAR = 2;
/** Share of elite/boss deaths that must be hoarding deaths before this is a habit. */
const HOARD_SHARE = 0.25;
/** Elite/boss deaths needed before a share of them means anything. */
const MIN_HARD_DEATHS = 5;
/**
 * The ranking's rate delta. A hoarding death is a lost run, but nothing in the
 * log says how many of them an opened belt would have saved, so this is the
 * same flat, admitted guess gold-at-death uses for "a resource that never
 * showed up to the fight" — never a measured gap.
 */
const ASSUMED_SAVE_RATE = 0.1;

/** Elite and boss nodes — the fights worth spending a potion on. */
export function hardFights(run: NormalizedRun): NodeVisit[] {
  return run.nodes.filter((n) => hasRoom(n, 'elite') || hasRoom(n, 'boss'));
}

/**
 * Potions held ENTERING the run's last node — the one fight where the belt is
 * exactly known (end belt, with that node's own gains and uses reversed).
 */
export function beltAtLastFight(run: NormalizedRun): number {
  const last = run.nodes[run.nodes.length - 1];
  if (!last) return 0;
  const s = last.stats;
  const acquired = s.potionChoices.filter((c) => c.wasPicked).length + s.boughtPotions.length;
  return Math.max(0, run.player.potions.length + s.potionsUsed.length + s.potionsDiscarded.length - acquired);
}

/** True when the run ended in an elite or boss fight — the cohort this card judges. */
export function diedInHardFight(run: NormalizedRun): boolean {
  const death = deathNode(run);
  return death !== undefined && (hasRoom(death, 'elite') || hasRoom(death, 'boss'));
}

/** A death in an elite/boss fight entered holding 2+ potions, none thrown. */
export function isHoardingDeath(run: NormalizedRun): boolean {
  const death = deathNode(run);
  if (!death) return false;
  if (!hasRoom(death, 'elite') && !hasRoom(death, 'boss')) return false;
  return death.stats.potionsUsed.length === 0 && beltAtLastFight(run) >= HELD_BAR;
}

export function potionHoarding(completed: NormalizedRun[]): LeakResult {
  if (completed.length < MIN_COMPLETED) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      `This check counts the elite and boss deaths that ended with ${HELD_BAR}+ potions still in the belt. It needs at least ${MIN_COMPLETED} finished runs and you have ${completed.length}.`,
    );
  }

  // Numerator and denominator both restricted to elite/boss deaths: a hallway
  // death is not judged by this evidence, so it is not counted against it either.
  const deaths = completed.filter(diedInHardFight);
  if (deaths.length < MIN_HARD_DEATHS) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      `This check needs at least ${MIN_HARD_DEATHS} runs that ended in an elite or boss fight, and your history has ${deaths.length}.`,
    );
  }

  const hoardDeaths = deaths.filter(isHoardingDeath);
  const hoardShare = hoardDeaths.length / deaths.length;

  // Descriptive only, and deliberately not split by outcome — see the header.
  const fights = completed.flatMap(hardFights);
  const armed = fights.filter((n) => n.stats.potionsUsed.length > 0).length;
  const rateLines = [
    `elite/boss deaths that entered the killing fight holding ${HELD_BAR}+ potions and threw none: ${hoardDeaths.length}/${deaths.length}`,
    `elite/boss fights that got a potion: ${armed}/${fights.length} (${pctLabel(fights.length ? armed / fights.length : 0)})`,
  ];

  if (hoardShare < HOARD_SHARE) {
    return healthyResult(
      ID,
      'leak',
      TITLE,
      hoardDeaths.length === 0
        ? `None of your ${deaths.length} elite or boss deaths ended with ${HELD_BAR}+ potions unthrown. The belt gets opened when it matters. Nothing to fix.`
        : `Only ${hoardDeaths.length} of your ${deaths.length} elite or boss deaths ended with ${HELD_BAR}+ potions unthrown. The belt gets opened when it matters. Nothing to fix.`,
      rateLines,
    );
  }

  // A share of deaths, not a gap between two cohorts: there is no comparison
  // to test, so the label rests on the count alone and never reaches 'strong'.
  const strength: EvidenceStrength = hoardShare >= 0.4 && deaths.length >= 20 ? 'moderate' : 'weak';

  const runReceipts = mostRecent(hoardDeaths, (r) => r.startTime, 5).map((r) => {
    const killerId = r.killedByEncounter ?? r.killedByEvent;
    const killer = displayName(killerId);
    const held = beltAtLastFight(r);
    return {
      runId: r.id,
      label: `${runTag(r)} · died ${killer ? `to ${killer} ` : ''}holding ${held} ${held === 1 ? 'potion' : 'potions'}, none thrown`,
      enemyIds: killerId ? [killerId] : undefined,
    };
  });

  return {
    id: ID,
    tier: 'leak',
    title: TITLE,
    body: `${hoardDeaths.length} of your ${deaths.length} elite or boss deaths (${pctLabel(hoardShare)}) entered the fight that killed you holding ${HELD_BAR}+ potions and threw none. A potion kept for a perfect moment is a card you never played; the fight that ends the run is the moment.`,
    receiptLines: rateLines,
    runReceipts,
    confoundNote:
      'Only the belt at the final fight is measured exactly; earlier fights are not. This card counts deaths where the belt was never opened — it does not claim a thrown potion would have won the fight, which this log cannot show.',
    drill: {
      title: 'Throw them at the boss',
      body: `Next 5 runs: never die with the belt shut. Reaching the fight that ends a run with ${HELD_BAR}+ potions unthrown counts as a miss.`,
    },
    strength,
    expectedWinsLost: rankScore(hoardDeaths.length / completed.length, ASSUMED_SAVE_RATE, strength),
    applicable: true,
  };
}

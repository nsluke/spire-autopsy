/**
 * Detector — act-1 damage drafting (tier 'leak').
 *
 * Pro consensus (Caleb Gannon "Why You Lose in STS2"; Jorbs' Five Principles;
 * Baalorlord; STS2Guides): act 1 wants raw damage first — enough to get
 * through the first elite. We can't see damage dealt, so the honest proxy is
 * HOW MANY ATTACK CARDS entered your deck before your first act-1 elite fight
 * (card types via the bundled metadata pack).
 *
 * WHAT IT IS JUDGED AGAINST — and why that changed. This detector used to
 * compare the attack count in runs you WON against runs you LOST. Tested on
 * 20,897 solo community runs (Spire Codex bulk export, three patches, Dec
 * 2026), that scoreboard points the other way: run win rate falls steadily
 * from 30% at 0 early attacks to 16% at 5+, at every ascension bracket and
 * whenever the elite was fought. The same data supports the narrower claim
 * the rule actually makes:
 *   - first elite met with under 3 attacks ended the run 10.7% of the time,
 *     with 3 or more 7.3% (like-for-like by character and ascension);
 *   - turns to clear it fall from 6.8 (0 attacks) to 5.2 (4+), and HP lost in
 *     the fight from 33% of max to 28%.
 * So the outcome is now the fight the rule is about: did the first act-1 elite
 * end the run. Cohorts are first-elite FIGHTS either side of the bar, the same
 * per-fight shape bossEntry.ts and upgradeTempo.ts use. The card says nothing
 * about winning the run, because the evidence does not.
 *
 * "Entered your deck" counts BOTH picked card rewards (cardChoices) and cards
 * gained from shops/events (cardsGained) — an attack bought in an act-1 shop
 * is real damage the player drafted, and a receipt claiming "0 attacks" that
 * the player can falsify from memory is lethal for a receipts coach.
 *
 * cardsGained is in fact a SUPERSET of the picks: in all six reference runs
 * every picked reward is also logged as a gain at the same node (the gain
 * carries no floor_added_to_deck, the pick carries the node's floor). The
 * union is therefore deduped by id + floor added, which collapses those pairs
 * to one card and also absorbs the log's re-add entries (a card bouncing back
 * into the deck is logged as a gain carrying its ORIGINAL floor).
 */
import { cardType, metadataCoverage } from '../cards';
import { displayName } from '../idFormat';
import { deathNode } from '../normalize';
import type { CardRef, EvidenceStrength, LeakResult, NormalizedRun } from '../types';
import { capStrength, fisherTwoSided } from './evidence';
import { healthyResult, mean1, mostRecent, n1, notYetApplicable, pctLabel, rankScore, runTag } from './helpers';

const ID = 'damage-drafting';
const TITLE = 'Act 1 wants damage first';
const MIN_COMPLETED = 20;
/**
 * The bar. Was 2, which counting only picked rewards made nearly automatic;
 * with shop/event gains now counted too, 3 is the honest translation of
 * Gannon's "~100 damage in 3 turns" benchmark. In the community data the
 * first-elite death rate flattens from here up (8.5% at 2, 7.5% at 3, 7% at 4+).
 */
export const ATTACK_TARGET = 3;

/** Fights a cohort needs before its average turns / HP lost are worth printing. */
const MIN_COHORT = 3;

export interface DraftProfile {
  run: NormalizedRun;
  attacksBeforeElite: number;
  firstEliteFloor: number;
  earlyPowerPicks: number; // powers among the first 3 picks of the run
  /** the elite encounter met first; absent when the room logged no model id */
  eliteId?: string;
  /** the run ended at that elite node */
  diedAtElite: boolean;
  /** turns the elite room logged; 0 when not recorded */
  eliteTurns: number;
  /** HP lost at the elite node as a 0..1 share of max HP; undefined without a max */
  eliteHpLost?: number;
}

/** Attack cards that entered the deck (picks + shop/event gains) before the first act-1 elite. */
export function draftProfile(run: NormalizedRun): DraftProfile | undefined {
  const firstElite = run.nodes.find((n) => n.act === 1 && n.rooms.some((r) => r.roomType === 'elite'));
  if (!firstElite) return undefined;
  let attacks = 0;
  let picks = 0;
  let earlyPowers = 0;
  const counted = new Set<string>();
  const countAttack = (card: CardRef, floor: number) => {
    if (cardType(card.id) !== 'attack') return;
    const key = `${card.id}|${card.floorAdded ?? floor}`;
    if (counted.has(key)) return;
    counted.add(key);
    attacks += 1;
  };
  for (const node of run.nodes) {
    if (node.act !== 1) break;
    for (const choice of node.stats.cardChoices) {
      if (!choice.wasPicked) continue;
      picks += 1;
      if (picks <= 3 && cardType(choice.card.id) === 'power') earlyPowers += 1;
      if (node.floor < firstElite.floor) countAttack(choice.card, node.floor);
    }
    if (node.floor < firstElite.floor) {
      for (const gained of node.stats.cardsGained) countAttack(gained, node.floor);
    }
  }
  const eliteRoom = firstElite.rooms.find((r) => r.roomType === 'elite');
  return {
    run,
    attacksBeforeElite: attacks,
    firstEliteFloor: firstElite.floor,
    earlyPowerPicks: earlyPowers,
    eliteId: eliteRoom?.modelId,
    diedAtElite: deathNode(run) === firstElite,
    eliteTurns: eliteRoom?.turnsTaken ?? 0,
    eliteHpLost: firstElite.stats.maxHp > 0 ? firstElite.stats.damageTaken / firstElite.stats.maxHp : undefined,
  };
}

/** First act-1 elite fights either side of the attack bar, and how many ended the run. */
export interface FirstEliteSplit {
  profiles: DraftProfile[];
  /** met with under ATTACK_TARGET attacks added */
  light: DraftProfile[];
  /** met with ATTACK_TARGET or more */
  ready: DraftProfile[];
  lightDeaths: number;
  readyDeaths: number;
  /** share of light fights that ended the run; 0 when there are none */
  lightRate: number;
  readyRate: number;
  /** Fisher exact, two-sided, on deaths either side of the bar */
  p: number;
}

/**
 * The one comparison the community data supports for early attacks: did the
 * first act-1 elite end the run, under the bar against at it. Shared by this
 * card and the elite-appetite note so the two can never quote different numbers.
 */
export function firstEliteSplit(completed: NormalizedRun[]): FirstEliteSplit {
  const profiles = completed.map(draftProfile).filter((p): p is DraftProfile => p !== undefined);
  const light = profiles.filter((p) => p.attacksBeforeElite < ATTACK_TARGET);
  const ready = profiles.filter((p) => p.attacksBeforeElite >= ATTACK_TARGET);
  const lightDeaths = light.filter((p) => p.diedAtElite).length;
  const readyDeaths = ready.filter((p) => p.diedAtElite).length;
  return {
    profiles,
    light,
    ready,
    lightDeaths,
    readyDeaths,
    lightRate: light.length ? lightDeaths / light.length : 0,
    readyRate: ready.length ? readyDeaths / ready.length : 0,
    p: fisherTwoSided(lightDeaths, light.length - lightDeaths, readyDeaths, ready.length - readyDeaths),
  };
}

export function damageDraftingLeak(completed: NormalizedRun[]): LeakResult {
  if (completed.length < MIN_COMPLETED) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      `Checks whether the first act-1 elite ends more of your runs when you reach it light on attacks. Unlocks at ${MIN_COMPLETED} finished runs (you have ${completed.length}).`,
    );
  }

  const { profiles, light, ready, lightDeaths, readyDeaths, lightRate, readyRate, p } = firstEliteSplit(completed);

  // A player who is never light isn't a data gap — with a real fight count
  // that's the habit working, and it gets credited, not filed as "locked".
  if (light.length === 0 && profiles.length >= 20) {
    return healthyResult(
      ID,
      'leak',
      TITLE,
      `All ${profiles.length} of your first act-1 elites were met with ${ATTACK_TARGET}+ attacks already added. Nothing to fix.`,
      [`first act-1 elites met with ${ATTACK_TARGET}+ attacks added: ${profiles.length}/${profiles.length}`],
    );
  }
  if (light.length === 0 || ready.length === 0) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      `Comparing first-elite fights needs some met with under ${ATTACK_TARGET} attacks added and some with ${ATTACK_TARGET} or more. So far your history only has one side.`,
    );
  }

  // Metadata coverage guard: if the card DB doesn't know enough of the picked
  // ids (future game patch), say so instead of quietly undercounting attacks.
  const allPickedIds = completed.flatMap((r) =>
    r.nodes.flatMap((n) => n.stats.cardChoices.filter((c) => c.wasPicked).map((c) => c.card.id)),
  );
  const coverage = metadataCoverage(allPickedIds);
  const earlyPowerShare = profiles.filter((p) => p.earlyPowerPicks > 0).length / profiles.length;

  // What the fight cost, when both sides have enough fights to average.
  const turnsOf = (list: DraftProfile[]) => list.map((p) => p.eliteTurns).filter((t) => t > 0);
  const hpOf = (list: DraftProfile[]) => list.map((p) => p.eliteHpLost).filter((v): v is number => v !== undefined);
  const lightTurns = turnsOf(light);
  const readyTurns = turnsOf(ready);
  const lightHp = hpOf(light);
  const readyHp = hpOf(ready);
  const meanOf = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

  const deathsOf = (n: number) => `${n} ${n === 1 ? 'death' : 'deaths'}`;
  const rateLines = [
    `first act-1 elite met with under ${ATTACK_TARGET} attacks added: ${deathsOf(lightDeaths)} / ${light.length} fights (${pctLabel(lightRate)})`,
    `met with ${ATTACK_TARGET} or more: ${deathsOf(readyDeaths)} / ${ready.length} fights (${pctLabel(readyRate)})`,
    ...(lightTurns.length >= MIN_COHORT && readyTurns.length >= MIN_COHORT
      ? [`turns to clear that elite: ${n1(mean1(lightTurns))} avg under the bar vs ${n1(mean1(readyTurns))} at it`]
      : []),
    ...(lightHp.length >= MIN_COHORT && readyHp.length >= MIN_COHORT
      ? [`HP lost in that fight: ${pctLabel(meanOf(lightHp))} of max under the bar vs ${pctLabel(meanOf(readyHp))} at it`]
      : []),
    `runs picking a power inside their first 3 picks: ${pctLabel(earlyPowerShare)}`,
    ...(coverage < 0.95
      ? [`card metadata coverage: ${pctLabel(coverage)} of picked cards (game patch ahead of our card pack)`]
      : []),
  ];

  if (lightDeaths + readyDeaths === 0) {
    return healthyResult(
      ID,
      'leak',
      TITLE,
      `None of your ${profiles.length} first act-1 elite fights has ended a run — including the ${light.length} met with under ${ATTACK_TARGET} attacks added. Nothing to fix.`,
      rateLines,
    );
  }
  if (lightRate <= readyRate) {
    return healthyResult(
      ID,
      'leak',
      TITLE,
      `Reaching your first elite light on attacks has not been costing you the fight: ${lightDeaths} ${lightDeaths === 1 ? 'death' : 'deaths'} in ${light.length} such fights (${pctLabel(lightRate)}), no worse than the ${pctLabel(readyRate)} when you had ${ATTACK_TARGET} or more. Nothing to fix.`,
      rateLines,
    );
  }

  // Counts say how much data there is; the exact test says whether the gap in
  // it is beyond chance. The label is the lower of the two — see evidence.ts.
  const counted: EvidenceStrength =
    light.length >= 20 && ready.length >= 20 ? 'strong' : light.length >= 10 && ready.length >= 10 ? 'moderate' : 'weak';
  const strength = capStrength(counted, p);

  const runReceipts = mostRecent(
    light.filter((x) => x.diedAtElite),
    (x) => x.run.startTime,
    5,
  ).map((x) => ({
    runId: x.run.id,
    label: `${runTag(x.run)} · ${displayName(x.eliteId) || 'the first elite'} ended it on floor ${x.firstEliteFloor} with ${x.attacksBeforeElite} ${x.attacksBeforeElite === 1 ? 'attack' : 'attacks'} added`,
    enemyIds: x.eliteId ? [x.eliteId] : undefined,
  }));

  return {
    id: ID,
    tier: 'leak',
    title: TITLE,
    body: `Reach your first elite with under ${ATTACK_TARGET} attacks added and it ends the run ${pctLabel(lightRate)} of the time; with ${ATTACK_TARGET} or more, ${pctLabel(readyRate)}. You were under the bar at ${light.length} of your ${profiles.length} first elites.${
      strength === 'weak' ? ' A gap this size could still be chance.' : ''
    }`,
    dumbbell: {
      label: 'Runs ended at the first act-1 elite',
      winValue: +(readyRate * 100).toFixed(1),
      lossValue: +(lightRate * 100).toFixed(1),
      format: 'pct',
      sampleLabel: `${profiles.length} first-elite fights`,
      // Attack-count cohorts, not win/loss cohorts.
      winLabel: `${ATTACK_TARGET}+ attacks`,
      lossLabel: `under ${ATTACK_TARGET}`,
    },
    receiptLines: rateLines,
    runReceipts,
    confoundNote:
      'Card offers are random — some runs are never offered good attacks. This card is only about getting through the first elite: it says nothing about winning the run, and a deck can clear that fight and still lose later.',
    drill: {
      title: 'Damage first',
      body: `Next 5 runs: add at least ${ATTACK_TARGET} attack cards before your first elite fight — rewards, shops, and events all count.`,
    },
    strength,
    chance: p,
    // Per-FIGHT frequency (light first-elite fights per completed run) against
    // a per-FIGHT death-rate gap — the bossEntry.ts shape. One first elite per
    // run, and a death there is a lost run, so the units agree with the rest.
    expectedWinsLost: rankScore(light.length / completed.length, lightRate - readyRate, strength),
    applicable: true,
  };
}

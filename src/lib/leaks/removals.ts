/**
 * Detector 2 — removal-discipline (tier 'leak').
 *
 * Three angles on the same habit:
 *  (a) act-1 removals per run, wins vs losses — RESTRICTED to runs that
 *      entered act 2+, which kills the "died early, never got to remove"
 *      confounder;
 *  (b) rich shop visits SHOPPED PAST the removal — entered with the act's
 *      removal money AND 75+ gold spent on other things while removing
 *      nothing. The data has no removal-offer or removal-price field, so a
 *      light-spend visit (gold held but barely spent) is never counted: the
 *      player may simply not have been able to afford the service, and a
 *      receipts coach doesn't guess accusations;
 *  (c) STRICT starter Strikes/Defends remaining in the FINAL deck, wins vs
 *      losses that got as deep as the wins did.
 *
 * (c) is depth-matched for the same reason (a) is act-matched. A win has had
 * three acts of shops to thin the deck; a loss that died in act 2 has had one
 * and a half. Comparing final decks across those is comparing run length —
 * on the 57-run demo corpus the gap shrank from 1.2 starters to 0.9 once the
 * losses were restricted to the ones that reached the last act. And the
 * number is the FINAL deck: the log does not record every way a starter
 * leaves (transforms and some events remove cards without a cards_removed
 * entry), so the deck at the act-2 door cannot be rebuilt and is never quoted.
 *
 * Three outcomes, not one. This detector used to return a leak card for every
 * corpus past its gates — a player who removed a card at every shop and ended
 * every run with no starters was told "starter cards overstay their welcome"
 * over a 0.0-vs-0.0 comparison. Now:
 *  - the wins-vs-losses gap exists            → the starter card (TITLE);
 *  - no such gap, but runs that shopped past
 *    a removal measurably win less            → the shop card (SHOP_TITLE);
 *  - neither                                  → a clean bill of health.
 *
 * Gate: needs >= 20 completed runs and at least one win + one loss that
 * reached act 2.
 */
import type { DumbbellStat, EvidenceStrength, LeakResult, NodeVisit, NormalizedRun } from '../types';
import { entryGold, hasRoom } from '../normalize';
import { capStrength, permutationP, smallestP } from './evidence';
import {
  SYNTHETIC_DELTA_CAP,
  healthyResult,
  mean1,
  mostRecent,
  n1,
  notYetApplicable,
  pctLabel,
  rankScore,
  runTag,
  winRate,
} from './helpers';

const ID = 'removal-discipline';
const TITLE = 'Starter cards overstay their welcome';
const SHOP_TITLE = 'Shopping past the removal';

/**
 * Strict starter cards: STRIKE/DEFEND immediately after "CARD.", optionally
 * followed by a character suffix. Verified against fixture decks:
 * CARD.STRIKE_SILENT / CARD.DEFEND_DEFECT match; CARD.POMMEL_STRIKE and
 * CARD.FOCUSED_STRIKE do not (STRIKE is a suffix of a longer word there).
 */
export const STARTER_CARD_RE = /^CARD\.(STRIKE|DEFEND)(_[A-Z_]+)?$/;

/**
 * "Rich" entry gold, stepped by act to track scaled removal pricing —
 * a flat 100 reads act-3 pocket change as removal money.
 */
export function richShopGold(act: number): number {
  return act >= 3 ? 200 : act === 2 ? 150 : 100;
}

/** Spending this much while removing nothing = shopped past the removal, not priced out. */
export const REAL_SPEND = 75;

/** Losses needed at the wins' depth before final decks are compared at all. */
const MIN_DEPTH_MATCHED = 3;
/** Runs needed on each side before a win-rate gap between them is called measured. */
const MIN_RATE_COHORT = 5;
/**
 * With no gap in the decks themselves, the shop habit has to carry the card on
 * its own — and below this many points of win rate it cannot (the same noise
 * floor potions.ts uses for its wins-vs-losses gap).
 */
const MIN_SHOP_GAP = 0.08;

function act1Removals(run: NormalizedRun): number {
  return run.nodes.filter((n) => n.act === 1).reduce((sum, n) => sum + n.stats.cardsRemoved.length, 0);
}

function startersInFinalDeck(run: NormalizedRun): number {
  return run.player.deck.filter((c) => STARTER_CARD_RE.test(c.id)).length;
}

/** True when this shop visit spent real money and removed nothing. */
function shoppedPast(node: NodeVisit): boolean {
  return node.stats.cardsRemoved.length === 0 && node.stats.goldSpent >= REAL_SPEND;
}

/** A shop entered holding the act's removal money. */
function isRichShop(node: NodeVisit): boolean {
  return hasRoom(node, 'shop') && entryGold(node) >= richShopGold(node.act);
}

/**
 * The run-level predicate this card accuses: at least one rich shop where real
 * gold went on other things and nothing was removed. The autopsy links a run
 * to this card on exactly this test, so the two can never disagree.
 */
export function shoppedPastRemoval(run: NormalizedRun): boolean {
  return run.nodes.some((n) => isRichShop(n) && shoppedPast(n));
}

export function removalDisciplineLeak(completed: NormalizedRun[]): LeakResult {
  if (completed.length < 20) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      `This check looks at how you thin your deck — act-1 removals, shop habits, and how many starter Strikes and Defends survive to the end. It needs at least 20 finished runs to be fair about it, and you have ${completed.length}. It unlocks as your history grows.`,
    );
  }

  // (a) corpus: runs that made it to act 2, so early deaths don't skew removal counts.
  const reachedAct2 = completed.filter((r) => r.actsEntered >= 2);
  const wins = reachedAct2.filter((r) => r.win);
  const losses = reachedAct2.filter((r) => !r.win);
  if (wins.length === 0 || losses.length === 0) {
    return notYetApplicable(
      ID,
      'leak',
      TITLE,
      'To compare removal habits between wins and losses, your history needs at least one win and one loss that reached act 2. A few more finished runs will unlock it.',
    );
  }

  const winAct1 = mean1(wins.map(act1Removals));
  const lossAct1 = mean1(losses.map(act1Removals));
  const removalGap = Math.max(0, winAct1 - lossAct1);

  // (b) rich shop visits across ALL completed runs; a "skip" needs 75+ gold
  // spent on other things — see the header for why light spends don't count.
  const richShops: { run: NormalizedRun; node: NodeVisit }[] = [];
  for (const run of completed) {
    for (const node of run.nodes) {
      if (isRichShop(node)) richShops.push({ run, node });
    }
  }
  const skipped = richShops.filter((s) => shoppedPast(s.node));
  const skipRate = richShops.length ? skipped.length / richShops.length : 0;

  // (c) starters at run end, wins vs losses that got as deep as the wins.
  const winDepth = Math.min(...wins.map((r) => r.actsEntered));
  const deepLosses = losses.filter((r) => r.actsEntered >= winDepth);
  const startersComparable = deepLosses.length >= MIN_DEPTH_MATCHED;
  const winStarters = mean1(wins.map(startersInFinalDeck));
  const lossStarters = startersComparable ? mean1(deepLosses.map(startersInFinalDeck)) : undefined;
  const starterGap = lossStarters === undefined ? 0 : Math.max(0, lossStarters - winStarters);

  // Extra starters kept in losses plus act-1 removals missing in losses (both
  // in "cards", ~10 cards ≈ full delta).
  const gap = starterGap + removalGap;

  // Runs that shopped past a removal vs runs that never did: the measured
  // win-rate gap the ranking uses, and the whole case when `gap` is zero.
  const offenders = completed.filter(shoppedPastRemoval);
  const offenderSet = new Set(offenders);
  const clean = completed.filter((r) => !offenderSet.has(r));
  const measured = offenders.length >= MIN_RATE_COHORT && clean.length >= MIN_RATE_COHORT;
  const measuredDelta = measured ? Math.max(0, winRate(clean) - winRate(offenders)) : 0;
  const rateDelta = measured ? measuredDelta : Math.min(SYNTHETIC_DELTA_CAP, gap / 10);

  const winsLabel = `${wins.length} ${wins.length === 1 ? 'win' : 'wins'}`;
  const lossesLabel = `${losses.length} act-2+ ${losses.length === 1 ? 'loss' : 'losses'}`;
  const deepLabel = `${deepLosses.length} ${deepLosses.length === 1 ? 'loss' : 'losses'} that reached act ${winDepth}`;

  const starterLine =
    lossStarters === undefined
      ? `starter Strikes+Defends in final deck: ${winStarters} avg in wins — fewer than ${MIN_DEPTH_MATCHED} losses reached act ${winDepth}, so there is no fair comparison yet`
      : `starter Strikes+Defends in final deck: ${winStarters} avg across ${winsLabel} vs ${lossStarters} across ${deepLabel}`;
  const rateLine = measured
    ? `runs that shopped past a removal: ${pctLabel(winRate(offenders))} won across ${offenders.length} vs ${pctLabel(winRate(clean))} across the ${clean.length} that never did`
    : undefined;
  const baseLines = [
    `act-1 removals per run (act-2+ runs only): ${winAct1} across ${wins.length} wins vs ${lossAct1} across ${losses.length} losses`,
    `rich shop visits where ${REAL_SPEND}+ gold was spent, none on removal: ${skipped.length}/${richShops.length} (${pctLabel(skipRate)})`,
    starterLine,
    ...(rateLine ? [rateLine] : []),
  ];

  if (gap === 0 && measuredDelta < MIN_SHOP_GAP) {
    return healthyResult(
      ID,
      'leak',
      TITLE,
      `Removal is not what separates your wins from your losses. Your losses thin the deck as much as your wins do in act 1 (${n1(lossAct1)} removals against ${n1(winAct1)})${
        lossStarters === undefined ? '' : `, they end with no more starters (${n1(lossStarters)} against ${n1(winStarters)})`
      }${
        measured
          ? ', and runs that shopped past a removal win about as often as runs that never did'
          : skipped.length === 0
            ? ', and no rich shop went by without one'
            : ''
      }. Nothing to fix here.`,
      baseLines,
    );
  }

  // Which comparison the card rests on decides what the test is run over.
  const starterP =
    starterGap > 0 ? permutationP(wins.map(startersInFinalDeck), deepLosses.map(startersInFinalDeck)) : undefined;
  const removalP = removalGap > 0 ? permutationP(wins.map(act1Removals), losses.map(act1Removals)) : undefined;
  const shopP =
    gap === 0
      ? permutationP(
          clean.map((r) => (r.win ? 1 : 0)),
          offenders.map((r) => (r.win ? 1 : 0)),
        )
      : undefined;
  const p = smallestP(starterP, removalP, shopP);

  const bothSolid = wins.length >= 10 && losses.length >= 10;
  let counted: EvidenceStrength = 'weak';
  if (gap >= 3 && bothSolid) counted = 'strong';
  else if (gap >= 1 && bothSolid) counted = 'moderate';
  else if (gap === 0 && offenders.length >= 10 && clean.length >= 10) counted = 'moderate';
  const strength = capStrength(counted, p);

  const shopSentence =
    skipped.length > 0
      ? ` At ${pctLabel(skipRate)} of rich shop visits you spent real gold — none of it on the removal.`
      : '';
  let title = TITLE;
  let body: string;
  let dumbbell: DumbbellStat;
  if (starterGap > 0 && lossStarters !== undefined) {
    body = `Your winning decks end the run with ${n1(winStarters)} starter cards; losses that got just as deep end with ${n1(lossStarters)}.${shopSentence}`;
    dumbbell = {
      label: 'Starter cards left in final deck',
      winValue: winStarters,
      lossValue: lossStarters,
      format: 'count',
      sampleLabel: `${winsLabel} vs ${deepLabel}`,
    };
  } else if (removalGap > 0) {
    body = `Your wins remove ${n1(winAct1)} cards in act 1; losses that reached act 2 remove ${n1(lossAct1)}.${shopSentence}`;
    dumbbell = {
      label: 'Cards removed in act 1',
      winValue: winAct1,
      lossValue: lossAct1,
      format: 'count',
      sampleLabel: `${winsLabel} vs ${lossesLabel}`,
    };
  } else {
    // No wins-vs-losses gap in the deck itself: the case is the shops alone,
    // and the card says so instead of leading with a contrast that isn't there.
    title = SHOP_TITLE;
    body = `Runs where you shopped past a removal win ${pctLabel(winRate(offenders))} of the time; runs where you never did, ${pctLabel(winRate(clean))}. At ${pctLabel(skipRate)} of rich shop visits you spent real gold — none of it on the removal.`;
    dumbbell = {
      label: 'Win rate',
      winValue: +(winRate(clean) * 100).toFixed(1),
      lossValue: +(winRate(offenders) * 100).toFixed(1),
      format: 'pct',
      sampleLabel: `${clean.length} runs vs ${offenders.length} runs`,
      // Shop-habit cohorts, not win/loss cohorts.
      winLabel: 'never shopped past',
      lossLabel: 'shopped past a removal',
    };
  }
  if (!bothSolid) body += ' Small sample — hold it loosely.';

  const runReceipts = mostRecent(skipped, (s) => s.run.startTime + s.node.floor / 1000, 5).map((s) => ({
    runId: s.run.id,
    label: `${runTag(s.run)} · spent ${s.node.stats.goldSpent} gold at the shop, none on removal`,
  }));

  return {
    id: ID,
    tier: 'leak',
    title,
    body,
    dumbbell,
    receiptLines: baseLines,
    runReceipts,
    confoundNote:
      'Only act-2+ runs are compared on act-1 removals, and final decks only against losses that got as deep as your wins — a run that died early never had the shops. Shops where you held gold but spent little are not counted against you: the removal may not have been affordable. Runs that live longer also pass more shops, so they have more chances to shop past one.',
    drill: {
      title: 'Buy the removal',
      body: `For your next 5 runs: any shop where you spend ${REAL_SPEND}+ gold, the removal comes first.`,
    },
    strength,
    chance: p,
    // Per-RUN frequency (share of runs that shopped past a removal) against a
    // per-RUN win-rate gap. This used to be shop VISITS per run — a run with
    // three skipped shops counted three times — which is the unit mismatch the
    // helpers.ts header warns about, and it is what put this card first.
    expectedWinsLost: rankScore(offenders.length / completed.length, rateDelta, strength),
    applicable: true,
  };
}

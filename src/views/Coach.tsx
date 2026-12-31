/**
 * Coach view (Mockup C): "What's costing you runs".
 *
 * detectLeaks(runs) → LeakResult[] is the only data dependency (pure, from
 * ../lib/leaks). The view shows at most three leak-tier cards ranked by
 * expectedWinsLost — a coach that lists everything coaches nothing — with
 * everything else (overflow leaks + observations) collapsed into a drawer.
 * Detectors that can't speak yet (applicable=false) render as one quiet
 * locked card: the cold-start ladder. Detectors that ran and found nothing
 * to fix (healthy=true) go to the drawer as a clean bill of health instead. The "demote" veto persists to
 * meta('dismissedLeaks') so a deliberate playstyle isn't re-flagged every
 * visit; demoted leaks live in the drawer with a restore affordance.
 */
import { useEffect, useMemo, useState } from 'react';
import { detectLeaks } from '../lib/leaks';
import { emptyStateLine, layoutCoach, strandedDrillLine } from '../lib/coachLayout';
import { climbSummary, latestVictory, wallLine } from '../lib/climb';
import AnalystBoard from '../components/AnalystBoard';
import SpireSpeaks from '../components/SpireSpeaks';
import { getMeta, setMeta } from '../lib/db';
import { behaviorTrend, computeDrillProgress, DRILLS, type ActiveDrill } from '../lib/drills';
import { characterArt } from '../lib/art';
import { characterColor, characterName, fmtInt } from '../lib/idFormat';
import { completedRuns } from '../lib/normalize';
import type { LeakResult, NormalizedRun } from '../lib/types';
import ArtImg from '../components/ArtImg';
import LeakCard, { type DrillSlot } from '../components/LeakCard';
import { firstSentence } from '../lib/richText';
import RichLine from '../components/RichLine';
import '../styles/coach.css';

const DISMISSED_KEY = 'dismissedLeaks';
const DRILL_KEY = 'activeDrill';
const VOICE_KEY = 'coachVoice';

/**
 * The three voices speak the same detector output. Coach: curt cards and the
 * drill (the only voice that starts one). Analyst: every number as tables.
 * Spire Speaks: the mountain narrates. Selection persists like the drill.
 */
type CoachVoice = 'coach' | 'analyst' | 'spire';
const VOICES: { id: CoachVoice; label: string }[] = [
  { id: 'coach', label: 'Coach' },
  { id: 'analyst', label: 'Analyst' },
  { id: 'spire', label: 'The Spire Speaks' },
];


export default function Coach({ runs }: { runs: NormalizedRun[] }) {
  // null until the persisted veto list has loaded — avoids a flash where a
  // demoted leak briefly renders as a card before dropping into the drawer.
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const [activeDrill, setActiveDrill] = useState<ActiveDrill | null | undefined>(undefined);
  const [voice, setVoice] = useState<CoachVoice>('coach');

  useEffect(() => {
    let alive = true;
    void getMeta<string[]>(DISMISSED_KEY).then((ids) => {
      // A hand-edited or foreign journal can restore anything under this key.
      if (alive) setDismissed(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []);
    });
    void getMeta<ActiveDrill>(DRILL_KEY).then((d) => {
      if (alive) setActiveDrill(d ?? null);
    });
    void getMeta<CoachVoice>(VOICE_KEY).then((v) => {
      if (alive && v) setVoice(v);
    });
    return () => {
      alive = false;
    };
  }, []);

  const leaks = useMemo<LeakResult[]>(() => detectLeaks(runs), [runs]);
  const completedCount = useMemo(() => completedRuns(runs).length, [runs]);

  if (dismissed === null || activeDrill === undefined) return null; // IndexedDB reads resolve in milliseconds

  const dismissedSet = new Set(dismissed);
  // Demoted leaks are out everywhere the coach speaks — including the wall's
  // "biggest lever", which must honor the same veto as the cards.
  const climb = climbSummary(runs, leaks.filter((l) => !dismissedSet.has(l.id)));
  // Which result goes where (cards, drawer, locked, demoted) is decided in
  // lib/coachLayout.ts — pure, and tested there.
  const layout = layoutCoach(leaks, dismissed, activeDrill?.leakId);
  const { rankedLeaks, cards, drawerItems, locked, demoted } = layout;

  const persist = (next: string[]) => {
    setDismissed(next);
    void setMeta(DISMISSED_KEY, next);
  };
  const demote = (id: string) => persist([...dismissed.filter((d) => d !== id), id]);
  const restore = (id: string) => persist(dismissed.filter((d) => d !== id));

  const drillProgress = activeDrill ? computeDrillProgress(activeDrill, runs) : undefined;
  const startDrill = (leakId: string) => {
    if (!DRILLS[leakId]) return;
    // Carry the card's own bar onto the drill: the player is graded against
    // the number they were shown, even if later runs move the average.
    const card = leaks.find((l) => l.id === leakId);
    const drill: ActiveDrill = {
      leakId,
      acceptedAt: Date.now(),
      targetRuns: DRILLS[leakId].targetRuns,
      bar: card?.drillBar,
      subject: card?.drillSubject,
    };
    setActiveDrill(drill);
    void setMeta(DRILL_KEY, drill);
  };
  const clearDrill = () => {
    setActiveDrill(null);
    void setMeta(DRILL_KEY, null);
  };
  const drillSlotFor = (leak: LeakResult): DrillSlot => {
    if (activeDrill?.leakId === leak.id && drillProgress) return { kind: 'active', progress: drillProgress };
    if (!DRILLS[leak.id]) return { kind: 'none' };
    if (activeDrill) return { kind: 'blocked', activeTitle: DRILLS[activeDrill.leakId]?.title ?? 'your active drill' };
    return { kind: 'available' };
  };

  return (
    <div className="coachView">
      <header className="coachHead">
        <div>
          <h1 className="coachTitle">What's costing you runs</h1>
          <p className="coachSub">
            From <span className="num">{fmtInt(completedCount)}</span> completed runs
          </p>
        </div>
        <div className="voiceRow" role="group" aria-label="Coach voice">
          {VOICES.map((v) => (
            <button
              key={v.id}
              type="button"
              className={voice === v.id ? 'pill on' : 'pill'}
              aria-pressed={voice === v.id}
              onClick={() => {
                setVoice(v.id);
                void setMeta(VOICE_KEY, v.id);
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
      </header>

      {(() => {
        // The Spire narrates the victory itself — two tellings of one win
        // would have the page repeating itself in different voices.
        if (voice === 'spire') return null;
        const v = latestVictory(runs);
        if (!v) return null;
        const name = characterName(v.character);
        const line = v.newFrontier
          ? v.nextTarget !== undefined
            ? v.nextTarget === v.ascension + 1
              ? `A${v.ascension} ${name} — beaten. The wall moves to A${v.nextTarget}.`
              : // Already playing above this level: the wall did not move.
                `A${v.ascension} ${name} — beaten. The wall still stands at A${v.nextTarget}.`
            : `A${v.ascension} ${name} — beaten. Nothing above it to take.`
          : `A win at A${v.ascension} — ${name} holds the level.`;
        return (
          <section className="victoryStrip" aria-label="Latest run won">
            <ArtImg src={characterArt(v.character)} className="victoryArt" />
            <div>
              <span className="victoryK">Last run: victory</span>
              <span className="victoryLine" style={{ color: characterColor(v.character) }}>
                {line}
              </span>
            </div>
          </section>
        );
      })()}

      {climb.active && (
        <section className="climbStrip" aria-label="The wall — current ascension target per character">
          <div className="wallHead">
            <ArtImg src={characterArt(climb.active.character)} className="wallArt" />
            <div className="climbCell climbTarget">
              <span className="climbK">The wall</span>
              <span className="climbV num" style={{ color: characterColor(climb.active.character) }}>
                A{climb.active.target} {characterName(climb.active.character)}
              </span>
            </div>
            <div className="climbCell">
              <span className="climbK">Beaten</span>
              <span className="climbV num">
                {climb.active.frontier === null ? '—' : `A${climb.active.frontier}`}
              </span>
            </div>
          </div>
          <div className="climbNote">
            <RichLine
              text={wallLine(climb.active)}
              enemyIds={climb.active.topKiller ? [climb.active.topKiller.encounter] : undefined}
            />
            {climb.leverTitle && !climb.active.summited && (
              <>
                {' '}
                Biggest lever: <b>{climb.leverTitle}</b>.
              </>
            )}
          </div>
          {climb.walls.length > 1 && (
            <div className="wallChips" aria-label="Other characters' walls">
              {climb.walls.slice(1).map((w) => (
                <span
                  key={w.character}
                  className="wallChip num"
                  style={{ borderColor: characterColor(w.character) }}
                  title={wallLine(w)}
                >
                  {characterName(w.character)} → A{w.target}
                  {w.attempts > 0 && <span className="wallTries"> · {w.attempts}</span>}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Both voices receive the FULL ranked list plus the drawer (which
          repeats ranks 4+) and dedupe by id themselves — pass rankedLeaks,
          never cards, or the overflow leaks lose their rank. */}
      {voice === 'analyst' && (
        <AnalystBoard leaks={rankedLeaks} drawerItems={drawerItems} runs={runs} activeDrill={drillProgress} />
      )}
      {voice === 'spire' && (
        <SpireSpeaks
          leaks={rankedLeaks}
          drawerItems={drawerItems}
          runs={runs}
          victory={latestVictory(runs)}
          activeDrill={drillProgress}
        />
      )}

      {voice === 'coach' &&
        cards.map((leak, i) => (
          <LeakCard
            key={leak.id}
            leak={leak}
            rank={i + 1}
            onDemote={demote}
            drillSlot={drillSlotFor(leak)}
            trend={behaviorTrend(leak.id, runs)}
            drillAcceptedAt={activeDrill?.leakId === leak.id ? activeDrill.acceptedAt : undefined}
            onStartDrill={startDrill}
            onClearDrill={clearDrill}
          />
        ))}

      {/* The active drill, when no card on the board carries it: without this
          the drill could not be cleared and blocked every other one. */}
      {voice === 'coach' && activeDrill && layout.strandedDrill && (
        <section
          className={
            drillProgress?.complete
              ? 'leakDrill drillActive drillComplete strandedDrill'
              : 'leakDrill drillActive strandedDrill'
          }
          aria-label="Active drill"
        >
          <b>
            {drillProgress?.complete ? 'Drill complete' : 'Drill in progress'} —{' '}
            {DRILLS[activeDrill.leakId]?.title ?? 'a retired drill'}
          </b>
          <p className="strandedNote">{strandedDrillLine(layout.strandedDrill)}</p>
          <div className="drillMetaRow">
            <span className="num">
              {drillProgress ? `${drillProgress.passes}/${activeDrill.targetRuns} compliant` : 'No longer graded'}
            </span>
            <button type="button" className="drillBtn quiet" onClick={clearDrill}>
              {drillProgress && !drillProgress.complete ? 'Abandon' : 'Clear'}
            </button>
          </div>
        </section>
      )}

      {voice === 'coach' && layout.emptyState && <p className="coachClear">{emptyStateLine(layout)}</p>}

      {locked.length > 0 && (
        <details className="lockedCard" aria-label="Analyses that unlock with more runs">
          <summary className="lockedTitle">Locked — more coaching unlocks as your journal grows ({locked.length})</summary>
          <ul>
            {locked.map((l) => (
              <li key={l.id}>
                <b>{l.title}</b>
                {l.body && <> — {l.body}</>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {(drawerItems.length > 0 || demoted.length > 0) && (
        <details className="obsDrawer">
          <summary>
            Minor observations ({drawerItems.length})
            {demoted.length > 0 && <> · {demoted.length} demoted</>}
          </summary>
          <div className="obsList">
            {drawerItems.map((l) => (
              <div className="obsItem" key={l.id}>
                <span className="obsTitle">
                  {l.healthy ? '✓ ' : ''}
                  {l.title}
                </span>
                <span className="obsBody">{firstSentence(l.body)}</span>
              </div>
            ))}
            {demoted.map((l) => (
              <div className="obsItem demoted" key={l.id}>
                <span className="obsTitle">{l.title}</span>
                <span className="obsBody">Demoted by you — kept out of your leaks until you say otherwise.</span>
                <button type="button" className="restoreBtn" onClick={() => restore(l.id)}>
                  Restore
                </button>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * import-safety.test.ts — the two ways a file could damage a journal.
 *
 *  1. A run whose start_time is outside the Date range used to parse, get
 *     stored, and then throw inside computeStats on every load.
 *  2. The same run under a second file name ("… (1).run") used to import as a
 *     second run, because identity was the file name alone.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { dropDuplicateRows, failedImport } from '../src/lib/import';
import { detectLeaks } from '../src/lib/leaks';
import { normalizeRun, runFingerprint, RunParseError, summarize } from '../src/lib/normalize';
import { computeStats } from '../src/lib/stats';
import type { ParsedRow } from '../src/worker/parser.worker';

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url));
const DEMO = fileURLToPath(new URL('../public/demo/', import.meta.url));

function rawFixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${FIXTURES}${name}.run`, 'utf8')) as Record<string, unknown>;
}

function row(json: unknown, fileName: string): ParsedRow {
  const run = normalizeRun(json, fileName);
  return { id: run.id, fileName, text: JSON.stringify(json), summary: summarize(run) };
}

describe('start_time bounds', () => {
  // 9e12 is seconds-vs-milliseconds confusion; 1e300 and 1e999 (Infinity once
  // parsed) are corruption; a negative time predates the game.
  it.each([9e12, 1e300, Number.POSITIVE_INFINITY, -1, 4_102_444_801])('rejects start_time %s at the parser', (bad) => {
    const raw = { ...rawFixture('1785858459'), start_time: bad };
    expect(() => normalizeRun(raw, 'bad.run')).toThrow(RunParseError);
    expect(() => normalizeRun(raw, 'bad.run')).toThrow(/plausible date|number/i);
  });

  it('accepts the boundaries and every real fixture', () => {
    expect(normalizeRun({ ...rawFixture('1785858459'), start_time: 0 }, 'a.run').startTime).toBe(0);
    expect(normalizeRun({ ...rawFixture('1785858459'), start_time: 4_102_444_800 }, 'b.run').startTime).toBe(4_102_444_800);
    for (const name of readdirSync(FIXTURES).filter((f) => f.endsWith('.run'))) {
      expect(() => normalizeRun(JSON.parse(readFileSync(`${FIXTURES}${name}`, 'utf8')), name)).not.toThrow();
    }
  });

  it('anything the parser accepts is safe for stats and the coach', () => {
    const edges = [0, 1, 4_102_444_800].map((t, i) => normalizeRun({ ...rawFixture('1785858459'), start_time: t }, `${i}.run`));
    expect(() => computeStats(edges)).not.toThrow();
    expect(() => detectLeaks(edges)).not.toThrow();
    expect(computeStats(edges).lastRunDate).toBe('2100-01-01');
  });
});

describe('null where the game usually omits', () => {
  // One community file in 44,133 carried `killed_by_event: null` and was
  // rejected as "not a recognizable run file".
  it('accepts null killed-by fields and reads them as absent', () => {
    const run = normalizeRun({ ...rawFixture('1785858459'), killed_by_event: null, killed_by_encounter: null }, 'a.run');
    expect(run.killedByEvent).toBeUndefined();
    expect(run.killedByEncounter).toBeUndefined();
    expect(run.nodes).toHaveLength(33);
  });

  it('still reads a real killer, and still treats NONE.NONE as nobody', () => {
    expect(normalizeRun(rawFixture('1785858459'), 'a.run').killedByEncounter).toBe('ENCOUNTER.THE_INSATIABLE_BOSS');
    const none = normalizeRun({ ...rawFixture('1785858459'), killed_by_event: 'NONE.NONE' }, 'b.run');
    expect(none.killedByEvent).toBeUndefined();
  });

  it('still rejects a killed-by field of the wrong type', () => {
    expect(() => normalizeRun({ ...rawFixture('1785858459'), killed_by_event: 7 }, 'c.run')).toThrow(RunParseError);
  });
});

describe('run identity is content, not file name', () => {
  const raw = rawFixture('1785858459');

  it('gives one run the same fingerprint under any file name', () => {
    const a = runFingerprint(row(raw, '1785858459.run').summary);
    expect(runFingerprint(row(raw, '1785858459 (1).run').summary)).toBe(a);
    expect(runFingerprint(row(raw, 'copy of 1785858459.run').summary)).toBe(a);
  });

  it('keeps every bundled demo run and fixture distinct', () => {
    const demo = readdirSync(DEMO).filter((f) => f.endsWith('.run'));
    const prints = demo.map((f) => runFingerprint(row(JSON.parse(readFileSync(`${DEMO}${f}`, 'utf8')), f).summary));
    expect(demo.length).toBeGreaterThanOrEqual(57);
    expect(new Set(prints).size).toBe(demo.length);

    const fixtures = readdirSync(FIXTURES).filter((f) => f.endsWith('.run'));
    const fixturePrints = fixtures.map((f) => runFingerprint(row(JSON.parse(readFileSync(`${FIXTURES}${f}`, 'utf8')), f).summary));
    expect(new Set(fixturePrints).size).toBe(fixtures.length);
  });

  it('drops a renamed copy of a run that is already stored', () => {
    const stored = new Set([runFingerprint(row(raw, '1785858459.run').summary)]);
    const other = row(rawFixture('1779248265'), '1779248265.run');
    const result = dropDuplicateRows([row(raw, '1785858459 (1).run'), other], stored);
    expect(result.unique.map((r) => r.fileName)).toEqual(['1779248265.run']);
    expect(result.duplicates).toBe(1);
  });

  it('drops repeats inside one batch, keeping the first', () => {
    const result = dropDuplicateRows(
      [row(raw, '1785858459.run'), row(raw, '1785858459 (1).run'), row(raw, '1785858459 (2).run')],
      new Set(),
    );
    expect(result.unique.map((r) => r.fileName)).toEqual(['1785858459.run']);
    expect(result.duplicates).toBe(2);
  });

  it('tells apart two runs that differ only in outcome or length', () => {
    const base = row(raw, 'a.run').summary;
    expect(runFingerprint({ ...base, win: !base.win })).not.toBe(runFingerprint(base));
    expect(runFingerprint({ ...base, floorsVisited: base.floorsVisited + 1 })).not.toBe(runFingerprint(base));
    expect(runFingerprint({ ...base, startTime: base.startTime + 1 })).not.toBe(runFingerprint(base));
  });
});

describe('failedImport', () => {
  it('is a finished state the Landing can unlock on, carrying the reason', () => {
    const p = failedImport(new Error('The run parser stopped.'));
    expect(p.phase).toBe('error');
    expect(p.error).toBe('The run parser stopped.');
    expect(p.added).toBe(0);
  });

  it('never surfaces an empty message', () => {
    expect(failedImport(undefined).error).toBeTruthy();
    expect(failedImport(new Error('')).error).toBeTruthy();
  });
});

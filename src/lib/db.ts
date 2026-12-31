/**
 * IndexedDB persistence, raw-first.
 *
 * Stores:
 *  - raw:      original file text keyed by run id — the source of truth.
 *              Parser upgrades re-derive from here; users never re-upload.
 *  - summary:  one RunSummary row per run (what the run list queries).
 *  - meta:     parserVersion, persisted directory handle, dismissed leaks.
 *
 * Normalized runs are NOT stored: re-deriving 231 runs from raw takes <1s and
 * guarantees derived data can never go stale relative to the parser.
 */
import { deleteDB, openDB, type IDBPDatabase } from 'idb';
import { normalizeRun, runFingerprint, summarize } from './normalize';
import type { NormalizedRun, RunSummary } from './types';

export const PARSER_VERSION = 1;
const DB_NAME = 'spire-autopsy';
const DB_VERSION = 1;

interface RawRow {
  id: string;
  fileName: string;
  text: string;
  importedAt: number;
}

let dbPromise: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, DB_VERSION, {
      upgrade(d) {
        d.createObjectStore('raw', { keyPath: 'id' });
        d.createObjectStore('summary', { keyPath: 'id' });
        d.createObjectStore('meta');
      },
    }).catch((err: unknown) => {
      // Never cache a failed open: the next call (a retry, or the recovery
      // screen's erase) must get a fresh attempt, not the same rejection.
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function knownRunIds(): Promise<Set<string>> {
  const d = await db();
  return new Set((await d.getAllKeys('raw')) as string[]);
}

export interface ImportResult {
  added: number;
  skipped: number;
  failed: { fileName: string; error: string }[];
}

/** Persist parsed files: raw text + summary row, in one transaction per batch. */
export async function storeRuns(
  rows: { id: string; fileName: string; text: string; summary: RunSummary }[],
): Promise<void> {
  const d = await db();
  const tx = d.transaction(['raw', 'summary'], 'readwrite');
  const now = Date.now();
  for (const row of rows) {
    void tx.objectStore('raw').put({ id: row.id, fileName: row.fileName, text: row.text, importedAt: now } satisfies RawRow);
    void tx.objectStore('summary').put(row.summary);
  }
  await tx.done;
}

export async function loadSummaries(): Promise<RunSummary[]> {
  const d = await db();
  return (await d.getAll('summary')) as RunSummary[];
}

/** Re-derive all NormalizedRuns from raw text (parser is fast; done on app load). */
export async function loadAllRuns(): Promise<NormalizedRun[]> {
  const d = await db();
  const raws = (await d.getAll('raw')) as RawRow[];
  const runs: NormalizedRun[] = [];
  // The same run stored under two file names (copies made before imports were
  // content-checked) is derived once. Rows come back in id order, so the
  // plain "1785858459" wins over "1785858459 (1)". Nothing is deleted.
  const seen = new Set<string>();
  for (const raw of raws) {
    try {
      const run = normalizeRun(JSON.parse(raw.text), raw.fileName);
      const print = runFingerprint(summarize(run));
      if (seen.has(print)) continue;
      seen.add(print);
      runs.push(run);
    } catch {
      // tolerant: a raw row that no longer parses is skipped, never fatal
    }
  }
  return runs.sort((a, b) => a.startTime - b.startTime);
}

/** If the stored parserVersion is older than the code, refresh every summary row from raw. */
export async function migrateIfNeeded(): Promise<void> {
  const d = await db();
  const stored = ((await d.get('meta', 'parserVersion')) as number | undefined) ?? 0;
  if (stored === PARSER_VERSION) return;
  const raws = (await d.getAll('raw')) as RawRow[];
  const tx = d.transaction(['summary', 'meta'], 'readwrite');
  for (const raw of raws) {
    try {
      void tx.objectStore('summary').put(summarize(normalizeRun(JSON.parse(raw.text), raw.fileName)));
    } catch {
      /* skip */
    }
  }
  void tx.objectStore('meta').put(PARSER_VERSION, 'parserVersion');
  await tx.done;
}

/** All raw file rows — the journal export's payload. */
export async function exportRaws(): Promise<{ fileName: string; text: string }[]> {
  const d = await db();
  const raws = (await d.getAll('raw')) as RawRow[];
  return raws.map((r) => ({ fileName: r.fileName, text: r.text }));
}

export async function clearAllData(): Promise<void> {
  const d = await db();
  const tx = d.transaction(['raw', 'summary', 'meta'], 'readwrite');
  void tx.objectStore('raw').clear();
  void tx.objectStore('summary').clear();
  void tx.objectStore('meta').clear();
  await tx.done;
}

/**
 * The recovery screen's last resort. Clears every store; if the database
 * cannot even be opened, deletes it outright so the next load starts clean.
 */
export async function eraseEverything(): Promise<void> {
  try {
    await clearAllData();
  } catch {
    const open = dbPromise;
    dbPromise = null;
    try {
      (await open)?.close();
    } catch {
      /* it never opened */
    }
    await deleteDB(DB_NAME);
  }
}

// ---- small meta helpers (dismissed leaks, directory handle) ----

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db()).get('meta', key) as Promise<T | undefined>;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  await (await db()).put('meta', value, key);
}

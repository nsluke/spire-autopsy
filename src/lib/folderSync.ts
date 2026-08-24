/**
 * Connected-folder sync — the "never drop the folder again" path (Chromium).
 *
 * After the history folder is picked or dropped once, its handle persists in
 * IndexedDB (import.ts owns that plumbing). This module turns the remembered
 * handle into a connection: a silent scan on every app load, a background
 * poll while the tab is open, and an explicit status the Landing can show.
 *
 * Two rules keep it honest:
 *  - autoSync NEVER prompts. Permission prompts need a user gesture, and a
 *    page that begs on load is a page that gets its permission revoked. When
 *    the browser has demoted the grant to 'prompt', the status says so and
 *    the Landing offers a one-click re-allow instead.
 *  - polling reads NOTHING until the name listing shows a run it does not
 *    know. 241 files listed every 30 seconds is cheap; 241 files read is not.
 *
 * Everything that can be pure takes its inputs as arguments (known ids, a
 * handle-shaped object) so tests can run it on fakes without a browser.
 */
import { knownRunIds } from './db';
import {
  HISTORY_DIR_META,
  importFiles,
  isRunFile,
  loadHistoryDirectory,
  supportsDirectoryPicker,
  type ImportProgress,
} from './import';
import { isProgressFile } from './ledger';
import { runIdFromFileName } from './normalize';
import { setMeta } from './db';

export type FolderSyncStatus =
  | 'unsupported' // no File System Access API (Safari, Firefox)
  | 'none' // supported, no folder remembered yet
  | 'granted' // remembered and readable right now
  | 'prompt' // remembered, browser wants a click before re-allowing
  | 'denied'; // remembered, user told the browser no

/** The slice of FileSystemDirectoryHandle this module actually uses. */
export interface DirectoryLike {
  entries(): AsyncIterableIterator<[string, { kind: string; getFile?: () => Promise<File> }]>;
  queryPermission?: (d?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (d?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
}

function asDirectory(handle: FileSystemDirectoryHandle): DirectoryLike {
  return handle as unknown as DirectoryLike;
}

/** Permission state of a handle without ever prompting. */
export async function permissionOf(dir: DirectoryLike): Promise<PermissionState> {
  if (typeof dir.queryPermission !== 'function') return 'prompt';
  try {
    return await dir.queryPermission({ mode: 'read' });
  } catch {
    return 'denied';
  }
}

export async function folderSyncStatus(): Promise<FolderSyncStatus> {
  if (!supportsDirectoryPicker) return 'unsupported';
  const handle = await loadHistoryDirectory();
  if (!handle) return 'none';
  return (await permissionOf(asDirectory(handle))) as FolderSyncStatus;
}

/**
 * Names in the folder that are runs the app has not imported yet. Pure over
 * its inputs; reads no file contents. `.run.backup` and non-run files never
 * count (isRunFile), matching the import pipeline's own filter.
 */
export async function listNewRunNames(dir: DirectoryLike, known: ReadonlySet<string>): Promise<string[]> {
  const fresh: string[] = [];
  for await (const [name, child] of dir.entries()) {
    if (child.kind !== 'file' || !isRunFile(name)) continue;
    if (!known.has(runIdFromFileName(name))) fresh.push(name);
  }
  return fresh;
}

/**
 * Read exactly the new runs (plus progress.save, which rides along only when
 * there is something new — the ledger updates with every finished run).
 */
export async function readNewRunFiles(dir: DirectoryLike, known: ReadonlySet<string>): Promise<File[]> {
  const out: File[] = [];
  let progressSave: (() => Promise<File>) | undefined;
  for await (const [name, child] of dir.entries()) {
    if (child.kind !== 'file' || typeof child.getFile !== 'function') continue;
    // Note the handle, read nothing: the ledger ships only when a run does.
    if (isProgressFile(name)) {
      progressSave = child.getFile.bind(child);
      continue;
    }
    if (!isRunFile(name) || known.has(runIdFromFileName(name))) continue;
    out.push(await child.getFile());
  }
  if (out.length > 0 && progressSave) out.push(await progressSave());
  return out;
}

/**
 * Silent sync for app load and the background poll: only runs when permission
 * is already granted — never prompts, never reads a byte when nothing is new.
 * Returns undefined when it could not (or did not need to) sync.
 */
export async function autoSync(onProgress: (p: ImportProgress) => void = () => {}): Promise<ImportProgress | undefined> {
  if (!supportsDirectoryPicker) return undefined;
  const handle = await loadHistoryDirectory();
  if (!handle) return undefined;
  const dir = asDirectory(handle);
  if ((await permissionOf(dir)) !== 'granted') return undefined;
  try {
    const known = await knownRunIds();
    const fresh = await readNewRunFiles(dir, known);
    if (fresh.length === 0) return undefined;
    return await importFiles(fresh, onProgress);
  } catch {
    // A moved or deleted folder throws NotFoundError mid-iteration; the
    // connection stays remembered and the Landing surfaces the state.
    return undefined;
  }
}

/**
 * The user-gesture path: may prompt to re-allow, then syncs. Call only from a
 * click handler.
 */
export async function resyncWithPrompt(
  onProgress: (p: ImportProgress) => void = () => {},
): Promise<ImportProgress | undefined> {
  const handle = await loadHistoryDirectory();
  if (!handle) return undefined;
  const dir = asDirectory(handle);
  const state = await permissionOf(dir);
  if (state === 'prompt' && typeof dir.requestPermission === 'function') {
    try {
      if ((await dir.requestPermission({ mode: 'read' })) !== 'granted') return undefined;
    } catch {
      return undefined;
    }
  } else if (state !== 'granted') {
    return undefined;
  }
  const known = await knownRunIds();
  const fresh = await readNewRunFiles(dir, known);
  if (fresh.length === 0) return undefined;
  return importFiles(fresh, onProgress);
}

/** Forget the folder. The imported runs stay; only the connection goes. */
export async function disconnectFolder(): Promise<void> {
  await setMeta(HISTORY_DIR_META, undefined);
}

/**
 * Background poll while the tab is open: a finished run appears without a
 * reload. Skips ticks while the tab is hidden — the game has your attention,
 * and the sync will catch up the moment you alt-tab back (visibilitychange
 * triggers an immediate check).
 */
export function startFolderPolling(onSynced: (added: number) => void, intervalMs = 30_000): () => void {
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (stopped || running || document.visibilityState === 'hidden') return;
    running = true;
    try {
      const result = await autoSync();
      if (!stopped && result && result.added > 0) onSynced(result.added);
    } finally {
      running = false;
    }
  };

  const interval = window.setInterval(() => void tick(), intervalMs);
  const onVisible = () => {
    if (document.visibilityState === 'visible') void tick();
  };
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    stopped = true;
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

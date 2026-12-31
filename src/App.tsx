/**
 * App shell: loads runs from IndexedDB, computes stats, and routes between
 * views by location.hash (static-host friendly):
 *   #/           Dashboard (or Landing when no data)
 *   #/coach      The coach — top leaks with receipts
 *   #/autopsy    Latest death autopsy; #/autopsy/<runId> for a specific run
 *   #/import     Landing/import screen (always reachable to add more runs)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadAllRuns, migrateIfNeeded } from './lib/db';
import { autoSync, startFolderPolling } from './lib/folderSync';
import { failedImport, importDemoData, importFiles, type ImportProgress } from './lib/import';
import { computeStats } from './lib/stats';
import type { NormalizedRun } from './lib/types';
import Landing from './views/Landing';
import Dashboard from './views/Dashboard';
import Coach from './views/Coach';
import Autopsy from './views/Autopsy';
import CrashScreen from './components/CrashScreen';
import ErrorBoundary from './components/ErrorBoundary';

function useHashRoute(): string {
  const [hash, setHash] = useState(() => window.location.hash || '#/');
  useEffect(() => {
    const onChange = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

export default function App() {
  const [runs, setRuns] = useState<NormalizedRun[] | null>(null);
  const [importState, setImportState] = useState<ImportProgress | null>(null);
  // Set when IndexedDB itself cannot be opened or read — without it the app
  // sat on "Reading your journal…" forever with no way out.
  const [loadError, setLoadError] = useState<unknown>(undefined);
  // Transient "+N runs from your folder" chip after a silent folder sync.
  const [folderNote, setFolderNote] = useState<string | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);
  const hash = useHashRoute();

  const reload = useCallback(async () => {
    try {
      await migrateIfNeeded();
      setRuns(await loadAllRuns());
      setLoadError(undefined);
    } catch (e) {
      setLoadError(e ?? new Error('The journal could not be read.'));
    }
  }, []);

  const noteSync = useCallback(
    (added: number) => {
      void reload();
      setFolderNote(`+${added} ${added === 1 ? 'run' : 'runs'} from your folder`);
      window.clearTimeout(noteTimer.current);
      noteTimer.current = window.setTimeout(() => setFolderNote(null), 8000);
    },
    [reload],
  );

  useEffect(() => {
    void reload();
    // Connected-folder sync: a silent catch-up on load, then a background
    // poll so a just-finished run walks in on its own. Neither ever prompts.
    void autoSync().then((p) => {
      if (p && p.added > 0) noteSync(p.added);
    });
    const stopPolling = startFolderPolling(noteSync);
    return () => {
      stopPolling();
      window.clearTimeout(noteTimer.current);
    };
  }, [reload, noteSync]);

  const handleImport = useCallback(
    async (files: File[]) => {
      let result: ImportProgress;
      try {
        result = await importFiles(files, setImportState);
      } catch (e) {
        result = failedImport(e);
        setImportState(result);
      }
      await reload();
      // Only leave the import screen on a clean import: a redirect used to
      // hide the list of files that failed before anyone could read it.
      if (result.phase === 'done' && result.failed.length === 0) window.location.hash = '#/';
    },
    [reload],
  );

  const handleDemo = useCallback(async () => {
    const result = await importDemoData(setImportState);
    await reload();
    if (result.phase === 'done' && result.failed.length === 0) window.location.hash = '#/';
  }, [reload]);

  const stats = useMemo(() => (runs && runs.length ? computeStats(runs) : null), [runs]);

  if (runs === null) {
    if (loadError !== undefined) return <CrashScreen error={loadError} while="loading" />;
    return <div className="loading">Reading your journal…</div>;
  }

  const hasData = runs.length > 0;
  const route = hash.replace(/^#\/?/, '');
  const [page, param] = route.split('/');

  if (!hasData || page === 'import') {
    return (
      <Landing
        onImport={handleImport}
        onDemo={handleDemo}
        onSynced={reload}
        importState={importState}
        hasData={hasData}
        runs={runs}
      />
    );
  }

  let view: JSX.Element;
  if (page === 'coach') view = <Coach runs={runs} />;
  else if (page === 'autopsy') view = <Autopsy runs={runs} runId={param || undefined} />;
  else view = <Dashboard stats={stats!} runs={runs} />;

  return (
    <div className="shell">
      <header className="topbar">
        <a className="brand" href="#/">
          <span className="brandMark" aria-hidden="true">
            {/* the favicon's dagger-cross, inlined so it can never render as emoji */}
            <svg viewBox="0 0 512 512" fill="none" stroke="currentColor" strokeWidth="52" strokeLinecap="round">
              <line x1="256" y1="72" x2="256" y2="440" />
              <line x1="140" y1="184" x2="372" y2="184" />
            </svg>
          </span>{' '}
          Spire Autopsy
        </a>
        <nav className="nav">
          <a className={!page ? 'on' : ''} href="#/">Dashboard</a>
          <a className={page === 'coach' ? 'on' : ''} href="#/coach">Coach</a>
          <a className={page === 'autopsy' ? 'on' : ''} href="#/autopsy">Autopsy</a>
          <a href="#/import">Add runs</a>
        </nav>
        {folderNote && (
          <span className="syncNote num" role="status">
            {folderNote}
          </span>
        )}
        <span
          className="privacyBadge"
          title="Your run files stay in this browser. An anonymous snapshot leaves only if you click Share."
        >
          0 uploads
        </span>
      </header>
      <main className="content">
        {/* Keyed by route: an error in one view never follows you to the next. */}
        <ErrorBoundary key={hash}>{view}</ErrorBoundary>
      </main>
      <footer className="footer">
        Everything on this page was computed in your browser from your own run files. Nothing uploads unless you send a
        snapshot. Not affiliated with Mega Crit.
      </footer>
    </div>
  );
}

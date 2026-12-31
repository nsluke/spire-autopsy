/**
 * What the user sees instead of a blank page when something throws — in a
 * render (via ErrorBoundary) or while the journal loads from IndexedDB.
 *
 * It has to work when the rest of the app cannot: no data dependencies, no
 * shared view code, and every action guarded. Erasing is two clicks, and a
 * backup is offered first because the erase cannot be undone.
 */
import { useState } from 'react';
import { eraseEverything } from '../lib/db';
import { exportJournal } from '../lib/journal';

type Stage = 'idle' | 'armed' | 'erasing';

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return typeof error === 'string' ? error : 'Unknown error';
}

export default function CrashScreen({ error, while: doing }: { error: unknown; while: 'rendering' | 'loading' }) {
  const [stage, setStage] = useState<Stage>('idle');
  const [note, setNote] = useState<string | null>(null);

  const backup = () => {
    setNote(null);
    exportJournal().then(
      () => setNote('Backup downloaded.'),
      () => setNote('The backup could not be written — the stored data may be unreadable.'),
    );
  };

  const erase = () => {
    if (stage === 'idle') {
      setStage('armed');
      return;
    }
    setStage('erasing');
    eraseEverything().then(
      () => {
        window.location.hash = '#/';
        window.location.reload();
      },
      () => {
        setStage('idle');
        setNote('Could not erase — close other tabs with this site open, then try again.');
      },
    );
  };

  return (
    <div className="crash" role="alert">
      <h1 className="crashTitle">Something broke</h1>
      <p className="crashBody">
        {doing === 'loading'
          ? 'Your journal could not be read from this browser.'
          : 'The page hit an error it could not recover from.'}{' '}
        Your run files are still stored here. Reloading is safe; erasing is the last resort.
      </p>
      <pre className="crashError">{messageOf(error)}</pre>
      <div className="crashActions">
        <button type="button" className="pill on" onClick={() => window.location.reload()}>
          Reload
        </button>
        <button type="button" className="pill" onClick={backup}>
          Download a backup
        </button>
        <button type="button" className="pill crashErase" disabled={stage === 'erasing'} onClick={erase}>
          {stage === 'idle'
            ? 'Erase stored runs…'
            : stage === 'armed'
              ? 'Click again to erase everything'
              : 'Erasing…'}
        </button>
      </div>
      {note && <p className="crashNote">{note}</p>}
    </div>
  );
}

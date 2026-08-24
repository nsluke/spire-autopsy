/**
 * folder-sync.test.ts — the pure core of the connected-folder sync, run on
 * fake directory handles. The two properties that matter:
 *  - nothing is READ until the name listing shows an unknown run;
 *  - the module never calls requestPermission on its own (prompting is the
 *    Landing's click handler's job, autoSync must stay silent).
 */
import { describe, expect, it } from 'vitest';
import { listNewRunNames, permissionOf, readNewRunFiles, type DirectoryLike } from '../src/lib/folderSync';

interface FakeFile {
  kind: 'file' | 'directory';
  getFile?: () => Promise<File>;
  reads?: number;
}

function fakeDir(
  names: string[],
  opts: { queryPermission?: () => Promise<PermissionState>; requestPermission?: () => Promise<PermissionState> } = {},
): { dir: DirectoryLike; reads: Map<string, number>; prompted: () => boolean } {
  const reads = new Map<string, number>();
  let prompted = false;
  const children = names.map<[string, FakeFile]>((name) => [
    name,
    {
      kind: name.endsWith('/') ? 'directory' : 'file',
      getFile: async () => {
        reads.set(name, (reads.get(name) ?? 0) + 1);
        return new File([`{"name":"${name}"}`], name);
      },
    },
  ]);
  const dir: DirectoryLike = {
    entries: async function* () {
      yield* children as [string, { kind: string; getFile?: () => Promise<File> }][];
    },
    queryPermission: opts.queryPermission,
    requestPermission: opts.requestPermission
      ? async () => {
          prompted = true;
          return opts.requestPermission!();
        }
      : undefined,
  };
  return { dir, reads, prompted: () => prompted };
}

const KNOWN = new Set(['1000000001', '1000000002']);

describe('listNewRunNames', () => {
  it('lists only unknown .run files — backups, saves, and folders never count', async () => {
    const { dir, reads } = fakeDir([
      '1000000001.run', // known
      '1000000003.run', // new
      '1000000004.run.backup', // backup — never
      'progress.save', // not a run
      'notes.txt',
      'subfolder/',
    ]);
    expect(await listNewRunNames(dir, KNOWN)).toEqual(['1000000003.run']);
    // a listing reads no file contents at all
    expect([...reads.values()].reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('is empty when everything on disk is already imported', async () => {
    const { dir } = fakeDir(['1000000001.run', '1000000002.run']);
    expect(await listNewRunNames(dir, KNOWN)).toEqual([]);
  });
});

describe('readNewRunFiles', () => {
  it('reads exactly the new runs, and progress.save rides along with them', async () => {
    const { dir, reads } = fakeDir(['1000000001.run', '1000000003.run', 'progress.save']);
    const files = await readNewRunFiles(dir, KNOWN);
    expect(files.map((f) => f.name).sort()).toEqual(['1000000003.run', 'progress.save']);
    expect(reads.get('1000000001.run')).toBeUndefined(); // known: never read
  });

  it('reads nothing at all when no run is new — not even progress.save', async () => {
    const { dir, reads } = fakeDir(['1000000001.run', '1000000002.run', 'progress.save']);
    expect(await readNewRunFiles(dir, KNOWN)).toEqual([]);
    expect([...reads.values()].reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('ships progress.save even when it is listed before the new run', async () => {
    const { dir } = fakeDir(['progress.save', '1000000003.run']);
    const files = await readNewRunFiles(dir, KNOWN);
    expect(files.map((f) => f.name)).toEqual(['1000000003.run', 'progress.save']);
  });

  it('never touches backups', async () => {
    const { dir, reads } = fakeDir(['1000000005.run.backup']);
    expect(await readNewRunFiles(dir, new Set())).toEqual([]);
    expect(reads.get('1000000005.run.backup')).toBeUndefined();
  });
});

describe('permissionOf', () => {
  it('reports the browser state without ever prompting', async () => {
    const granted = fakeDir([], {
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
    });
    expect(await permissionOf(granted.dir)).toBe('granted');
    expect(granted.prompted()).toBe(false);

    const demoted = fakeDir([], {
      queryPermission: async () => 'prompt',
      requestPermission: async () => 'granted',
    });
    expect(await permissionOf(demoted.dir)).toBe('prompt');
    expect(demoted.prompted()).toBe(false);
  });

  it('treats a missing queryPermission as prompt and a throwing one as denied', async () => {
    expect(await permissionOf(fakeDir([]).dir)).toBe('prompt');
    const broken = fakeDir([], {
      queryPermission: async () => {
        throw new DOMException('gone');
      },
    });
    expect(await permissionOf(broken.dir)).toBe('denied');
  });
});

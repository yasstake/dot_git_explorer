// Snapshot of a git directory, to see which files a git command created, changed or removed.
// Pure (no vscode import) so it is tested with node:test.
import * as fs from 'fs';
import * as path from 'path';
import { worktreeStatus } from './git/worktreeStatus';

/** What is remembered about one file: enough to tell that it was rewritten. */
export interface FileStamp {
  size: number;
  mtimeMs: number;
  ino: number;
}

/** Every file and folder under the git dir (paths relative to it, '/'-separated) at one moment. */
export interface Snapshot {
  files: Map<string, FileStamp>;
  dirs: Set<string>;
}

export interface SnapshotDiff {
  added: string[];
  modified: string[];
  deleted: string[];
}

export type Change = 'added' | 'modified' | 'folder';

/** How one tree entry is marked: its own change, or a folder holding changes (and the names removed from it). */
export interface Mark {
  change: Change;
  /** Names of files removed directly from this folder (they are not in the tree any more). */
  deleted: string[];
  /** Number of changed files below this folder. */
  count: number;
}

/** Walk the git dir and stamp every file. Symbolic links are stamped themselves, not followed. */
export async function takeSnapshot(gitDir: string, skip?: (rel: string, name: string, isDir: boolean) => boolean): Promise<Snapshot> {
  const snap: Snapshot = { files: new Map(), dirs: new Set(['']) };
  const walk = async (dir: string, rel: string): Promise<void> => {
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // removed while walking
    }
    await Promise.all(dirents.map(async (d) => {
      const full = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (skip?.(r, d.name, d.isDirectory())) {
        return;
      }
      if (d.isDirectory()) {
        snap.dirs.add(r);
        await walk(full, r);
        return;
      }
      try {
        const st = await fs.promises.lstat(full);
        snap.files.set(r, { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino });
      } catch {
        // removed while walking
      }
    }));
  };
  await walk(gitDir, '');
  return snap;
}

/**
 * Files added, changed or removed between two snapshots. A file counts as changed when its size or
 * modification time differs, or when it was replaced by a new file (git writes most files to a
 * .lock file and renames it over the old one).
 */
export function diffSnapshots(before: Snapshot, after: Snapshot): SnapshotDiff {
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [p, now] of after.files) {
    const was = before.files.get(p);
    if (!was) {
      added.push(p);
    } else if (was.size !== now.size || was.mtimeMs !== now.mtimeMs || was.ino !== now.ino) {
      modified.push(p);
    }
  }
  for (const p of before.files.keys()) {
    if (!after.files.has(p)) {
      deleted.push(p);
    }
  }
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

/**
 * Marks for the tree: each added or changed file, and every existing folder above a change ('' is
 * the git dir). A removed file is listed on the nearest folder that still exists (`dirs`, from the
 * newer snapshot), by its path below that folder.
 */
export function marksFor(diff: SnapshotDiff, dirs: Set<string>): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  const folder = (p: string): Mark => {
    let m = marks.get(p);
    if (!m) {
      m = { change: 'folder', deleted: [], count: 0 };
      marks.set(p, m);
    }
    return m;
  };
  const ancestors = (p: string): string[] => {
    const parts = p.split('/');
    const out = [''];
    for (let i = 1; i < parts.length; i++) {
      out.push(parts.slice(0, i).join('/'));
    }
    return out;
  };
  for (const [list, change] of [[diff.added, 'added'], [diff.modified, 'modified']] as const) {
    for (const p of list) {
      marks.set(p, { change, deleted: [], count: 1 });
      for (const a of ancestors(p)) {
        folder(a).count++;
      }
    }
  }
  for (const p of diff.deleted) {
    const anc = ancestors(p).filter((a) => dirs.has(a));
    for (const a of anc) {
      folder(a).count++;
    }
    const home = anc[anc.length - 1];
    folder(home).deleted.push(home ? p.slice(home.length + 1) : p);
  }
  return marks;
}

/**
 * Snapshot of a working tree: every file except those in `.git` folders and in folders that are
 * ignored as a whole (such as node_modules), which git never looks into either.
 */
export async function takeWorktreeSnapshot(workTree: string, gitDir: string, hashLength = 20): Promise<Snapshot> {
  const status = await worktreeStatus(workTree, gitDir, { hashLength }).catch(() => undefined);
  const ignoredDirs = new Set([...(status?.files ?? [])].filter(([p, f]) => f.code === '!!' && p.endsWith('/')).map(([p]) => p.slice(0, -1)));
  return takeSnapshot(workTree, (rel, name, isDir) => name === '.git' || (isDir && ignoredDirs.has(rel)));
}

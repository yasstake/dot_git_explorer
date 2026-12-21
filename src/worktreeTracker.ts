// git status of the working tree shown in the .git view (for the tooltips of its rows), kept up to date
// while files change. Rows are colored only by the snapshot marks, like the rest of the view.
import * as path from 'path';
import * as vscode from 'vscode';
import { T } from './git/i18n';
import { hashLengthFor } from './gitDir';
import { FileStatus, worktreeStatus, WorktreeStatus } from './git/worktreeStatus';

/** Rows of the working tree have a scheme of their own, so only the snapshot marks decorate them. */
export const WORK_SCHEME = 'dotgit-work';

export function workUri(fsPath: string): vscode.Uri {
  return vscode.Uri.from({ scheme: WORK_SCHEME, path: vscode.Uri.file(fsPath).path });
}

interface Entry {
  gitDir: string;
  status?: WorktreeStatus;
  running?: Promise<WorktreeStatus | undefined>;
  again?: boolean;
  /** Code of every file, by full path, for decorations. */
  byPath: Map<string, FileStatus>;
}

/** What each letter of a status code means, for descriptions and tooltips. */
export function describeStatus(code: string): string {
  switch (code) {
    case '??': return T`untracked (not in the index)`;
    case '!!': return T`ignored`;
    case 'UU': case 'AA': case 'DD': case 'AU': case 'UA': case 'DU': case 'UD': return T`merge conflict`;
  }
  const x = code[0];
  const y = code[1];
  const parts: string[] = [];
  if (x === 'A') parts.push(T`new file in the index`);
  if (x === 'M') parts.push(T`index differs from HEAD`);
  if (x === 'T') parts.push(T`type changed in the index`);
  if (x === 'D') parts.push(T`removed from the index`);
  if (y === 'M') parts.push(T`changed, not in the index yet`);
  if (y === 'T') parts.push(T`type changed, not in the index yet`);
  if (y === 'D') parts.push(T`deleted from the working tree`);
  if (y === 'A') parts.push(T`intent to add (git add -N)`);
  return parts.join(', ');
}

export class WorktreeTracker implements vscode.Disposable {
  /** Fires when any status changed (the tree should be listed again for descriptions and removed files). */
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private readonly entries = new Map<string, Entry>(); // by working tree path

  dispose(): void {
    this.changeEmitter.dispose();
  }

  /** Keep only these working trees. */
  setWorkTrees(list: { workTree: string; gitDir: string }[]): void {
    const keep = new Set(list.map((w) => w.workTree));
    for (const k of [...this.entries.keys()]) {
      if (!keep.has(k)) {
        this.entries.delete(k);
      }
    }
    for (const w of list) {
      if (!this.entries.has(w.workTree)) {
        this.entries.set(w.workTree, { gitDir: w.gitDir, byPath: new Map() });
      }
    }
  }

  /** The current status (worked out once, then on update()). */
  async statusOf(workTree: string): Promise<WorktreeStatus | undefined> {
    const e = this.entries.get(workTree);
    if (!e) {
      return undefined;
    }
    return e.status ?? (await this.compute(workTree, e));
  }

  /** Status of every listed path of a working tree (relative paths, as last worked out). */
  statusEntries(workTree: string): [string, FileStatus][] {
    return [...(this.entries.get(workTree)?.status?.files ?? [])];
  }

  fileStatus(fullPath: string): FileStatus | undefined {
    for (const e of this.entries.values()) {
      const f = e.byPath.get(fullPath);
      if (f) {
        return f;
      }
    }
    return undefined;
  }

  /** Work the status out again for every working tree (called when files change). */
  update(): void {
    for (const [workTree, e] of this.entries) {
      if (e.running) {
        e.again = true;
      } else if (e.status) {
        void this.compute(workTree, e);
      }
    }
  }

  private compute(workTree: string, e: Entry): Promise<WorktreeStatus | undefined> {
    e.running ??= (async () => {
      try {
        const status = await worktreeStatus(workTree, e.gitDir, { hashLength: await hashLengthFor(e.gitDir) });
        this.apply(workTree, e, status);
        return status;
      } catch {
        return e.status;
      } finally {
        e.running = undefined;
        if (e.again) {
          e.again = false;
          void this.compute(workTree, e);
        }
      }
    })();
    return e.running;
  }

  private apply(workTree: string, e: Entry, status: WorktreeStatus): void {
    const byPath = new Map<string, FileStatus>();
    for (const [rel, f] of status.files) {
      byPath.set(path.join(workTree, ...rel.replace(/\/$/, '').split('/')), f);
    }
    const same = e.status !== undefined && e.byPath.size === byPath.size
      && [...byPath].every(([p, f]) => e.byPath.get(p)?.code === f.code && e.byPath.get(p)?.indexOid === f.indexOid);
    e.status = status;
    e.byPath = byPath;
    if (!same) {
      this.changeEmitter.fire();
    }
  }
}

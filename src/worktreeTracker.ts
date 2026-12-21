// Status of the working tree shown in the .git view: a git-status letter and color on every changed,
// untracked or ignored file (and a dot on folders holding changes), kept up to date while files change.
import * as path from 'path';
import * as vscode from 'vscode';
import { T } from './git/i18n';
import { hashLengthFor } from './gitDir';
import { FileStatus, worktreeStatus, WorktreeStatus } from './git/worktreeStatus';

/** Rows of the working tree have a scheme of their own, so only this provider decorates them. */
export const WORK_SCHEME = 'dotgit-work';

export function workUri(fsPath: string): vscode.Uri {
  return vscode.Uri.from({ scheme: WORK_SCHEME, path: vscode.Uri.file(fsPath).path });
}

function workUriPath(uri: vscode.Uri): string {
  return vscode.Uri.from({ scheme: 'file', path: uri.path }).fsPath;
}

interface Entry {
  gitDir: string;
  status?: WorktreeStatus;
  running?: Promise<WorktreeStatus | undefined>;
  again?: boolean;
  /** Folders (relative, '' = root) holding changes, with how many. */
  dirCounts: Map<string, number>;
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

export class WorktreeTracker implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly decoEmitter = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.decoEmitter.event;
  /** Fires when any status changed (the tree should be listed again for descriptions and removed files). */
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;

  private readonly entries = new Map<string, Entry>(); // by working tree path

  dispose(): void {
    this.decoEmitter.dispose();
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
        this.entries.set(w.workTree, { gitDir: w.gitDir, dirCounts: new Map(), byPath: new Map() });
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

  /** Number of changed files below a folder of a working tree. */
  changesBelow(workTree: string, fullPath: string): number {
    const rel = path.relative(workTree, fullPath).split(path.sep).join('/');
    return this.entries.get(workTree)?.dirCounts.get(rel) ?? 0;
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
    const dirCounts = new Map<string, number>();
    for (const [rel, f] of status.files) {
      const clean = rel.replace(/\/$/, '');
      byPath.set(path.join(workTree, ...clean.split('/')), f);
      if (f.code === '!!') {
        continue;
      }
      // Count the change in every folder above it.
      const parts = clean.split('/');
      for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
      }
    }
    const sameCodes = e.status !== undefined && e.byPath.size === byPath.size
      && [...byPath].every(([p, f]) => e.byPath.get(p)?.code === f.code && e.byPath.get(p)?.indexOid === f.indexOid);
    const old = [...e.byPath.keys(), ...[...e.dirCounts.keys()].map((d) => path.join(workTree, ...d.split('/').filter(Boolean)))];
    e.status = status;
    e.byPath = byPath;
    e.dirCounts = dirCounts;
    if (sameCodes) {
      return;
    }
    const now = [...byPath.keys(), ...[...dirCounts.keys()].map((d) => path.join(workTree, ...d.split('/').filter(Boolean)))];
    this.decoEmitter.fire([...new Set([...old, ...now])].map((p) => workUri(p)));
    this.changeEmitter.fire();
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== WORK_SCHEME) {
      return undefined;
    }
    const full = workUriPath(uri);
    const f = this.fileStatus(full);
    if (f) {
      return decorationFor(f);
    }
    for (const [workTree, e] of this.entries) {
      const rel = path.relative(workTree, full);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        continue;
      }
      const n = e.dirCounts.get(rel.split(path.sep).join('/'));
      if (n) {
        return new vscode.FileDecoration('•', T`${n} changed file(s) below`, new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
      }
    }
    return undefined;
  }
}

function decorationFor(f: FileStatus): vscode.FileDecoration {
  const color = (id: string) => new vscode.ThemeColor(id);
  const tip = describeStatus(f.code);
  // The badge is the git status --short code without its blank: "M" alone may be either column,
  // so the color tells them apart (staged colors for the index column).
  const badge = f.code.trim();
  switch (f.code) {
    case '??': return new vscode.FileDecoration(badge, tip, color('gitDecoration.untrackedResourceForeground'));
    case '!!': return new vscode.FileDecoration(badge, tip, color('gitDecoration.ignoredResourceForeground'));
  }
  if (f.code.includes('U') || f.code === 'AA' || f.code === 'DD') {
    return new vscode.FileDecoration(badge, tip, color('gitDecoration.conflictingResourceForeground'));
  }
  const x = f.code[0];
  const y = f.code[1];
  if (y === 'D' || (x === 'D' && y === ' ')) {
    return new vscode.FileDecoration(badge, tip, color(y === 'D' ? 'gitDecoration.deletedResourceForeground' : 'gitDecoration.stageDeletedResourceForeground'));
  }
  if (y !== ' ') {
    return new vscode.FileDecoration(badge, tip, color('gitDecoration.modifiedResourceForeground'));
  }
  return new vscode.FileDecoration(badge, tip, color(x === 'A' ? 'gitDecoration.addedResourceForeground' : 'gitDecoration.stageModifiedResourceForeground'));
}

// The snapshot button: remember every file of the shown git dirs and working directories, then colour
// the files that are added or changed afterwards (and the folders holding them) until the snapshot is cleared.
import * as path from 'path';
import * as vscode from 'vscode';
import { TREE_SCHEME, treeUri } from './treeUri';
import { T } from './git/i18n';
import { diffSnapshots, Mark, marksFor, Snapshot, SnapshotDiff, takeSnapshot, takeWorktreeSnapshot } from './snapshot';
import { WORK_SCHEME, workUri } from './worktreeTracker';
import { hashLengthFor } from './gitDir';
import { changeNotes } from './changeNotes';
import { commonDirOf } from './git/gitPaths';
import { neverChanges, SavedContents } from './savedContents';

const POLL_MS = 2000;

interface Tracked {
  /** The git dir, or the working directory when `gitDir` is its git dir. */
  root: string;
  gitDir: string;
  work: boolean;
  before: Snapshot;
  /** The files as last seen, to notice a file that changes again. */
  last: Snapshot;
  diff: SnapshotDiff;
  /** Git dirs only: contents at the snapshot of the files git rewrites. In memory, never on disk. */
  saved?: SavedContents;
}

export class SnapshotTracker implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly decoEmitter = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.decoEmitter.event;
  private readonly stateEmitter = new vscode.EventEmitter<void>();
  /** Fires when tracking starts or stops, or the set of changes differs. */
  readonly onDidChange = this.stateEmitter.event;
  /** Fires when files appeared or went away, so the trees should be listed again. */
  private readonly filesEmitter = new vscode.EventEmitter<void>();
  readonly onDidAddOrRemoveFiles = this.filesEmitter.event;

  /** Fires when any file changed again, or tracking starts or stops. */
  private readonly contentsEmitter = new vscode.EventEmitter<void>();
  readonly onDidChangeContents = this.contentsEmitter.event;

  private tracked: Tracked[] = [];
  private marks = new Map<string, Mark>(); // by row URI (scheme + full path)
  /** When the snapshot was taken; undefined while there is none. */
  takenAt: Date | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private again = false;

  get isTracking(): boolean {
    return this.takenAt !== undefined;
  }

  dispose(): void {
    this.stopTimer();
    this.decoEmitter.dispose();
    this.stateEmitter.dispose();
    this.filesEmitter.dispose();
    this.contentsEmitter.dispose();
  }

  async start(gitDirs: string[], workTrees: { workTree: string; gitDir: string }[] = []): Promise<void> {
    const tracked: Tracked[] = [];
    const empty = () => ({ added: [], modified: [], deleted: [] });
    for (const gitDir of await rootsToTrack(gitDirs)) {
      const before = await takeSnapshot(gitDir);
      tracked.push({ root: gitDir, gitDir, work: false, before, last: before, diff: empty(), saved: await SavedContents.save(gitDir, before) });
    }
    for (const w of workTrees) {
      const before = await snap(w.workTree, w.gitDir, true);
      tracked.push({ root: w.workTree, gitDir: w.gitDir, work: true, before, last: before, diff: empty() });
    }
    const old = [...this.marks.keys()];
    this.tracked = tracked;
    this.takenAt = new Date();
    this.marks = new Map();
    this.fireDecorations(old);
    await vscode.commands.executeCommand('setContext', 'dotGitExplorer.tracking', true);
    this.stateEmitter.fire();
    this.contentsEmitter.fire();
    this.stopTimer();
    this.timer = setInterval(() => void this.update(), POLL_MS);
  }

  async clear(): Promise<void> {
    this.stopTimer();
    const old = [...this.marks.keys()];
    const hadFileChanges = this.tracked.some((t) => t.diff.added.length + t.diff.deleted.length > 0);
    this.tracked = [];
    this.takenAt = undefined;
    this.marks = new Map();
    this.fireDecorations(old);
    await vscode.commands.executeCommand('setContext', 'dotGitExplorer.tracking', false);
    this.stateEmitter.fire();
    this.contentsEmitter.fire();
    if (hadFileChanges) {
      this.filesEmitter.fire();
    }
  }

  /** Compare the git dirs with the snapshot again (also called when the file watcher sees a change). */
  update(): Promise<void> {
    if (!this.isTracking) {
      return Promise.resolve();
    }
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.compare().finally(() => {
      this.running = undefined;
      if (this.again) {
        this.again = false;
        void this.update();
      }
    });
    return this.running;
  }

  private async compare(): Promise<void> {
    const marks = new Map<string, Mark>();
    let changed = false;
    let contentsChanged = false;
    let filesAddedOrRemoved = false;
    for (const t of this.tracked) {
      const now = await snap(t.root, t.gitDir, t.work);
      if (!this.isTracking) {
        return; // cleared while walking
      }
      const diff = diffSnapshots(t.before, now);
      const sinceLast = diffSnapshots(t.last, now);
      contentsChanged ||= sinceLast.added.length + sinceLast.modified.length + sinceLast.deleted.length > 0;
      t.last = now;
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
      if (!same(diff.added, t.diff.added) || !same(diff.deleted, t.diff.deleted)) {
        filesAddedOrRemoved = true;
      }
      if (filesAddedOrRemoved || !same(diff.modified, t.diff.modified)) {
        changed = true;
      }
      t.diff = diff;
      for (const [rel, m] of marksFor(diff, now.dirs)) {
        const full = rel ? path.join(t.root, ...rel.split('/')) : t.root;
        marks.set((t.work ? workUri(full) : treeUri(full)).toString(), m);
      }
    }
    if (contentsChanged) {
      this.contentsEmitter.fire();
    }
    if (!changed) {
      return;
    }
    const touched = new Set([...this.marks.keys(), ...marks.keys()]);
    this.marks = marks;
    this.fireDecorations([...touched]);
    this.stateEmitter.fire();
    if (filesAddedOrRemoved) {
      this.filesEmitter.fire();
    }
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== TREE_SCHEME && uri.scheme !== WORK_SCHEME) {
      return undefined;
    }
    const m = this.marks.get(uri.toString());
    if (!m) {
      return undefined;
    }
    if (m.change === 'added') {
      return new vscode.FileDecoration('A', T`Added after the snapshot`, new vscode.ThemeColor('gitDecoration.addedResourceForeground'));
    }
    if (m.change === 'modified') {
      return new vscode.FileDecoration('M', T`Changed after the snapshot`, new vscode.ThemeColor('gitDecoration.modifiedResourceForeground'));
    }
    const onlyDeleted = m.deleted.length === m.count;
    const tip = T`${m.count} change(s) below after the snapshot` +
      (m.deleted.length ? T` (removed: ${m.deleted.join(', ')})` : '');
    return new vscode.FileDecoration(
      m.deleted.length ? 'D' : '•',
      tip,
      new vscode.ThemeColor(onlyDeleted ? 'gitDecoration.deletedResourceForeground' : 'gitDecoration.modifiedResourceForeground'),
    );
  }

  /** One line for the top of the tree while tracking. */
  message(): string | undefined {
    if (!this.takenAt) {
      return undefined;
    }
    const time = this.takenAt.toLocaleTimeString();
    const n = (k: keyof SnapshotDiff) => this.tracked.reduce((acc, t) => acc + t.diff[k].length, 0);
    return T`Tracking changes since the snapshot at ${time}: ${n('added')} added, ${n('modified')} changed, ${n('deleted')} removed`;
  }

  /** What the snapshot remembers of the git dir a file is in. */
  savedFor(file: string): SavedContents | undefined {
    return this.tracked.find((t) => t.saved && (file + path.sep).startsWith(t.root + path.sep))?.saved;
  }

  /** Changed files whose contents can be compared with the snapshot (not objects and packs, which never change). */
  comparable(): { gitDir: string; rel: string; sign: string }[] {
    return this.tracked.filter((t) => !t.work).flatMap((t) =>
      ([['A', t.diff.added], ['M', t.diff.modified], ['D', t.diff.deleted]] as const).flatMap(([sign, list]) =>
        list.filter((rel) => !neverChanges(rel)).map((rel) => ({ gitDir: t.gitDir, rel, sign }))));
  }

  /** The git dir of a file that is marked as changed (`M`) and whose contents can be compared with the snapshot. */
  changedIn(file: string): string | undefined {
    return this.comparable().find(({ gitDir, rel, sign }) => sign === 'M' && path.join(gitDir, ...rel.split('/')) === file)?.gitDir;
  }

  hasChanged(file: string): boolean {
    return this.changedIn(file) !== undefined;
  }

  /** Every change as text with what it means, removed files included (they are no longer in the tree). */
  async report(): Promise<string> {
    if (!this.takenAt) {
      return T`No snapshot. Press the snapshot button, run a git command, and the files it touches are coloured.`;
    }
    const lines = [T`Changes in .git and the working directory since the snapshot at ${this.takenAt.toLocaleString()}`, ''];
    for (const t of this.tracked) {
      const notes = t.saved ? await changeNotes(t.gitDir, t.diff, t.saved.source) : undefined;
      lines.push(t.work ? T`${t.root} (working directory)` : t.root);
      const section = (title: string, list: string[], sign: string) => {
        lines.push(`  ${title} (${list.length})`);
        for (const p of list) {
          lines.push(`    ${sign} ${p}`, ...(notes?.get(p) ?? []).map((n) => `        ${n}`));
        }
      };
      section(T`Added`, t.diff.added, 'A');
      section(T`Changed`, t.diff.modified, 'M');
      section(T`Removed`, t.diff.deleted, 'D');
      lines.push('');
    }
    return lines.join('\n');
  }

  private fireDecorations(keys: string[]): void {
    if (keys.length) {
      this.decoEmitter.fire(keys.map((k) => vscode.Uri.parse(k)));
    }
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}

/**
 * A linked worktree writes its objects and branches to the main git dir, so that is tracked too.
 * A git dir inside another one (worktrees/<name>, modules/<name>) is covered by the outer one.
 */
async function rootsToTrack(gitDirs: string[]): Promise<string[]> {
  const all = [...new Set([...gitDirs, ...(await Promise.all(gitDirs.map(commonDirOf)))])];
  return all.filter((d) => !all.some((other) => other !== d && d.startsWith(other + path.sep)));
}

async function snap(root: string, gitDir: string, work: boolean): Promise<Snapshot> {
  return work ? takeWorktreeSnapshot(root, gitDir, await hashLengthFor(gitDir)) : takeSnapshot(root);
}

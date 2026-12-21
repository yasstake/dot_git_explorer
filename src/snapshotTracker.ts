// The snapshot button: remember every file of the shown git dirs and working directories, then colour
// the files that are added or changed afterwards (and the folders holding them) until the snapshot is cleared.
import * as path from 'path';
import * as vscode from 'vscode';
import { TREE_SCHEME, treeUri } from './treeUri';
import { T } from './git/i18n';
import { diffSnapshots, Mark, marksFor, Snapshot, SnapshotDiff, takeSnapshot, takeWorktreeSnapshot } from './snapshot';
import { WORK_SCHEME, workUri } from './worktreeTracker';
import { hashLengthFor } from './gitDir';

const POLL_MS = 2000;

interface Tracked {
  /** The git dir, or the working directory when `gitDir` is its git dir. */
  root: string;
  gitDir: string;
  work: boolean;
  before: Snapshot;
  diff: SnapshotDiff;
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

  private tracked: Tracked[] = [];
  private marks = new Map<string, Mark>(); // by row URI (scheme + full path)
  private takenAt: Date | undefined;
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
  }

  async start(gitDirs: string[], workTrees: { workTree: string; gitDir: string }[] = []): Promise<void> {
    const tracked: Tracked[] = [];
    const empty = () => ({ added: [], modified: [], deleted: [] });
    for (const gitDir of gitDirs) {
      tracked.push({ root: gitDir, gitDir, work: false, before: await takeSnapshot(gitDir), diff: empty() });
    }
    for (const w of workTrees) {
      tracked.push({ root: w.workTree, gitDir: w.gitDir, work: true, before: await snap(w.workTree, w.gitDir, true), diff: empty() });
    }
    const old = [...this.marks.keys()];
    this.tracked = tracked;
    this.takenAt = new Date();
    this.marks = new Map();
    this.fireDecorations(old);
    await vscode.commands.executeCommand('setContext', 'dotGitExplorer.tracking', true);
    this.stateEmitter.fire();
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
    let filesAddedOrRemoved = false;
    for (const t of this.tracked) {
      const now = await snap(t.root, t.gitDir, t.work);
      if (!this.isTracking) {
        return; // cleared while walking
      }
      const diff = diffSnapshots(t.before, now);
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

  /** Every change as text, removed files included (they are no longer in the tree). */
  report(): string {
    if (!this.takenAt) {
      return T`No snapshot. Press the snapshot button, run a git command, and the files it touches are coloured.`;
    }
    const lines = [T`Changes in .git and the working directory since the snapshot at ${this.takenAt.toLocaleString()}`, ''];
    for (const t of this.tracked) {
      lines.push(t.work ? T`${t.root} (working directory)` : t.root);
      const section = (title: string, list: string[], sign: string) => {
        lines.push(`  ${title} (${list.length})`);
        for (const p of list) {
          lines.push(`    ${sign} ${p}`);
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

async function snap(root: string, gitDir: string, work: boolean): Promise<Snapshot> {
  return work ? takeWorktreeSnapshot(root, gitDir, await hashLengthFor(gitDir)) : takeSnapshot(root);
}

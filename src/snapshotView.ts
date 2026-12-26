// Read-only virtual documents of the snapshot: a file as it was then or is now (the two sides of
// "Compare with Snapshot"), and the list of changes. Nothing is written to disk.
import * as path from 'path';
import * as vscode from 'vscode';
import { renderFile } from './fileRender';
import { DISK } from './git/fileSource';
import { T } from './git/i18n';
import type { SnapshotTracker } from './snapshotTracker';

export const SNAPSHOT_SCHEME = 'dotgit-snapshot';
export const CHANGES_SCHEME = 'dotgit-changes';

export function changesUri(gitDir: string): vscode.Uri {
  return vscode.Uri.from({ scheme: CHANGES_SCHEME, path: `/${T`Changes since snapshot`}`, query: new URLSearchParams({ gitDir }).toString() });
}

function sideUri(file: string, gitDir: string, side: 'then' | 'now', id: number): vscode.Uri {
  return vscode.Uri.from({
    scheme: SNAPSHOT_SCHEME, path: vscode.Uri.file(file).path,
    query: new URLSearchParams({ gitDir, side, id: String(id) }).toString(),
  });
}

/** Open the decoded file as it was at the snapshot next to how it is now. */
export async function compareWithSnapshot(tracker: SnapshotTracker, file: string, gitDir: string, options: vscode.TextDocumentShowOptions = {}): Promise<void> {
  if (!tracker.takenAt) {
    void vscode.window.showInformationMessage(T`Dot Git Explorer: take a snapshot first, then compare after running a git command.`);
    return;
  }
  const id = tracker.takenAt.getTime();
  await vscode.commands.executeCommand('vscode.diff', sideUri(file, gitDir, 'then', id), sideUri(file, gitDir, 'now', id),
    T`${path.basename(file)} (snapshot ${tracker.takenAt.toLocaleTimeString()} ↔ now)`, { preview: true, ...options });
}

export class SnapshotViewProvider implements vscode.TextDocumentContentProvider, vscode.DocumentLinkProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly tracker: SnapshotTracker) {
    this.subscription = tracker.onDidChangeContents(() => this.refresh());
  }

  /** Render the open list of changes and "now" sides again. The side showing the snapshot never changes. */
  refresh(): void {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme === CHANGES_SCHEME || (doc.uri.scheme === SNAPSHOT_SCHEME && new URLSearchParams(doc.uri.query).get('side') === 'now')) {
        this.changeEmitter.fire(doc.uri);
      }
    }
  }

  dispose(): void {
    this.subscription.dispose();
    this.changeEmitter.dispose();
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    if (uri.scheme === CHANGES_SCHEME) {
      return this.tracker.report();
    }
    const file = vscode.Uri.file(uri.path).fsPath;
    const params = new URLSearchParams(uri.query);
    const gitDir = params.get('gitDir') ?? path.dirname(file);
    try {
      if (params.get('side') === 'now') {
        return await renderFile(gitDir, file, DISK);
      }
      const saved = String(this.tracker.takenAt?.getTime()) === params.get('id') ? this.tracker.savedFor(file) : undefined;
      if (!saved) {
        return T`This snapshot has been cleared.` + '\n';
      }
      switch (saved.state(file)) {
        case 'absent':
          return T`This file did not exist when the snapshot was taken.` + '\n';
        case 'too-large':
          return T`This file was too large to be remembered with the snapshot, so it cannot be compared.` + '\n';
        case 'not-saved':
          return T`The contents of this file were not remembered with the snapshot.` + '\n';
        default:
          return await renderFile(gitDir, file, saved.source);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return T`This file does not exist any more.` + '\n';
      }
      return T`Could not decode ${file}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  /** In the list of changes, the path of a file that can be compared opens the comparison. */
  provideDocumentLinks(doc: vscode.TextDocument): vscode.DocumentLink[] {
    const text = doc.getText().split('\n');
    return this.tracker.comparable().flatMap(({ gitDir, rel, sign }) => {
      const root = text.indexOf(gitDir);
      const line = root < 0 ? -1 : text.indexOf(`    ${sign} ${rel}`, root);
      if (line < 0) {
        return [];
      }
      const args = encodeURIComponent(JSON.stringify([{ fullPath: path.join(gitDir, ...rel.split('/')), gitDir }]));
      const link = new vscode.DocumentLink(new vscode.Range(line, 6, line, 6 + rel.length),
        vscode.Uri.parse(`command:dotGitExplorer.compareWithSnapshot?${args}`));
      link.tooltip = T`Compare with the snapshot`;
      return [link];
    });
  }
}

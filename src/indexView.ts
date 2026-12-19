import { T } from './git/i18n';
import * as path from 'path';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { formatIndex, parseIndex } from './git/indexFile';
import { hashLengthFor } from './gitDir';

export const INDEX_SCHEME = 'dotgit-index';

/** Virtual read-only documents showing a decoded .git/index. URI path = index file path. */
export class IndexViewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly watchers = new Map<string, vscode.Disposable>();

  static uriFor(indexPath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({
      scheme: INDEX_SCHEME,
      path: vscode.Uri.file(indexPath).path,
      query: new URLSearchParams({ gitDir }).toString(),
    });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const indexPath = vscode.Uri.file(uri.path).fsPath;
    const gitDir = new URLSearchParams(uri.query).get('gitDir') ?? path.dirname(indexPath);
    this.watch(uri, indexPath);
    try {
      const buf = await fs.promises.readFile(indexPath);
      return formatIndex(parseIndex(buf, await hashLengthFor(gitDir)));
    } catch (err) {
      return T`Could not decode ${indexPath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  private watch(uri: vscode.Uri, indexPath: string): void {
    const key = uri.toString();
    if (this.watchers.has(key)) {
      return;
    }
    // git replaces the index by renaming index.lock, so watch create/change/delete.
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(indexPath)), path.basename(indexPath)),
    );
    const fire = () => this.changeEmitter.fire(uri);
    w.onDidChange(fire);
    w.onDidCreate(fire);
    w.onDidDelete(fire);
    this.watchers.set(key, w);
  }

  dispose(): void {
    this.watchers.forEach((w) => w.dispose());
    this.watchers.clear();
    this.changeEmitter.dispose();
  }
}

import { T } from './git/i18n';
import * as path from 'path';
import * as vscode from 'vscode';
import { renderStateFile } from './stateRender';

export const STATE_SCHEME = 'dotgit-file';

/**
 * Read-only decoded views of the small files of a git dir (config, hooks, messages, rebase /
 * cherry-pick / bisect state, shallow, info/*, objects/info/*, .keep, .promisor) and of .mtimes.
 * URI path = the file. Re-renders when the file changes.
 */
export class StateViewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly watchers = new Map<string, vscode.Disposable>();

  static uriFor(filePath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({ scheme: STATE_SCHEME, path: vscode.Uri.file(filePath).path, query: new URLSearchParams({ gitDir }).toString() });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const filePath = vscode.Uri.file(uri.path).fsPath;
    const gitDir = new URLSearchParams(uri.query).get('gitDir') ?? path.dirname(filePath);
    this.watch(uri, filePath);
    try {
      return await renderStateFile(gitDir, filePath);
    } catch (err) {
      return T`Could not decode ${filePath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  private watch(uri: vscode.Uri, filePath: string): void {
    const key = uri.toString();
    if (this.watchers.has(key)) {
      return;
    }
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(filePath)), path.basename(filePath)),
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


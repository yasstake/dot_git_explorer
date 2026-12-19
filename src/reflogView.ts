import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatReflog, parseReflog, refNameFromLogPath } from './git/reflog';

export const REFLOG_SCHEME = 'dotgit-reflog';

/** Read-only decoded views of reflog files. URI path = the log file. Re-renders when git appends to it. */
export class ReflogViewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly watchers = new Map<string, vscode.Disposable>();

  static uriFor(logPath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({
      scheme: REFLOG_SCHEME,
      path: vscode.Uri.file(logPath).path,
      query: new URLSearchParams({ gitDir }).toString(),
    });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const logPath = vscode.Uri.file(uri.path).fsPath;
    const gitDir = new URLSearchParams(uri.query).get('gitDir') ?? '';
    this.watch(uri, logPath);
    try {
      const buf = await fs.promises.readFile(logPath);
      return formatReflog(parseReflog(buf, refNameFromLogPath(path.relative(gitDir, logPath))));
    } catch (err) {
      return T`Could not decode ${logPath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  private watch(uri: vscode.Uri, logPath: string): void {
    const key = uri.toString();
    if (this.watchers.has(key)) {
      return;
    }
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(logPath)), path.basename(logPath)),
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

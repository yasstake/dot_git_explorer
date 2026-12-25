import * as vscode from 'vscode';
import { T } from './git/i18n';
import { pathInGitDir } from './git/gitPaths';
import { filePurpose } from './git/purpose';
import { PACK_ENTRY_SCHEME } from './packView';

const wrappers: { scheme: string; emitter: vscode.EventEmitter<vscode.Uri> }[] = [];

/**
 * Wrap a decoded-view provider so every view starts with one line saying what the file is for,
 * and so that all open views can be rendered again (e.g. after the display language changes).
 */
export function withPurpose(scheme: string, inner: vscode.TextDocumentContentProvider): vscode.TextDocumentContentProvider & vscode.Disposable {
  const emitter = new vscode.EventEmitter<vscode.Uri>();
  const forward = inner.onDidChange?.((uri) => emitter.fire(uri));
  const entry = { scheme, emitter };
  wrappers.push(entry);
  return {
    onDidChange: emitter.event,
    async provideTextDocumentContent(uri: vscode.Uri, token: vscode.CancellationToken): Promise<string> {
      const text = (await inner.provideTextDocumentContent(uri, token)) ?? '';
      const filePath = vscode.Uri.file(uri.path).fsPath;
      const gitDir = new URLSearchParams(uri.query).get('gitDir');
      if (!gitDir) {
        return text;
      }
      const purpose = filePurpose(await pathInGitDir(gitDir, filePath), uri.scheme === PACK_ENTRY_SCHEME);
      return T`# What this file is for: ${purpose}` + `\n${text}`;
    },
    dispose() {
      forward?.dispose();
      emitter.dispose();
      wrappers.splice(wrappers.indexOf(entry), 1);
    },
  };
}

/** Render every open decoded view again. */
export function refreshAllViews(): void {
  for (const doc of vscode.workspace.textDocuments) {
    for (const w of wrappers) {
      if (doc.uri.scheme === w.scheme) {
        w.emitter.fire(doc.uri);
      }
    }
  }
}

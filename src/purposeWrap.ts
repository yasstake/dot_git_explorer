import * as path from 'path';
import * as vscode from 'vscode';
import { filePurpose } from './git/purpose';
import { PACK_ENTRY_SCHEME } from './packView';

/** Wrap a decoded-view provider so every view starts with one line saying what the file is for. */
export function withPurpose(inner: vscode.TextDocumentContentProvider): vscode.TextDocumentContentProvider {
  return {
    onDidChange: inner.onDidChange,
    async provideTextDocumentContent(uri: vscode.Uri, token: vscode.CancellationToken): Promise<string> {
      const text = (await inner.provideTextDocumentContent(uri, token)) ?? '';
      const filePath = vscode.Uri.file(uri.path).fsPath;
      const gitDir = new URLSearchParams(uri.query).get('gitDir');
      if (!gitDir) {
        return text;
      }
      const purpose = filePurpose(path.relative(gitDir, filePath), uri.scheme === PACK_ENTRY_SCHEME);
      return `# What this file is for: ${purpose}\n${text}`;
    },
  };
}

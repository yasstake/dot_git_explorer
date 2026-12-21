import * as vscode from 'vscode';

/**
 * The `.git` view gives each row a URI of its own scheme instead of a `file:` URI, so that
 * decorations from VS Code and other extensions (the Git extension's ignored / untracked colors,
 * problems, ...) are not applied there. Only this extension's snapshot marks decorate these rows.
 * File icons and labels still come from the path.
 */
export const TREE_SCHEME = 'dotgit-tree';

export function treeUri(fsPath: string): vscode.Uri {
  return vscode.Uri.from({ scheme: TREE_SCHEME, path: vscode.Uri.file(fsPath).path });
}

/** The file system path of a row URI. */
export function treeUriPath(uri: vscode.Uri): string {
  return vscode.Uri.from({ scheme: 'file', path: uri.path }).fsPath;
}

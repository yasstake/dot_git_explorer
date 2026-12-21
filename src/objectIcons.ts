import * as vscode from 'vscode';

/**
 * One icon per git object type, used by both views so the same kind of object always looks the
 * same: commit, tree (a directory listing), blob (file contents), tag (annotated tag).
 */
export function objectTypeIcon(type: string | undefined): vscode.ThemeIcon {
  switch (type) {
    case 'commit':
      return new vscode.ThemeIcon('git-commit', new vscode.ThemeColor('charts.blue'));
    case 'tree':
      return new vscode.ThemeIcon('list-tree', new vscode.ThemeColor('charts.green'));
    case 'blob':
      return new vscode.ThemeIcon('file');
    case 'tag':
      return new vscode.ThemeIcon('tag', new vscode.ThemeColor('charts.yellow'));
    default:
      return new vscode.ThemeIcon('symbol-object');
  }
}

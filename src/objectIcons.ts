import * as vscode from 'vscode';

/**
 * Icon colors by role, shared by both views. They are contributed in package.json
 * (contributes.colors), so users can change them with workbench.colorCustomizations.
 * Red and orange are kept for problems in the index, so no role uses them.
 */
export type IconRole = 'commit' | 'tree' | 'blob' | 'tag' | 'ref' | 'index' | 'pack';

export function roleIcon(id: string, role: IconRole): vscode.ThemeIcon {
  return new vscode.ThemeIcon(id, new vscode.ThemeColor(`dotGitExplorer.${role}Icon`));
}

/**
 * One icon per git object type, used by both views so the same kind of object always looks the
 * same: commit, tree (a directory listing), blob (file contents), tag (annotated tag).
 */
export function objectTypeIcon(type: string | undefined): vscode.ThemeIcon {
  switch (type) {
    case 'commit':
      return roleIcon('git-commit', 'commit');
    case 'tree':
      return roleIcon('list-tree', 'tree');
    case 'blob':
      // Not 'file': on a row with a resourceUri (the .git view) VS Code replaces that icon with
      // the file icon theme's and drops the color.
      return roleIcon('symbol-file', 'blob');
    case 'tag':
      return roleIcon('tag', 'tag');
    default:
      return new vscode.ThemeIcon('symbol-object');
  }
}

/** Icon of a ref by its name (HEAD, refs/heads/main, packed-refs, ...). */
export function refIcon(name: string): vscode.ThemeIcon {
  return roleIcon(
    name === 'packed-refs' ? 'references' : name.startsWith('refs/tags/') ? 'tag' : name.startsWith('refs/') ? 'git-branch' : 'target',
    'ref');
}

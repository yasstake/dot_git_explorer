import * as path from 'path';
import * as vscode from 'vscode';
import {
  describeEntry, isIndexFile, isKnownBinary, isLooseObject, isPackFile, isPackIndex, listDir, resolveGitDir,
} from './gitDir';
import { IndexViewProvider } from './indexView';
import { ObjectViewProvider } from './objectView';
import { PackViewProvider } from './packView';

/** A node in the tree: either a repository root (one per workspace folder) or a path under it. */
export class GitNode {
  constructor(
    readonly fullPath: string,
    readonly gitDir: string,
    readonly isDirectory: boolean,
    readonly rootLabel?: string,
  ) {}

  get relPath(): string {
    return path.relative(this.gitDir, this.fullPath);
  }

  get isRoot(): boolean {
    return this.rootLabel !== undefined;
  }
}

export class GitTreeProvider implements vscode.TreeDataProvider<GitNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<GitNode | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  private roots: GitNode[] | undefined;

  dispose(): void {
    this.changeEmitter.dispose();
  }

  refresh(): void {
    this.roots = undefined;
    this.changeEmitter.fire(undefined);
  }

  /** All git directories currently shown (used to set up file watchers). */
  async getGitDirs(): Promise<string[]> {
    return (await this.loadRoots()).map((r) => r.gitDir);
  }

  getTreeItem(node: GitNode): vscode.TreeItem {
    const uri = vscode.Uri.file(node.fullPath);

    if (node.isRoot) {
      const item = new vscode.TreeItem(node.rootLabel!, vscode.TreeItemCollapsibleState.Expanded);
      item.iconPath = new vscode.ThemeIcon('repo');
      item.description = node.gitDir;
      item.tooltip = node.gitDir;
      item.contextValue = 'gitEntry.root';
      item.resourceUri = uri;
      return item;
    }

    const item = new vscode.TreeItem(
      uri,
      node.isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    item.description = describeEntry(node.relPath);
    item.tooltip = node.fullPath;
    item.contextValue = node.isDirectory ? 'gitEntry.dir' : 'gitEntry.file';

    if (!node.isDirectory) {
      if (isIndexFile(node.relPath)) {
        // Show the binary index decoded as text; the raw file is still available from the context menu.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Index',
          arguments: [IndexViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = new vscode.ThemeIcon('list-flat');
        item.contextValue = 'gitEntry.file.index';
      } else if (isLooseObject(node.relPath)) {
        // Show the zlib-compressed object decoded; the raw file is still available from the context menu.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Object',
          arguments: [ObjectViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = new vscode.ThemeIcon('symbol-object');
        item.contextValue = 'gitEntry.file.object';
      } else if (isPackIndex(node.relPath) || isPackFile(node.relPath)) {
        const isIdx = isPackIndex(node.relPath);
        item.command = {
          command: 'vscode.open',
          title: isIdx ? 'Open Decoded Pack Index' : 'Open Decoded Pack',
          arguments: [
            isIdx ? PackViewProvider.indexUri(node.fullPath, node.gitDir) : PackViewProvider.packUri(node.fullPath, node.gitDir),
            { preview: true },
          ],
        };
        item.iconPath = new vscode.ThemeIcon(isIdx ? 'list-ordered' : 'package');
        item.contextValue = isIdx ? 'gitEntry.file.packIndex' : 'gitEntry.file.pack';
      } else if (isKnownBinary(node.relPath)) {
        // Let VS Code pick a suitable editor (it offers "open anyway" / hex editor for binaries).
        item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
        item.iconPath = new vscode.ThemeIcon('file-binary');
      } else {
        item.command = { command: 'vscode.open', title: 'Open', arguments: [uri, { preview: true }] };
      }
    }
    return item;
  }

  async getChildren(node?: GitNode): Promise<GitNode[]> {
    if (!node) {
      const roots = await this.loadRoots();
      // With a single repository, skip the extra root level and show .git contents directly.
      if (roots.length === 1) {
        return this.listChildren(roots[0]);
      }
      return roots;
    }
    return this.listChildren(node);
  }

  getParent(node: GitNode): GitNode | undefined {
    if (node.isRoot) {
      return undefined;
    }
    const parentPath = path.dirname(node.fullPath);
    if (parentPath === node.gitDir) {
      return this.roots && this.roots.length > 1 ? this.roots.find((r) => r.gitDir === node.gitDir) : undefined;
    }
    return new GitNode(parentPath, node.gitDir, true);
  }

  private async listChildren(node: GitNode): Promise<GitNode[]> {
    try {
      const entries = await listDir(node.fullPath);
      return entries.map((e) => new GitNode(e.fullPath, node.gitDir, e.isDirectory));
    } catch (err) {
      vscode.window.showWarningMessage(`Dot Git Explorer: cannot read ${node.fullPath}: ${String(err)}`);
      return [];
    }
  }

  private async loadRoots(): Promise<GitNode[]> {
    if (this.roots) {
      return this.roots;
    }
    const folders = vscode.workspace.workspaceFolders ?? [];
    const roots: GitNode[] = [];
    for (const folder of folders) {
      if (folder.uri.scheme !== 'file') {
        continue;
      }
      const gitDir = await resolveGitDir(folder.uri.fsPath);
      if (gitDir) {
        roots.push(new GitNode(gitDir, gitDir, true, folder.name));
      }
    }
    this.roots = roots;
    return roots;
  }
}

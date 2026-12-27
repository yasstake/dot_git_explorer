import { T } from './git/i18n';
import * as path from 'path';
import * as vscode from 'vscode';
import { rawUri } from './rawFileSystem';
import { treeUri } from './treeUri';
import type { Repositories } from './repositories';
import {
  describeEntry, FileLink, fileLink, hashLengthFor, isCommitGraph, isIndexFile, isKnownBinary, isLooseObject, isMtimes, isMultiPackIndex, isNestedGitDir, isPackBitmap,
  isPackFile, isPackIndex, isRefFile, isReflog, isRevIndex, listDir,
} from './gitDir';
import { GraphViewProvider } from './graphView';
import { IndexViewProvider } from './indexView';
import { ObjectViewProvider } from './objectView';
import { PackViewProvider } from './packView';
import { ReflogViewProvider } from './reflogView';
import { RefViewProvider } from './refView';
import { stateFileSpec, StateKind } from './git/stateFiles';
import { StateViewProvider } from './stateView';
import { readLooseObjectType } from './git/objects';
import { objectTypeIcon, refIcon, roleIcon } from './objectIcons';
import { describeStatus, workUri, WorktreeTracker } from './worktreeTracker';
import { neverChanges } from './savedContents';

const STATE_ICONS: Partial<Record<StateKind, string>> = {
  config: 'settings-gear', description: 'note', exclude: 'eye-closed', attributes: 'symbol-property', sparse: 'filter',
  hook: 'zap', message: 'comment', todo: 'checklist', bisectLog: 'search', shallow: 'fold', alternates: 'link',
  keep: 'lock', promisor: 'cloud-download', patch: 'diff', mbox: 'mail', pathLink: 'link', graphChain: 'layers', authorScript: 'person', socket: 'plug', cookie: 'pulse',
};
/**
 * A node in the tree: a repository root (one per workspace folder), or a real file or folder
 * under it. Hierarchies read from inside files (pack contents, ref -> commit -> tree) are in the
 * separate "Git objects" view, so everything here exists on disk.
 */
export class GitNode {
  constructor(
    readonly fullPath: string,
    readonly gitDir: string,
    readonly isDirectory: boolean,
    readonly rootLabel?: string,
    /** Set when the file is a link (symbolic link, symbolic ref, or a stored path). */
    readonly link?: FileLink,
    /** For loose objects: the type read from the object header (commit, tree, blob, tag). */
    readonly objectType?: string,
    /** Set for the working tree and everything in it: the working tree folder. */
    readonly workTree?: string,
  ) {}

  /** The "working directory" node, shown first under its repository. */
  get isWorkRoot(): boolean {
    return this.workTree !== undefined && this.fullPath === this.workTree;
  }

  /** Path inside the working tree, '/'-separated ('' for the working tree itself). */
  get workRel(): string {
    return this.workTree ? path.relative(this.workTree, this.fullPath).split(path.sep).join('/') : '';
  }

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

  /** Compare mode: a click on a file changed after the snapshot compares it, instead of opening it. */
  compareMode = false;

  private roots: GitNode[] | undefined;
  /** Working tree of each shown git dir. */
  private workTrees = new Map<string, string>();

  constructor(private readonly repos: Repositories, private readonly work: WorktreeTracker) {}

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

  /** Working trees of the shown git dirs (used to set up file watchers). */
  async getWorkTrees(): Promise<string[]> {
    await this.loadRoots();
    return [...this.workTrees.values()];
  }

  /** Working trees with their git dirs (for the snapshot). */
  async getWorkTreeDirs(): Promise<{ workTree: string; gitDir: string }[]> {
    await this.loadRoots();
    return [...this.workTrees].map(([gitDir, workTree]) => ({ gitDir, workTree }));
  }

  getTreeItem(node: GitNode): vscode.TreeItem {
    if (node.workTree) {
      return this.workItem(node);
    }
    const uri = treeUri(node.fullPath);

    if (node.isRoot) {
      const item = new vscode.TreeItem(node.rootLabel!, vscode.TreeItemCollapsibleState.Expanded);
      item.iconPath = new vscode.ThemeIcon('repo');
      item.description = node.gitDir;
      item.tooltip = node.gitDir;
      item.contextValue = 'gitEntry.root';
      item.resourceUri = uri;
      return item;
    }

    if (node.link?.kind === 'symlink' || node.link?.kind === 'path') {
      // Points to another place: a click goes there instead of showing a copy of it here.
      return this.linkItem(node, node.link);
    }

    const expandable = node.isDirectory;
    const item = new vscode.TreeItem(
      uri,
      expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    item.description = node.fullPath === node.gitDir ? T`submodule git dir` : describeEntry(node.relPath);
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
        item.iconPath = roleIcon('checklist', 'index');
        item.contextValue = 'gitEntry.file.index';
      } else if (isLooseObject(node.relPath)) {
        // Show the zlib-compressed object decoded; the raw file is still available from the context menu.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Object',
          arguments: [ObjectViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = objectTypeIcon(node.objectType);
        if (node.objectType) {
          item.description = `${node.objectType} · ${item.description}`;
        }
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
        item.iconPath = roleIcon(isIdx ? 'list-ordered' : 'package', 'pack');
        item.contextValue = isIdx ? 'gitEntry.file.packIndex' : 'gitEntry.file.pack';
      } else if (isRevIndex(node.relPath) || isPackBitmap(node.relPath)) {
        const isRev = isRevIndex(node.relPath);
        item.command = {
          command: 'vscode.open',
          title: isRev ? 'Open Decoded Reverse Index' : 'Open Decoded Bitmap',
          arguments: [
            isRev ? PackViewProvider.revUri(node.fullPath, node.gitDir) : PackViewProvider.bitmapUri(node.fullPath, node.gitDir),
            { preview: true },
          ],
        };
        item.iconPath = roleIcon(isRev ? 'arrow-swap' : 'symbol-array', 'pack');
        item.contextValue = isRev ? 'gitEntry.file.rev' : 'gitEntry.file.bitmap';
      } else if (isCommitGraph(node.relPath) || isMultiPackIndex(node.relPath)) {
        const isGraph = isCommitGraph(node.relPath);
        item.command = {
          command: 'vscode.open',
          title: isGraph ? 'Open Decoded Commit Graph' : 'Open Decoded Multi-Pack Index',
          arguments: [
            isGraph ? GraphViewProvider.commitGraphUri(node.fullPath, node.gitDir) : GraphViewProvider.midxUri(node.fullPath, node.gitDir),
            { preview: true },
          ],
        };
        item.iconPath = isGraph ? roleIcon('git-merge', 'commit') : roleIcon('library', 'pack');
        item.contextValue = isGraph ? 'gitEntry.file.commitGraph' : 'gitEntry.file.midx';
      } else if (isRefFile(node.relPath)) {
        // Shown decoded with where it leads (the Git objects view walks commit -> tree -> blob).
        item.iconPath = refIcon(node.relPath.split(path.sep).join('/').replace(/^worktrees\/[^/]+\//, ''));
        item.contextValue = 'gitEntry.file.ref';
        if (node.link?.kind === 'symref') {
          item.description = `→ ${node.link.shown}${node.link.target ? '' : T`  (no commit yet)`}`;
          item.contextValue = 'gitEntry.file.ref.link';
        }
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Ref',
          arguments: [RefViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
      } else if (isReflog(node.relPath)) {
        // Text, but shown split into fields with clickable object ids; Open Raw File shows the text itself.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Reflog',
          arguments: [ReflogViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = roleIcon('history', 'ref');
        item.contextValue = 'gitEntry.file.reflog';
      } else if (stateFileSpec(node.relPath) || isMtimes(node.relPath)) {
        // Small text files (config, hooks, messages, rebase / cherry-pick / bisect state, ...) and .mtimes,
        // shown line by line with what each line means; Open Raw File shows the file itself.
        const spec = stateFileSpec(node.relPath);
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded File',
          arguments: [StateViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = !spec ? roleIcon('clock', 'pack')
          : spec.kind === 'infoPacks' ? roleIcon('package', 'pack')
          : spec.kind === 'infoRefs' ? roleIcon('references', 'ref')
          : new vscode.ThemeIcon(STATE_ICONS[spec.kind] ?? 'file-text');
        if (spec?.kind === 'hook' && !node.relPath.endsWith('.sample')) {
          item.iconPath = new vscode.ThemeIcon('zap', new vscode.ThemeColor('charts.yellow'));
        }
        item.contextValue = 'gitEntry.file.text';
      } else if (isKnownBinary(node.relPath)) {
        // Let VS Code pick a suitable editor (it offers "open anyway" / hex editor for binaries).
        item.command = { command: 'vscode.open', title: 'Open', arguments: [rawUri(node.fullPath)] };
        item.iconPath = new vscode.ThemeIcon('file-binary');
      } else {
        item.command = { command: 'vscode.open', title: 'Open', arguments: [rawUri(node.fullPath), { preview: true }] };
      }
      if (this.compareMode && item.command && !neverChanges(node.relPath.split(path.sep).join('/'))) {
        // Whether the file has changed is looked up at the click: rows are not listed again for every change.
        item.command = { command: 'dotGitExplorer.openOrCompare', title: 'Open or Compare with Snapshot', arguments: [node, item.command] };
      }
    }
    return item;
  }

  /** The view an ordinary click on a file opens. */
  viewUri(node: GitNode): vscode.Uri | undefined {
    const command = this.getTreeItem(node).command;
    const open = command?.command === 'dotGitExplorer.openOrCompare' ? command.arguments?.[1] as vscode.Command : command;
    return open?.arguments?.[0] as vscode.Uri | undefined;
  }

  /** The command that opens a file's decoded view (used from the context menu of link files). */
  decodedCommand(node: GitNode): vscode.Command | undefined {
    if (!stateFileSpec(node.relPath)) {
      return undefined;
    }
    return {
      command: 'vscode.open', title: 'Open Decoded File',
      arguments: [StateViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
    };
  }

  /** A row of the working tree. Like the rest of the view, only the snapshot marks color it; the tooltip gives its git status. */
  private workItem(node: GitNode): vscode.TreeItem {
    const uri = workUri(node.fullPath);
    if (node.isWorkRoot) {
      const item = new vscode.TreeItem(T`Working directory`, vscode.TreeItemCollapsibleState.Collapsed);
      item.description = node.fullPath;
      item.tooltip = T`The working tree: the checked-out files that git compares with the index and HEAD.\n` +
        T`Press the snapshot button to mark files added or changed after it, as in .git. Hover a file to see its git status.\n${node.fullPath}`;
      item.iconPath = new vscode.ThemeIcon('root-folder');
      item.contextValue = 'workEntry.root';
      item.resourceUri = uri;
      return item;
    }
    const item = new vscode.TreeItem(uri, node.isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    const f = this.work.fileStatus(node.fullPath);
    const lines = [node.fullPath];
    if (f) {
      lines.push(`git status: ${f.code.replace(/ /g, '·')}  ${describeStatus(f.code)}`);
      if (f.untrackedToo) {
        lines.push(T`A new file with the same name is untracked (??).`);
      }
      if (f.indexOid) {
        lines.push(T`index: ${f.indexOid}`);
      }
      if (f.headOid) {
        lines.push(T`HEAD:  ${f.headOid}`);
      }
      if (f.ignoredBy) {
        lines.push(T`ignored by ${f.ignoredBy}`);
      }
    }
    item.tooltip = lines.join('\n');
    item.contextValue = node.isDirectory ? 'workEntry.dir' : 'workEntry.file';
    if (!node.isDirectory) {
      // The user's own file, not part of .git: opened for editing, as in the Explorer.
      item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(node.fullPath), { preview: true }] };
    }
    return item;
  }

  private linkItem(node: GitNode, link: FileLink): vscode.TreeItem {
    const uri = treeUri(node.fullPath);
    const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
    const what = link.kind === 'symlink' ? T`symbolic link` : describeEntry(node.relPath) ?? T`path`;
    item.description = `→ ${link.shown}${link.target ? '' : T`  (missing)`}`;
    item.tooltip = `${node.fullPath}\n${what} → ${link.target ?? T`${link.shown} (does not exist)`}` +
      (link.kind === 'path' ? T`\nRight-click → Open Decoded View to see the file itself.` : '');
    item.iconPath = new vscode.ThemeIcon(link.target ? 'link' : 'warning');
    item.contextValue = link.kind === 'path' ? 'gitEntry.file.text.link' : 'gitEntry.link';
    if (link.target) {
      item.command = { command: 'dotGitExplorer.followLink', title: 'Follow Link', arguments: [node] };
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
    if (node.workTree) {
      if (node.isWorkRoot) {
        return this.roots && this.roots.length > 1 ? this.roots.find((r) => r.gitDir === node.gitDir) : undefined;
      }
      return new GitNode(path.dirname(node.fullPath), node.gitDir, true, undefined, undefined, undefined, node.workTree);
    }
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
    if (node.workTree) {
      return this.listWorkChildren(node);
    }
    if (!node.isDirectory || node.link?.kind === 'symlink') {
      return [];
    }
    const workTree = node.isRoot ? this.workTrees.get(node.gitDir) : undefined;
    const workNode = workTree ? [new GitNode(workTree, node.gitDir, true, undefined, undefined, undefined, workTree)] : [];
    return [...workNode, ...(await this.listGitChildren(node))];
  }

  /** A folder of the working tree: what is on disk, without .git. */
  private async listWorkChildren(node: GitNode): Promise<GitNode[]> {
    if (!node.isDirectory) {
      return [];
    }
    const workTree = node.workTree!;
    await this.work.statusOf(workTree);
    let entries: Awaited<ReturnType<typeof listDir>> = [];
    try {
      entries = await listDir(node.fullPath);
    } catch {
      // removed meanwhile
    }
    const out = entries.filter((e) => e.name !== '.git')
      .map((e) => new GitNode(e.fullPath, node.gitDir, e.isDirectory && !e.isSymlink, undefined, undefined, undefined, workTree));
    return out.sort((a, b) => a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1)
      : path.basename(a.fullPath) < path.basename(b.fullPath) ? -1 : path.basename(a.fullPath) > path.basename(b.fullPath) ? 1 : 0);
  }

  private async listGitChildren(node: GitNode): Promise<GitNode[]> {
    try {
      const entries = await listDir(node.fullPath);
      const out: GitNode[] = [];
      for (const e of entries) {
        // A submodule's git dir (modules/<name>) becomes the git dir of everything below it.
        const nested = e.isDirectory && !e.isSymlink && (await isNestedGitDir(node.gitDir, e.fullPath));
        const link = await fileLink(node.gitDir, e.fullPath).catch(() => undefined);
        // A symbolic link to a folder is shown as a link, not expanded: its files are not in this folder.
        out.push(new GitNode(e.fullPath, nested ? e.fullPath : node.gitDir, e.isDirectory && !e.isSymlink, undefined, link));
      }
      // Loose objects get an icon for their type, read from the start of each file.
      return Promise.all(out.map(async (n) => !n.isDirectory && !n.link && isLooseObject(n.relPath)
        ? new GitNode(n.fullPath, n.gitDir, false, undefined, undefined,
          await readLooseObjectType(n.fullPath).catch(() => undefined))
        : n));
    } catch (err) {
      vscode.window.showWarningMessage(`Dot Git Explorer: cannot read ${node.fullPath}: ${String(err)}`);
      return [];
    }
  }

  private async loadRoots(): Promise<GitNode[]> {
    if (this.roots) {
      return this.roots;
    }
    const repos = await this.repos.list();
    const roots = repos.map((r) => new GitNode(r.gitDir, r.gitDir, true, r.label));
    this.workTrees = new Map(repos.filter((r) => r.workTree).map((r) => [r.gitDir, r.workTree!]));
    this.work.setWorkTrees([...this.workTrees].map(([gitDir, workTree]) => ({ gitDir, workTree })));
    // Work the status out now, so the collapsed working directory row already shows the number of changes.
    this.workTrees.forEach((workTree) => void this.work.statusOf(workTree));
    this.roots = roots;
    return roots;
  }
}

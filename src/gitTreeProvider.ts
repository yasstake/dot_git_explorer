import * as path from 'path';
import * as vscode from 'vscode';
import {
  describeEntry, hashLengthFor, isCommitGraph, isIndexFile, isKnownBinary, isLooseObject, isMtimes, isMultiPackIndex, isNestedGitDir, isPackBitmap,
  isPackFile, isPackIndex, isRefFile, isReflog, isRevIndex, listDir, resolveGitDir,
} from './gitDir';
import { listPacks, PackReader } from './git/packFile';
import { ObjectLink, objectChildren, refTargets } from './git/objectWalk';
import { describeObject, locateObject } from './git/store';
import { GraphViewProvider } from './graphView';
import { IndexViewProvider } from './indexView';
import { ObjectViewProvider } from './objectView';
import { PackViewProvider } from './packView';
import { ReflogViewProvider } from './reflogView';
import { RefViewProvider } from './refView';
import { stateFileSpec, StateKind } from './git/stateFiles';
import { StateViewProvider } from './stateView';

const STATE_ICONS: Partial<Record<StateKind, string>> = {
  config: 'settings-gear', description: 'note', exclude: 'eye-closed', attributes: 'symbol-property', sparse: 'filter',
  hook: 'zap', message: 'comment', todo: 'checklist', bisectLog: 'search', shallow: 'fold', alternates: 'link',
  keep: 'lock', promisor: 'cloud-download', patch: 'diff', mbox: 'mail', pathLink: 'link', infoPacks: 'package',
  infoRefs: 'references', graphChain: 'layers', authorScript: 'person',
};
/** One object stored inside a .pack file, shown as a child of the pack node. */
export interface PackEntryInfo {
  offset: number;
  oid?: string;
  typeName: string;
  /** Size of the stored (decompressed) data; for deltas, of the delta itself. */
  size: number;
  /** Bytes the entry takes in the pack. */
  inPack: number;
  baseOffset?: number;
  baseOid?: string;
}

/** An object reached from a ref (or from another object), shown as a child node. */
export interface ObjectNodeInfo {
  oid: string;
  /** How the parent refers to it ("tree", "parent", a file name, a ref name). */
  name: string;
  type?: string;
  summary?: string;
  mode?: string;
  /** Where the object view opens (loose object or packed entry); undefined if not found. */
  uri?: vscode.Uri;
  /** Unique path of names from the ref file, for tree item ids. */
  key: string;
}

/**
 * A node in the tree: a repository root (one per workspace folder), a path under it,
 * or an object inside a .pack file (`packEntry` set; `fullPath` is then the pack file).
 */
export class GitNode {
  constructor(
    readonly fullPath: string,
    readonly gitDir: string,
    readonly isDirectory: boolean,
    readonly rootLabel?: string,
    readonly packEntry?: PackEntryInfo,
    readonly objectNode?: ObjectNodeInfo,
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

    if (node.packEntry) {
      return this.packEntryItem(node, node.packEntry);
    }
    if (node.objectNode) {
      return this.objectItem(node.objectNode);
    }

    const expandable = node.isDirectory || isPackFile(node.relPath) || isRefFile(node.relPath);
    const item = new vscode.TreeItem(
      uri,
      expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    item.description = node.fullPath === node.gitDir ? 'submodule git dir' : describeEntry(node.relPath);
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
        item.iconPath = new vscode.ThemeIcon(isRev ? 'arrow-swap' : 'symbol-array');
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
        item.iconPath = new vscode.ThemeIcon(isGraph ? 'git-merge' : 'library');
        item.contextValue = isGraph ? 'gitEntry.file.commitGraph' : 'gitEntry.file.midx';
      } else if (isRefFile(node.relPath)) {
        // Shown decoded with where it leads; expand to walk commit -> tree -> blob.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Ref',
          arguments: [RefViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.contextValue = 'gitEntry.file.ref';
      } else if (isReflog(node.relPath)) {
        // Text, but shown split into fields with clickable object ids; Open Raw File shows the text itself.
        item.command = {
          command: 'vscode.open',
          title: 'Open Decoded Reflog',
          arguments: [ReflogViewProvider.uriFor(node.fullPath, node.gitDir), { preview: true }],
        };
        item.iconPath = new vscode.ThemeIcon('history');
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
        item.iconPath = new vscode.ThemeIcon(spec ? STATE_ICONS[spec.kind] ?? 'file-text' : 'clock');
        if (spec?.kind === 'hook' && !node.relPath.endsWith('.sample')) {
          item.iconPath = new vscode.ThemeIcon('zap', new vscode.ThemeColor('charts.yellow'));
        }
        item.contextValue = 'gitEntry.file.text';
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

  private objectItem(o: ObjectNodeInfo): vscode.TreeItem {
    const type = o.type ?? '?';
    const expandable = o.uri !== undefined && (type === 'commit' || type === 'tree' || type === 'tag');
    const item = new vscode.TreeItem(`${o.name}`,
      expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = o.key;
    item.description = `${type} ${o.oid.slice(0, 12)}${o.summary ? `  ${o.summary}` : ''}${o.uri ? '' : '  (not found)'}`;
    item.tooltip = [`${type} ${o.oid}`, ...(o.mode ? [`mode ${o.mode}`] : []), ...(o.summary ? [o.summary] : [])].join('\n');
    item.iconPath = new vscode.ThemeIcon(
      type === 'commit' ? 'git-commit' : type === 'tree' ? 'folder' : type === 'tag' ? 'tag'
        : type.startsWith('commit') ? 'repo' : 'file');
    item.contextValue = 'gitEntry.object';
    if (o.uri) {
      item.command = { command: 'vscode.open', title: 'Open Object', arguments: [o.uri, { preview: true }] };
    }
    return item;
  }

  /** Turn object links into child nodes, locating each object so a click can open it. */
  private async toObjectNodes(node: GitNode, links: ObjectLink[], parentKey: string, describe: boolean): Promise<GitNode[]> {
    const hashLength = await hashLengthFor(node.gitDir);
    const packs = await listPacks(node.gitDir);
    const out: GitNode[] = [];
    for (const l of links) {
      const loc = await locateObject(node.gitDir, l.oid, hashLength, packs);
      let type = l.typeHint;
      let summary: string | undefined;
      if (loc && (describe || !type || type === 'commit' || type === 'tag')) {
        const d = await describeObject(node.gitDir, l.oid, hashLength, packs).catch(() => ({} as { type?: string; summary?: string }));
        type = d.type ?? type;
        summary = d.summary;
      }
      const uri = !loc ? undefined : loc.kind === 'loose'
        ? ObjectViewProvider.uriFor(loc.path, node.gitDir)
        : PackViewProvider.entryUri(loc.packPath, loc.offset, node.gitDir);
      out.push(new GitNode(node.fullPath, node.gitDir, false, undefined, undefined, {
        oid: l.oid, name: l.name, type, summary, mode: l.mode, uri, key: `${parentKey}/${l.name}@${l.oid}`,
      }));
    }
    return out;
  }

  private packEntryItem(node: GitNode, e: PackEntryInfo): vscode.TreeItem {
    const isDelta = e.typeName.endsWith('delta');
    const shortOid = e.oid ? e.oid.slice(0, 12) : `@${e.offset}`;
    const item = new vscode.TreeItem(`${shortOid}  ${e.typeName}`, vscode.TreeItemCollapsibleState.None);
    item.id = `${node.fullPath}#${e.offset}`;
    const base = e.baseOid ?? (e.baseOffset !== undefined ? `@${e.baseOffset}` : undefined);
    item.description = isDelta
      ? `delta of ${base && base.length >= 12 && !base.startsWith('@') ? base.slice(0, 12) : base}, ${e.inPack} B in pack`
      : `${e.size} B, ${e.inPack} B in pack`;
    item.tooltip = [
      `object ${e.oid ?? '(not in the .idx)'}`,
      `stored as ${e.typeName}${isDelta ? ' (differences from a base object)' : ''}`,
      `offset ${e.offset} in ${path.basename(node.fullPath)}`,
      `stored data ${e.size} bytes, ${e.inPack} bytes in the pack`,
      ...(base ? [`base ${base}`] : []),
    ].join('\n');
    item.iconPath = new vscode.ThemeIcon(
      isDelta ? 'diff' : e.typeName === 'commit' ? 'git-commit' : e.typeName === 'tree' ? 'list-tree'
        : e.typeName === 'tag' ? 'tag' : 'file');
    item.contextValue = 'gitEntry.packEntry';
    item.command = {
      command: 'vscode.open',
      title: 'Open Packed Object',
      arguments: [PackViewProvider.entryUri(node.fullPath, e.offset, node.gitDir), { preview: true }],
    };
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
    if (node.packEntry || node.objectNode) {
      return undefined; // only used by reveal(), which this view does not call for these nodes
    }
    const parentPath = path.dirname(node.fullPath);
    if (parentPath === node.gitDir) {
      return this.roots && this.roots.length > 1 ? this.roots.find((r) => r.gitDir === node.gitDir) : undefined;
    }
    return new GitNode(parentPath, node.gitDir, true);
  }

  private async listChildren(node: GitNode): Promise<GitNode[]> {
    if (node.objectNode) {
      try {
        const o = node.objectNode;
        const { children } = await objectChildren(node.gitDir, o.oid, await hashLengthFor(node.gitDir), await listPacks(node.gitDir));
        return this.toObjectNodes(node, children, o.key, false);
      } catch (err) {
        vscode.window.showWarningMessage(`Dot Git Explorer: cannot read object ${node.objectNode.oid}: ${String(err)}`);
        return [];
      }
    }
    if (!node.isDirectory) {
      if (isPackFile(node.relPath) && !node.packEntry) {
        return this.listPackEntries(node);
      }
      if (isRefFile(node.relPath)) {
        try {
          return this.toObjectNodes(node, await refTargets(node.gitDir, node.fullPath), node.fullPath, true);
        } catch (err) {
          vscode.window.showWarningMessage(`Dot Git Explorer: cannot resolve ${node.fullPath}: ${String(err)}`);
          return [];
        }
      }
      return [];
    }
    try {
      const entries = await listDir(node.fullPath);
      const out: GitNode[] = [];
      for (const e of entries) {
        // A submodule's git dir (modules/<name>) becomes the git dir of everything below it.
        const nested = e.isDirectory && (await isNestedGitDir(node.gitDir, e.fullPath));
        out.push(new GitNode(e.fullPath, nested ? e.fullPath : node.gitDir, e.isDirectory));
      }
      return out;
    } catch (err) {
      vscode.window.showWarningMessage(`Dot Git Explorer: cannot read ${node.fullPath}: ${String(err)}`);
      return [];
    }
  }

  /** Objects stored in a .pack, in file order (needs the .idx next to it). */
  private async listPackEntries(node: GitNode): Promise<GitNode[]> {
    let reader: PackReader | undefined;
    try {
      reader = await PackReader.open(node.fullPath, await hashLengthFor(node.gitDir));
      const entries = await reader.listEntries();
      return entries.map((h) => new GitNode(node.fullPath, node.gitDir, false, undefined, {
        offset: h.offset,
        oid: h.oid,
        typeName: h.typeName,
        size: h.size,
        inPack: h.end - h.offset,
        baseOffset: h.baseOffset,
        baseOid: h.baseOid ?? (h.baseOffset !== undefined ? reader!.oidAt(h.baseOffset) : undefined),
      }));
    } catch (err) {
      vscode.window.showWarningMessage(`Dot Git Explorer: cannot list objects in ${node.fullPath}: ${String(err)}`);
      return [];
    } finally {
      reader?.close();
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

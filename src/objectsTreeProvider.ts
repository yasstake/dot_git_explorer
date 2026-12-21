import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { objectTypeIcon } from './objectIcons';
import type { Repositories } from './repositories';
import { hashLengthFor } from './gitDir';
import { listPacks, PackReader } from './git/packFile';
import { IndexHealth, ObjectLink, indexHealth, indexTargets, objectChildren } from './git/objectWalk';
import { listRefs, resolveRefChain } from './git/refs';
import { describeObject, locateObject } from './git/store';
import { IndexViewProvider } from './indexView';
import { ObjectViewProvider } from './objectView';
import { PackViewProvider } from './packView';
import { RefViewProvider } from './refView';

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
  /** Unique path of names from the ref, for tree item ids. */
  key: string;
  /** Shown as an entry of the index (not reached from a ref). */
  fromIndex?: boolean;
  /** Index entries: merge stage (0 normal). */
  stage?: number;
}

export type ObjectsNodeKind = 'repo' | 'index' | 'refs' | 'packs' | 'ref' | 'pack' | 'packEntry' | 'object';

/**
 * A node of the "Git objects" view. Nothing here is a file or folder of its own: these are
 * hierarchies read from inside files (refs -> commits -> trees -> blobs, objects inside a .pack).
 */
export class ObjectsNode {
  constructor(
    readonly kind: ObjectsNodeKind,
    readonly gitDir: string,
    readonly label: string,
    /** ref: the ref name; pack: the .pack path. */
    readonly ref?: string,
    readonly packPath?: string,
    readonly packEntry?: PackEntryInfo,
    readonly objectNode?: ObjectNodeInfo,
    readonly description?: string,
    /** index: path of the index file, when it exists. */
    readonly filePath?: string,
    /** index: what is wrong in the file, if anything. */
    readonly indexHealth?: IndexHealth,
  ) {}
}

export class ObjectsTreeProvider implements vscode.TreeDataProvider<ObjectsNode>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<ObjectsNode | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private readonly repositories: Repositories) {}

  dispose(): void {
    this.changeEmitter.dispose();
  }

  refresh(): void {
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(node: ObjectsNode): vscode.TreeItem {
    switch (node.kind) {
      case 'repo': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon('repo');
        item.description = node.gitDir;
        item.contextValue = 'gitObject.repo';
        return item;
      }
      case 'index': {
        const item = new vscode.TreeItem(node.label,
          node.filePath ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
        item.id = `${node.gitDir}#index`;
        item.contextValue = node.filePath ? 'gitObject.index' : 'gitObject.noIndex';
        const h = node.indexHealth;
        const problems = h ? indexProblems(h) : [];
        const broken = !!h && (!!h.unreadable || h.checksumMismatch || h.badExtensions.length > 0);
        item.iconPath = new vscode.ThemeIcon(broken ? 'error' : 'checklist',
          broken ? new vscode.ThemeColor(RED) : h?.conflictedPaths ? new vscode.ThemeColor(ORANGE) : undefined);
        item.description = [node.description, ...problems].filter(Boolean).join('  ');
        item.tooltip = [
          T`The index (staging area, .git/index): the cache tree root (TREE extension) and every entry, each linked to the object it records. Click to open the decoded index.`,
          ...(h?.unreadable ? [T`Could not decode: ${h.unreadable}`] : []),
          ...problems,
          T`Colors: red = not valid (checksum mismatch, undecodable data, object missing), orange = merge conflict stage.`,
        ].join('\n');
        if (node.filePath) {
          item.command = {
            command: 'vscode.open', title: 'Open Decoded Index', arguments: [IndexViewProvider.uriFor(node.filePath, node.gitDir), { preview: true }],
          };
        }
        return item;
      }
      case 'refs':
      case 'packs': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `${node.gitDir}#${node.kind}`;
        item.iconPath = new vscode.ThemeIcon(node.kind === 'refs' ? 'references' : 'package');
        item.description = node.description;
        item.contextValue = `gitObject.${node.kind}`;
        item.tooltip = node.kind === 'refs'
          ? T`Every ref (loose files under refs/ and lines of packed-refs) and what it leads to: commit -> tree -> blobs.`
          : T`The objects stored inside each packfile, in file order.`;
        return item;
      }
      case 'ref': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `${node.gitDir}#ref:${node.ref}`;
        item.iconPath = new vscode.ThemeIcon(node.ref === 'HEAD' ? 'target' : node.ref!.startsWith('refs/tags/') ? 'tag' : 'git-branch');
        item.description = node.description;
        item.tooltip = `${node.ref}${node.description ? `\n${node.description}` : ''}`;
        item.contextValue = 'gitObject.ref';
        item.command = {
          command: 'vscode.open', title: 'Open Ref', arguments: [RefViewProvider.uriFor(refFilePath(node.gitDir, node.ref!), node.gitDir), { preview: true }],
        };
        return item;
      }
      case 'pack': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `${node.packPath}#pack`;
        item.iconPath = new vscode.ThemeIcon('package');
        item.tooltip = node.packPath;
        item.contextValue = 'gitObject.pack';
        item.command = {
          command: 'vscode.open', title: 'Open Decoded Pack', arguments: [PackViewProvider.packUri(node.packPath!, node.gitDir), { preview: true }],
        };
        return item;
      }
      case 'packEntry':
        return this.packEntryItem(node, node.packEntry!);
      default:
        return this.objectItem(node.objectNode!);
    }
  }

  async getChildren(node?: ObjectsNode): Promise<ObjectsNode[]> {
    try {
      if (!node) {
        const repos = await this.repos();
        return repos.length === 1 ? this.groups(repos[0].gitDir) : repos;
      }
      switch (node.kind) {
        case 'repo':
          return this.groups(node.gitDir);
        case 'index': {
          const links = await indexTargets(node.gitDir, await hashLengthFor(node.gitDir));
          return links ? this.toObjectNodes(node.gitDir, links, `${node.gitDir}#index`, false) : [];
        }
        case 'refs':
          return this.listRefNodes(node.gitDir);
        case 'packs':
          return (await listPacks(node.gitDir)).map((p) => new ObjectsNode('pack', node.gitDir, path.basename(p), undefined, p));
        case 'pack':
          return this.listPackEntries(node);
        case 'ref': {
          const chain = await resolveRefChain(node.gitDir, node.ref!);
          const last = chain.steps[chain.steps.length - 1];
          return last?.oid ? this.toObjectNodes(node.gitDir, [{ name: 'target', oid: last.oid }], `${node.gitDir}#ref:${node.ref}`, true) : [];
        }
        case 'object': {
          const o = node.objectNode!;
          const { children } = await objectChildren(node.gitDir, o.oid, await hashLengthFor(node.gitDir), await listPacks(node.gitDir));
          return this.toObjectNodes(node.gitDir, children, o.key, false);
        }
        default:
          return [];
      }
    } catch (err) {
      vscode.window.showWarningMessage(`Dot Git Explorer: ${String(err)}`);
      return [];
    }
  }

  private async groups(gitDir: string): Promise<ObjectsNode[]> {
    const packs = await listPacks(gitDir);
    const indexPath = path.join(gitDir, 'index');
    const health = await indexHealth(gitDir, await hashLengthFor(gitDir));
    return [
      new ObjectsNode('index', gitDir, T`Index (staging area) → blobs`, undefined, undefined, undefined, undefined,
        health === undefined ? T`(no index file)` : T`${health.entryCount} entries`, health === undefined ? undefined : indexPath, health),
      new ObjectsNode('refs', gitDir, T`Refs → commits → trees → blobs`),
      new ObjectsNode('packs', gitDir, T`Objects inside packfiles`, undefined, undefined, undefined, undefined, T`${packs.length} pack(s)`),
    ];
  }

  private async listRefNodes(gitDir: string): Promise<ObjectsNode[]> {
    const refs = await listRefs(gitDir);
    return refs.map((r) => new ObjectsNode('ref', gitDir, r.name, r.name, undefined, undefined, undefined,
      `${r.symbolicTarget ? `→ ${r.symbolicTarget}  ` : ''}${r.oid ? r.oid.slice(0, 12) : T`(no commit yet)`}${r.source === 'packed' ? '  (packed-refs)' : ''}`));
  }

  private async repos(): Promise<ObjectsNode[]> {
    return (await this.repositories.list()).map((r) => new ObjectsNode('repo', r.gitDir, r.label));
  }

  private objectItem(o: ObjectNodeInfo): vscode.TreeItem {
    const type = o.type ?? '?';
    const expandable = o.uri !== undefined && (type === 'commit' || type === 'tree' || type === 'tag');
    const item = new vscode.TreeItem(`${o.name}`,
      expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = o.key;
    item.description = `${type} ${o.oid.slice(0, 12)}${o.summary ? `  ${o.summary}` : ''}${o.uri ? '' : T`  (not found)`}`;
    item.tooltip = [`${type} ${o.oid}`, ...(o.mode ? [`mode ${o.mode}`] : []), ...(o.summary ? [o.summary] : [])].join('\n');
    // Not folder / file icons: these are objects, not entries of a directory.
    // A tree entry with mode 160000 (submodule commit) has type "commit (submodule)".
    item.iconPath = type.startsWith('commit ') ? new vscode.ThemeIcon('repo') : objectTypeIcon(type);
    // Index entries: red when the recorded object is missing, orange for a merge conflict stage.
    // (Objects reached from refs keep their usual colors; a submodule commit is never in this repository.)
    if (o.fromIndex && !o.uri && !type.startsWith('commit ')) {
      item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor(RED));
      item.tooltip += T`\nNot valid: the object this entry records is not in the repository.`;
    } else if (o.fromIndex && o.stage) {
      item.iconPath = new vscode.ThemeIcon((item.iconPath as vscode.ThemeIcon).id, new vscode.ThemeColor(ORANGE));
      item.tooltip += T`\nMerge conflict: this path has stages 1-3 until the conflict is resolved.`;
    }
    // An object that is not in the repository has no file to show in the .git view.
    item.contextValue = o.uri ? 'gitObject.object' : 'gitObject.missingObject';
    if (o.uri) {
      item.command = { command: 'vscode.open', title: 'Open Object', arguments: [o.uri, { preview: true }] };
    }
    return item;
  }

  /** Turn object links into child nodes, locating each object so a click can open it. */
  private async toObjectNodes(gitDir: string, links: ObjectLink[], parentKey: string, describe: boolean): Promise<ObjectsNode[]> {
    const hashLength = await hashLengthFor(gitDir);
    const packs = await listPacks(gitDir);
    const out: ObjectsNode[] = [];
    for (const l of links) {
      const loc = await locateObject(gitDir, l.oid, hashLength, packs);
      let type = l.typeHint;
      let summary = l.cacheTree ? T`cache tree root (TREE extension)` : l.stage ? stageLabel(l.stage) : undefined;
      if (loc && (describe || !type || type === 'commit' || type === 'tag')) {
        const d = await describeObject(gitDir, l.oid, hashLength, packs).catch(() => ({} as { type?: string; summary?: string }));
        type = d.type ?? type;
        summary = d.summary ?? summary;
      }
      const uri = !loc ? undefined : loc.kind === 'loose'
        ? ObjectViewProvider.uriFor(loc.path, gitDir)
        : PackViewProvider.entryUri(loc.packPath, loc.offset, gitDir);
      out.push(new ObjectsNode('object', gitDir, l.name, undefined, undefined, undefined, {
        oid: l.oid, name: l.name, type, summary, mode: l.mode, uri, fromIndex: l.stage !== undefined || l.cacheTree, stage: l.stage,
        key: `${parentKey}/${l.name}@${l.oid}${l.stage ? `:${l.stage}` : ''}${l.cacheTree ? '#TREE' : ''}`,
      }));
    }
    return out;
  }

  private packEntryItem(node: ObjectsNode, e: PackEntryInfo): vscode.TreeItem {
    const isDelta = e.typeName.endsWith('delta');
    const shortOid = e.oid ? e.oid.slice(0, 12) : `@${e.offset}`;
    const item = new vscode.TreeItem(`${shortOid}  ${e.typeName}`, vscode.TreeItemCollapsibleState.None);
    item.id = `${node.packPath}#${e.offset}`;
    const base = e.baseOid ?? (e.baseOffset !== undefined ? `@${e.baseOffset}` : undefined);
    item.description = isDelta
      ? T`delta of ${base && base.length >= 12 && !base.startsWith('@') ? base.slice(0, 12) : base}, ${e.inPack} B in pack`
      : T`${e.size} B, ${e.inPack} B in pack`;
    item.tooltip = [
      `object ${e.oid ?? T`(not in the .idx)`}`,
      T`stored as ${e.typeName}${isDelta ? T` (differences from a base object)` : ''}`,
      T`offset ${e.offset} in ${path.basename(node.packPath!)}`,
      T`stored data ${e.size} bytes, ${e.inPack} bytes in the pack`,
      ...(base ? [T`base ${base}`] : []),
    ].join('\n');
    item.iconPath = isDelta ? new vscode.ThemeIcon('diff') : objectTypeIcon(e.typeName);
    item.contextValue = 'gitObject.packEntry';
    item.command = {
      command: 'vscode.open',
      title: 'Open Packed Object',
      arguments: [PackViewProvider.entryUri(node.packPath!, e.offset, node.gitDir), { preview: true }],
    };
    return item;
  }

  /** Objects stored in a .pack, in file order (needs the .idx next to it). */
  private async listPackEntries(node: ObjectsNode): Promise<ObjectsNode[]> {
    let reader: PackReader | undefined;
    try {
      reader = await PackReader.open(node.packPath!, await hashLengthFor(node.gitDir));
      const entries = await reader.listEntries();
      return entries.map((h) => new ObjectsNode('packEntry', node.gitDir, h.oid ?? String(h.offset), undefined, node.packPath, {
        offset: h.offset,
        oid: h.oid,
        typeName: h.typeName,
        size: h.size,
        inPack: h.end - h.offset,
        baseOffset: h.baseOffset,
        baseOid: h.baseOid ?? (h.baseOffset !== undefined ? reader!.oidAt(h.baseOffset) : undefined),
      }));
    } finally {
      reader?.close();
    }
  }
}

/** The file a ref is read from: its loose file, else packed-refs. */
function refFilePath(gitDir: string, ref: string): string {
  const loose = path.join(gitDir, ...ref.split('/'));
  return fs.existsSync(loose) ? loose : path.join(gitDir, 'packed-refs');
}

/**
 * The file or folder of .git that holds what a node of this view shows: the loose object file or the
 * .pack holding an object, the ref file (or packed-refs), the index file, ...
 * Undefined when there is none (an object not in the repository, no index file).
 */
export async function fileOfNode(node: ObjectsNode): Promise<string | undefined> {
  switch (node.kind) {
    case 'repo':
      return node.gitDir;
    case 'index':
      return node.filePath;
    case 'refs':
      return path.join(node.gitDir, 'refs');
    case 'packs':
      return path.join(node.gitDir, 'objects', 'pack');
    case 'ref':
      return refFilePath(node.gitDir, node.ref!);
    case 'pack':
    case 'packEntry':
      return node.packPath;
    default: {
      const o = node.objectNode!;
      const loc = await locateObject(node.gitDir, o.oid, await hashLengthFor(node.gitDir), await listPacks(node.gitDir));
      return !loc ? undefined : loc.kind === 'loose' ? loc.path : loc.packPath;
    }
  }
}

function stageLabel(stage: number): string {
  switch (stage) {
    case 1: return T`stage 1 (base)`;
    case 2: return T`stage 2 (ours)`;
    case 3: return T`stage 3 (theirs)`;
    default: return T`stage ${stage}`;
  }
}

const RED = 'errorForeground';
const ORANGE = 'charts.orange';

/** One short line per problem of the index file, for the group's description and tooltip. */
function indexProblems(h: IndexHealth): string[] {
  return [
    ...(h.unreadable ? [T`not decodable`] : []),
    ...(h.checksumMismatch ? [T`checksum mismatch`] : []),
    ...h.badExtensions.map((sig) => T`extension ${sig} not decodable`),
    ...(h.conflictedPaths ? [T`${h.conflictedPaths} conflicted path(s)`] : []),
  ];
}

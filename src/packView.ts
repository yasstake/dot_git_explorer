import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatPackIndex, parsePackIndex } from './git/packIndex';
import { formatPack, formatPackEntry, listPacks, PackReader, parsePack } from './git/packFile';
import { formatBitmap, parseBitmap } from './git/bitmapFile';
import { loadPackContext } from './git/packContext';
import { formatRevIndex, parseRevIndex } from './git/revIndex';
import { commonDirOf } from './git/gitPaths';
import { buildRefLabels, listRefs, refFilePath } from './git/refs';
import { locateObject, readObjectContent } from './git/store';
import { hashLengthFor } from './gitDir';
import { COMMIT_GRAPH_SCHEME, MIDX_SCHEME } from './graphView';
import { INDEX_SCHEME } from './indexView';
import { ObjectViewProvider, OBJECT_SCHEME } from './objectView';
import { REFLOG_SCHEME } from './reflogView';
import { REF_SCHEME, RefViewProvider } from './refView';
import { CHANGES_SCHEME, SNAPSHOT_SCHEME } from './snapshotView';
import { STATE_SCHEME } from './stateView';

export const PACK_INDEX_SCHEME = 'dotgit-idx';
export const PACK_SCHEME = 'dotgit-pack';
export const PACK_ENTRY_SCHEME = 'dotgit-packobj';
export const REV_SCHEME = 'dotgit-rev';
export const BITMAP_SCHEME = 'dotgit-bitmap';

/** Above this size the .pack view is not built (it reads the whole file to check its checksum). */
const MAX_PACK_VIEW_BYTES = 512 * 1024 * 1024;

function makeUri(scheme: string, filePath: string, params: Record<string, string>): vscode.Uri {
  return vscode.Uri.from({ scheme, path: vscode.Uri.file(filePath).path, query: new URLSearchParams(params).toString() });
}

function fromUri(uri: vscode.Uri): { filePath: string; params: URLSearchParams; gitDir: string } {
  const filePath = vscode.Uri.file(uri.path).fsPath;
  const params = new URLSearchParams(uri.query);
  // objects/pack/<file> -> gitDir is three levels up
  const gitDir = params.get('gitDir') ?? path.dirname(path.dirname(path.dirname(filePath)));
  return { filePath, params, gitDir };
}

function errorText(what: string, err: unknown): string {
  return T`Could not decode ${what}\n\n${err instanceof Error ? err.message : String(err)}\n`;
}

/** Read-only views of .idx files, .pack files and single packed entries. */
export class PackViewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;

  static indexUri(idxPath: string, gitDir: string): vscode.Uri {
    return makeUri(PACK_INDEX_SCHEME, idxPath, { gitDir });
  }

  static packUri(packPath: string, gitDir: string): vscode.Uri {
    return makeUri(PACK_SCHEME, packPath, { gitDir });
  }

  static revUri(filePath: string, gitDir: string): vscode.Uri {
    return makeUri(REV_SCHEME, filePath, { gitDir });
  }

  static bitmapUri(filePath: string, gitDir: string): vscode.Uri {
    return makeUri(BITMAP_SCHEME, filePath, { gitDir });
  }

  static entryUri(packPath: string, offset: number, gitDir: string): vscode.Uri {
    return makeUri(PACK_ENTRY_SCHEME, packPath, { gitDir, offset: String(offset) });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { filePath, params, gitDir } = fromUri(uri);
    const hashLength = await hashLengthFor(gitDir);
    if (uri.scheme === PACK_INDEX_SCHEME) {
      try {
        return formatPackIndex(parsePackIndex(await fs.promises.readFile(filePath), hashLength));
      } catch (err) {
        return errorText(filePath, err);
      }
    }
    if (uri.scheme === REV_SCHEME || uri.scheme === BITMAP_SCHEME) {
      try {
        const buf = await fs.promises.readFile(filePath);
        const ctx = await loadPackContext(filePath, hashLength).catch(() => undefined);
        const note = ctx?.note ? `# NOTE: ${ctx.note}\n` : '';
        if (uri.scheme === REV_SCHEME) {
          const r = parseRevIndex(buf);
          const matches = ctx && ctx.checksum === r.packChecksum && ctx.oids.length === r.positions.length;
          return note + formatRevIndex(r, matches ? {
            oids: ctx.oids, offsets: ctx.offsets, packIds: ctx.packIds, packNames: ctx.packNames, indexName: ctx.indexName,
          } : {});
        }
        const b = parseBitmap(buf, hashLength, ctx?.oids.length);
        const matches = ctx && ctx.checksum === b.packChecksum;
        return note + formatBitmap(b, matches ? { oids: ctx.oids, packOrderOids: ctx.packOrderOids } : {});
      } catch (err) {
        return errorText(filePath, err);
      }
    }
    if (uri.scheme === PACK_SCHEME) {
      try {
        const size = (await fs.promises.stat(filePath)).size;
        if (size > MAX_PACK_VIEW_BYTES) {
          return `${filePath}\n\nThis pack is ${size} bytes; the pack view is limited to ${MAX_PACK_VIEW_BYTES} bytes.\n` +
            'Open the .idx next to it to list its objects, and click an object id there to open one entry.\n';
        }
        const idxPath = filePath.replace(/\.pack$/, '.idx');
        const idx = await fs.promises.readFile(idxPath).then((b) => parsePackIndex(b, hashLength), () => undefined);
        return formatPack(parsePack(await fs.promises.readFile(filePath), idx, hashLength));
      } catch (err) {
        return errorText(filePath, err);
      }
    }
    // PACK_ENTRY_SCHEME
    const offset = Number(params.get('offset'));
    let reader: PackReader | undefined;
    try {
      reader = await PackReader.open(filePath, hashLength, (oid) => readObjectContent(gitDir, oid, hashLength));
      const raw = await reader.readEntry(offset);
      let resolved, resolveError: string | undefined;
      try {
        resolved = await reader.resolve(offset);
      } catch (err) {
        resolveError = err instanceof Error ? err.message : String(err);
      }
      const refs = await listRefs(gitDir).catch(() => []);
      return formatPackEntry(raw, resolved, resolveError, {
        packName: path.basename(filePath),
        labels: buildRefLabels(refs),
        baseOid: raw.header.baseOffset !== undefined ? reader.oidAt(raw.header.baseOffset) : undefined,
      });
    } catch (err) {
      return errorText(`entry at offset ${offset} of ${filePath}`, err);
    } finally {
      reader?.close();
    }
  }

  /** Re-render open entry views (ref labels may have changed). */
  refreshAll(): void {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme === PACK_ENTRY_SCHEME) {
        this.changeEmitter.fire(doc.uri);
      }
    }
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

/**
 * A link whose target is filled in only when it is clicked (resolveDocumentLink). VS Code then opens it
 * itself, so "open to the side" works, and the extension still learns that a link was followed.
 */
class ViewLink extends vscode.DocumentLink {
  constructor(range: vscode.Range, readonly source: vscode.Uri, readonly destination: vscode.Uri) {
    super(range);
  }
}

/** Makes object ids clickable in every decoded view: opens the loose object or the packed entry. */
export class ObjectLinkProvider implements vscode.DocumentLinkProvider<ViewLink> {
  static readonly schemes = [
    OBJECT_SCHEME, PACK_INDEX_SCHEME, PACK_SCHEME, PACK_ENTRY_SCHEME, COMMIT_GRAPH_SCHEME, MIDX_SCHEME, REFLOG_SCHEME,
    REV_SCHEME, BITMAP_SCHEME, REF_SCHEME, STATE_SCHEME, INDEX_SCHEME, SNAPSHOT_SCHEME, CHANGES_SCHEME,
  ];

  /** onFollow is called when a link is clicked, before VS Code opens it (once per link while the view stays open). */
  constructor(private readonly onFollow: (source: vscode.Uri, destination: vscode.Uri) => void) {}

  resolveDocumentLink(link: ViewLink): ViewLink {
    link.target = link.destination;
    this.onFollow(link.source, link.destination);
    return link;
  }

  async provideDocumentLinks(doc: vscode.TextDocument, token: vscode.CancellationToken): Promise<ViewLink[]> {
    const { gitDir } = fromUri(doc.uri);
    const hashLength = await hashLengthFor(gitDir);
    const packs = await listPacks(gitDir);
    const links: ViewLink[] = [];
    const targets = new Map<string, vscode.Uri | undefined>();
    const re = hashLength === 32 ? /\b[0-9a-f]{64}\b/g : /\b[0-9a-f]{40}\b/g;
    const text = doc.getText();
    let count = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (token.isCancellationRequested || ++count > 50000) {
        break;
      }
      const oid = m[0];
      if (!targets.has(oid)) {
        const loc = await locateObject(gitDir, oid, hashLength, packs);
        targets.set(oid, !loc ? undefined : loc.kind === 'loose'
          ? ObjectViewProvider.uriFor(loc.path, gitDir)
          : PackViewProvider.entryUri(loc.packPath, loc.offset, gitDir));
      }
      const target = targets.get(oid);
      if (target) {
        const link = new ViewLink(
          new vscode.Range(doc.positionAt(m.index), doc.positionAt(m.index + oid.length)), doc.uri, target);
        link.tooltip = 'Open this object';
        links.push(link);
      }
    }
    if (doc.uri.scheme === REF_SCHEME) {
      links.push(...await refNameLinks(doc, text, gitDir));
    }
    return links;
  }
}

/** In ref views, make ref names (refs/heads/main, ...) open that ref's file, or packed-refs. */
async function refNameLinks(doc: vscode.TextDocument, text: string, gitDir: string): Promise<ViewLink[]> {
  const links: ViewLink[] = [];
  const re = /\brefs\/[^\s()\[\]]+/g;
  const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);
  const commonDir = await commonDirOf(gitDir);
  const packedPath = path.join(commonDir, 'packed-refs');
  const hasPacked = await exists(packedPath);
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const file = refFilePath(gitDir, commonDir, m[0], 'loose');
    const target = (await exists(file)) ? file : hasPacked ? packedPath : undefined;
    if (target && vscode.Uri.file(target).path !== doc.uri.path) {
      const link = new ViewLink(
        new vscode.Range(doc.positionAt(m.index), doc.positionAt(m.index + m[0].length)), doc.uri, RefViewProvider.uriFor(target, gitDir));
      link.tooltip = target === packedPath ? 'Open packed-refs' : 'Open this ref';
      links.push(link);
    }
  }
  return links;
}

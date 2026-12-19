import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatLooseObject, parseLooseObjectFile } from './git/looseObjectFile';
import { looseObjectPath, oidFromLoosePath } from './git/objects';
import { buildRefLabels, listRefs } from './git/refs';
import { hashLengthFor } from './gitDir';

export const OBJECT_SCHEME = 'dotgit-object';

/** Virtual read-only documents showing a decoded loose object. URI path = object file path. */
export class ObjectViewProvider
  implements vscode.TextDocumentContentProvider, vscode.DocumentLinkProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;

  static uriFor(objectPath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({
      scheme: OBJECT_SCHEME,
      path: vscode.Uri.file(objectPath).path,
      query: new URLSearchParams({ gitDir }).toString(),
    });
  }

  private static parse(uri: vscode.Uri): { objectPath: string; gitDir: string } {
    const objectPath = vscode.Uri.file(uri.path).fsPath;
    const gitDir =
      new URLSearchParams(uri.query).get('gitDir') ?? path.dirname(path.dirname(path.dirname(objectPath)));
    return { objectPath, gitDir };
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { objectPath, gitDir } = ObjectViewProvider.parse(uri);
    try {
      const [buf, hashLength, refs] = await Promise.all([
        fs.promises.readFile(objectPath),
        hashLengthFor(gitDir),
        listRefs(gitDir).catch(() => []),
      ]);
      return formatLooseObject(parseLooseObjectFile(buf, hashLength), {
        oidFromPath: oidFromLoosePath(gitDir, objectPath),
        labels: buildRefLabels(refs),
      });
    } catch (err) {
      return `Could not decode ${objectPath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  /** Re-render open object views (e.g. after refs changed). Object files themselves never change. */
  refreshAll(): void {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.scheme === OBJECT_SCHEME) {
        this.changeEmitter.fire(doc.uri);
      }
    }
  }

  /** Make object ids clickable when the object exists as a loose object. */
  async provideDocumentLinks(doc: vscode.TextDocument): Promise<vscode.DocumentLink[]> {
    const { gitDir } = ObjectViewProvider.parse(doc.uri);
    const links: vscode.DocumentLink[] = [];
    const exists = new Map<string, boolean>();
    const re = /\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/g;
    const text = doc.getText();
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const oid = m[0];
      const file = looseObjectPath(gitDir, oid);
      if (!exists.has(oid)) {
        exists.set(oid, await fs.promises.access(file).then(() => true, () => false));
      }
      if (exists.get(oid)) {
        const range = new vscode.Range(doc.positionAt(m.index), doc.positionAt(m.index + oid.length));
        const link = new vscode.DocumentLink(range, ObjectViewProvider.uriFor(file, gitDir));
        link.tooltip = 'Open this object';
        links.push(link);
      }
    }
    return links;
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

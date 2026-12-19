import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatLooseObject, parseLooseObjectFile } from './git/looseObjectFile';
import { oidFromLoosePath } from './git/objects';
import { buildRefLabels, listRefs } from './git/refs';
import { hashLengthFor } from './gitDir';

export const OBJECT_SCHEME = 'dotgit-object';

/** Virtual read-only documents showing a decoded loose object. URI path = object file path. */
export class ObjectViewProvider
  implements vscode.TextDocumentContentProvider, vscode.Disposable {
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
      return T`Could not decode ${objectPath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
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

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

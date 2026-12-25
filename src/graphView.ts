import { T } from './git/i18n';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { renderCommitGraph } from './fileRender';
import { formatMultiPackIndex, parseMultiPackIndex } from './git/multiPackIndex';

export const COMMIT_GRAPH_SCHEME = 'dotgit-commitgraph';
export const MIDX_SCHEME = 'dotgit-midx';

/** Read-only views of commit-graph and multi-pack-index files. URI path = the file. */
export class GraphViewProvider implements vscode.TextDocumentContentProvider {
  static commitGraphUri(filePath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({ scheme: COMMIT_GRAPH_SCHEME, path: vscode.Uri.file(filePath).path, query: new URLSearchParams({ gitDir }).toString() });
  }

  static midxUri(filePath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({ scheme: MIDX_SCHEME, path: vscode.Uri.file(filePath).path, query: new URLSearchParams({ gitDir }).toString() });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const filePath = vscode.Uri.file(uri.path).fsPath;
    try {
      return uri.scheme === MIDX_SCHEME
        ? formatMultiPackIndex(parseMultiPackIndex(await fs.promises.readFile(filePath)))
        : await renderCommitGraph(filePath);
    } catch (err) {
      return T`Could not decode ${filePath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }
}

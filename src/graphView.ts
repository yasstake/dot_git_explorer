import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { formatCommitGraph, parseCommitGraph } from './git/commitGraph';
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
      const buf = await fs.promises.readFile(filePath);
      if (uri.scheme === MIDX_SCHEME) {
        return formatMultiPackIndex(parseMultiPackIndex(buf));
      }
      const g = parseCommitGraph(buf);
      // A split graph names its base graphs; read their commit ids so parent positions can be named.
      let baseOids: string[] | undefined;
      if (g.baseGraphs.length) {
        try {
          baseOids = [];
          for (const b of g.baseGraphs) {
            const base = parseCommitGraph(await fs.promises.readFile(path.join(path.dirname(filePath), `graph-${b}.graph`)));
            baseOids.push(...base.oids);
          }
        } catch {
          baseOids = undefined;
        }
      }
      return formatCommitGraph(g, { baseOids });
    } catch (err) {
      return T`Could not decode ${filePath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }
}

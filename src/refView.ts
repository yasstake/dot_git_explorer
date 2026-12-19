import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { listPacks } from './git/packFile';
import { formatRefFile, ObjectInfo, parseRefFile } from './git/refFile';
import { resolveRefChain } from './git/refs';
import { describeObject } from './git/store';
import { hashLengthFor } from './gitDir';

export const REF_SCHEME = 'dotgit-ref';

/** Objects described in a summary at most (packed-refs can list thousands of refs). */
const MAX_DESCRIBED = 500;

/** "HEAD", "refs/heads/main", "packed-refs", "FETCH_HEAD" for a path inside the git dir. */
export function refNameFor(gitDir: string, filePath: string): string {
  return path.relative(gitDir, filePath).split(path.sep).join('/').replace(/^worktrees\/[^/]+\//, '');
}

/** Read-only decoded views of ref files. Re-renders when the file changes. */
export class RefViewProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly watchers = new Map<string, vscode.Disposable>();

  static uriFor(filePath: string, gitDir: string): vscode.Uri {
    return vscode.Uri.from({ scheme: REF_SCHEME, path: vscode.Uri.file(filePath).path, query: new URLSearchParams({ gitDir }).toString() });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const filePath = vscode.Uri.file(uri.path).fsPath;
    const gitDir = new URLSearchParams(uri.query).get('gitDir') ?? path.dirname(filePath);
    this.watch(uri, filePath);
    try {
      const name = refNameFor(gitDir, filePath);
      const r = parseRefFile(await fs.promises.readFile(filePath), name);
      const single = name !== 'packed-refs' && name !== 'FETCH_HEAD' && r.lines.filter((l) => l.kind === 'oid').length <= 1;
      const chain = single ? await resolveRefChain(gitDir, name) : undefined;
      const oids = new Set<string>();
      for (const l of r.lines) {
        if (l.oid) {
          oids.add(l.oid);
        }
      }
      const last = chain?.steps[chain.steps.length - 1];
      if (last?.oid) {
        oids.add(last.oid);
      }
      const hashLength = await hashLengthFor(gitDir);
      const packs = await listPacks(gitDir);
      const objects = new Map<string, ObjectInfo>();
      for (const oid of [...oids].slice(0, MAX_DESCRIBED)) {
        const d = await describeObject(gitDir, oid, hashLength, packs).catch(() => ({}));
        objects.set(oid, d);
      }
      return formatRefFile(r, { chain, objects });
    } catch (err) {
      return T`Could not decode ${filePath}\n\n${err instanceof Error ? err.message : String(err)}\n`;
    }
  }

  private watch(uri: vscode.Uri, filePath: string): void {
    const key = uri.toString();
    if (this.watchers.has(key)) {
      return;
    }
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(filePath)), path.basename(filePath)),
    );
    const fire = () => this.changeEmitter.fire(uri);
    w.onDidChange(fire);
    w.onDidCreate(fire);
    w.onDidDelete(fire);
    this.watchers.set(key, w);
  }

  dispose(): void {
    this.watchers.forEach((w) => w.dispose());
    this.watchers.clear();
    this.changeEmitter.dispose();
  }
}

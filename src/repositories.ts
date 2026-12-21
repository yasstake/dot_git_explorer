import * as vscode from 'vscode';
import * as path from 'path';
import { findGitDirs } from './gitDir';
import { workTreeOf } from './git/worktreeStatus';

/** A git directory shown in the views, with the label of its root node. */
export interface Repository {
  gitDir: string;
  label: string;
  /** The working tree (the folder holding the checked-out files); undefined for a bare repository. */
  workTree?: string;
}

const MANUAL_KEY = 'dotGitExplorer.addedRepositories';

/**
 * Which git directories the views show, found without any setup:
 * - for every workspace folder: its .git, the folder itself when it is a .git folder or bare repository,
 *   repositories in its sub-folders, or the repository it is inside;
 * - folders chosen with "Choose a Repository Folder…" (kept per workspace);
 * - with no folder open, the repository of the file in the active editor.
 */
export class Repositories implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  private cache: Promise<Repository[]> | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private activeFileRepo: string | undefined;

  constructor(private readonly state: vscode.Memento) {
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh()),
      vscode.window.onDidChangeActiveTextEditor(() => void this.checkActiveEditor()),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.changeEmitter.dispose();
  }

  refresh(): void {
    this.cache = undefined;
    this.changeEmitter.fire();
  }

  list(): Promise<Repository[]> {
    this.cache ??= this.load();
    return this.cache;
  }

  /** Folders added by hand (absolute paths as chosen). */
  added(): string[] {
    return this.state.get<string[]>(MANUAL_KEY, []);
  }

  /** Add a folder chosen by the user. Returns how many git directories it brought. */
  async add(folder: string): Promise<number> {
    const found = await findGitDirs(folder);
    if (found.length > 0 && !this.added().includes(folder)) {
      await this.state.update(MANUAL_KEY, [...this.added(), folder]);
      this.refresh();
    }
    return found.length;
  }

  async remove(folder: string): Promise<void> {
    await this.state.update(MANUAL_KEY, this.added().filter((f) => f !== folder));
    this.refresh();
  }

  private async load(): Promise<Repository[]> {
    const out: Repository[] = [];
    const seen = new Set<string>();
    const push = async (gitDir: string, label: string, root: string) => {
      const key = path.resolve(gitDir);
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ gitDir, label, workTree: await workTreeOf(gitDir, root) });
      }
    };
    const searchFolder = async (folder: string, name: string) => {
      for (const f of await findGitDirs(folder)) {
        const rel = path.relative(folder, f.root);
        await push(f.gitDir, f.where === 'child' ? `${name}/${rel.split(path.sep).join('/')}` : f.where === 'parent' ? path.basename(f.root) : name, f.root);
      }
    };

    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme === 'file') {
        await searchFolder(folder.uri.fsPath, folder.name);
      }
    }
    for (const folder of this.added()) {
      await searchFolder(folder, path.basename(folder));
    }
    this.activeFileRepo = undefined;
    if (out.length === 0 && !vscode.workspace.workspaceFolders?.length) {
      const dir = this.activeFileDir();
      if (dir) {
        const [f] = await findGitDirs(dir, 0);
        if (f) {
          this.activeFileRepo = f.gitDir;
          await push(f.gitDir, path.basename(f.root), f.root);
        }
      }
    }
    return out;
  }

  private activeFileDir(): string | undefined {
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? path.dirname(uri.fsPath) : undefined;
  }

  /** With no folder open, follow the active editor: show the repository of the file being edited. */
  private async checkActiveEditor(): Promise<void> {
    if (vscode.workspace.workspaceFolders?.length || this.added().length > 0) {
      return;
    }
    const dir = this.activeFileDir();
    if (!dir) {
      return;
    }
    const [f] = await findGitDirs(dir, 0);
    if (f && f.gitDir !== this.activeFileRepo) {
      this.refresh();
    }
  }
}

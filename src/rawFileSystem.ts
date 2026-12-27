// Files opened as they are stored (Open Raw File, files without a decoded view, link targets) go through
// this read-only file system instead of `file:`, so that they cannot be edited and saved by mistake.
// VS Code still picks the editor from the name and contents: text, image, binary, Hex Editor, ...
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export const RAW_SCHEME = 'dotgit-raw';

export function rawUri(fsPath: string): vscode.Uri {
  return vscode.Uri.file(fsPath).with({ scheme: RAW_SCHEME });
}

function diskUri(uri: vscode.Uri): vscode.Uri {
  return uri.with({ scheme: 'file' });
}

function toFsError(err: unknown, uri: vscode.Uri): unknown {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR' ? vscode.FileSystemError.FileNotFound(uri)
    : code === 'EACCES' || code === 'EPERM' ? vscode.FileSystemError.NoPermissions(uri) : err;
}

/** The local files, for reading only: every change is refused. */
export class RawFileSystem implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changeEmitter.event;

  static register(): vscode.Disposable {
    const provider = new RawFileSystem();
    return vscode.Disposable.from(provider,
      vscode.workspace.registerFileSystemProvider(RAW_SCHEME, provider, { isReadonly: true, isCaseSensitive: process.platform === 'linux' }));
  }

  watch(uri: vscode.Uri): vscode.Disposable {
    const { fsPath } = diskUri(uri);
    const w = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(path.dirname(fsPath)), path.basename(fsPath)));
    const fire = (type: vscode.FileChangeType) => () => this.changeEmitter.fire([{ type, uri }]);
    w.onDidChange(fire(vscode.FileChangeType.Changed));
    w.onDidCreate(fire(vscode.FileChangeType.Created));
    w.onDidDelete(fire(vscode.FileChangeType.Deleted));
    return w;
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    try {
      const st = await fs.promises.stat(diskUri(uri).fsPath);
      return {
        type: st.isFile() ? vscode.FileType.File : st.isDirectory() ? vscode.FileType.Directory : vscode.FileType.Unknown,
        ctime: st.birthtimeMs, mtime: st.mtimeMs, size: st.size, permissions: vscode.FilePermission.Readonly,
      };
    } catch (err) {
      throw toFsError(err, uri);
    }
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { fsPath } = diskUri(uri);
    try {
      const st = await fs.promises.stat(fsPath);
      if (st.isDirectory()) {
        throw vscode.FileSystemError.FileIsADirectory(uri);
      }
      if (!st.isFile()) { // a socket or FIFO: reading those would block
        throw vscode.FileSystemError.Unavailable(uri);
      }
      return await fs.promises.readFile(fsPath);
    } catch (err) {
      throw toFsError(err, uri);
    }
  }

  readDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.Unavailable(uri); // only single files are opened
  }

  createDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  writeFile(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  delete(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  rename(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  dispose(): void {
    this.changeEmitter.dispose();
  }
}

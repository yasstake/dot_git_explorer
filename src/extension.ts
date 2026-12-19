import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { GitNode, GitTreeProvider } from './gitTreeProvider';
import { ObjectsTreeProvider } from './objectsTreeProvider';
import { COMMIT_GRAPH_SCHEME, GraphViewProvider, MIDX_SCHEME } from './graphView';
import { INDEX_SCHEME, IndexViewProvider } from './indexView';
import { REFLOG_SCHEME, ReflogViewProvider } from './reflogView';
import { REF_SCHEME, RefViewProvider } from './refView';
import { OBJECT_SCHEME, ObjectViewProvider } from './objectView';
import { STATE_SCHEME, StateViewProvider } from './stateView';
import { withPurpose } from './purposeWrap';
import {
  BITMAP_SCHEME, ObjectLinkProvider, PACK_ENTRY_SCHEME, PACK_INDEX_SCHEME, PACK_SCHEME, PackViewProvider, REV_SCHEME,
} from './packView';

export function activate(context: vscode.ExtensionContext): { provider: GitTreeProvider; objectsProvider: ObjectsTreeProvider } {
  const provider = new GitTreeProvider();
  const objectsProvider = new ObjectsTreeProvider();
  const objectsView = vscode.window.createTreeView('dotGitObjects', { treeDataProvider: objectsProvider, showCollapseAll: true });
  const objectView = new ObjectViewProvider();
  const packView = new PackViewProvider();
  const view = vscode.window.createTreeView('dotGitExplorer', {
    treeDataProvider: provider,
    showCollapseAll: true,
  });

  // Refresh (debounced) when something under any shown .git directory changes.
  let watchers: vscode.Disposable[] = [];
  let timer: NodeJS.Timeout | undefined;
  const scheduleRefresh = () => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      provider.refresh();
      objectsProvider.refresh();
      objectView.refreshAll(); // ref labels in open object views may have changed
      packView.refreshAll();
    }, 500);
  };
  const rebuildWatchers = async () => {
    watchers.forEach((w) => w.dispose());
    watchers = [];
    for (const gitDir of await provider.getGitDirs()) {
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(gitDir), '**'),
      );
      w.onDidCreate(scheduleRefresh);
      w.onDidDelete(scheduleRefresh);
      watchers.push(w);
    }
  };
  void rebuildWatchers();

  const indexView = new IndexViewProvider();
  const reflogView = new ReflogViewProvider();
  const refView = new RefViewProvider();
  const stateView = new StateViewProvider();

  context.subscriptions.push(
    provider,
    indexView,
    vscode.workspace.registerTextDocumentContentProvider(INDEX_SCHEME, withPurpose(indexView)),
    objectView,
    vscode.workspace.registerTextDocumentContentProvider(OBJECT_SCHEME, withPurpose(objectView)),
    packView,
    reflogView,
    refView,
    vscode.workspace.registerTextDocumentContentProvider(REF_SCHEME, withPurpose(refView)),
    stateView,
    vscode.workspace.registerTextDocumentContentProvider(STATE_SCHEME, withPurpose(stateView)),
    vscode.workspace.registerTextDocumentContentProvider(REFLOG_SCHEME, withPurpose(reflogView)),
    vscode.workspace.registerTextDocumentContentProvider(COMMIT_GRAPH_SCHEME, withPurpose(new GraphViewProvider())),
    vscode.workspace.registerTextDocumentContentProvider(MIDX_SCHEME, withPurpose(new GraphViewProvider())),
    vscode.workspace.registerTextDocumentContentProvider(PACK_INDEX_SCHEME, withPurpose(packView)),
    vscode.workspace.registerTextDocumentContentProvider(PACK_SCHEME, withPurpose(packView)),
    vscode.workspace.registerTextDocumentContentProvider(PACK_ENTRY_SCHEME, withPurpose(packView)),
    vscode.workspace.registerTextDocumentContentProvider(REV_SCHEME, withPurpose(packView)),
    vscode.workspace.registerTextDocumentContentProvider(BITMAP_SCHEME, withPurpose(packView)),
    vscode.languages.registerDocumentLinkProvider(
      ObjectLinkProvider.schemes.map((scheme) => ({ scheme })),
      new ObjectLinkProvider(),
    ),
    vscode.commands.registerCommand('dotGitExplorer.openRaw', (node: GitNode) =>
      vscode.commands.executeCommand('vscode.open', vscode.Uri.file(node.fullPath)),
    ),
    view,
    objectsProvider,
    objectsView,
    vscode.commands.registerCommand('dotGitExplorer.followLink', (node: GitNode) => followLink(node)),
    vscode.commands.registerCommand('dotGitExplorer.openDecoded', (node: GitNode) => {
      const cmd = provider.decodedCommand(node);
      return cmd && vscode.commands.executeCommand(cmd.command, ...(cmd.arguments ?? []));
    }),
    { dispose: () => watchers.forEach((w) => w.dispose()) },
    { dispose: () => timer && clearTimeout(timer) },
    vscode.commands.registerCommand('dotGitExplorer.refresh', () => {
      provider.refresh();
      objectsProvider.refresh();
    }),
    vscode.commands.registerCommand('dotGitExplorer.revealInOS', (node: GitNode) =>
      vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(node.fullPath)),
    ),
    vscode.commands.registerCommand('dotGitExplorer.copyPath', (node: GitNode) =>
      vscode.env.clipboard.writeText(node.fullPath),
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      provider.refresh();
      void rebuildWatchers();
    }),
  );

  /** Go where a link points: reveal it in this tree when it is inside a shown git dir, else open it. */
  async function followLink(node: GitNode): Promise<void> {
    const target = node.link?.target;
    if (!target) {
      return;
    }
    const isDir = await fs.promises.stat(target).then((st) => st.isDirectory(), () => false);
    for (const gitDir of await provider.getGitDirs()) {
      const rel = path.relative(gitDir, target);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        const t = rel === '' ? (await provider.getChildren()).find((r) => r.gitDir === gitDir) : new GitNode(target, gitDir, isDir);
        if (t) {
          await view.reveal(t, { select: true, focus: true, expand: isDir });
          if (!isDir) {
            const cmd = provider.getTreeItem(t).command;
            if (cmd) {
              await vscode.commands.executeCommand(cmd.command, ...(cmd.arguments ?? []));
            }
          }
          return;
        }
      }
    }
    if (isDir) {
      // Outside every shown .git: let the OS file manager show the folder.
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(target));
    } else {
      await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(target));
    }
  }

  // Exposed for integration tests.
  return { provider, objectsProvider };
}

export function deactivate(): void {}

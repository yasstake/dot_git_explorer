import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { GitNode, GitTreeProvider } from './gitTreeProvider';
import { fileOfNode, ObjectsNode, ObjectsTreeProvider } from './objectsTreeProvider';
import { COMMIT_GRAPH_SCHEME, GraphViewProvider, MIDX_SCHEME } from './graphView';
import { INDEX_SCHEME, IndexViewProvider } from './indexView';
import { REFLOG_SCHEME, ReflogViewProvider } from './reflogView';
import { REF_SCHEME, RefViewProvider } from './refView';
import { OBJECT_SCHEME, ObjectViewProvider } from './objectView';
import { STATE_SCHEME, StateViewProvider } from './stateView';
import { refreshAllViews, withPurpose } from './purposeWrap';
import { commonDirOf } from './git/gitPaths';
import { Locale, setLocale } from './git/i18n';
import { SnapshotTracker } from './snapshotTracker';
import { CHANGES_SCHEME, changesUri, compareWithSnapshot, SNAPSHOT_SCHEME, SnapshotViewProvider } from './snapshotView';
import { WorktreeTracker } from './worktreeTracker';
import { Repositories } from './repositories';
import { copyViewAsMarkdown, ExpansionTracker } from './copyViewMarkdown';
import { T } from './git/i18n';
import { switchOpenTabs } from './compareTabs';
import { RawFileSystem, rawUri } from './rawFileSystem';
import { applyMenuLanguage, registerOtherLanguageCommands } from './menuLanguage';
import {
  BITMAP_SCHEME, ObjectLinkProvider, PACK_ENTRY_SCHEME, PACK_INDEX_SCHEME, PACK_SCHEME, PackViewProvider, REV_SCHEME,
} from './packView';

/** Display language from the setting: auto follows the VS Code display language. */
function applyLocale(): Locale {
  const setting = vscode.workspace.getConfiguration('dotGitExplorer').get<string>('language', 'auto');
  const locale: Locale = setting === 'ja' || setting === 'en' ? setting : vscode.env.language.toLowerCase().startsWith('ja') ? 'ja' : 'en';
  setLocale(locale);
  return locale;
}

/** A decoded view: its provider wrapped with the purpose line, and the registration. */
function registerView(scheme: string, provider: vscode.TextDocumentContentProvider): vscode.Disposable[] {
  const wrapped = withPurpose(scheme, provider);
  return [wrapped, vscode.workspace.registerTextDocumentContentProvider(scheme, wrapped)];
}

export function activate(context: vscode.ExtensionContext): { provider: GitTreeProvider; objectsProvider: ObjectsTreeProvider; tracker: SnapshotTracker; view: vscode.TreeView<GitNode> } {
  applyMenuLanguage(context.extension, applyLocale());
  const repos = new Repositories(context.workspaceState);
  // Working directory shown in the .git view, with git status letters on what changed.
  const work = new WorktreeTracker();
  const provider = new GitTreeProvider(repos, work);
  const objectsProvider = new ObjectsTreeProvider(repos);
  // The trackers remember which rows are expanded, for "Copy as Markdown (as shown)".
  const objectsExpansion = new ExpansionTracker(objectsProvider);
  const objectsView = vscode.window.createTreeView('dotGitObjects', { treeDataProvider: objectsExpansion, showCollapseAll: true });
  const objectView = new ObjectViewProvider();
  const packView = new PackViewProvider();
  const filesExpansion = new ExpansionTracker(provider);
  const view = vscode.window.createTreeView('dotGitExplorer', {
    treeDataProvider: filesExpansion,
    showCollapseAll: true,
  });

  const showObjectsTitle = () => {
    objectsView.title = T`Git objects (inside files)`;
  };
  showObjectsTitle();

  // Snapshot button: colour what changes in .git after it is pressed, until it is pressed again.
  const tracker = new SnapshotTracker();
  const showTrackingMessage = () => {
    const message = tracker.message();
    // The title may be cut off in a narrow side bar; this line wraps.
    view.message = message && provider.compareMode ? `${message}\n${T`Compare mode: click a changed file (M) to compare it`}` : message;
  };
  void vscode.commands.executeCommand('setContext', 'dotGitExplorer.tracking', false);

  // Compare mode: off at first, only while there is a snapshot, and not remembered anywhere.
  const showCompareMode = () => {
    view.description = provider.compareMode ? T`Compare mode` : undefined;
    showTrackingMessage();
  };
  let tabSwitch: Promise<void> = Promise.resolve();
  const setCompareMode = async (on: boolean): Promise<void> => {
    on &&= tracker.isTracking;
    const switched = on !== provider.compareMode;
    if (switched) {
      provider.compareMode = on;
      showCompareMode();
      provider.refresh(); // the rows get the other click command
    }
    await vscode.commands.executeCommand('setContext', 'dotGitExplorer.compareMode', on);
    if (switched) {
      // Files that are already open follow the button, one switch after the other.
      tabSwitch = tabSwitch.then(() => switchOpenTabs(on, tracker,
        ({ file, gitDir }) => provider.viewUri(new GitNode(file, gitDir, false)), () => provider.compareMode === on))
        .catch((err) => console.warn('Dot Git Explorer: cannot switch the open files', err));
      await tabSwitch;
    }
  };
  void setCompareMode(false);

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
      void tracker.update();
      work.update(); // the index or HEAD may have changed
    }, 500);
  };
  // Working tree changes: status again, and list the tree again when files appeared or went away.
  let workTimer: NodeJS.Timeout | undefined;
  let workFilesChanged = false;
  const scheduleWorkUpdate = (addedOrRemoved: boolean) => {
    workFilesChanged ||= addedOrRemoved;
    if (workTimer) {
      clearTimeout(workTimer);
    }
    workTimer = setTimeout(() => {
      work.update();
      if (workFilesChanged) {
        workFilesChanged = false;
        provider.refresh();
      }
    }, 400);
  };
  const rebuildWatchers = async () => {
    watchers.forEach((w) => w.dispose());
    watchers = [];
    // A linked worktree shares objects and refs with the main git dir, so watch that too.
    const gitDirs = await provider.getGitDirs();
    const watched = new Set([...gitDirs, ...(await Promise.all(gitDirs.map(commonDirOf)))]);
    for (const gitDir of watched) {
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(gitDir), '**'),
      );
      w.onDidCreate(scheduleRefresh);
      w.onDidDelete(scheduleRefresh);
      w.onDidChange(() => {
        void tracker.update();
        work.update();
      });
      watchers.push(w);
    }
    for (const workTree of await provider.getWorkTrees()) {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(workTree), '**'));
      w.onDidCreate(() => {
        scheduleWorkUpdate(true);
        void tracker.update();
      });
      w.onDidDelete(() => {
        scheduleWorkUpdate(true);
        void tracker.update();
      });
      w.onDidChange(() => {
        scheduleWorkUpdate(false);
        void tracker.update();
      });
      watchers.push(w);
    }
  };
  void rebuildWatchers();

  /** Let the user pick a repository folder (or a .git folder) to show, when none was found automatically. */
  const addRepository = async (): Promise<void> => {
    const picked = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
      openLabel: T`Show this repository`,
      title: T`Choose a git repository folder (or its .git folder)`,
    });
    if (!picked?.[0]) {
      return;
    }
    const count = await repos.add(picked[0].fsPath);
    if (count === 0) {
      void vscode.window.showWarningMessage(T`Dot Git Explorer: no .git directory was found in or above ${picked[0].fsPath}.`);
    } else {
      await vscode.commands.executeCommand('dotGitExplorer.focus');
    }
  };

  const indexView = new IndexViewProvider();
  const reflogView = new ReflogViewProvider();
  const refView = new RefViewProvider();
  const stateView = new StateViewProvider();
  const snapshotView = new SnapshotViewProvider(tracker);

  // Links followed in decoded views ("from to"). VS Code opens them; when the editor changes that way,
  // the file is selected in the .git view. Kept, because a second click on a link is not reported again.
  const followed = new Set<string>();
  /** The followed view whose file is still to be selected, because the .git view was not shown. */
  let selectWhenShown: vscode.Uri | undefined;
  let activeView = vscode.window.activeTextEditor?.document.uri.toString();

  context.subscriptions.push(
    ...registerOtherLanguageCommands(context.extension),
    RawFileSystem.register(),
    repos,
    repos.onDidChange(() => {
      provider.refresh();
      objectsProvider.refresh();
      void rebuildWatchers();
    }),
    // A repository created (git init / clone) or removed in the workspace appears without pressing Refresh.
    (() => {
      const w = vscode.workspace.createFileSystemWatcher('{.git,*/.git,*/*/.git}');
      w.onDidCreate(() => repos.refresh());
      w.onDidDelete(() => repos.refresh());
      return w;
    })(),
    vscode.commands.registerCommand('dotGitExplorer.addRepository', addRepository),
    vscode.commands.registerCommand('dotGitExplorer.removeRepository', async () => {
      const added = repos.added();
      if (added.length === 0) {
        void vscode.window.showInformationMessage(T`Dot Git Explorer: no repository folder was added by hand.`);
        return;
      }
      const pick = await vscode.window.showQuickPick(added, { placeHolder: T`Repository folder to stop showing` });
      if (pick) {
        await repos.remove(pick);
      }
    }),
    vscode.commands.registerCommand('dotGitExplorer.show', () => vscode.commands.executeCommand('dotGitExplorer.focus')),
    tracker,
    vscode.window.registerFileDecorationProvider(tracker),
    work,
    work.onDidChange(() => provider.refresh()),
    { dispose: () => workTimer && clearTimeout(workTimer) },
    tracker.onDidChange(() => {
      showTrackingMessage();
      if (!tracker.isTracking) {
        void setCompareMode(false);
      }
    }),
    tracker.onDidAddOrRemoveFiles(() => {
      provider.refresh();
      objectsProvider.refresh();
    }),
    vscode.commands.registerCommand('dotGitExplorer.startSnapshot', async () => {
      await tracker.start(await provider.getGitDirs(), await provider.getWorkTreeDirs());
    }),
    vscode.commands.registerCommand('dotGitExplorer.clearSnapshot', () => tracker.clear()),
    vscode.commands.registerCommand('dotGitExplorer.showSnapshotChanges', async () => {
      await tracker.update();
      const doc = await vscode.workspace.openTextDocument(changesUri((await provider.getGitDirs())[0] ?? ''));
      await vscode.window.showTextDocument(doc, { preview: true });
    }),
    vscode.commands.registerCommand('dotGitExplorer.compareWithSnapshot', (node: { fullPath: string; gitDir: string }) =>
      compareWithSnapshot(tracker, node.fullPath, node.gitDir)),
    vscode.commands.registerCommand('dotGitExplorer.enableCompareMode', () => setCompareMode(true)),
    vscode.commands.registerCommand('dotGitExplorer.disableCompareMode', () => setCompareMode(false)),
    // A click in compare mode. Like an ordinary click, it leaves the keyboard focus in the tree.
    vscode.commands.registerCommand('dotGitExplorer.openOrCompare', (node: GitNode, open: vscode.Command) => {
      if (tracker.hasChanged(node.fullPath)) {
        return compareWithSnapshot(tracker, node.fullPath, node.gitDir, { preserveFocus: true });
      }
      const [uri, options] = open.arguments ?? [];
      return vscode.commands.executeCommand(open.command, uri, { ...options, preserveFocus: true });
    }),
    snapshotView,
    ...registerView(SNAPSHOT_SCHEME, snapshotView),
    vscode.workspace.registerTextDocumentContentProvider(CHANGES_SCHEME, snapshotView),
    vscode.languages.registerDocumentLinkProvider({ scheme: CHANGES_SCHEME }, snapshotView),
    provider,
    indexView,
    ...registerView(INDEX_SCHEME, indexView),
    objectView,
    ...registerView(OBJECT_SCHEME, objectView),
    packView,
    reflogView,
    refView,
    ...registerView(REF_SCHEME, refView),
    stateView,
    ...registerView(STATE_SCHEME, stateView),
    ...registerView(REFLOG_SCHEME, reflogView),
    ...registerView(COMMIT_GRAPH_SCHEME, new GraphViewProvider()),
    ...registerView(MIDX_SCHEME, new GraphViewProvider()),
    ...registerView(PACK_INDEX_SCHEME, packView),
    ...registerView(PACK_SCHEME, packView),
    ...registerView(PACK_ENTRY_SCHEME, packView),
    ...registerView(REV_SCHEME, packView),
    ...registerView(BITMAP_SCHEME, packView),
    vscode.languages.registerDocumentLinkProvider(
      ObjectLinkProvider.schemes.map((scheme) => ({ scheme })),
      new ObjectLinkProvider((source, destination) => {
        const to = destination.toString();
        if (activeView === to) {
          void selectFileOfView(destination); // a link to the view it is in: no editor change will follow
          return;
        }
        followed.add(`${source.toString()} ${to}`);
      }),
    ),
    view.onDidChangeVisibility(({ visible }) => {
      const uri = selectWhenShown;
      if (visible && uri) {
        selectWhenShown = undefined;
        if (uri.toString() === activeView) {
          void selectAfterShowing(uri); // still the view being read
        }
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) {
        return; // between two editors, or a tab without text
      }
      const from = activeView;
      activeView = editor.document.uri.toString();
      if (followed.has(`${from} ${activeView}`)) {
        void selectFileOfView(editor.document.uri);
      }
    }),
    vscode.commands.registerCommand('dotGitExplorer.openRaw', (node: GitNode) =>
      vscode.commands.executeCommand('vscode.open', rawUri(node.fullPath)),
    ),
    view,
    objectsProvider,
    objectsView,
    vscode.commands.registerCommand('dotGitExplorer.followLink', (node: GitNode) => followLink(node)),
    filesExpansion.watch(view),
    objectsExpansion.watch(objectsView),
    ...([false, true] as const).flatMap((all) => {
      const suffix = all ? 'All' : '';
      return [
        vscode.commands.registerCommand(`dotGitExplorer.copyFilesMarkdown${suffix}`, () =>
          copyViewAsMarkdown(view, filesExpansion, view.title ?? '.git', {
            all,
            maxRows: MARKDOWN_MAX_ROWS,
            // The snapshot's A / M / D / • marks, as the view shows them.
            badge: (item) => item.resourceUri && tracker.provideFileDecoration(item.resourceUri)?.badge,
          })),
        vscode.commands.registerCommand(`dotGitExplorer.copyObjectsMarkdown${suffix}`, () =>
          copyViewAsMarkdown(objectsView, objectsExpansion, objectsView.title ?? 'Git objects', {
            all,
            maxRows: MARKDOWN_MAX_ROWS,
            sameAs: (node) => node.kind === 'object' && node.objectNode ? `${node.gitDir}@${node.objectNode.oid}` : undefined,
          })),
      ];
    }),
    vscode.commands.registerCommand('dotGitExplorer.revealInDotGitView', (node: ObjectsNode) => revealObjectsNode(node)),
    vscode.commands.registerCommand('dotGitExplorer.openDecoded', (node: GitNode) => {
      const cmd = provider.decodedCommand(node);
      return cmd && vscode.commands.executeCommand(cmd.command, ...(cmd.arguments ?? []));
    }),
    { dispose: () => watchers.forEach((w) => w.dispose()) },
    { dispose: () => timer && clearTimeout(timer) },
    vscode.commands.registerCommand('dotGitExplorer.refresh', () => {
      repos.refresh(); // also refreshes both trees and the file watchers
      void tracker.update();
    }),
    vscode.commands.registerCommand('dotGitExplorer.revealInOS', (node: GitNode) =>
      vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(node.fullPath)),
    ),
    vscode.commands.registerCommand('dotGitExplorer.copyPath', (node: GitNode) =>
      vscode.env.clipboard.writeText(node.fullPath),
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('dotGitExplorer.language')) {
        applyMenuLanguage(context.extension, applyLocale());
        showObjectsTitle();
        provider.refresh();
        objectsProvider.refresh();
        refreshAllViews();
        snapshotView.refresh();
        showCompareMode();
      }
    }),
    vscode.commands.registerCommand('dotGitExplorer.selectLanguage', async () => {
      const current = vscode.workspace.getConfiguration('dotGitExplorer').get<string>('language', 'auto');
      const items = [
        { label: '日本語', value: 'ja' },
        { label: 'English', value: 'en' },
        { label: 'Auto (VS Code display language) / 自動（VS Code の表示言語）', value: 'auto' },
      ].map((i) => ({ ...i, description: i.value === current ? '✓' : undefined }));
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Display language of Dot Git Explorer / 表示言語' });
      if (pick) {
        await vscode.workspace.getConfiguration('dotGitExplorer').update('language', pick.value, vscode.ConfigurationTarget.Global);
      }
    }),
  );

  /** Go where a link points: reveal it in this tree when it is inside a shown git dir, else open it. */
  async function followLink(node: GitNode): Promise<void> {
    const target = node.link?.target;
    if (!target) {
      return;
    }
    const isDir = await fs.promises.stat(target).then((st) => st.isDirectory(), () => false);
    const shown = await revealInGitView(target, isDir, isDir);
    if (shown) {
      if (!isDir) {
        const cmd = provider.getTreeItem(shown).command;
        if (cmd) {
          await vscode.commands.executeCommand(cmd.command, ...(cmd.arguments ?? []));
        }
      }
      return;
    }
    if (isDir) {
      // Outside every shown .git: let the OS file manager show the folder.
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(target));
    } else {
      await vscode.commands.executeCommand('vscode.open', rawUri(target));
    }
  }

  /** Select the file a decoded view was made from. The keyboard focus stays in the editor, to go on reading. */
  async function selectFileOfView(uri: vscode.Uri): Promise<void> {
    if (!view.visible) {
      // Selecting a row would open the view and replace the side bar in use: wait until the view is shown.
      selectWhenShown = uri;
      return;
    }
    selectWhenShown = undefined;
    try {
      await revealInGitView(vscode.Uri.file(uri.path).fsPath, false, false, false);
    } catch (err) {
      // The view is open; only the row could not be selected (e.g. the file was packed meanwhile).
      console.warn(`Dot Git Explorer: cannot select ${uri.path} in the .git view`, err);
    }
  }

  /** A tree that has just been shown may ignore a selection made before its rows exist: repeat it until it is applied. */
  async function selectAfterShowing(uri: vscode.Uri): Promise<void> {
    const before = view.selection[0];
    for (let i = 0; i < 10 && view.visible && activeView === uri.toString() && view.selection[0] === before; i++) {
      await selectFileOfView(uri);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /**
   * Select a file or folder in the .git view, expanding the folders above it.
   * Returns its node, or undefined when it is not inside a shown .git.
   */
  async function revealInGitView(target: string, isDir: boolean, expand: boolean, focus = true): Promise<GitNode | undefined> {
    for (const gitDir of await provider.getGitDirs()) {
      const rel = path.relative(gitDir, target);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        continue;
      }
      if (rel === '') {
        const root = (await provider.getChildren()).find((r) => r.gitDir === gitDir);
        if (root) {
          await view.reveal(root, { select: true, focus, expand });
          return root;
        }
        // A single repository has no root row: its .git is the whole view.
        await vscode.commands.executeCommand('dotGitExplorer.focus');
        return new GitNode(gitDir, gitDir, true);
      }
      const t = new GitNode(target, gitDir, isDir);
      await view.reveal(t, { select: true, focus, expand });
      return t;
    }
    return undefined;
  }

  /** Git objects view → .git view: select the file that holds the clicked item. */
  async function revealObjectsNode(node: ObjectsNode): Promise<void> {
    const target = await fileOfNode(node);
    if (!target) {
      void vscode.window.showInformationMessage(T`Dot Git Explorer: no file in .git holds this item.`);
      return;
    }
    const isDir = await fs.promises.stat(target).then((st) => st.isDirectory(), () => false);
    if (!(await revealInGitView(target, isDir, false))) {
      void vscode.window.showInformationMessage(T`Dot Git Explorer: ${target} is not in a .git shown in the .git view.`);
    }
  }

  void welcomeOnFirstRun(context, repos, addRepository);

  // Exposed for integration tests.
  return { provider, objectsProvider, tracker, view };
}

/** "Copy as Markdown (everything expanded)" stops here: a long history or big packs would be huge. */
const MARKDOWN_MAX_ROWS = 5000;

const WELCOMED_KEY = 'dotGitExplorer.welcomed';

/**
 * Right after installation the views are behind a new Activity Bar icon that is easy to miss:
 * the first time the extension runs, open the .git view, or say why nothing can be shown and offer the fix.
 */
async function welcomeOnFirstRun(context: vscode.ExtensionContext, repos: Repositories, addRepository: () => Promise<void>): Promise<void> {
  if (context.globalState.get<boolean>(WELCOMED_KEY) || context.extensionMode === vscode.ExtensionMode.Test) {
    return;
  }
  await context.globalState.update(WELCOMED_KEY, true);
  const found = await repos.list();
  if (found.length > 0) {
    await vscode.commands.executeCommand('dotGitExplorer.focus');
    void vscode.window.showInformationMessage(
      T`Dot Git Explorer: the .git view (Dot Git Explorer icon in the Activity Bar) shows ${found.map((r) => r.label).join(', ')}. Click a file to see it decoded.`);
    return;
  }
  const openFolder = T`Open Folder…`;
  const choose = T`Choose a Repository Folder…`;
  const answer = await vscode.window.showInformationMessage(
    T`Dot Git Explorer is installed. Open a folder that is a git repository (or contains one) to see its .git from the Dot Git Explorer icon in the Activity Bar.`,
    openFolder, choose);
  if (answer === openFolder) {
    await vscode.commands.executeCommand('workbench.action.files.openFolder');
  } else if (answer === choose) {
    await addRepository();
  }
}

export function deactivate(): void {}

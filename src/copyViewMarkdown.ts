import * as vscode from 'vscode';
import { MarkdownRow, renderMarkdown } from './markdownTree';
import { T } from './git/i18n';

/** Stable key of a row: its id or URI (unique in both views), else its label and description. */
function keyOfItem(item: vscode.TreeItem): string {
  if (item.id) {
    return `id:${item.id}`;
  }
  if (item.resourceUri) {
    return `uri:${item.resourceUri.toString()}`;
  }
  return `label:${labelOf(item)}|${typeof item.description === 'string' ? item.description : ''}`;
}

function labelOf(item: vscode.TreeItem): string {
  const l = item.label;
  if (typeof l === 'string') {
    return l;
  }
  if (l?.label) {
    return l.label;
  }
  const p = item.resourceUri?.path ?? '';
  return p.slice(p.lastIndexOf('/') + 1);
}

/**
 * Wraps a tree data provider to remember which rows are expanded in the view, so that
 * "Copy as Markdown (as shown)" can follow what is on the screen. VS Code asks for the children
 * of a row only when it is expanded (also for rows it re-expands after a restart or refresh);
 * collapsing is reported by the TreeView event.
 */
export class ExpansionTracker<T> implements vscode.TreeDataProvider<T> {
  private readonly expanded = new Set<string>();
  readonly onDidChangeTreeData: vscode.Event<T | T[] | undefined | null | void> | undefined;
  readonly getParent?: (element: T) => vscode.ProviderResult<T>;

  constructor(readonly inner: vscode.TreeDataProvider<T>) {
    this.onDidChangeTreeData = inner.onDidChangeTreeData;
    if (inner.getParent) {
      this.getParent = (element: T) => inner.getParent!(element);
    }
  }

  /** Follow the expand / collapse events of the view showing this provider. */
  watch(view: vscode.TreeView<T>): vscode.Disposable {
    return vscode.Disposable.from(
      view.onDidExpandElement((e) => void this.keyOf(e.element).then((k) => this.expanded.add(k))),
      view.onDidCollapseElement((e) => void this.keyOf(e.element).then((k) => this.expanded.delete(k))),
    );
  }

  getTreeItem(element: T): vscode.TreeItem | Thenable<vscode.TreeItem> {
    return this.inner.getTreeItem(element);
  }

  getChildren(element?: T): vscode.ProviderResult<T[]> {
    if (element !== undefined) {
      void this.keyOf(element).then((k) => this.expanded.add(k));
    }
    return this.inner.getChildren(element);
  }

  async keyOf(element: T): Promise<string> {
    return keyOfItem(await this.inner.getTreeItem(element));
  }

  isExpanded(key: string): boolean {
    return this.expanded.has(key);
  }
}

export interface CopyOptions<T> {
  /** true: expand every row; false: only rows expanded in the view. */
  all: boolean;
  /** Rows that stand for the same thing wherever they appear (a git object): listed once in full. */
  sameAs?: (element: T) => string | undefined;
  /** Short mark shown in front of a row (the snapshot's letters). */
  badge?: (item: vscode.TreeItem) => string | undefined;
  maxRows: number;
}

/** Rows of the tree as Markdown list rows, following the view or expanding everything. */
export async function collectRows<T>(
  tracker: ExpansionTracker<T>, opts: CopyOptions<T>, token: vscode.CancellationToken,
): Promise<{ rows: MarkdownRow[]; truncated: boolean; cancelled: boolean }> {
  const provider = tracker.inner;
  const rows: MarkdownRow[] = [];
  const listed = new Set<string>();
  let truncated = false;

  const walk = async (parent: T | undefined, depth: number): Promise<void> => {
    const children = (await provider.getChildren(parent)) ?? [];
    for (const child of children) {
      if (token.isCancellationRequested) {
        return;
      }
      if (rows.length >= opts.maxRows) {
        truncated = true;
        return;
      }
      const item = await provider.getTreeItem(child);
      const expandable = item.collapsibleState !== undefined && item.collapsibleState !== vscode.TreeItemCollapsibleState.None;
      let label = labelOf(item);
      if (expandable && item.resourceUri && !label.endsWith('/')) {
        label += '/'; // a folder of the .git view or the working directory
      }
      const row: MarkdownRow = {
        depth,
        label,
        description: typeof item.description === 'string' ? item.description : undefined,
        badge: opts.badge?.(item),
      };
      rows.push(row);
      if (!expandable || !(opts.all || tracker.isExpanded(keyOfItem(item)))) {
        continue;
      }
      if (opts.all) {
        // The objects graph shares trees and parent commits: list each object's insides once.
        const same = opts.sameAs?.(child);
        if (same !== undefined) {
          if (listed.has(same)) {
            row.note = T`contents listed above`;
            continue;
          }
          listed.add(same);
        }
      }
      await walk(child, depth + 1);
    }
  };
  await walk(undefined, 0);
  return { rows, truncated, cancelled: token.isCancellationRequested };
}

/** Put the Markdown of a view on the clipboard, with a progress notification for long walks. */
export async function copyViewAsMarkdown<T>(
  view: vscode.TreeView<T>, tracker: ExpansionTracker<T>, title: string, opts: CopyOptions<T>,
): Promise<void> {
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: T`Dot Git Explorer: making Markdown of ${title}…`, cancellable: true },
    async (_progress, token) => {
      const { rows, truncated, cancelled } = await collectRows(tracker, opts, token);
      if (cancelled) {
        return;
      }
      const footer = [opts.all ? T`Every row expanded.` : T`Rows as expanded in the view.`];
      if (truncated) {
        footer.push(T`Stopped after ${opts.maxRows} rows; the rest is left out.`);
      }
      await vscode.env.clipboard.writeText(renderMarkdown(title, rows, { message: view.message, footer }));
      void vscode.window.showInformationMessage(
        truncated
          ? T`Dot Git Explorer: copied ${rows.length} rows of ${title} as Markdown (stopped at the limit of ${opts.maxRows} rows).`
          : T`Dot Git Explorer: copied ${rows.length} rows of ${title} as Markdown.`);
    });
}

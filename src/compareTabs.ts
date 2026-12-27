// When compare mode is turned on or off, the files that are already open follow it: the decoded view of a
// changed file is replaced by its comparison with the snapshot, and the other way round.
import * as fs from 'fs';
import * as vscode from 'vscode';
import { COMMIT_GRAPH_SCHEME, MIDX_SCHEME } from './graphView';
import { INDEX_SCHEME } from './indexView';
import { RAW_SCHEME } from './rawFileSystem';
import { REFLOG_SCHEME } from './reflogView';
import { REF_SCHEME } from './refView';
import type { SnapshotTracker } from './snapshotTracker';
import { compareWithSnapshot, SNAPSHOT_SCHEME } from './snapshotView';
import { STATE_SCHEME } from './stateView';

/** Decoded views of files git rewrites (objects and packs never change). */
const VIEWS = new Set([INDEX_SCHEME, REF_SCHEME, STATE_SCHEME, REFLOG_SCHEME, COMMIT_GRAPH_SCHEME, MIDX_SCHEME]);

interface OpenFile { file: string; gitDir: string }
type ViewOf = (f: OpenFile) => vscode.Uri | undefined;

/** The file a tab shows, when the tab has to be replaced. */
function fileToSwitch(tab: vscode.Tab, compare: boolean, tracker: SnapshotTracker, viewOf: ViewOf): OpenFile | undefined {
  const { input } = tab;
  if (!compare) {
    if (!(input instanceof vscode.TabInputTextDiff) || input.modified.scheme !== SNAPSHOT_SCHEME) {
      return undefined;
    }
    const file = vscode.Uri.file(input.modified.path).fsPath;
    const gitDir = new URLSearchParams(input.modified.query).get('gitDir');
    // A file that is gone has no view to go back to: its comparison stays.
    return gitDir && fs.existsSync(file) ? { file, gitDir } : undefined;
  }
  if (!(input instanceof vscode.TabInputText) || tab.isDirty) {
    return undefined;
  }
  const { uri } = input;
  const file = vscode.Uri.file(uri.path).fsPath;
  const changedIn = tracker.changedIn(file);
  if (!changedIn) {
    return undefined;
  }
  if (uri.scheme === RAW_SCHEME) {
    // Files without a decoded view are opened as they are. Any other raw file was asked for as such.
    return viewOf({ file, gitDir: changedIn })?.toString() === uri.toString() ? { file, gitDir: changedIn } : undefined;
  }
  return VIEWS.has(uri.scheme) ? { file, gitDir: new URLSearchParams(uri.query).get('gitDir') ?? changedIn } : undefined;
}

/** Bring a tab to the front of its group without taking the keyboard focus. False for tabs that cannot be opened by URI. */
async function show(tab: vscode.Tab): Promise<boolean> {
  const options = { viewColumn: tab.group.viewColumn, preview: tab.isPreview, preserveFocus: true };
  if (tab.input instanceof vscode.TabInputText) {
    await vscode.commands.executeCommand('vscode.open', tab.input.uri, options);
  } else if (tab.input instanceof vscode.TabInputTextDiff) {
    await vscode.commands.executeCommand('vscode.diff', tab.input.original, tab.input.modified, tab.label, options);
  } else {
    return false;
  }
  return true;
}

/**
 * Replace the open tabs. Each keeps its place, and the tab in front of each group stays in front.
 * `viewOf` gives the URI an ordinary click opens; `wanted` turns false when the mode was switched again.
 */
export async function switchOpenTabs(
  compare: boolean, tracker: SnapshotTracker, viewOf: ViewOf, wanted: () => boolean,
): Promise<void> {
  for (const group of [...vscode.window.tabGroups.all]) {
    const front = group.activeTab;
    const canReturn = front?.input instanceof vscode.TabInputText || front?.input instanceof vscode.TabInputTextDiff;
    // The front tab last, so that its replacement ends up in front. Pinned tabs stay as the user pinned them.
    const tabs = group.tabs.filter((t) => !t.isPinned && (t === front || canReturn));
    let switchedOthers = false;
    let frontSwitched = false;
    for (const tab of [...tabs.filter((t) => t !== front), ...tabs.filter((t) => t === front)]) {
      const target = fileToSwitch(tab, compare, tracker, viewOf);
      if (!target || !wanted()) {
        continue;
      }
      const view = compare ? undefined : viewOf(target);
      if (!compare && !view) {
        continue;
      }
      const { isPreview } = tab;
      const viewColumn = group.viewColumn;
      if (!isPreview) {
        await show(tab); // a new tab opens to the right of the one in front
      }
      if (view) {
        await vscode.commands.executeCommand('vscode.open', view, { viewColumn, preview: isPreview, preserveFocus: true });
      } else {
        await compareWithSnapshot(tracker, target.file, target.gitDir, { viewColumn, preview: isPreview, preserveFocus: true });
      }
      const key = keyOf(tab);
      const old = group.tabs.find((t) => keyOf(t) === key); // a preview tab has been replaced already
      if (old && !old.isActive) {
        await vscode.window.tabGroups.close(old, true);
      }
      frontSwitched ||= tab === front;
      switchedOthers ||= tab !== front;
    }
    if (front && switchedOthers && !frontSwitched) {
      await show(front);
    }
  }
}

function keyOf(tab: vscode.Tab): string {
  const { input } = tab;
  return input instanceof vscode.TabInputText ? input.uri.toString()
    : input instanceof vscode.TabInputTextDiff ? `${input.original.toString()} ${input.modified.toString()}` : '';
}

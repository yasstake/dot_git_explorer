// Runs in a real VS Code whose workspace is a linked worktree: its objects and refs are in the main git dir.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { ObjectsTreeProvider } from '../../src/objectsTreeProvider';

export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension('yasstake.dot-git-explorer');
  assert.ok(ext, 'extension not found');
  const { objectsProvider } = (await ext.activate()) as { objectsProvider: ObjectsTreeProvider };
  const open = async (item: vscode.TreeItem) => {
    await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
    return vscode.window.activeTextEditor?.document.getText() ?? '';
  };

  const refsGroup = (await objectsProvider.getChildren()).find((n) => n.kind === 'refs')!;
  const refs = await objectsProvider.getChildren(refsGroup);
  assert.ok(refs.some((n) => n.ref === 'refs/heads/main'), 'branches of the main git dir missing');
  const side = refs.find((n) => n.ref === 'refs/heads/side')!;
  const refText = await open(objectsProvider.getTreeItem(side));
  assert.match(refText, /^# What this file is for: (?!A file of the git directory)/);

  const head = refs.find((n) => n.ref === 'HEAD')!;
  const [commit] = await objectsProvider.getChildren(head);
  assert.equal(commit.objectNode?.type, 'commit');
  const tree = (await objectsProvider.getChildren(commit)).find((n) => n.objectNode?.name === 'tree')!;
  const blob = (await objectsProvider.getChildren(tree)).find((n) => n.objectNode?.name === 'a.txt')!;
  const blobText = await open(objectsProvider.getTreeItem(blob));
  assert.match(blobText, /\| hello/);
  assert.match(blobText, /^# What this file is for: (?!A file of the git directory)/);
  console.log('worktree integration test passed');
}

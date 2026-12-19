import * as assert from 'assert';
import * as vscode from 'vscode';
import type { GitTreeProvider } from '../../src/gitTreeProvider';

export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension('yasstake.dot-git-explorer');
  assert.ok(ext, 'extension not found');
  const api = (await ext.activate()) as { provider: GitTreeProvider };
  const provider = api.provider;

  const top = await provider.getChildren();
  const names = top.map((n) => provider.getTreeItem(n).resourceUri?.path.split('/').pop());
  console.log('top level:', names.join(', '));
  for (const expected of ['HEAD', 'config', 'objects', 'refs']) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }

  const refs = top.find((n) => n.relPath === 'refs')!;
  const heads = (await provider.getChildren(refs)).find((n) => n.relPath.endsWith('heads'))!;
  const branches = await provider.getChildren(heads);
  assert.deepEqual(branches.map((b) => b.relPath.split(/[\\/]/).pop()), ['main']);

  // Clicking HEAD opens it in an editor.
  const head = top.find((n) => n.relPath === 'HEAD')!;
  const item = provider.getTreeItem(head);
  assert.equal(item.command?.command, 'vscode.open');
  await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
  const text = vscode.window.activeTextEditor?.document.getText();
  assert.equal(text?.trim(), 'ref: refs/heads/main');
  console.log('integration test passed');
}

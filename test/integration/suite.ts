import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import type { GitNode, GitTreeProvider } from '../../src/gitTreeProvider';
import type { ObjectsTreeProvider } from '../../src/objectsTreeProvider';
import type { SnapshotTracker } from '../../src/snapshotTracker';
import { rawUri } from '../../src/rawFileSystem';
import { treeUri } from '../../src/treeUri';
import * as fs from 'fs';
import * as os from 'os';

export async function run(): Promise<void> {
  const ext = vscode.extensions.getExtension('yasstake.dot-git-explorer');
  assert.ok(ext, 'extension not found');
  const api = (await ext.activate()) as { provider: GitTreeProvider; objectsProvider: ObjectsTreeProvider; tracker: SnapshotTracker; view: vscode.TreeView<GitNode> };
  const provider = api.provider;
  const objectsProvider = api.objectsProvider;

  const top = await provider.getChildren();
  const names = top.map((n) => provider.getTreeItem(n).resourceUri?.path.split('/').pop());
  console.log('top level:', names.join(', '));
  for (const expected of ['HEAD', 'config', 'objects', 'refs']) {
    assert.ok(names.includes(expected), `missing ${expected}`);
  }

  // The working directory row comes first and lists the checked-out files (without .git).
  assert.ok(top[0].isWorkRoot, 'working directory row missing');
  const workFiles = (await provider.getChildren(top[0])).map((n) => path.basename(n.fullPath));
  assert.ok(workFiles.includes('a.txt') && !workFiles.includes('.git'), `working directory: ${workFiles.join(', ')}`);

  const refs = top.find((n) => n.relPath === 'refs')!;
  const heads = (await provider.getChildren(refs)).find((n) => n.relPath.endsWith('heads'))!;
  const branches = await provider.getChildren(heads);
  assert.deepEqual(branches.map((b) => b.relPath.split(/[\\/]/).pop()), ['main']);

  // Clicking HEAD opens it decoded: where it leads, and the stored line.
  const head = top.find((n) => n.relPath === 'HEAD')!;
  const item = provider.getTreeItem(head);
  assert.equal(item.command?.command, 'vscode.open');
  // Only real files and folders in this tree: HEAD is a file, not expandable; it shows where it points.
  assert.equal(item.collapsibleState, vscode.TreeItemCollapsibleState.None);
  assert.equal(item.description, '→ refs/heads/main');
  await vscode.commands.executeCommand(item.command!.command, ...(item.command!.arguments ?? []));
  const text = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.match(text, /ref: refs\/heads\/main/);

  // The Git objects view walks HEAD to the commit, its tree and the blob a.txt.
  const groups = await objectsProvider.getChildren();
  const refsGroup = groups.find((n) => n.kind === 'refs')!;
  const packsGroup = groups.find((n) => n.kind === 'packs')!;
  const headRef = (await objectsProvider.getChildren(refsGroup)).find((n) => n.ref === 'HEAD')!;
  const [commitNode] = await objectsProvider.getChildren(headRef);
  assert.equal(commitNode.objectNode?.type, 'commit');
  const treeNode = (await objectsProvider.getChildren(commitNode)).find((n) => n.objectNode?.name === 'tree')!;
  const blobNode = (await objectsProvider.getChildren(treeNode)).find((n) => n.objectNode?.name === 'a.txt')!;
  assert.equal(blobNode.objectNode?.type, 'blob');
  const bi = objectsProvider.getTreeItem(blobNode);
  await vscode.commands.executeCommand(bi.command!.command, ...(bi.command!.arguments ?? []));
  assert.match(vscode.window.activeTextEditor?.document.getText() ?? '', /\| hello/);

  // Clicking a loose object opens the decoded view, with the commit labelled by HEAD.
  const objects = top.find((n) => n.relPath === 'objects')!;
  const commitOid = (await vscode.workspace.fs.readFile(
    vscode.Uri.file(path.join(head.gitDir, 'refs', 'heads', 'main')),
  )).toString().trim();
  const fanout = (await provider.getChildren(objects)).find((n) => n.relPath.endsWith(commitOid.slice(0, 2)))!;
  const objNode = (await provider.getChildren(fanout)).find((n) => n.relPath.endsWith(commitOid.slice(2)))!;
  const objItem = provider.getTreeItem(objNode);
  assert.equal(objItem.contextValue, 'gitEntry.file.object');
  await vscode.commands.executeCommand(objItem.command!.command, ...(objItem.command!.arguments ?? []));
  const objText = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.match(objText, /PART 2  FILE LAYOUT/);
  assert.match(objText, /type         commit/);
  assert.match(objText, /refs here    HEAD -> main/);

  // Both views show an object, a ref and the index with the same icon and color. ('file' would lose
  // its color in the .git view: VS Code takes that icon from the file icon theme there.)
  const iconOf = (i: vscode.TreeItem) => {
    const icon = i.iconPath as vscode.ThemeIcon;
    return `${icon.id} ${icon.color?.id}`;
  };
  for (const n of [commitNode, treeNode, blobNode]) {
    const oid = n.objectNode!.oid;
    const dir = (await provider.getChildren(objects)).find((d) => d.relPath.endsWith(oid.slice(0, 2)))!;
    const file = (await provider.getChildren(dir)).find((f) => f.relPath.endsWith(oid.slice(2)))!;
    assert.equal(iconOf(provider.getTreeItem(file)), iconOf(objectsProvider.getTreeItem(n)));
    assert.match(iconOf(provider.getTreeItem(file)), new RegExp(`^(?!file ).+ dotGitExplorer\\.${n.objectNode!.type}Icon$`));
  }
  assert.equal(iconOf(item), iconOf(objectsProvider.getTreeItem(headRef)));
  assert.equal(iconOf(provider.getTreeItem(top.find((n) => n.relPath === 'index')!)),
    iconOf(objectsProvider.getTreeItem(groups.find((n) => n.kind === 'index')!)));

  // A link in a decoded view (HEAD -> its commit) opens the target and selects its file in the .git view.
  // While the .git view is not shown, the side bar in use stays; the file is selected once the view is shown.
  await vscode.commands.executeCommand('workbench.view.explorer');
  for (let i = 0; i < 50 && api.view.visible; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(api.view.visible, false, 'the .git view must not be in the Explorer');
  const headUri = item.command!.arguments![0] as vscode.Uri;
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(headUri));
  // (executeLinkProvider resolves the links, as a click does; VS Code then opens the target.)
  const links = await vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', headUri, 1000);
  const headDoc = vscode.window.activeTextEditor!.document;
  const commitLink = links.find((l) => headDoc.getText(l.range) === commitOid)!;
  assert.equal(commitLink.target?.scheme, 'dotgit-object');
  await vscode.commands.executeCommand('vscode.open', commitLink.target, vscode.ViewColumn.Beside);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(api.view.visible, false, 'following a link must not switch the side bar');
  await vscode.commands.executeCommand('dotGitExplorer.show');
  for (let i = 0; i < 50 && api.view.selection[0]?.fullPath !== objNode.fullPath; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100)); // selected after the editor has changed
  }
  assert.match(vscode.window.activeTextEditor?.document.getText() ?? '', /type         commit/);
  assert.deepEqual(api.view.selection.map((n) => n.fullPath), [objNode.fullPath]);

  // An object id in the decoded index opens the staged blob.
  const indexUri = provider.getTreeItem(top.find((n) => n.relPath === 'index')!).command!.arguments![0] as vscode.Uri;
  const indexDoc = await vscode.workspace.openTextDocument(indexUri);
  const indexLinks = await vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', indexUri, 1000);
  const helloOid = 'ce013625030ba8dba906f756967f9e9ca394464a'; // the blob "hello\n" (a.txt)
  const blobLink = indexLinks.find((l) => indexDoc.getText(l.range) === helloOid);
  assert.ok(blobLink?.target, 'the blob id in the index must be a link');
  assert.match((await vscode.workspace.openTextDocument(blobLink.target)).getText(), /type         blob/);

  // The .idx and .pack files open decoded.
  const packDir = (await provider.getChildren(objects)).find((n) => n.relPath.endsWith('pack'))!;
  for (const node of await provider.getChildren(packDir)) {
    const it = provider.getTreeItem(node);
    if (node.relPath.endsWith('.pack') || node.relPath.endsWith('.idx')) {
      assert.match(it.contextValue ?? '', /^gitEntry\.file\.(pack|packIndex)$/);
      await vscode.commands.executeCommand(it.command!.command, ...(it.command!.arguments ?? []));
      const t = vscode.window.activeTextEditor?.document.getText() ?? '';
      assert.match(t, /PART 2  FILE LAYOUT/);
      assert.match(t, new RegExp(commitOid));
    }
    if (node.relPath.endsWith('.bitmap') || node.relPath.endsWith('.rev')) {
      assert.match(it.contextValue ?? '', /^gitEntry\.file\.(bitmap|rev)$/);
      await vscode.commands.executeCommand(it.command!.command, ...(it.command!.arguments ?? []));
      const t = vscode.window.activeTextEditor?.document.getText() ?? '';
      assert.match(t, /PART 2  FILE LAYOUT/);
      assert.match(t, new RegExp(commitOid));
    }
    if (node.relPath.endsWith('multi-pack-index')) {
      assert.equal(it.contextValue, 'gitEntry.file.midx');
      await vscode.commands.executeCommand(it.command!.command, ...(it.command!.arguments ?? []));
      assert.match(vscode.window.activeTextEditor?.document.getText() ?? '', /## Chunk OOFF/);
    }
    if (node.relPath.endsWith('.pack')) {
      // The pack is a plain file here; its objects are listed in the Git objects view.
      assert.equal(it.collapsibleState, vscode.TreeItemCollapsibleState.None);
      const [packNode] = await objectsProvider.getChildren(packsGroup);
      const children = await objectsProvider.getChildren(packNode);
      const commitChild = children.find((c) => c.packEntry?.oid === commitOid)!;
      assert.ok(commitChild, 'commit not listed under the pack');
      const ci = objectsProvider.getTreeItem(commitChild);
      await vscode.commands.executeCommand(ci.command!.command, ...(ci.command!.arguments ?? []));
      assert.match(vscode.window.activeTextEditor?.document.getText() ?? '', /PART 2  ENTRY LAYOUT/);
    }
  }

  // The commit-graph opens decoded and names the commit.
  const info = (await provider.getChildren(objects)).find((n) => n.relPath.endsWith('info'))!;
  const graph = (await provider.getChildren(info)).find((n) => n.relPath.endsWith('commit-graph'))!;
  const gi = provider.getTreeItem(graph);
  assert.equal(gi.contextValue, 'gitEntry.file.commitGraph');
  await vscode.commands.executeCommand(gi.command!.command, ...(gi.command!.arguments ?? []));
  const gt = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.match(gt, /## Chunk CDAT/);
  assert.match(gt, new RegExp(commitOid));

  // logs/HEAD opens split into fields.
  const logs = top.find((n) => n.relPath === 'logs')!;
  const logHead = (await provider.getChildren(logs)).find((n) => n.relPath.endsWith('HEAD'))!;
  const li = provider.getTreeItem(logHead);
  assert.equal(li.contextValue, 'gitEntry.file.reflog');
  await vscode.commands.executeCommand(li.command!.command, ...(li.command!.arguments ?? []));
  const lt = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.match(lt, new RegExp(`HEAD@\\{0\\}\\s+${commitOid}`));

  // config and hook samples open decoded.
  const cfg = top.find((n) => n.relPath === 'config')!;
  const ci = provider.getTreeItem(cfg);
  assert.equal(ci.contextValue, 'gitEntry.file.text');
  await vscode.commands.executeCommand(ci.command!.command, ...(ci.command!.arguments ?? []));
  const ct = vscode.window.activeTextEditor?.document.getText() ?? '';
  assert.match(ct, /core\.repositoryformatversion = 0/);
  assert.match(ct, /^# What this file is for: Settings of this repository/);
  assert.match(ct, /PART 2  FILE LAYOUT/);
  const hooks = top.find((n) => n.relPath === 'hooks')!;
  const sample = (await provider.getChildren(hooks)).find((n) => n.relPath.endsWith('pre-commit.sample'))!;
  const hi = provider.getTreeItem(sample);
  await vscode.commands.executeCommand(hi.command!.command, ...(hi.command!.arguments ?? []));
  assert.match(vscode.window.activeTextEditor?.document.getText() ?? '', /Inactive: files ending in \.sample/);

  // Snapshot button: a file added afterwards is marked 'A', its folders '•', until cleared.
  const [gitDir] = await provider.getGitDirs();
  await vscode.commands.executeCommand('dotGitExplorer.startSnapshot');
  assert.ok(api.tracker.isTracking);
  const added = path.join(gitDir, 'refs', 'heads', 'snapshot-test');
  fs.copyFileSync(path.join(gitDir, 'refs', 'heads', 'main'), added);
  await api.tracker.update();
  assert.equal(api.tracker.provideFileDecoration(treeUri(added))?.badge, 'A');
  assert.equal(api.tracker.provideFileDecoration(treeUri(path.join(gitDir, 'refs')))?.badge, '•');
  assert.match(api.tracker.message() ?? '', /1 added/);

  // Compare with Snapshot: a file changed afterwards, decoded as it was and as it is, without writing anything.
  const orig = path.join(gitDir, 'description');
  const text0 = fs.readFileSync(orig, 'utf8');
  fs.writeFileSync(orig, 'changed after the snapshot\n');
  await api.tracker.update();
  const listing = () => (fs.readdirSync(gitDir, { recursive: true }) as string[]).sort().join('\n');
  const listed = listing();
  await vscode.commands.executeCommand('dotGitExplorer.compareWithSnapshot', { fullPath: orig, gitDir });
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
  assert.ok(tab instanceof vscode.TabInputTextDiff, 'no diff editor');
  const sideText = async (uri: vscode.Uri) => (await vscode.workspace.openTextDocument(uri)).getText();
  assert.ok((await sideText(tab.original)).includes(text0.trim()));
  assert.match(await sideText(tab.modified), /changed after the snapshot/);
  await vscode.commands.executeCommand('dotGitExplorer.showSnapshotChanges');
  const list = vscode.window.activeTextEditor!.document;
  assert.ok(!list.isUntitled && !list.isDirty, 'the list of changes must not ask to be saved');
  assert.match(list.getText(), /M description\n +- .*\n +\+ changed after the snapshot/);
  const changeLinks = await vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', list.uri, 100);
  assert.ok(changeLinks.some((l) => l.target?.scheme === 'command' && l.target.path === 'dotGitExplorer.compareWithSnapshot'));
  assert.equal(listing(), listed);

  // Compare mode: off at first; on, a click compares a changed file and opens any other file as usual.
  const row = async (name: string) => (await provider.getChildren()).find((n) => n.relPath === name)!;
  const click = async (node: GitNode) => {
    const c = provider.getTreeItem(node).command!;
    await vscode.commands.executeCommand(c.command, ...(c.arguments ?? []));
    return vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  };
  assert.ok(await click(await row('description')) instanceof vscode.TabInputText, 'compare mode must be off at first');
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.ok(api.view.description, 'the view must say that compare mode is on');
  assert.match(api.view.message ?? '', /\(M\)|（M）/);
  const compared = await click(await row('description'));
  assert.ok(compared instanceof vscode.TabInputTextDiff, 'a changed file must be compared');
  assert.ok(compared.original.path.endsWith('/description'));
  const unchanged = await click(await row('config'));
  assert.ok(unchanged instanceof vscode.TabInputText && unchanged.uri.path.endsWith('/config'), 'an unchanged file must open as usual');
  const newRef = await click(new (head.constructor as typeof GitNode)(added, gitDir, false));
  assert.ok(newRef instanceof vscode.TabInputText && newRef.uri.path.endsWith('/snapshot-test'), 'an added file must open as usual');
  // A file that changes while the mode is on is compared too, although its row was listed before.
  const configRow = provider.getTreeItem(await row('config')).command!;
  const config0 = fs.readFileSync(path.join(gitDir, 'config'), 'utf8');
  fs.writeFileSync(path.join(gitDir, 'config'), `${config0}[demo]\n\tx = 1\n`);
  await api.tracker.update();
  await vscode.commands.executeCommand(configRow.command, ...(configRow.arguments ?? []));
  assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'a file changed later must be compared');
  fs.writeFileSync(path.join(gitDir, 'config'), config0);
  await vscode.commands.executeCommand('dotGitExplorer.disableCompareMode');
  assert.equal(api.view.description, undefined);
  assert.ok(await click(await row('description')) instanceof vscode.TabInputText, 'compare mode off: opens as usual');
  // Files that are already open follow the button, in their place, and the tab in front stays in front.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for (const name of ['description', 'info/exclude', 'HEAD']) {
    const uri = provider.viewUri(new (head.constructor as typeof GitNode)(path.join(gitDir, name), gitDir, false))!;
    await vscode.window.showTextDocument(uri, { preview: false });
  }
  const tabs = () => vscode.window.tabGroups.activeTabGroup.tabs.map((t) => {
    const uri = t.input instanceof vscode.TabInputTextDiff ? t.input.modified : (t.input as vscode.TabInputText).uri;
    return `${t.input instanceof vscode.TabInputTextDiff ? 'compare ' : ''}${path.basename(uri.path)}${t.isActive ? ' *' : ''}`;
  });
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.deepEqual(tabs(), ['compare description', 'exclude', 'HEAD *']);
  await vscode.commands.executeCommand('dotGitExplorer.disableCompareMode');
  assert.deepEqual(tabs(), ['description', 'exclude', 'HEAD *']);
  await vscode.window.showTextDocument(provider.viewUri(await row('description'))!, { preview: false });
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.deepEqual(tabs(), ['compare description *', 'exclude', 'HEAD']);
  await vscode.commands.executeCommand('dotGitExplorer.disableCompareMode');
  assert.deepEqual(tabs(), ['description *', 'exclude', 'HEAD']);
  // What is opened from .git cannot be edited or saved: the file on disk stays as it is.
  const tryToChange = async (file: string) => {
    const before = fs.readFileSync(file);
    const doc = vscode.window.activeTextEditor!.document;
    assert.equal(vscode.Uri.file(doc.uri.path).fsPath, vscode.Uri.file(file).fsPath, 'another file is in front');
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('type', { text: 'X' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const typed = doc.isDirty;
    // Typing needs a focused window, which a test run may not have: also edit and save through the API.
    await vscode.window.activeTextEditor!.edit((e) => e.insert(new vscode.Position(0, 0), 'Y'));
    await Promise.resolve(doc.save()).catch(() => false);
    const written = !before.equals(fs.readFileSync(file));
    if (doc.isDirty) {
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    if (written) {
      fs.writeFileSync(file, before);
    }
    return { typed, written };
  };
  const readOnly = { typed: false, written: false };
  // A file without a decoded view opens as it is, is compared, and comes back.
  const unknown = path.join(gitDir, 'unknown-file');
  fs.writeFileSync(unknown, 'one\n');
  await vscode.commands.executeCommand('dotGitExplorer.clearSnapshot');
  await vscode.commands.executeCommand('dotGitExplorer.startSnapshot');
  fs.writeFileSync(unknown, 'two, longer\n');
  await api.tracker.update();
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await click(await row('unknown-file'));
  assert.equal(vscode.window.activeTextEditor?.document.getText(), 'two, longer\n');
  assert.deepEqual(await tryToChange(unknown), readOnly, 'a file without a decoded view must be read-only');
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.deepEqual(tabs(), ['compare unknown-file *']);
  await vscode.commands.executeCommand('dotGitExplorer.disableCompareMode');
  assert.deepEqual(tabs(), ['unknown-file *']);
  assert.deepEqual(await tryToChange(unknown), readOnly, 'a file must be read-only after compare mode too');
  // An open raw file follows the changes git makes.
  const rawDoc = vscode.window.activeTextEditor!.document;
  fs.writeFileSync(unknown, 'three, longer still\n');
  for (let i = 0; i < 100 && rawDoc.getText() !== 'three, longer still\n'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(rawDoc.getText(), 'three, longer still\n', 'an open raw file must be updated');
  fs.unlinkSync(unknown);
  // Open Raw File, and a link that leads out of .git.
  for (const name of ['HEAD', 'config', 'description']) {
    await vscode.commands.executeCommand('dotGitExplorer.openRaw', await row(name));
    assert.equal(vscode.window.activeTextEditor?.document.getText(), fs.readFileSync(path.join(gitDir, name), 'utf8'));
    assert.deepEqual(await tryToChange(path.join(gitDir, name)), readOnly, `raw ${name} must be read-only`);
  }
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-out-')), 'outside.txt');
  const link = path.join(gitDir, 'outside-link');
  fs.writeFileSync(outside, 'outside\n');
  fs.symlinkSync(outside, link);
  await click(await row('outside-link'));
  assert.equal(vscode.window.activeTextEditor?.document.getText(), 'outside\n');
  assert.deepEqual(await tryToChange(outside), readOnly, 'the target of a link must be read-only');
  fs.unlinkSync(link);
  fs.rmSync(path.dirname(outside), { recursive: true });
  // Binary files have no text editor to type in: the file system itself refuses every change.
  const rawIndex = rawUri(path.join(gitDir, 'index'));
  assert.deepEqual(Buffer.from(await vscode.workspace.fs.readFile(rawIndex)), fs.readFileSync(path.join(gitDir, 'index')));
  assert.equal(vscode.workspace.fs.isWritableFileSystem(rawIndex.scheme), false);
  await assert.rejects(async () => vscode.workspace.fs.writeFile(rawIndex, Buffer.from('x')));
  await assert.rejects(async () => vscode.workspace.fs.delete(rawIndex));
  await assert.rejects(async () => vscode.workspace.fs.rename(rawIndex, rawUri(path.join(gitDir, 'index2'))));
  // The working directory holds the user's own files: they stay editable.
  const [workRoot] = await provider.getChildren();
  await click((await provider.getChildren(workRoot)).find((n) => path.basename(n.fullPath) === 'a.txt')!);
  assert.equal((await tryToChange(path.join(workRoot.fullPath, 'a.txt'))).written, true, 'a file of the working directory must be editable');
  fs.writeFileSync(orig, 'changed once more\n');
  await api.tracker.update();
  // A preview tab too, which is replaced where it is.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await click(await row('description'));
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.deepEqual(tabs(), ['compare description *']);
  assert.ok(vscode.window.tabGroups.activeTabGroup.activeTab?.isPreview);
  await vscode.commands.executeCommand('dotGitExplorer.disableCompareMode');
  assert.deepEqual(tabs(), ['description *']);
  // Clearing the snapshot turns the mode off, and it cannot be turned on without one.
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.equal(provider.compareMode, true);
  assert.equal(listing(), listed);
  fs.writeFileSync(orig, text0);

  await vscode.commands.executeCommand('dotGitExplorer.clearSnapshot');
  assert.equal(provider.compareMode, false);
  for (let i = 0; i < 30 && tabs()[0] !== 'description *'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(tabs(), ['description *'], 'clearing the snapshot must bring the view back');
  assert.equal(api.view.description, undefined);
  await vscode.commands.executeCommand('dotGitExplorer.enableCompareMode');
  assert.equal(provider.compareMode, false);
  assert.equal(api.tracker.provideFileDecoration(treeUri(added)), undefined);
  fs.unlinkSync(added);
  console.log('integration test passed');
}

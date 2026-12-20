import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describeEntry, findGitDirs, isIndexFile, isKnownBinary, listDir, resolveGitDir } from '../src/gitDir';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dge-'));
}

test('resolveGitDir: .git directory', async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.git'));
  assert.equal(await resolveGitDir(root), path.join(root, '.git'));
});

test('resolveGitDir: .git file with relative gitdir (worktree/submodule)', async () => {
  const root = tmp();
  const real = path.join(root, 'real-git');
  const wt = path.join(root, 'wt');
  fs.mkdirSync(real);
  fs.mkdirSync(wt);
  fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ../real-git\n');
  assert.equal(await resolveGitDir(wt), real);
});

test('resolveGitDir: no .git', async () => {
  assert.equal(await resolveGitDir(tmp()), undefined);
});

test('listDir: directories first, then sorted by name', async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(root, 'config'), '');
  fs.mkdirSync(path.join(root, 'refs'));
  fs.mkdirSync(path.join(root, 'objects'));
  const names = (await listDir(root)).map((e) => `${e.isDirectory ? 'd' : 'f'}:${e.name}`);
  assert.deepEqual(names, ['d:objects', 'd:refs', 'f:HEAD', 'f:config']);
});

test('describeEntry / isKnownBinary', () => {
  assert.equal(describeEntry('refs/heads'), 'local branches');
  assert.equal(describeEntry('objects/ab'), 'loose objects');
  assert.equal(describeEntry('objects/ab/' + 'c'.repeat(38)), 'loose object (zlib)');
  assert.equal(describeEntry('something-else'), undefined);
  assert.equal(isKnownBinary('index'), true);
  assert.equal(isKnownBinary('objects/ab/' + 'c'.repeat(38)), true);
  assert.equal(isKnownBinary('objects/pack/pack-1.idx'), true);
  assert.equal(isKnownBinary('HEAD'), false);
});

test('isIndexFile', () => {
  assert.ok(isIndexFile('index'));
  assert.ok(isIndexFile(path.join('worktrees', 'wt', 'index')));
  assert.ok(isIndexFile('sharedindex.' + 'a'.repeat(40)));
  assert.ok(!isIndexFile('index.lock'));
  assert.ok(!isIndexFile(path.join('objects', 'pack', 'index')));
});

/** A minimal git directory: HEAD, objects/, refs/. */
function fakeGitDir(dir: string): string {
  fs.mkdirSync(path.join(dir, 'objects'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

test('findGitDirs: the folder is a repository', async () => {
  const root = tmp();
  const git = fakeGitDir(path.join(root, '.git'));
  assert.deepEqual(await findGitDirs(root), [{ gitDir: git, root, where: 'self' }]);
});

test('findGitDirs: the opened folder is the .git folder itself, or a bare repository', async () => {
  const git = fakeGitDir(path.join(tmp(), '.git'));
  assert.deepEqual(await findGitDirs(git), [{ gitDir: git, root: git, where: 'gitDir' }]);
  const bare = fakeGitDir(path.join(tmp(), 'repo.git'));
  assert.deepEqual(await findGitDirs(bare), [{ gitDir: bare, root: bare, where: 'gitDir' }]);
});

test('findGitDirs: repositories in sub-folders, two levels down, skipping node_modules and dot folders', async () => {
  const root = tmp();
  const a = fakeGitDir(path.join(root, 'a', '.git'));
  const b = fakeGitDir(path.join(root, 'group', 'b', '.git'));
  fakeGitDir(path.join(root, 'group', 'x', 'too-deep', '.git'));
  fakeGitDir(path.join(root, 'node_modules', 'pkg', '.git'));
  fakeGitDir(path.join(root, '.cache', 'c', '.git'));
  fakeGitDir(path.join(root, 'a', 'nested', '.git')); // inside a repository already found: not searched
  assert.deepEqual(await findGitDirs(root), [
    { gitDir: a, root: path.join(root, 'a'), where: 'child' },
    { gitDir: b, root: path.join(root, 'group', 'b'), where: 'child' },
  ]);
});

test('findGitDirs: a sub-folder of a repository, or a folder inside .git, finds the repository above', async () => {
  const root = tmp();
  const git = fakeGitDir(path.join(root, '.git'));
  fs.mkdirSync(path.join(root, 'src', 'lib'), { recursive: true });
  assert.deepEqual(await findGitDirs(path.join(root, 'src', 'lib')), [{ gitDir: git, root, where: 'parent' }]);
  assert.deepEqual(await findGitDirs(path.join(git, 'refs')), [{ gitDir: git, root, where: 'parent' }]);
});

test('findGitDirs: nothing found', async () => {
  // os.tmpdir() is normally not inside a repository.
  assert.deepEqual(await findGitDirs(tmp()), []);
});

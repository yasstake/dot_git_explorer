import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describeEntry, isIndexFile, isKnownBinary, listDir, resolveGitDir } from '../src/gitDir';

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

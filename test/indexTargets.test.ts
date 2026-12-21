// Index entries as links for the Git objects view, compared with git ls-files --stage.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { indexHealth, indexModeType, indexTargets } from '../src/git/objectWalk';

let repo: string;
let gitDir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '1700000000 +0900',
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: '1700000000 +0900',
    },
  }).toString().trim();
}

function stageList(): string[] {
  return git('ls-files', '--stage').split('\n').filter(Boolean)
    .map((l) => { const [meta, p] = l.split('\t'); return `${meta} ${p}`; });
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-index-'));
  gitDir = path.join(repo, '.git');
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('no index file yet', async () => {
  assert.equal(await indexTargets(gitDir), undefined);
});

test('entries and TREE root, matching git', async () => {
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(repo, 'README'), 'readme\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  const links = (await indexTargets(gitDir))!;
  // After a commit, git writes a valid cache tree whose root is the commit's tree.
  assert.deepEqual(links[0], { name: 'TREE', oid: git('rev-parse', 'HEAD^{tree}'), typeHint: 'tree', cacheTree: true });
  const entries = links.slice(1);
  assert.deepEqual(entries.map((l) => `${l.mode} ${l.oid} ${l.stage} ${l.name}`), stageList());
  assert.ok(entries.every((l) => l.typeHint === 'blob'));

  // Changing the staging area invalidates the root of the cache tree: no TREE link.
  fs.writeFileSync(path.join(repo, 'README'), 'readme 2\n');
  git('add', 'README');
  const after = (await indexTargets(gitDir))!;
  assert.equal(after.some((l) => l.cacheTree), false);
  assert.deepEqual(after.map((l) => `${l.mode} ${l.oid} ${l.stage} ${l.name}`), stageList());
  git('commit', '-q', '-m', 'second');
});

test('merge conflict: stages 1, 2, 3', async () => {
  git('checkout', '-q', '-b', 'other');
  fs.writeFileSync(path.join(repo, 'README'), 'theirs\n');
  git('commit', '-q', '-am', 'theirs');
  git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'README'), 'ours\n');
  git('commit', '-q', '-am', 'ours');
  assert.throws(() => git('merge', '-q', 'other'));
  const links = (await indexTargets(gitDir))!.filter((l) => !l.cacheTree);
  assert.deepEqual(links.map((l) => `${l.mode} ${l.oid} ${l.stage} ${l.name}`), stageList());
  assert.deepEqual(links.filter((l) => l.name === 'README').map((l) => l.stage), [1, 2, 3]);
  const h = (await indexHealth(gitDir))!;
  assert.equal(h.conflictedPaths, 1);
  assert.equal(h.checksumMismatch, false);
  git('checkout', '-q', '--theirs', 'README');
  git('add', 'README');
  git('commit', '-q', '--no-edit');
  assert.equal((await indexHealth(gitDir))!.conflictedPaths, 0);
});

test('health: valid, checksum mismatch, undecodable, skipHash zeros', async () => {
  const indexPath = path.join(gitDir, 'index');
  const good = fs.readFileSync(indexPath);
  try {
    assert.deepEqual(await indexHealth(gitDir),
      { entryCount: good.readUInt32BE(8), checksumMismatch: false, badExtensions: [], conflictedPaths: 0 });
    const bad = Buffer.from(good);
    bad[bad.length - 1] ^= 0xff;
    fs.writeFileSync(indexPath, bad);
    assert.equal((await indexHealth(gitDir))!.checksumMismatch, true);
    const zeros = Buffer.from(good);
    zeros.fill(0, zeros.length - 20);
    fs.writeFileSync(indexPath, zeros);
    assert.equal((await indexHealth(gitDir))!.checksumMismatch, false);
    fs.writeFileSync(indexPath, Buffer.from('not an index file at all'));
    assert.ok((await indexHealth(gitDir))!.unreadable);
  } finally {
    fs.writeFileSync(indexPath, good);
  }
});

test('mode bits to object type', () => {
  assert.equal(indexModeType(0o100644), 'blob');
  assert.equal(indexModeType(0o100755), 'blob');
  assert.equal(indexModeType(0o120000), 'blob');
  assert.equal(indexModeType(0o160000), 'commit (submodule)');
  assert.equal(indexModeType(0o040000), 'tree');
});

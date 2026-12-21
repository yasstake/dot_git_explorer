// Compares our decoder with `git cat-file` on a throwaway repository.
// Run: npm test

import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { readObject, readLooseObject, readLooseObjectType, oidFromLoosePath, looseObjectPath, CommitObject, TreeObject, BlobObject, TagObject } from '../src/git/objects';
import { listRefs, buildRefLabels, parsePackedRefs } from '../src/git/refs';
import { formatObject } from '../src/git/format';

let repo: string;
let gitDir: string;

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '1700000000 +0900',
      GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: '1700000000 +0900',
    },
  }).trim();
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-'));
  gitDir = path.join(repo, '.git');
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'hello.txt'), 'hello\n');
  fs.mkdirSync(path.join(repo, 'sub'));
  fs.writeFileSync(path.join(repo, 'sub', 'bin.dat'), Buffer.from([0, 1, 2, 255]));
  fs.symlinkSync('hello.txt', path.join(repo, 'link'));
  git('add', '.');
  git('commit', '-q', '-m', 'first\n\nbody line');
  fs.writeFileSync(path.join(repo, 'hello.txt'), 'hello again\n');
  git('commit', '-q', '-am', 'second');
  git('tag', '-a', 'v1', '-m', 'release v1');
  git('tag', 'light');
  git('branch', 'feature', 'HEAD~1');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('commit decodes like git cat-file', async () => {
  const oid = git('rev-parse', 'HEAD');
  const c = await readObject(gitDir, oid) as CommitObject;
  assert.equal(c.type, 'commit');
  assert.equal(c.tree, git('rev-parse', 'HEAD^{tree}'));
  assert.deepEqual(c.parents, [git('rev-parse', 'HEAD~1')]);
  assert.equal(c.author?.name, 'Tester');
  assert.equal(c.author?.timestamp, 1700000000);
  assert.equal(c.author?.timezone, '+0900');
  assert.equal(c.message, 'second\n');
  const raw = await readLooseObject(gitDir, oid);
  assert.equal(raw.body.toString('utf8'), git('cat-file', '-p', oid) + '\n');
});

test('tree entries, modes and kinds', async () => {
  const t = await readObject(gitDir, git('rev-parse', 'HEAD^{tree}')) as TreeObject;
  const byName = new Map(t.entries.map(e => [e.name, e]));
  assert.equal(byName.get('hello.txt')?.kind, 'blob');
  assert.equal(byName.get('hello.txt')?.oid, git('rev-parse', 'HEAD:hello.txt'));
  assert.equal(byName.get('sub')?.kind, 'tree');
  assert.equal(byName.get('link')?.kind, 'symlink');
  assert.equal(byName.get('link')?.mode, '120000');
});

test('text and binary blobs', async () => {
  const text = await readObject(gitDir, git('rev-parse', 'HEAD:hello.txt')) as BlobObject;
  assert.equal(text.isBinary, false);
  assert.equal(text.content.toString(), 'hello again\n');
  const bin = await readObject(gitDir, git('rev-parse', 'HEAD:sub/bin.dat')) as BlobObject;
  assert.equal(bin.isBinary, true);
  assert.match(formatObject(bin), /00 01 02 ff/);
});

test('annotated tag object', async () => {
  const tagOid = git('rev-parse', 'v1');
  const t = await readObject(gitDir, tagOid) as TagObject;
  assert.equal(t.type, 'tag');
  assert.equal(t.tag, 'v1');
  assert.equal(t.object, git('rev-parse', 'HEAD'));
  assert.equal(t.objectType, 'commit');
});

test('oidFromLoosePath round-trips', () => {
  const oid = git('rev-parse', 'HEAD');
  assert.equal(oidFromLoosePath(gitDir, looseObjectPath(gitDir, oid)), oid);
  assert.equal(oidFromLoosePath(gitDir, path.join(gitDir, 'objects', 'info', 'packs')), undefined);
  assert.equal(oidFromLoosePath(gitDir, path.join(gitDir, 'HEAD')), undefined);
});

test('refs and HEAD labels (loose refs)', async () => {
  const refs = await listRefs(gitDir);
  const head = refs.find(r => r.name === 'HEAD');
  assert.equal(head?.symbolicTarget, 'refs/heads/main');
  assert.equal(head?.oid, git('rev-parse', 'HEAD'));
  const labels = buildRefLabels(refs);
  const headLabels = labels.get(git('rev-parse', 'HEAD')) ?? [];
  assert.ok(headLabels.includes('HEAD -> main'), headLabels.join());
  assert.ok(headLabels.includes('tag: light'));
  assert.deepEqual(labels.get(git('rev-parse', 'HEAD~1')), ['feature']);
  assert.deepEqual(labels.get(git('rev-parse', 'v1')), ['tag: v1']);
});

test('packed refs with peeled tags', async () => {
  git('pack-refs', '--all');
  const refs = await listRefs(gitDir);
  const v1 = refs.find(r => r.name === 'refs/tags/v1');
  assert.equal(v1?.source, 'packed');
  assert.equal(v1?.peeled, git('rev-parse', 'v1^{commit}'));
  const labels = buildRefLabels(refs);
  assert.ok(labels.get(git('rev-parse', 'HEAD'))?.includes('tag: v1^{}'));
  assert.ok(labels.get(git('rev-parse', 'HEAD'))?.includes('HEAD -> main'));
});

test('detached HEAD', async () => {
  git('checkout', '-q', '--detach', 'HEAD~1');
  const labels = buildRefLabels(await listRefs(gitDir));
  assert.ok(labels.get(git('rev-parse', 'HEAD'))?.includes('HEAD (detached)'));
  git('checkout', '-q', 'main');
});

test('parsePackedRefs ignores header and attaches peel line', () => {
  const refs = parsePackedRefs('# pack-refs with: peeled fully-peeled sorted\n' +
    'a'.repeat(40) + ' refs/tags/x\n^' + 'b'.repeat(40) + '\n');
  assert.equal(refs.length, 1);
  assert.equal(refs[0].peeled, 'b'.repeat(40));
});

test('formatObject shows labels on commits', async () => {
  const oid = git('rev-parse', 'HEAD');
  const out = formatObject(await readObject(gitDir, oid), { labels: buildRefLabels(await listRefs(gitDir)) });
  assert.match(out, /^commit [0-9a-f]{40}  \(.*HEAD -> main/);
  assert.match(out, /author    Tester <t@example.com>  2023-11-15 07:13:20 \+0900/);
});

test('readLooseObjectType reads only the header type', async () => {
  const big = path.join(repo, 'big.bin');
  // Bytes that compress badly: a large first deflate block exercises the partial-inflate path.
  fs.writeFileSync(big, Buffer.from(Array.from({ length: 200000 }, (_, i) => (i * 2654435761) >>> 24)));
  const bigOid = git('hash-object', '-w', 'big.bin');
  const cases: [string, string][] = [
    [git('rev-parse', 'HEAD'), 'commit'],
    [git('rev-parse', 'HEAD^{tree}'), 'tree'],
    [git('rev-parse', 'HEAD:hello.txt'), 'blob'],
    [git('rev-parse', 'v1'), 'tag'],
    [bigOid, 'blob'],
  ];
  for (const [oid, type] of cases) {
    assert.equal(await readLooseObjectType(looseObjectPath(gitDir, oid)), type, oid);
  }
  const bad = path.join(repo, 'not-an-object');
  fs.writeFileSync(bad, 'plain text');
  assert.equal(await readLooseObjectType(bad), undefined);
});

// Ref files and walking from refs to commits, trees and blobs, compared with git.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { formatRefFile, parseRefFile } from '../src/git/refFile';
import { resolveRefChain } from '../src/git/refs';
import { objectChildren, refTargets } from '../src/git/objectWalk';
import { isRefFile } from '../src/gitDir';

let repo: string;
let gitDir: string;
let time = 1700000000;

function git(...args: string[]): string {
  time += 60;
  return execFileSync('git', args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    },
  }).toString().trim();
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-refs-'));
  gitDir = path.join(repo, '.git');
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(repo, 'README'), 'readme\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(repo, 'README'), 'readme 2\n');
  git('commit', '-q', '-am', 'second commit');
  git('tag', '-a', 'v1', '-m', 'release one');
  git('branch', 'old', 'HEAD~1');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('isRefFile', () => {
  for (const p of ['HEAD', 'ORIG_HEAD', 'FETCH_HEAD', 'packed-refs', 'refs/heads/main', 'refs/tags/v1', 'worktrees/w/HEAD']) {
    assert.equal(isRefFile(p), true, p);
  }
  for (const p of ['config', 'logs/HEAD', 'index', 'objects/pack/x.idx']) {
    assert.equal(isRefFile(p), false, p);
  }
});

test('HEAD: symbolic ref chain through a loose ref, then through packed-refs', async () => {
  const head = git('rev-parse', 'HEAD');
  let chain = await resolveRefChain(gitDir, 'HEAD');
  assert.deepEqual(chain.steps.map((s) => [s.name, s.source, s.symbolicTarget ?? s.oid]),
    [['HEAD', 'loose', 'refs/heads/main'], ['refs/heads/main', 'loose', head]]);
  const text = formatRefFile(parseRefFile(fs.readFileSync(path.join(gitDir, 'HEAD')), 'HEAD'),
    { chain, objects: new Map([[head, { type: 'commit', summary: 'second commit', where: 'loose' }]]) });
  assert.match(text, /ref: refs\/heads\/main   \(symbolic ref/);
  assert.match(text, new RegExp(`=> ${head}  \\(commit, loose: second commit\\)`));

  git('pack-refs', '--all');
  chain = await resolveRefChain(gitDir, 'HEAD');
  assert.equal(chain.steps[1].source, 'packed');
  assert.equal(chain.steps[1].oid, head);
});

test('packed-refs: header, refs and peeled tags, as git show-ref lists them', async () => {
  const buf = fs.readFileSync(path.join(gitDir, 'packed-refs'));
  const r = parseRefFile(buf, 'packed-refs');
  assert.equal(r.lines[0].kind, 'header');
  const packed = r.lines.filter((l) => l.kind === 'packed').map((l) => `${l.oid} ${l.ref}`);
  assert.deepEqual(packed, git('show-ref').split('\n'));
  const peeledIdx = r.lines.findIndex((l) => l.kind === 'peeled');
  assert.equal(r.lines[peeledIdx - 1].ref, 'refs/tags/v1');
  assert.equal(r.lines[peeledIdx].oid, git('rev-parse', 'v1^{commit}'));
  for (const l of r.lines) {
    assert.equal(buf.toString('utf8', l.offset, l.offset + l.length).replace(/\n$/, ''), l.raw);
  }
  const text = formatRefFile(r);
  assert.match(text, /peeled: what the tag on the previous line points to/);
  const targets = await refTargets(gitDir, path.join(gitDir, 'packed-refs'));
  assert.deepEqual(targets.map((t) => `${t.oid} ${t.name}`), git('show-ref').split('\n'));
});

test('FETCH_HEAD lines', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const r = parseRefFile(Buffer.from(`${a}\t\tbranch 'main' of https://example.com/r\n${b}\tnot-for-merge\tbranch 'x' of https://example.com/r\n`), 'FETCH_HEAD');
  assert.deepEqual(r.lines.map((l) => [l.kind, l.notForMerge]), [['fetch', false], ['fetch', true]]);
  assert.match(formatRefFile(r), /2 fetched ref\(s\); 1 marked for merge/);
});

test('walk HEAD -> commit -> tree -> blob (loose objects, then packed), matching git', async () => {
  const [target] = await refTargets(gitDir, path.join(gitDir, 'HEAD'));
  assert.equal(target.oid, git('rev-parse', 'HEAD'));
  assert.equal(target.name, 'refs/heads/main');
  const check = async () => {
    const commit = await objectChildren(gitDir, target.oid);
    assert.equal(commit.type, 'commit');
    assert.equal(commit.summary, 'second commit');
    assert.deepEqual(commit.children.map((c) => [c.name, c.oid]),
      [['tree', git('rev-parse', 'HEAD^{tree}')], ['parent', git('rev-parse', 'HEAD~1')]]);
    const tree = await objectChildren(gitDir, commit.children[0].oid);
    assert.deepEqual(tree.children.map((c) => `${c.mode} ${c.typeHint} ${c.oid}\t${c.name}`),
      git('ls-tree', 'HEAD').split('\n').map((l) => l.replace(/^0/, '').replace(/^(\d+) (\w+)/, (_, m, t) => `${m} ${t}`)));
    const sub = await objectChildren(gitDir, tree.children.find((c) => c.name === 'src')!.oid);
    assert.equal(sub.children[0].oid, git('rev-parse', 'HEAD:src/a.txt'));
    const blob = await objectChildren(gitDir, sub.children[0].oid);
    assert.equal(blob.type, 'blob');
    assert.deepEqual(blob.children, []);
    const tag = await objectChildren(gitDir, git('rev-parse', 'v1'));
    assert.equal(tag.type, 'tag');
    assert.deepEqual(tag.children.map((c) => [c.name, c.oid]), [['object (commit)', git('rev-parse', 'HEAD')]]);
  };
  await check();
  // the same walk works when every object is in a pack
  git('repack', '-adq');
  await check();
});

// Objects and refs that are not directly under the shown git dir: linked worktrees (commondir) and
// borrowed object stores (alternates). Also SHA-256 repositories. Compared with what git says.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { hashLengthFor } from '../src/gitDir';
import { parseCommitGraph } from '../src/git/commitGraph';
import { objectDirsOf, pathInGitDir, refOfFile } from '../src/git/gitPaths';
import { parseIndex } from '../src/git/indexFile';
import { objectChildren, refTargets } from '../src/git/objectWalk';
import { listPacks, parsePack } from '../src/git/packFile';
import { parsePackIndex } from '../src/git/packIndex';
import { listRefs, resolveRefChain } from '../src/git/refs';
import { locateObject, readObjectContent, resolveAbbrevs } from '../src/git/store';

let tmp: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '1700000000 +0900',
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: '1700000000 +0900',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString().trim();
}

function commit(dir: string, name: string): string {
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', name), `${name}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', `add ${name}`);
  return git(dir, 'rev-parse', 'HEAD');
}

function newRepo(name: string, ...initArgs: string[]): string {
  const dir = path.join(tmp, name);
  git(tmp, 'init', '-q', '-b', 'main', ...initArgs, dir);
  git(dir, 'config', 'commit.gpgsign', 'false');
  commit(dir, 'one');
  return dir;
}

/** From every ref, walk down to the blobs; every object must be found. Returns the ids seen. */
async function walkAll(gitDir: string): Promise<Set<string>> {
  const hashLength = await hashLengthFor(gitDir);
  const seen = new Set<string>();
  const walk = async (oid: string): Promise<void> => {
    if (seen.has(oid)) {
      return;
    }
    assert.ok(await locateObject(gitDir, oid, hashLength), `${oid} not found`);
    seen.add(oid);
    for (const c of (await objectChildren(gitDir, oid, hashLength)).children) {
      await walk(c.oid);
    }
  };
  for (const r of await listRefs(gitDir)) {
    assert.ok(r.oid, `${r.name} not resolved`);
    await walk(r.oid!);
  }
  return seen;
}

function allObjects(dir: string): string[] {
  return git(dir, 'rev-list', '--objects', '--no-object-names', '--all', 'HEAD').split('\n').sort();
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-shared-')));
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('linked worktree: refs and objects of the main git dir, loose and packed', async () => {
  const main = newRepo('wt-main');
  const mainGit = path.join(main, '.git');
  const wt = path.join(tmp, 'wt');
  git(main, 'worktree', 'add', '-q', '-b', 'side', wt);
  const wtGit = path.join(mainGit, 'worktrees', 'wt');
  const side = commit(wt, 'two');
  const mainOid = git(main, 'rev-parse', 'main');
  assert.notEqual(side, mainOid);

  for (const packed of [false, true]) {
    if (packed) {
      git(main, 'gc', '-q');
      assert.ok(fs.existsSync(path.join(mainGit, 'packed-refs')));
      assert.equal((await listPacks(wtGit)).length, 1);
    }
    const refs = new Map((await listRefs(wtGit)).map((r) => [r.name, r]));
    assert.equal(refs.get('HEAD')?.symbolicTarget, 'refs/heads/side');
    assert.equal(refs.get('HEAD')?.oid, side);
    assert.equal(refs.get('refs/heads/main')?.oid, mainOid);
    assert.deepEqual([...await walkAll(wtGit)].sort(), allObjects(wt));
    assert.equal((await resolveAbbrevs(wtGit, [side.slice(0, 10)])).get(side.slice(0, 10)), side);
  }

  // Per-worktree refs are the worktree's own; the main one's are not listed.
  git(main, 'update-ref', 'refs/worktree/mine', mainOid);
  git(wt, 'update-ref', 'refs/worktree/mine', side);
  assert.equal((await listRefs(wtGit)).find((r) => r.name === 'refs/worktree/mine')?.oid, side);
  assert.equal((await listRefs(mainGit)).find((r) => r.name === 'refs/worktree/mine')?.oid, mainOid);
  git(main, 'update-ref', 'refs/worktree/only-main', mainOid);
  assert.ok(!(await listRefs(wtGit)).some((r) => r.name === 'refs/worktree/only-main'));
});

test('worktrees/<name>/HEAD opened from the main git dir is the HEAD of that worktree', async () => {
  const main = newRepo('wt2-main');
  const mainGit = path.join(main, '.git');
  git(main, 'worktree', 'add', '-q', '-b', 'side2', path.join(tmp, 'wt2'));
  const side = commit(path.join(tmp, 'wt2'), 'two');
  const head = path.join(mainGit, 'worktrees', 'wt2', 'HEAD');
  const ref = await refOfFile(mainGit, head);
  assert.deepEqual(ref, { gitDir: path.join(mainGit, 'worktrees', 'wt2'), name: 'HEAD' });
  assert.equal((await resolveRefChain(ref.gitDir, ref.name)).steps.at(-1)?.oid, side);
  assert.equal((await refTargets(mainGit, head))[0].oid, side);
});

test('alternates: objects of borrowed stores, also through a chain', async () => {
  const a = newRepo('alt-a');
  const b = path.join(tmp, 'alt-b');
  const c = path.join(tmp, 'alt-c');
  git(tmp, 'clone', '-q', '--shared', a, b);
  git(b, 'config', 'commit.gpgsign', 'false');
  commit(b, 'two');
  git(tmp, 'clone', '-q', '--shared', b, c);
  const cGit = path.join(c, '.git');
  assert.deepEqual((await objectDirsOf(cGit)).sort(), [a, b, c].map((d) => path.join(d, '.git', 'objects')).sort());
  assert.deepEqual([...await walkAll(cGit)].sort(), allObjects(c));
  git(a, 'gc', '-q'); // now some of them are packed in the borrowed store
  assert.deepEqual([...await walkAll(cGit)].sort(), allObjects(c));

  // A borrowed file is described like one of the repository's own.
  const loc = await locateObject(cGit, git(b, 'rev-parse', 'HEAD'));
  assert.equal(loc?.kind, 'loose');
  assert.match(await pathInGitDir(cGit, (loc as { path: string }).path), /^objects[\\/][0-9a-f]{2}[\\/][0-9a-f]{38}$/);

  // Relative paths start at the object directory; stores that point at each other end.
  fs.writeFileSync(path.join(cGit, 'objects', 'info', 'alternates'), '# comment\n../../../alt-b/.git/objects\n');
  fs.writeFileSync(path.join(a, '.git', 'objects', 'info', 'alternates'), `${path.join(cGit, 'objects')}\n`);
  assert.equal((await objectDirsOf(cGit)).length, 3);
});

test('SHA-256 repository: refs, objects, index, pack, commit-graph, also from a linked worktree', async () => {
  const dir = newRepo('sha256', '--object-format=sha256');
  const gitDir = path.join(dir, '.git');
  commit(dir, 'two');
  assert.equal(await hashLengthFor(gitDir), 32);
  assert.deepEqual([...await walkAll(gitDir)].sort(), allObjects(dir));
  git(dir, 'gc', '-q');
  git(dir, 'commit-graph', 'write', '--reachable');
  assert.deepEqual([...await walkAll(gitDir)].sort(), allObjects(dir));

  const index = parseIndex(fs.readFileSync(path.join(gitDir, 'index')), 32);
  assert.ok(index.checksumOk);
  assert.deepEqual(index.entries.map((e) => `${e.oid} ${e.path}`),
    git(dir, 'ls-files', '--stage').split('\n').map((l) => l.replace(/^\d+ (\S+) 0\t/, '$1 ')));
  const [packPath] = await listPacks(gitDir);
  const idx = parsePackIndex(fs.readFileSync(packPath.replace(/\.pack$/, '.idx')), 32);
  const pack = parsePack(fs.readFileSync(packPath), idx, 32);
  assert.ok(pack.checksumOk);
  assert.equal(pack.entries.length, allObjects(dir).length);
  const graph = parseCommitGraph(fs.readFileSync(path.join(gitDir, 'objects', 'info', 'commit-graph')));
  assert.ok(graph.oids.includes(git(dir, 'rev-parse', 'HEAD')));

  git(dir, 'worktree', 'add', '-q', '-b', 'side', path.join(tmp, 'sha256-wt'));
  const wtGit = path.join(gitDir, 'worktrees', 'sha256-wt');
  assert.equal(await hashLengthFor(wtGit), 32);
  assert.equal((await readObjectContent(wtGit, git(dir, 'rev-parse', 'HEAD'), 32))?.type, 'commit');
});

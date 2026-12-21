// Snapshot button: which files of .git a git command adds, changes or removes.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { diffSnapshots, marksFor, takeSnapshot, takeWorktreeSnapshot } from '../src/snapshot';

let tmp: string;
let gitDir: string;
let time = 1700000000;

function git(...args: string[]): string {
  time += 60;
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    GIT_CONFIG_NOSYSTEM: '1', GIT_EDITOR: 'true',
  };
  return execFileSync('git', args, { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dotgit-snap-'));
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'one\n');
  git('add', 'a.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'first');
  gitDir = path.join(tmp, '.git');
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('nothing changes when no command runs', async () => {
  const a = await takeSnapshot(gitDir);
  const b = await takeSnapshot(gitDir);
  assert.deepEqual(diffSnapshots(a, b), { added: [], modified: [], deleted: [] });
  assert.ok(a.files.has('HEAD'));
  assert.ok(a.files.has('refs/heads/main'));
  assert.ok(a.dirs.has('refs/heads'));
});

test('a commit adds its objects and changes the branch, index and reflogs', async () => {
  const beforeSnap = await takeSnapshot(gitDir);
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'two\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'second');
  const afterSnap = await takeSnapshot(gitDir);
  const diff = diffSnapshots(beforeSnap, afterSnap);

  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const blob = git('rev-parse', 'HEAD:a.txt');
  for (const oid of [head, tree, blob]) {
    assert.ok(diff.added.includes(`objects/${oid.slice(0, 2)}/${oid.slice(2)}`), oid);
  }
  for (const f of ['refs/heads/main', 'index', 'logs/HEAD', 'logs/refs/heads/main', 'COMMIT_EDITMSG']) {
    assert.ok(diff.modified.includes(f), f);
  }
  assert.ok(!diff.modified.includes('HEAD'), 'HEAD still points at refs/heads/main');
  assert.deepEqual(diff.deleted, []);

  const marks = marksFor(diff, afterSnap.dirs);
  assert.equal(marks.get('refs/heads/main')?.change, 'modified');
  assert.equal(marks.get(`objects/${head.slice(0, 2)}/${head.slice(2)}`)?.change, 'added');
  assert.equal(marks.get('refs/heads')?.change, 'folder');
  assert.equal(marks.get('refs')?.change, 'folder');
  assert.equal(marks.get('')?.count, diff.added.length + diff.modified.length);
  assert.equal(marks.get('hooks'), undefined);
});

test('removed files are listed on the nearest folder that still exists', async () => {
  git('branch', 'topic');
  const beforeSnap = await takeSnapshot(gitDir);
  git('branch', '-D', 'topic');
  const afterSnap = await takeSnapshot(gitDir);
  const diff = diffSnapshots(beforeSnap, afterSnap);
  assert.ok(diff.deleted.includes('refs/heads/topic'));
  const marks = marksFor(diff, afterSnap.dirs);
  assert.ok(marks.get('refs/heads')?.deleted.includes('topic'));

  // A whole folder going away: its files are listed on the parent, with their path below it.
  fs.mkdirSync(path.join(gitDir, 'rebase-merge'));
  fs.writeFileSync(path.join(gitDir, 'rebase-merge', 'done'), 'pick 1234 x\n');
  const s1 = await takeSnapshot(gitDir);
  fs.rmSync(path.join(gitDir, 'rebase-merge'), { recursive: true });
  const s2 = await takeSnapshot(gitDir);
  const m2 = marksFor(diffSnapshots(s1, s2), s2.dirs);
  assert.deepEqual(m2.get('')?.deleted, ['rebase-merge/done']);
  assert.equal(m2.get('rebase-merge'), undefined);
});

test('a file replaced with the same size and time still counts as changed', async () => {
  const f = path.join(gitDir, 'description');
  const st = fs.statSync(f);
  const s1 = await takeSnapshot(gitDir);
  // What git does with a .lock file: write a new file and rename it over the old one.
  const lock = `${f}.lock`;
  fs.writeFileSync(lock, fs.readFileSync(f));
  fs.utimesSync(lock, st.atime, st.mtime);
  fs.renameSync(lock, f);
  const s2 = await takeSnapshot(gitDir);
  assert.deepEqual(diffSnapshots(s1, s2).modified, ['description']);
});

test('working directory snapshot: edits, new and removed files, without .git and ignored folders', async () => {
  fs.writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n*.log\n');
  fs.mkdirSync(path.join(tmp, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'gone.txt'), 'bye\n');
  const s1 = await takeWorktreeSnapshot(tmp, gitDir);
  assert.ok(s1.files.has('a.txt'));
  assert.ok(![...s1.files.keys()].some((p) => p.startsWith('.git/') || p.startsWith('node_modules/')));
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'one two three\n');
  fs.writeFileSync(path.join(tmp, 'new.txt'), 'new\n');
  fs.writeFileSync(path.join(tmp, 'debug.log'), 'log\n'); // ignored file: still a file that appeared
  fs.writeFileSync(path.join(tmp, 'node_modules', 'x', 'i.js'), '');
  git('add', 'new.txt'); // changes only .git
  fs.rmSync(path.join(tmp, 'gone.txt'));
  const s2 = await takeWorktreeSnapshot(tmp, gitDir);
  assert.deepEqual(diffSnapshots(s1, s2), { added: ['debug.log', 'new.txt'], modified: ['a.txt'], deleted: ['gone.txt'] });
});

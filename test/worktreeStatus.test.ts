// Working tree status: the same XY codes as `git status --porcelain --ignored=matching -uall`.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { isIgnored, parseIgnore } from '../src/git/ignore';
import { workTreeOf, worktreeStatus, WorktreeStatus } from '../src/git/worktreeStatus';

let tmp: string;
let time = 1700000000;

function git(...args: string[]): string {
  time += 60;
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'true', GIT_OPTIONAL_LOCKS: '0',
    XDG_CONFIG_HOME: path.join(tmp, '.no-xdg'),
  };
  return execFileSync('git', args, { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, rel), content);
}

/** Lines "XY path" from git itself (a staged deletion with a new file of that name gives two lines). */
function gitLines(): string[] {
  return git('status', '--porcelain', '--ignored=matching', '-uall').split('\n').filter(Boolean).sort();
}

function ourLines(s: WorktreeStatus): string[] {
  const out: string[] = [];
  for (const [p, f] of s.files) {
    out.push(`${f.code} ${p}`);
    if (f.untrackedToo) {
      out.push(`?? ${p}`);
    }
  }
  return out.sort();
}

async function check(): Promise<WorktreeStatus> {
  const s = await worktreeStatus(tmp, path.join(tmp, '.git'));
  assert.deepEqual(ourLines(s), gitLines());
  return s;
}

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dotgit-wt-'));
  git('init', '-q', '-b', 'main');
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('ignore patterns follow gitignore rules', () => {
  const rules = parseIgnore('*.log\n!keep.log\n/build\ndocs/**/*.tmp\ncache/\n\\#hash\nsp\\ \n', '', '.gitignore');
  assert.ok(isIgnored(rules, 'a.log', false));
  assert.ok(isIgnored(rules, 'x/y/a.log', false));
  assert.ok(!isIgnored(rules, 'keep.log', false));
  assert.ok(isIgnored(rules, 'build', true));
  assert.ok(!isIgnored(rules, 'src/build', true));
  assert.ok(isIgnored(rules, 'docs/a.tmp', false));
  assert.ok(isIgnored(rules, 'docs/x/y/a.tmp', false));
  assert.ok(isIgnored(rules, 'a/cache', true));
  assert.ok(!isIgnored(rules, 'a/cache', false));
  assert.ok(isIgnored(rules, '#hash', false));
  assert.ok(isIgnored(rules, 'sp ', false));
  const sub = parseIgnore('*.o\n/only-here\n', 'lib', 'lib/.gitignore');
  assert.ok(isIgnored(sub, 'lib/x/a.o', false));
  assert.ok(!isIgnored(sub, 'a.o', false));
  assert.ok(isIgnored(sub, 'lib/only-here', false));
  assert.ok(!isIgnored(sub, 'lib/x/only-here', false));
});

test('empty repository: everything is untracked', async () => {
  write('a.txt', 'one\n');
  write('dir/b.txt', 'two\n');
  const s = await check();
  assert.equal(s.headCommit, undefined);
});

test('staged, modified, deleted, ignored and untracked files match git status', async () => {
  write('.gitignore', '*.log\n!keep.log\nbuild/\n');
  write('c.txt', 'three\n');
  write('lib/.gitignore', '*.o\n');
  write('lib/d.txt', 'four\n');
  write('run.sh', '#!/bin/sh\n');
  git('add', '.');
  git('commit', '-q', '--no-gpg-sign', '-m', 'first');
  await check();

  write('a.txt', 'one changed\n'); // modified, not staged
  write('c.txt', 'three!\n');
  git('add', 'c.txt'); // staged
  write('c.txt', 'three!!\n'); // and modified again
  fs.rmSync(path.join(tmp, 'dir', 'b.txt')); // deleted, not staged
  git('rm', '-q', '--cached', 'lib/d.txt'); // deletion staged, file left untracked
  write('new.txt', 'new\n');
  git('add', 'new.txt'); // added
  write('untracked/x.txt', 'x\n');
  write('debug.log', 'log\n'); // ignored
  write('keep.log', 'keep\n'); // re-included
  write('build/out.bin', 'bin\n'); // ignored folder
  write('lib/a.o', 'obj\n'); // ignored by lib/.gitignore
  fs.chmodSync(path.join(tmp, 'run.sh'), 0o755); // mode change
  fs.symlinkSync('a.txt', path.join(tmp, 'link'));
  const s = await check();
  assert.equal(s.files.get('a.txt')?.code, ' M');
  assert.equal(s.files.get('c.txt')?.code, 'MM');
  assert.equal(s.files.get('build/')?.code, '!!');
  assert.match(s.files.get('debug.log')?.ignoredBy ?? '', /^\.gitignore:1: \*\.log$/);
});

test('a racily clean file (written in the same second as the index) is still compared by content', async () => {
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'second');
  const f = path.join(tmp, 'a.txt');
  const st = fs.statSync(f);
  fs.writeFileSync(f, 'ONE CHANGED\n'); // same size
  fs.utimesSync(f, st.atime, st.mtime); // same time as recorded in the index
  // The index written in that same second (the commit may have run a second later, which is not racy).
  fs.utimesSync(path.join(tmp, '.git', 'index'), st.atime, st.mtime);
  const s = await worktreeStatus(tmp, path.join(tmp, '.git'));
  assert.equal(s.files.get('a.txt')?.code, ' M');
});

test('merge conflicts are unmerged (UU)', async () => {
  git('checkout', '-q', '-b', 'side');
  write('c.txt', 'side\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'side');
  git('checkout', '-q', 'main');
  write('c.txt', 'main\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'main');
  try {
    git('merge', '-q', 'side');
  } catch {
    // conflict expected
  }
  const s = await check();
  assert.equal(s.files.get('c.txt')?.code, 'UU');
});

test('working tree of a git dir', async () => {
  assert.equal(await workTreeOf(path.join(tmp, '.git'), tmp), tmp);
  assert.equal(await workTreeOf(path.join(tmp, '.git'), path.join(tmp, '.git')), tmp);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'dotgit-bare-'));
  try {
    execFileSync('git', ['init', '-q', '--bare', bare]);
    assert.equal(await workTreeOf(bare, bare), undefined);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

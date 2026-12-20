// Compares the index decoder with git's own view of a throwaway repository.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { formatIndex, IndexParseError, parseIndex } from '../src/git/indexFile';

function makeRepo(): { repo: string; git: (...args: string[]) => string; index: () => Buffer } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-index-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
      },
    });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  return { repo, git, index: () => fs.readFileSync(path.join(repo, '.git', 'index')) };
}

function write(repo: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), content);
}

/** `git ls-files --stage` in the same format as our summary lines. */
function lsStage(git: (...a: string[]) => string): string[] {
  return git('ls-files', '--stage').split('\n').filter(Boolean);
}

function summary(buf: Buffer): string[] {
  return parseIndex(buf).entries.map((e) => `${e.mode.toString(8).padStart(6, '0')} ${e.oid} ${e.stage}\t${e.path}`);
}

test('v2 index matches git ls-files --stage and --debug, with checksum', () => {
  const { repo, git, index } = makeRepo();
  write(repo, 'a.txt', 'hello\n');
  write(repo, 'dir/b.txt', 'world\n');
  write(repo, 'dir/sub/c.sh', '#!/bin/sh\n');
  fs.chmodSync(path.join(repo, 'dir/sub/c.sh'), 0o755);
  git('add', '.');
  const idx = parseIndex(index());
  assert.equal(idx.version, 2);
  assert.equal(idx.entryCount, 3);
  assert.ok(idx.checksumOk);
  assert.deepEqual(summary(index()), lsStage(git));
  assert.equal(idx.entries[2].mode, 0o100755);

  // --debug prints ctime/mtime/dev/ino/uid/gid/size/flags for each entry.
  const debug = git('ls-files', '--debug');
  for (const e of idx.entries) {
    assert.ok(debug.includes(`  ctime: ${e.ctimeSec}:${e.ctimeNsec}`), `ctime of ${e.path}`);
    assert.ok(debug.includes(`  mtime: ${e.mtimeSec}:${e.mtimeNsec}`), `mtime of ${e.path}`);
    assert.ok(debug.includes(`  dev: ${e.dev}\tino: ${e.ino}`), `dev/ino of ${e.path}`);
    assert.ok(debug.includes(`  uid: ${e.uid}\tgid: ${e.gid}`), `uid/gid of ${e.path}`);
    // (git prints its in-memory flags here, not the on-disk ones, so only size is compared.)
    assert.ok(debug.includes(`  size: ${e.size}\t`), `size of ${e.path}`);
    assert.equal(e.nameLength, Buffer.byteLength(e.path));
  }

  const text = formatIndex(idx);
  assert.match(text, /signature {4}DIRC/);
  assert.match(text, /result {7}OK/);
  assert.doesNotMatch(text, /^computed /m, 'a computed checksum equal to the stored one is not shown again');
  const broken = Buffer.from(index());
  broken[broken.length - 1] ^= 0xff;
  const bad = formatIndex(parseIndex(broken));
  assert.match(bad, /^computed {5}[0-9a-f]{40}/m);
  assert.match(bad, /result {7}MISMATCH/);
  assert.match(text, /100755 \(regular file, executable\)/);
});

test('TREE extension after commit, and v4 path compression', () => {
  const { repo, git, index } = makeRepo();
  write(repo, 'src/alpha.ts', '1');
  write(repo, 'src/alphabet.ts', '2');
  write(repo, 'src/beta/gamma.ts', '3');
  git('add', '.');
  git('commit', '-q', '-m', 'x');
  const v2 = parseIndex(index());
  const tree = v2.extensions.find((x) => x.signature === 'TREE');
  assert.ok(tree?.tree);
  const root = tree.tree.find((t) => t.path === '');
  assert.equal(root?.oid, git('rev-parse', 'HEAD^{tree}').trim());
  assert.equal(root?.entryCount, 3);
  const src = tree.tree.find((t) => t.path === 'src');
  assert.equal(src?.oid, git('rev-parse', 'HEAD:src').trim());

  git('update-index', '--index-version', '4');
  const v4 = parseIndex(index());
  assert.equal(v4.version, 4);
  assert.ok(v4.checksumOk);
  assert.deepEqual(summary(index()), lsStage(git));
  assert.equal(v4.entries[1].prefixStrip, 3); // "src/alpha.ts" -> "src/alpha" + "bet.ts"
  assert.equal(v4.entries[1].storedSuffix, 'bet.ts');
  assert.match(formatIndex(v4), /strip 3 byte\(s\) from previous path, then append "bet.ts"/);
});

test('v3 extended flags: intent-to-add and skip-worktree', () => {
  const { repo, git, index } = makeRepo();
  write(repo, 'kept.txt', 'k');
  write(repo, 'later.txt', 'l');
  git('add', 'kept.txt');
  git('add', '-N', 'later.txt');
  git('update-index', '--skip-worktree', 'kept.txt');
  const idx = parseIndex(index());
  assert.equal(idx.version, 3);
  const kept = idx.entries.find((e) => e.path === 'kept.txt')!;
  const later = idx.entries.find((e) => e.path === 'later.txt')!;
  assert.ok(kept.skipWorktree && !kept.intentToAdd);
  assert.ok(later.intentToAdd && !later.skipWorktree);
  assert.match(formatIndex(idx), /skip-worktree {2}yes/);
});

test('merge conflict stages and REUC after resolving', () => {
  const { repo, git, index } = makeRepo();
  write(repo, 'f.txt', 'base\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'other');
  write(repo, 'f.txt', 'theirs\n');
  git('commit', '-q', '-am', 'theirs');
  git('checkout', '-q', 'main');
  write(repo, 'f.txt', 'ours\n');
  git('commit', '-q', '-am', 'ours');
  try {
    git('merge', '-q', 'other');
  } catch {
    // expected conflict
  }
  const conflicted = parseIndex(index());
  assert.deepEqual(conflicted.entries.map((e) => e.stage), [1, 2, 3]);
  assert.deepEqual(summary(index()), lsStage(git));

  write(repo, 'f.txt', 'resolved\n');
  git('add', 'f.txt');
  const resolved = parseIndex(index());
  const reuc = resolved.extensions.find((x) => x.signature === 'REUC');
  assert.equal(reuc?.resolveUndo?.[0].path, 'f.txt');
  assert.deepEqual(reuc?.resolveUndo?.[0].modes, ['100644', '100644', '100644']);
  assert.deepEqual(reuc?.resolveUndo?.[0].oids, conflicted.entries.map((e) => e.oid));
});

test('rejects files that are not an index', () => {
  assert.throws(() => parseIndex(Buffer.alloc(40)), IndexParseError);
});

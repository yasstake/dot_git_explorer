// Files that point somewhere else: symbolic links, symbolic refs, stored paths.
import { test, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { fileLink, listDir } from '../src/gitDir';

// realpath: on macOS the temp folder is behind a symbolic link, and git stores the resolved path.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-links-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
}

test('symbolic refs, worktree paths, alternates and symlinks', async () => {
  const repo = path.join(tmp, 'r');
  git(tmp, 'init', '-q', '-b', 'main', repo);
  const gitDir = path.join(repo, '.git');
  // Unborn branch: HEAD points to a ref that does not exist yet.
  assert.deepEqual(await fileLink(gitDir, path.join(gitDir, 'HEAD')), { kind: 'symref', shown: 'refs/heads/main' });
  git(repo, '-c', 'user.name=T', '-c', 'user.email=t@e', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one');
  assert.deepEqual(await fileLink(gitDir, path.join(gitDir, 'HEAD')),
    { kind: 'symref', shown: 'refs/heads/main', target: path.join(gitDir, 'refs', 'heads', 'main') });
  git(repo, 'pack-refs', '--all');
  assert.deepEqual(await fileLink(gitDir, path.join(gitDir, 'HEAD')),
    { kind: 'symref', shown: 'refs/heads/main', target: path.join(gitDir, 'packed-refs') });
  assert.equal(await fileLink(gitDir, path.join(gitDir, 'config')), undefined);
  assert.equal(await fileLink(gitDir, path.join(gitDir, 'packed-refs')), undefined);

  // A linked worktree: its gitdir / commondir files, and its HEAD whose ref lives in the main git dir.
  git(repo, 'worktree', 'add', '-q', '-b', 'wt', path.join(tmp, 'wt'));
  const wtDir = path.join(gitDir, 'worktrees', 'wt');
  assert.deepEqual(await fileLink(gitDir, path.join(wtDir, 'gitdir')),
    { kind: 'path', shown: path.join(tmp, 'wt', '.git'), target: path.join(tmp, 'wt', '.git') });
  assert.deepEqual(await fileLink(gitDir, path.join(wtDir, 'commondir')), { kind: 'path', shown: '../..', target: gitDir });
  assert.deepEqual(await fileLink(wtDir, path.join(wtDir, 'HEAD')),
    { kind: 'symref', shown: 'refs/heads/wt', target: path.join(gitDir, 'refs', 'heads', 'wt') });

  // A shared clone borrows objects through objects/info/alternates.
  git(tmp, 'clone', '-q', '--shared', repo, 'shared');
  const sharedGit = path.join(tmp, 'shared', '.git');
  const alt = await fileLink(sharedGit, path.join(sharedGit, 'objects', 'info', 'alternates'));
  assert.deepEqual(alt, { kind: 'path', shown: path.join(gitDir, 'objects'), target: path.join(gitDir, 'objects') });

  // A symbolic link to a folder is a link, and listDir says so.
  fs.symlinkSync(path.join(gitDir, 'refs'), path.join(gitDir, 'refs-link'));
  fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(gitDir, 'broken-link'));
  assert.deepEqual(await fileLink(gitDir, path.join(gitDir, 'refs-link')),
    { kind: 'symlink', shown: path.join(gitDir, 'refs'), target: path.join(gitDir, 'refs') });
  assert.deepEqual(await fileLink(gitDir, path.join(gitDir, 'broken-link')), { kind: 'symlink', shown: path.join(tmp, 'nowhere') });
  const entries = await listDir(gitDir);
  const link = entries.find((e) => e.name === 'refs-link')!;
  assert.equal(link.isSymlink, true);
  assert.equal(link.linkTarget, path.join(gitDir, 'refs'));
  assert.equal(entries.find((e) => e.name === 'refs')!.isSymlink, false);
});

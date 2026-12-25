// Contents remembered by a snapshot, files rendered as they were, and what each change means.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { changeNotes } from '../src/changeNotes';
import { renderFile } from '../src/fileRender';
import { SavedContents } from '../src/savedContents';
import { diffSnapshots, takeSnapshot } from '../src/snapshot';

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

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(tmp, name), text);
}

/** Take a snapshot, run something, and return the notes and the remembered contents. */
async function during(run: () => void) {
  const was = await takeSnapshot(gitDir);
  const saved = await SavedContents.save(gitDir, was);
  run();
  const diff = diffSnapshots(was, await takeSnapshot(gitDir));
  return { saved, diff, notes: await changeNotes(gitDir, diff, saved.source) };
}

const inGit = (rel: string) => path.join(gitDir, ...rel.split('/'));

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-diff-')));
  gitDir = path.join(tmp, '.git');
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'gc.auto', '0');
  write('a.txt', 'one\n');
  write('b.txt', 'b\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('git add: the new blob and the changed index entry', async () => {
  const old = git('rev-parse', ':a.txt');
  const { saved, notes } = await during(() => {
    write('a.txt', 'two\n');
    git('add', 'a.txt');
  });
  const oid = git('rev-parse', ':a.txt');
  assert.deepEqual(notes.get('index'), [`~ a.txt  100644 ${old} -> 100644 ${oid}`]);
  assert.deepEqual(notes.get(`objects/${oid.slice(0, 2)}/${oid.slice(2)}`), [`${oid}  blob  4 bytes`]);
  // The same view, as it was and as it is.
  const then = await renderFile(gitDir, inGit('index'), saved.source);
  const now = await renderFile(gitDir, inGit('index'));
  assert.ok(then.includes(old) && !then.includes(oid));
  assert.ok(now.includes(oid) && !now.includes(old));
});

test('git commit: where the branch was and is, and the new reflog line; HEAD is followed as of the snapshot', async () => {
  const old = git('rev-parse', 'HEAD');
  const { saved, notes } = await during(() => git('commit', '-q', '-m', 'second'));
  const cur = git('rev-parse', 'HEAD');
  assert.deepEqual(notes.get('refs/heads/main'), [`before  ${old}  commit  first`, `now     ${cur}  commit  second`]);
  assert.deepEqual(notes.get('logs/HEAD'), [`+ ${cur}  commit: second`]);
  const head = await renderFile(gitDir, inGit('HEAD'), saved.source);
  assert.ok(head.includes(old) && !head.includes(cur), 'HEAD at the snapshot must lead to the old commit');
  assert.ok((await renderFile(gitDir, inGit('HEAD'))).includes(cur));
});

test('switch, config, new and removed branches', async () => {
  git('branch', 'gone');
  const tip = git('rev-parse', 'HEAD');
  const { saved, notes } = await during(() => {
    git('switch', '-q', '-c', 'topic');
    git('branch', '-q', '-D', 'gone');
    git('config', 'user.name', 'Someone');
  });
  assert.deepEqual(notes.get('HEAD'), ['before  ref: refs/heads/main', 'now     ref: refs/heads/topic']);
  assert.deepEqual(notes.get('refs/heads/topic'), ['before  (no file)', `now     ${tip}  commit  second`]);
  assert.deepEqual(notes.get('refs/heads/gone'), [`before  ${tip}  commit  second`, 'now     (no file)']);
  assert.ok(notes.get('config')!.includes('+ \tname = Someone'));
  assert.equal(saved.state(inGit('refs/heads/topic')), 'absent');
  assert.equal(saved.state(inGit('refs/heads/gone')), 'saved');
  // A removed file can still be shown; a new one is never shown as if it had been there.
  assert.ok((await renderFile(gitDir, inGit('refs/heads/gone'), saved.source)).includes(tip));
  await assert.rejects(renderFile(gitDir, inGit('refs/heads/topic'), saved.source), /not in the snapshot/);
});

test('git gc: loose objects moved to the pack, refs to packed-refs', async () => {
  const tip = git('rev-parse', 'HEAD');
  const { saved, diff, notes } = await during(() => git('gc', '-q'));
  const pack = diff.added.find((p) => p.endsWith('.pack'))!;
  assert.deepEqual(notes.get(`objects/${tip.slice(0, 2)}/${tip.slice(2)}`), [`${tip}  now stored in ${path.basename(pack)}`]);
  assert.match(notes.get(pack)![0], /^\d+ object\(s\) in this pack$/);
  assert.ok(notes.get('packed-refs')!.includes(`+ refs/heads/main  ${tip}`));
  // The branch was a loose file at the snapshot, and is resolved from there.
  assert.ok((await renderFile(gitDir, inGit('HEAD'), saved.source)).includes(tip));
});

test('only files git rewrites are kept, within the limits', async () => {
  const snap = await takeSnapshot(gitDir);
  const pack = [...snap.files.keys()].find((p) => p.endsWith('.pack'))!;
  const saved = await SavedContents.save(gitDir, snap);
  assert.equal(saved.state(inGit(pack)), 'not-saved');
  assert.equal(saved.state(inGit('index')), 'saved');
  const small = await SavedContents.save(gitDir, snap, { fileBytes: 60, totalBytes: 1 << 20 });
  assert.equal(small.state(inGit('HEAD')), 'saved');
  assert.equal(small.state(inGit('index')), 'too-large');
  const total = await SavedContents.save(gitDir, snap, { fileBytes: 1 << 20, totalBytes: 100 });
  assert.equal(total.state(inGit('HEAD')), 'saved');
  assert.equal(total.state(inGit('index')), 'too-large');
});

// Compares the reflog decoder with `git reflog` on a throwaway repository.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { formatReflog, parseReflog, refNameFromLogPath } from '../src/git/reflog';
import { isReflog } from '../src/gitDir';

let repo: string;
let time = 1700000000;

function git(...args: string[]): string {
  time += 60;
  return execFileSync('git', args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tester', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
      GIT_COMMITTER_NAME: 'Tester', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    },
  }).toString().trim();
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-reflog-'));
  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  for (const n of ['one', 'two', 'three']) {
    fs.writeFileSync(path.join(repo, `${n}.txt`), n);
    git('add', '-A');
    git('commit', '-q', '-m', `add ${n}`);
  }
  git('checkout', '-q', '-b', 'topic');
  git('checkout', '-q', 'main');
  git('reset', '-q', '--hard', 'HEAD~1');
  git('branch', '-q', '-D', 'topic');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('isReflog / refNameFromLogPath', () => {
  assert.equal(isReflog('logs/HEAD'), true);
  assert.equal(isReflog('logs/refs/heads/main'), true);
  assert.equal(isReflog('worktrees/wt/logs/HEAD'), true);
  assert.equal(isReflog('refs/heads/main'), false);
  assert.equal(refNameFromLogPath('logs/refs/heads/main'), 'refs/heads/main');
  assert.equal(refNameFromLogPath('logs/HEAD'), 'HEAD');
  assert.equal(refNameFromLogPath('worktrees/wt/logs/HEAD'), 'HEAD');
});

for (const [rel, ref] of [['logs/HEAD', 'HEAD'], ['logs/refs/heads/main', 'refs/heads/main']]) {
  test(`${rel} matches git reflog (newest first, oids and messages)`, () => {
    const buf = fs.readFileSync(path.join(repo, '.git', rel));
    const r = parseReflog(buf, ref);
    assert.ok(r.entries.every((e) => !e.malformed));
    const expected = git('reflog', 'show', '--format=%H %gs', ref).split('\n');
    const ours = [...r.entries].reverse().map((e) => `${e.newOid} ${e.message}`);
    assert.deepEqual(ours, expected);
    // byte offsets point at the start of each line
    for (const e of r.entries) {
      assert.equal(buf.toString('utf8', e.offset, e.offset + e.length).replace(/\n$/, ''), e.raw);
      assert.equal(e.name, 'Tester');
      assert.equal(e.email, 't@example.com');
      assert.equal(e.timezone, '+0900');
    }
    const text = formatReflog(r);
    assert.match(text, /PART 1  SUMMARY/);
    assert.match(text, /PART 2  FILE LAYOUT/);
    const short = ref === 'HEAD' ? 'HEAD' : 'main';
    assert.match(text, new RegExp(`${short}@\\{0\\}\\s+${expected[0].split(' ')[0]}`));
  });
}

test('created / moved / deleted, actions and malformed lines', () => {
  const z = '0'.repeat(40), a = 'a'.repeat(40), b = 'b'.repeat(40);
  const text = [
    `${z} ${a} N <e@x> 1700000000 +0000\tbranch: Created from HEAD`,
    `${a} ${b} N <e@x> 1700000060 -0130\tcommit: msg`,
    `${b} ${z} N <e@x> 1700000120 +0000`,
    'garbage line',
    `${a} ${b} N <e@x> 1700000180 +0000\treset: moving to x`,
  ].join('\n');
  const r = parseReflog(Buffer.from(text), 'refs/heads/x');
  assert.equal(r.entries.length, 5);
  assert.equal(r.entries[3].malformed !== undefined, true);
  assert.equal(r.entries[2].hasTab, false);
  assert.equal(r.entries[4].hasNewline, false);
  const out = formatReflog(r);
  assert.match(out, /\(ref created\)/);
  assert.match(out, /\(moved\)/);
  assert.match(out, /\(ref deleted\)/);
  assert.match(out, /\(action: commit\)/);
  assert.match(out, /MALFORMED/);
  assert.match(out, /no TAB: this line has no message/);
  assert.match(out, /no newline at the end of this line/);
  assert.match(out, /2023-11-14 20:44:20 -0130/);
  // newest first: x@{0} is the last valid line
  assert.match(out, /x@\{0\}\s+b{40}.*reset: moving to x/);
});

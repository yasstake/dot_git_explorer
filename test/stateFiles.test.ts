// Small text files of the git dir (config, hooks, messages, rebase / cherry-pick / am / bisect state,
// shallow, worktrees, submodules, info/*, objects/info/*, .keep, .promisor) and cruft .mtimes,
// decoded from real repositories in each state and compared with what git says.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { configList, parseConfig } from '../src/git/configFile';
import { parseMtimes } from '../src/git/mtimesFile';
import { parsePackIndex } from '../src/git/packIndex';
import { decodeStateFile, formatStateDoc, stateFileSpec, StateDoc } from '../src/git/stateFiles';
import { refTargets } from '../src/git/objectWalk';
import { resolveAbbrevs } from '../src/git/store';
import { describeEntry, isIndexFile, isMtimes, isNestedGitDir, isRefFile } from '../src/gitDir';
import { renderStateFile } from '../src/stateRender';

let tmp: string;
let time = 1700000000;

function env(): NodeJS.ProcessEnv {
  time += 60;
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    GIT_EDITOR: 'true', GIT_CONFIG_NOSYSTEM: '1',
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: env(), stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
}

/** Run git where a non-zero exit (a stopped rebase, a conflict) is expected. */
function gitMay(cwd: string, extraEnv: NodeJS.ProcessEnv, ...args: string[]): void {
  try {
    execFileSync('git', args, { cwd, env: { ...env(), ...extraEnv }, stdio: 'ignore' });
  } catch {
    // expected
  }
}

function newRepo(name: string): string {
  const dir = path.join(tmp, name);
  git(tmp, 'init', '-q', '-b', 'main', dir);
  git(dir, 'config', 'commit.gpgsign', 'false');
  for (let i = 1; i <= 4; i++) {
    fs.writeFileSync(path.join(dir, `f${i}`), `line ${i}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `commit ${i}`);
  }
  return dir;
}

/** Branch "side" changes f1 one way and main another, so merging them conflicts. */
function addConflict(dir: string): void {
  git(dir, 'checkout', '-q', '-b', 'side', 'HEAD~2');
  fs.writeFileSync(path.join(dir, 'f1'), 'side\n');
  git(dir, 'commit', '-q', '-am', 'side change');
  git(dir, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(dir, 'f1'), 'main\n');
  git(dir, 'commit', '-q', '-am', 'main change');
}

function decode(gitDir: string, rel: string): StateDoc {
  const file = path.join(gitDir, rel);
  const doc = decodeStateFile(rel, fs.readFileSync(file), { fileDir: path.dirname(file), mode: fs.statSync(file).mode });
  assert.ok(doc, `no decoder for ${rel}`);
  return doc!;
}

/** Every state file in a git dir: PART 2 must hold every byte of the file, in order. */
function checkAll(gitDir: string): string[] {
  const seen: string[] = [];
  const walk = (dir: string) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      const rel = path.relative(gitDir, full).split(path.sep).join('/');
      if (d.isDirectory()) {
        if (rel !== 'modules') {
          walk(full); // a submodule's git dir is checked with itself as the git dir
        }
        continue;
      }
      const spec = stateFileSpec(rel);
      if (!spec) {
        continue;
      }
      seen.push(rel);
      const buf = fs.readFileSync(full);
      const doc = decode(gitDir, rel);
      const text = formatStateDoc(doc);
      assert.match(text, /PART 1 {2}SUMMARY/, rel);
      if (spec.kind !== 'config') {
        assert.match(text, /PART 2 {2}FILE LAYOUT/, rel);
        if (doc.rows.length) {
          const rebuilt = doc.rows.map((r) => r.raw + (r.hasNewline ? '\n' : '')).join('');
          assert.equal(rebuilt, buf.toString('utf8'), `${rel}: rows must rebuild the file`);
          for (const r of doc.rows) {
            assert.equal(buf.toString('utf8', r.offset, r.offset + Buffer.byteLength(r.raw)), r.raw, `${rel}: offset of L${r.line}`);
          }
        }
      }
    }
  };
  walk(gitDir);
  return seen;
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dge-state-'))); // git stores the resolved path (macOS: /private/var)
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('config: same settings as git config --list, every byte accounted for', () => {
  const file = path.join(tmp, 'cfg');
  fs.writeFileSync(file, [
    '# top comment',
    '[core]',
    '\trepositoryformatversion = 0',
    '\tbare = false   ; trailing comment',
    '[remote "origin"]',
    '\turl = https://example.com/a b.git',
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
    '[Section.SubSec]',
    '\tKey = "quoted ; not comment"  # comment',
    '\tflag',
    '\tmulti = one\\',
    'two',
    '\tesc = a\\tb\\\\c\\"d"  spaced  "e',
    '\tsp = a   b\t\tc   ',
    '[x "Sub \\"q\\" \\\\ s"] k = v',
    '[empty]',
    '',
  ].join('\n'));
  const buf = fs.readFileSync(file);
  const c = parseConfig(buf);
  // The parser follows git 2.45+, which keeps blanks inside a value as they are. Older git turned
  // each into a space, so compare in that form when the installed git is older.
  const [major, minor] = git(tmp, 'version').match(/(\d+)\.(\d+)/)!.slice(1).map(Number);
  const oldGit = major < 2 || (major === 2 && minor < 45);
  const parsed = configList(c).map((l) => (oldGit ? l.replace(/^(section\.subsec\.sp=.*)$/, (m) => m.replace(/\t/g, ' ')) : l));
  assert.deepEqual(parsed, git(tmp, 'config', '--file', file, '--list').split('\n'));
  // Entries are in order and cover the file except for newlines.
  let pos = 0;
  for (const e of c.entries) {
    assert.ok(e.offset >= pos, `entry at ${e.offset} overlaps`);
    assert.match(buf.toString('utf8', pos, e.offset), /^[\n \t]*$/);
    assert.equal(buf.toString('utf8', e.offset, e.offset + e.length), e.raw);
    pos = e.offset + e.length;
  }
  assert.equal(c.entries.filter((e) => e.kind === 'invalid').length, 0);
});

test('config: a real repository, with problems reported', async () => {
  const dir = newRepo('cfg-real');
  git(dir, 'remote', 'add', 'origin', 'https://example.com/r.git');
  git(dir, 'config', 'branch.main.remote', 'origin');
  git(dir, 'config', 'branch.main.merge', 'refs/heads/main');
  const gitDir = path.join(dir, '.git');
  const expected = git(dir, 'config', '--file', path.join(gitDir, 'config'), '--list').split('\n');
  assert.deepEqual(configList(parseConfig(fs.readFileSync(path.join(gitDir, 'config')))), expected);
  const text = await renderStateFile(gitDir, path.join(gitDir, 'config'));
  assert.match(text, /remote\.origin\.url = https:\/\/example\.com\/r\.git\n {6}\(where this remote is fetched from\)/);
  assert.match(text, /@0x00000000 L1 {4}\[core\] {3}\(section "core"\)/);
  const bad = parseConfig(Buffer.from('k = 1\n[core\n[ok]\n\tx = "a\\q"\n'));
  assert.deepEqual(bad.entries.map((e) => e.notes?.[0] ?? ''), [
    'variable outside any section (git refuses this file)', 'bad section header (git refuses this file)', '',
    'invalid escape "\\q" (git refuses this file)']);
});

test('which files have a decoded view', () => {
  for (const p of ['config', 'description', 'info/exclude', 'info/sparse-checkout', 'hooks/pre-commit.sample', 'hooks/pre-push',
    'COMMIT_EDITMSG', 'MERGE_MSG', 'MERGE_MODE', 'rebase-merge/git-rebase-todo', 'rebase-apply/0001', 'sequencer/todo',
    'sequencer/opts', 'BISECT_LOG', 'shallow', 'worktrees/w/gitdir', 'worktrees/w/commondir', 'worktrees/w/config.worktree',
    'worktrees/w/rebase-merge/done', 'objects/info/packs', 'objects/info/alternates', 'objects/pack/pack-1.keep',
    'objects/pack/pack-1.promisor', 'info/refs', 'objects/info/commit-graphs/commit-graph-chain']) {
    assert.ok(stateFileSpec(p), p);
  }
  for (const p of ['HEAD', 'index', 'refs/heads/main', 'logs/HEAD', 'objects/pack/pack-1.pack', 'modules/sub/config', 'worktrees/w/HEAD']) {
    assert.equal(stateFileSpec(p), undefined, p);
  }
  assert.equal(isMtimes('objects/pack/pack-1.mtimes'), true);
  assert.equal(isRefFile('REBASE_HEAD'), true);
  assert.equal(isIndexFile('rebase-apply/patch-merge-index'), true);
  assert.equal(describeEntry('sequencer'), 'cherry-pick / revert in progress');
  assert.equal(describeEntry('hooks/pre-commit.sample'), 'sample (inactive)');
});

test('fresh repository: description, info/exclude, hooks, COMMIT_EDITMSG', () => {
  const dir = newRepo('fresh');
  const gitDir = path.join(dir, '.git');
  const seen = checkAll(gitDir);
  assert.ok(seen.includes('description') && seen.includes('info/exclude') && seen.includes('COMMIT_EDITMSG'));
  assert.ok(seen.some((p) => p.startsWith('hooks/')));
  assert.match(decode(gitDir, 'description').summary.join('\n'), /Not set/);
  assert.match(decode(gitDir, 'info/exclude').summary.join('\n'), /0 pattern\(s\)/);
  const hook = decode(gitDir, 'hooks/pre-commit.sample');
  assert.match(hook.summary.join('\n'), /Inactive/);
  assert.match(hook.summary.join('\n'), /Interpreter: \/bin\/sh/);
  fs.copyFileSync(path.join(gitDir, 'hooks', 'pre-commit.sample'), path.join(gitDir, 'hooks', 'pre-commit'));
  fs.chmodSync(path.join(gitDir, 'hooks', 'pre-commit'), 0o755);
  assert.match(decode(gitDir, 'hooks/pre-commit').summary.join('\n'), /Active: git runs this file/);
  const msg = decode(gitDir, 'COMMIT_EDITMSG');
  assert.equal(msg.summary[1], 'Subject: commit 4');
  fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), '# c\n*.log\n!keep.log\n/build/\ndocs/**/tmp\n\\#x\n');
  assert.deepEqual(decode(gitDir, 'info/exclude').rows.map((r) => r.note), [
    'comment',
    'ignore files and directories matching "*.log" at any depth, with wildcards',
    're-include (not ignored) files and directories matching "keep.log" at any depth',
    'ignore directories matching "/build" relative to the repository root',
    'ignore files and directories matching "docs/**/tmp" relative to the repository root, "**" matches any number of directories',
    'ignore files and directories matching "\\#x" at any depth; leading "#" is literal',
  ]);
});

test('merge in progress: MERGE_MSG, MERGE_MODE, MERGE_HEAD and ORIG_HEAD', async () => {
  const dir = newRepo('merge');
  addConflict(dir);
  gitMay(dir, {}, 'merge', '--no-ff', 'side');
  const gitDir = path.join(dir, '.git');
  checkAll(gitDir);
  const msg = decode(gitDir, 'MERGE_MSG');
  assert.equal(msg.summary[1], "Subject: Merge branch 'side'");
  assert.ok(msg.rows.some((r) => r.raw.startsWith('#') && r.note?.startsWith('comment')));
  assert.match(decode(gitDir, 'MERGE_MODE').summary.join('\n'), /--no-ff/);
  // MERGE_HEAD and ORIG_HEAD open in the ref view and lead to their commits.
  assert.equal(isRefFile('MERGE_HEAD'), true);
  assert.equal(isRefFile('ORIG_HEAD'), true);
  assert.deepEqual((await refTargets(gitDir, path.join(gitDir, 'MERGE_HEAD'))).map((t) => t.oid), [git(dir, 'rev-parse', 'side')]);
  assert.deepEqual((await refTargets(gitDir, path.join(gitDir, 'ORIG_HEAD'))).map((t) => t.oid), [git(dir, 'rev-parse', 'HEAD')]);
  git(dir, 'merge', '--abort');
  // Octopus merge: one line per merged branch.
  git(dir, 'checkout', '-q', '-b', 'other', 'HEAD~3');
  fs.writeFileSync(path.join(dir, 'f9'), 'x\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'other');
  git(dir, 'checkout', '-q', 'main');
  gitMay(dir, {}, 'merge', '--no-commit', 'other', 'side');
  const targets = await refTargets(gitDir, path.join(gitDir, 'MERGE_HEAD'));
  assert.deepEqual(targets.map((t) => t.name), ['MERGE_HEAD #1', 'MERGE_HEAD #2']);
});

test('interactive rebase stopped at "edit": rebase-merge/', async () => {
  const dir = newRepo('rebase-i');
  const gitDir = path.join(dir, '.git');
  // A node script, because sed -i and its "a" command differ between GNU and BSD (macOS).
  const editor = path.join(tmp, 'edit-todo.js');
  fs.writeFileSync(editor, `const fs = require('fs');
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\\n');
lines[1] = lines[1].replace(/^pick/, 'edit');
lines.splice(3, 0, 'exec true');
fs.writeFileSync(process.argv[2], lines.join('\\n'));
`);
  gitMay(dir, { GIT_SEQUENCE_EDITOR: `"${process.execPath}" "${editor}"` }, 'rebase', '-i', 'HEAD~3');
  assert.ok(fs.existsSync(path.join(gitDir, 'rebase-merge')));
  const seen = checkAll(gitDir);
  for (const f of ['git-rebase-todo', 'done', 'head-name', 'onto', 'orig-head', 'author-script', 'message', 'interactive']) {
    assert.ok(seen.includes(`rebase-merge/${f}`), f);
  }
  const todo = decode(gitDir, 'rebase-merge/git-rebase-todo');
  assert.match(todo.summary.join('\n'), /2 step\(s\): 1 pick, 1 exec/);
  const done = decode(gitDir, 'rebase-merge/done');
  assert.match(done.rows[1].note!, /^edit: use the commit, then stop/);
  assert.equal(decode(gitDir, 'rebase-merge/head-name').summary[1], 'Value: refs/heads/main');
  const author = decode(gitDir, 'rebase-merge/author-script');
  assert.deepEqual(author.rows.map((r) => r.note?.split(' (')[0]), ['name = T', 'email = t@example.com', author.rows[2].note?.split(' (')[0]]);
  assert.match(author.rows[2].note!, /^date = @\d+ \+0900 \(\d{4}-/);
  // The rendered view resolves the commits named in the todo list.
  const text = await renderStateFile(gitDir, path.join(gitDir, 'rebase-merge', 'done'));
  assert.match(text, /edit: use the commit, then stop so it can be amended; commit: commit 3\)/);
});

test('rebase --apply stopped on a conflict: rebase-apply/ with a patch mail', async () => {
  const dir = newRepo('rebase-apply');
  addConflict(dir);
  git(dir, 'checkout', '-q', 'side');
  gitMay(dir, {}, 'rebase', '--apply', 'main');
  const gitDir = path.join(dir, '.git');
  assert.ok(fs.existsSync(path.join(gitDir, 'rebase-apply')));
  const seen = checkAll(gitDir);
  assert.ok(seen.includes('rebase-apply/0001') && seen.includes('rebase-apply/next') && seen.includes('rebase-apply/last'));
  const mail = decode(gitDir, 'rebase-apply/0001');
  assert.equal(mail.summary[1], 'Subject: side change');
  assert.match(mail.summary.join('\n'), /Changes: 1 file\(s\), \+1 -1 lines: f1/);
  assert.match(mail.rows[0].note!, /^mbox separator/);
  assert.equal(decode(gitDir, 'rebase-apply/next').summary[1], 'Value: 1');
  // Abbreviated ids (diff "index" lines) are resolved.
  const abbrev = await resolveAbbrevs(gitDir, [git(dir, 'rev-parse', '--short', 'main')]);
  assert.equal([...abbrev.values()][0], git(dir, 'rev-parse', 'main'));
});

test('cherry-pick of several commits stopped on a conflict: sequencer/', () => {
  const dir = newRepo('cherry');
  addConflict(dir);
  git(dir, 'checkout', '-q', 'side');
  const start = git(dir, 'rev-parse', 'HEAD');
  gitMay(dir, {}, 'cherry-pick', '-x', '--signoff', 'main~1', 'main');
  const gitDir = path.join(dir, '.git');
  const seen = checkAll(gitDir);
  assert.ok(seen.includes('sequencer/todo') && seen.includes('sequencer/head') && seen.includes('sequencer/opts'));
  assert.match(decode(gitDir, 'sequencer/todo').summary.join('\n'), /1 step\(s\): 1 pick/);
  assert.match(formatStateDoc(decode(gitDir, 'sequencer/opts')), /options\.signoff = true/);
  assert.match(decode(gitDir, 'sequencer/head').summary[1], new RegExp(`^Points to ${start}`));
});

test('bisect in progress', () => {
  const dir = newRepo('bisect');
  git(dir, 'bisect', 'start', 'HEAD', 'HEAD~3');
  const gitDir = path.join(dir, '.git');
  const seen = checkAll(gitDir);
  assert.ok(seen.includes('BISECT_LOG') && seen.includes('BISECT_TERMS') && seen.includes('BISECT_START'));
  assert.equal(decode(gitDir, 'BISECT_TERMS').summary[1], 'Terms: bad / good');
  assert.equal(decode(gitDir, 'BISECT_START').summary[1], 'Value: main');
  const log = decode(gitDir, 'BISECT_LOG');
  assert.ok(log.rows.some((r) => r.note?.startsWith('comment: commit marked bad')));
  assert.ok(log.rows.some((r) => r.note?.startsWith('command: git bisect start')));
});

test('shallow clone, partial clone (.promisor), shared clone (alternates)', () => {
  const src = newRepo('origin');
  git(src, 'config', 'uploadpack.allowFilter', 'true');
  git(tmp, 'clone', '-q', '--depth', '1', `file://${src}`, 'shallow');
  const shallowGit = path.join(tmp, 'shallow', '.git');
  checkAll(shallowGit);
  const sh = decode(shallowGit, 'shallow');
  assert.equal(sh.rows[0].raw, git(src, 'rev-parse', 'HEAD'));
  assert.equal(sh.rows[0].note, 'commit treated as having no parents');

  git(tmp, 'clone', '-q', '--filter=blob:none', `file://${src}`, 'partial');
  const partialGit = path.join(tmp, 'partial', '.git');
  const seen = checkAll(partialGit);
  const promisor = seen.find((p) => p.endsWith('.promisor'));
  assert.ok(promisor);
  const p = decode(partialGit, promisor!);
  assert.match(p.summary.join('\n'), /promisor remote/);

  git(tmp, 'clone', '-q', '--shared', src, 'shared');
  const sharedGit = path.join(tmp, 'shared', '.git');
  checkAll(sharedGit);
  const alt = decode(sharedGit, 'objects/info/alternates');
  assert.equal(alt.summary[1], `Borrows objects from ${path.join(src, '.git', 'objects')}`);
});

test('worktree, sparse-checkout, update-server-info, .keep', () => {
  const dir = newRepo('misc');
  fs.mkdirSync(path.join(dir, 'd1', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'd2'));
  fs.writeFileSync(path.join(dir, 'd1', 'sub', 'a'), 'a\n');
  fs.writeFileSync(path.join(dir, 'd2', 'b'), 'b\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'dirs');
  git(dir, 'worktree', 'add', '-q', path.join(tmp, 'misc-wt'), '-b', 'wt');
  git(dir, 'sparse-checkout', 'set', 'd1/sub');
  git(dir, 'repack', '-q', '-a', '-d');
  git(dir, 'update-server-info');
  const gitDir = path.join(dir, '.git');
  const pack = fs.readdirSync(path.join(gitDir, 'objects', 'pack')).find((n) => n.endsWith('.pack'))!;
  git(dir, 'index-pack', '--keep=held for a test', path.join(gitDir, 'objects', 'pack', pack));
  const seen = checkAll(gitDir);
  for (const f of ['worktrees/misc-wt/gitdir', 'worktrees/misc-wt/commondir', 'info/sparse-checkout', 'objects/info/packs', 'info/refs']) {
    assert.ok(seen.includes(f), f);
  }
  assert.equal(decode(gitDir, 'worktrees/misc-wt/gitdir').summary[1], `Points to ${path.join(tmp, 'misc-wt', '.git')}`);
  assert.equal(decode(gitDir, 'worktrees/misc-wt/commondir').summary[1], `Points to ${gitDir}`);
  const sparse = decode(gitDir, 'info/sparse-checkout');
  assert.match(sparse.summary.join('\n'), /Cone mode/);
  assert.match(sparse.summary.join('\n'), /Directories checked out: \/d1\/sub\//);
  assert.equal(sparse.rows[0].note, 'cone: every file at the top level');
  assert.deepEqual(sparse.rows.map((r) => r.raw), ['/*', '!/*/', '/d1/', '!/d1/*/', '/d1/sub/']);
  assert.equal(sparse.rows[2].note, 'cone: files directly in d1/ (a parent of a checked-out directory)');
  assert.equal(sparse.rows[4].note, 'cone: the whole directory d1/sub/');
  assert.match(decode(gitDir, 'objects/info/packs').summary.join('\n'), /1 pack\(s\)/);
  const keep = seen.find((p) => p.endsWith('.keep'))!;
  assert.match(decode(gitDir, keep).summary.join('\n'), /Reason: held for a test/);
});

test('cruft pack .mtimes', async () => {
  const dir = newRepo('cruft');
  const gitDir = path.join(dir, '.git');
  execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'unreachable 1\n' });
  execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: 'unreachable 2\n' });
  git(dir, 'repack', '-q', '--cruft', '-d');
  const packDir = path.join(gitDir, 'objects', 'pack');
  const name = fs.readdirSync(packDir).find((n) => n.endsWith('.mtimes'));
  assert.ok(name, 'git made a cruft pack');
  const idx = parsePackIndex(fs.readFileSync(path.join(packDir, name!.replace('.mtimes', '.idx'))));
  const m = parseMtimes(fs.readFileSync(path.join(packDir, name!)), idx.objectCount);
  assert.equal(m.checksumOk, true);
  assert.equal(m.mtimes.length, idx.objectCount);
  assert.deepEqual(m.warnings, []);
  const text = await renderStateFile(gitDir, path.join(packDir, name!));
  assert.match(text, /Checksum OK; pack checksum matches the \.pack/);
  assert.ok(text.includes(`object ${idx.oids[0]}`));
});

test('submodule: modules/<name> is a git dir of its own', async () => {
  const sub = newRepo('subsrc');
  const dir = newRepo('super');
  execFileSync('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'lib'], { cwd: dir, env: env(), stdio: 'ignore' });
  const gitDir = path.join(dir, '.git');
  const modDir = path.join(gitDir, 'modules', 'lib');
  assert.equal(await isNestedGitDir(gitDir, modDir), true);
  assert.equal(await isNestedGitDir(gitDir, path.join(gitDir, 'modules')), false);
  assert.equal(await isNestedGitDir(gitDir, path.join(gitDir, 'refs')), false);
  // Inside it, paths are relative to the submodule's git dir, so its config gets the config view.
  const text = await renderStateFile(modDir, path.join(modDir, 'config'));
  assert.match(text, /core\.worktree = /);
});

test('text views end with the file as stored (PART 3 RAW TEXT)', async () => {
  const { formatReflog, parseReflog } = await import('../src/git/reflog');
  const { formatRefFile, parseRefFile } = await import('../src/git/refFile');
  const { formatConfig } = await import('../src/git/configFile');
  const dir = newRepo('rawtext');
  const gitDir = path.join(dir, '.git');
  const raw = (text: string) => {
    const i = text.indexOf('PART 3  RAW TEXT  (');
    assert.ok(i > 0, 'has PART 3');
    assert.ok(text.indexOf('PART 2  FILE LAYOUT  (') < i, 'PART 3 comes last');
    const body = text.slice(text.indexOf('\n', text.indexOf('\n', i) + 1) + 1);
    return body.slice(0, body.lastIndexOf('\n' + '='.repeat(78)));
  };
  const file = (rel: string) => fs.readFileSync(path.join(gitDir, rel));
  const asStored = (rel: string) => file(rel).toString('utf8').replace(/\n$/, '');
  assert.equal(raw(await renderStateFile(gitDir, path.join(gitDir, 'COMMIT_EDITMSG'))), asStored('COMMIT_EDITMSG'));
  assert.equal(raw(await renderStateFile(gitDir, path.join(gitDir, 'config'))), asStored('config'));
  assert.equal(raw(formatConfig(parseConfig(file('config')))), asStored('config'));
  assert.equal(raw(formatReflog(parseReflog(file('logs/HEAD'), 'HEAD'))), asStored('logs/HEAD'));
  assert.equal(raw(formatRefFile(parseRefFile(file('HEAD'), 'HEAD'))), asStored('HEAD'));
  assert.match(await renderStateFile(gitDir, path.join(gitDir, 'hooks', 'pre-commit.sample')), /#   PART 3  RAW TEXT/);
});

test('every kind of file gets a one-line purpose', async () => {
  const { filePurpose } = await import('../src/git/purpose');
  const paths = ['index', 'objects/ab/' + 'c'.repeat(38), 'objects/pack/pack-1.pack', 'objects/pack/pack-1.idx',
    'objects/pack/pack-1.rev', 'objects/pack/pack-1.bitmap', 'objects/pack/pack-1.mtimes', 'objects/info/commit-graph',
    'objects/pack/multi-pack-index', 'logs/HEAD', 'HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'FETCH_HEAD', 'packed-refs',
    'refs/heads/main', 'refs/tags/v1', 'refs/remotes/origin/main', 'refs/stash', 'config', 'description', 'info/exclude',
    'hooks/pre-commit.sample', 'COMMIT_EDITMSG', 'rebase-merge/git-rebase-todo', 'sequencer/todo', 'shallow',
    'worktrees/w/gitdir', 'objects/info/alternates', 'objects/pack/pack-1.keep'];
  const seen = new Set<string>();
  for (const p of paths) {
    const purpose = filePurpose(p);
    assert.notEqual(purpose, 'A file of the git directory.', p);
    assert.ok(!purpose.includes('\n'), `${p}: one line`);
    seen.add(purpose);
  }
  assert.equal(seen.size, paths.length, 'each kind has its own explanation');
  assert.match(filePurpose('logs/refs/heads/main'), /History of where refs\/heads\/main pointed.*main@\{n\}/);
  assert.match(filePurpose('objects/pack/pack-1.pack', true), /^One object .* inside a packfile/);
});

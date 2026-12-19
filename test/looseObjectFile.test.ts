// Checks the byte-level loose object view against git on a throwaway repository.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { execFileSync } from 'child_process';
import { adler32, formatLooseObject, LooseObjectParseError, parseLooseObjectFile } from '../src/git/looseObjectFile';
import { looseObjectPath } from '../src/git/objects';
import { isLooseObject } from '../src/gitDir';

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

function file(oid: string): Buffer {
  return fs.readFileSync(looseObjectPath(gitDir, oid));
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-obj-'));
  gitDir = path.join(repo, '.git');
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'line one\nline two\n');
  fs.writeFileSync(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 255]));
  fs.writeFileSync(path.join(repo, 'nonl.txt'), 'no newline');
  fs.mkdirSync(path.join(repo, 'dir'));
  fs.writeFileSync(path.join(repo, 'dir', 'x'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'subject line\n\nbody text');
  git('tag', '-a', 'v1', '-m', 'release');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('zlib layout: header, deflate range, adler-32, no trailing bytes', () => {
  const oid = git('rev-parse', 'HEAD');
  const buf = file(oid);
  const o = parseLooseObjectFile(buf);
  assert.equal(o.zlib.method, 8);
  assert.equal(o.zlib.headerCheckOk, true);
  assert.equal(o.zlib.deflateOffset, 2);
  assert.equal(o.zlib.adlerOffset, buf.length - 4);
  assert.equal(o.zlib.adlerStored, o.zlib.adlerComputed);
  assert.equal(o.zlib.trailing.length, 0);
  assert.equal(o.computedOid, oid);
});

test('commit: every header line with offsets, then message', () => {
  const oid = git('rev-parse', 'HEAD');
  const o = parseLooseObjectFile(file(oid));
  assert.equal(o.type, 'commit');
  const raw = git('cat-file', 'commit', oid) + '\n';
  assert.equal(o.body.toString(), raw);
  // keys and continuation lines exactly as git stores them (a gpgsig header may be present)
  const rawHeaders = raw.slice(0, raw.indexOf('\n\n')).split('\n');
  assert.deepEqual(
    o.headerLines!.map((h) => (h.continuation ? ' ' + h.value : `${h.key} ${h.value}`)),
    rawHeaders,
  );
  assert.deepEqual(o.headerLines!.filter((h) => !h.continuation).map((h) => h.key).slice(0, 3), ['tree', 'author', 'committer']);
  for (const h of o.headerLines!) {
    // the offset really points at "<key> " in the decompressed content
    assert.equal(o.content.toString('utf8', h.offset, h.offset + h.key.length + 1), h.key + ' ');
  }
  assert.equal(o.message!.toString(), 'subject line\n\nbody text\n');
  const text = formatLooseObject(o, { oidFromPath: oid });
  assert.match(text, /PART 1  SUMMARY/);
  assert.match(text, /PART 2  FILE LAYOUT/);
  assert.match(text, /object id    OK/);
  assert.match(text, /author     Tester <t@example.com> 1700000000 \+0900   \(2023-11-15 07:13:20 \+0900\)/);
  assert.match(text, /\(empty line: end of headers\)/);
  assert.match(text, /\| subject line/);
});

test('tree: entries match git ls-tree', () => {
  const oid = git('rev-parse', 'HEAD^{tree}');
  const o = parseLooseObjectFile(file(oid));
  const expected = git('ls-tree', oid).split('\n').map((l) => {
    const [meta, name] = l.split('\t');
    const [mode, , entryOid] = meta.split(' ');
    return { mode: mode.replace(/^0/, ''), name, oid: entryOid };
  });
  assert.deepEqual(o.treeEntries!.map(({ mode, name, oid: id }) => ({ mode, name, oid: id })), expected);
  assert.equal(o.treeTrailing, undefined);
  assert.match(formatLooseObject(o), /40000  [0-9a-f]{40}  dir   \(tree \(directory\)\)/);
});

test('blobs: text lines, missing final newline, binary hex dump', () => {
  const text = formatLooseObject(parseLooseObjectFile(file(git('rev-parse', 'HEAD:a.txt'))));
  assert.match(text, /\| line one\n.*\| line two\n/);
  const nonl = formatLooseObject(parseLooseObjectFile(file(git('rev-parse', 'HEAD:nonl.txt'))));
  assert.match(nonl, /\| no newline   \(no newline at end\)/);
  const bin = formatLooseObject(parseLooseObjectFile(file(git('rev-parse', 'HEAD:bin.dat'))));
  assert.match(bin, /binary content/);
  assert.match(bin, /00 01 02 ff/);
});

test('annotated tag', () => {
  const oid = git('rev-parse', 'v1');
  const o = parseLooseObjectFile(file(oid));
  assert.equal(o.type, 'tag');
  assert.deepEqual(o.headerLines!.filter((h) => !h.continuation).map((h) => h.key).slice(0, 4), ['object', 'type', 'tag', 'tagger']);
  assert.match(formatLooseObject(o, { labels: new Map([[oid, ['tag: v1']]]) }), /refs here    tag: v1/);
});

test('mismatches are reported, not hidden', () => {
  const oid = git('rev-parse', 'HEAD:a.txt');
  const buf = Buffer.concat([file(oid), Buffer.from([0xaa, 0xbb])]);
  const text = formatLooseObject(parseLooseObjectFile(buf), { oidFromPath: 'f'.repeat(40) });
  assert.match(text, /object id    MISMATCH/);
  assert.match(text, /2 trailing byte\(s\)/);
  assert.match(text, /bytes after the zlib stream/);
});

test('hand-made object with a wrong size and a truncated tree entry', () => {
  const content = Buffer.concat([Buffer.from('tree 99\0' + '100644 f\0'), Buffer.alloc(5)]);
  const o = parseLooseObjectFile(zlib.deflateSync(content));
  assert.equal(o.treeEntries!.length, 0);
  assert.equal(o.treeTrailing!.length, content.length - 8);
  assert.match(formatLooseObject(o), /size         99  \(does NOT match: body is 14 bytes\)/);
});

test('not a zlib stream', () => {
  assert.throws(() => parseLooseObjectFile(Buffer.from('hello world')), LooseObjectParseError);
});

test('adler32 known value', () => {
  assert.equal(adler32(Buffer.from('Wikipedia')), 0x11e60398);
});

test('isLooseObject', () => {
  assert.equal(isLooseObject('objects/ab/' + 'c'.repeat(38)), true);
  assert.equal(isLooseObject('objects/ab/' + 'c'.repeat(62)), true);
  assert.equal(isLooseObject('objects/pack/pack-x.pack'), false);
  assert.equal(isLooseObject('objects/info/packs'), false);
});

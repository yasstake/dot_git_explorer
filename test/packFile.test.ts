// Compares the pack decoders with git's own tools on a throwaway repository.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { findInIndex, formatPackIndex, parsePackIndex } from '../src/git/packIndex';
import {
  applyDelta, crc32, formatPack, formatPackEntry, listPacks, PackReader, parseDelta, parsePack,
} from '../src/git/packFile';
import { locateObject, readAnyObject, readObjectContent } from '../src/git/store';
import { isPackFile, isPackIndex } from '../src/gitDir';

let repo: string;
let gitDir: string;

function git(args: string[], opts: { input?: Buffer; cwd?: string } = {}): string {
  return execFileSync('git', args, {
    cwd: opts.cwd ?? repo,
    input: opts.input,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: '1700000000 +0900',
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: '1700000000 +0900',
    },
  }).toString();
}

/** A repo whose history gives git good delta candidates. */
function makeHistory(dir: string): void {
  git(['init', '-q', '-b', 'main', dir], { cwd: os.tmpdir() });
  git(['config', 'commit.gpgsign', 'false'], { cwd: dir });
  let text = '';
  for (let i = 0; i < 40; i++) {
    text += `line ${i}: ${'lorem ipsum dolor sit amet '.repeat(3)}\n`;
    fs.writeFileSync(path.join(dir, 'big.txt'), text);
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sub', 'n.txt'), `version ${i}\n` + text.slice(0, 500));
    if (i === 5) {
      fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3, 255, 0, 7]));
    }
    git(['add', '-A'], { cwd: dir });
    git(['commit', '-q', '-m', `commit ${i}`], { cwd: dir });
  }
  git(['tag', '-a', 'v1', '-m', 'tag message'], { cwd: dir });
}

function onlyPack(dir: string): string {
  const packs = fs.readdirSync(path.join(dir, '.git', 'objects', 'pack')).filter((n) => n.endsWith('.pack'));
  assert.equal(packs.length, 1);
  return path.join(dir, '.git', 'objects', 'pack', packs[0]);
}

/** `git verify-pack -v` rows: oid -> {type, size, sizeInPack, offset, depth?, base?} */
function verifyPack(idxPath: string): Map<string, { type: string; size: number; inPack: number; offset: number; base?: string }> {
  const out = new Map();
  for (const line of git(['verify-pack', '-v', idxPath]).split('\n')) {
    const m = /^([0-9a-f]{40}) (\w+)\s+(\d+) (\d+) (\d+)(?: (\d+) ([0-9a-f]{40}))?$/.exec(line);
    if (m) {
      out.set(m[1], { type: m[2], size: Number(m[3]), inPack: Number(m[4]), offset: Number(m[5]), base: m[7] });
    }
  }
  return out;
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-pack-'));
  makeHistory(repo);
  git(['repack', '-adfq', '--depth=50', '--window=50']);
  gitDir = path.join(repo, '.git');
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('isPackFile / isPackIndex', () => {
  assert.equal(isPackFile('objects/pack/pack-' + 'a'.repeat(40) + '.pack'), true);
  assert.equal(isPackIndex('objects/pack/pack-' + 'a'.repeat(40) + '.idx'), true);
  assert.equal(isPackIndex('objects/pack/pack-x.rev'), false);
});

test('.idx v2 matches git show-index', () => {
  const packPath = onlyPack(repo);
  const idxBuf = fs.readFileSync(packPath.replace(/\.pack$/, '.idx'));
  const idx = parsePackIndex(idxBuf);
  assert.equal(idx.version, 2);
  assert.equal(idx.checksumOk, true);
  assert.deepEqual(idx.warnings, []);
  const rows = git(['show-index'], { input: idxBuf }).trim().split('\n').map((l) => {
    const [off, oid, crc] = l.split(' ');
    return `${off} ${oid} ${crc}`;
  });
  const ours = idx.oids.map((oid, i) => `${idx.packOffsets[i]} ${oid} (${idx.crcs![i].toString(16).padStart(8, '0')})`);
  assert.deepEqual(ours, rows);
  for (const oid of idx.oids) {
    assert.equal(idx.oids[findInIndex(idx, oid)], oid);
  }
  assert.equal(findInIndex(idx, 'f'.repeat(40)), -1);
  const text = formatPackIndex(idx);
  assert.match(text, /PART 1  SUMMARY/);
  assert.match(text, /## 2\. Fanout table/);
  assert.match(text, /result       OK/);
});

test('.idx v1 (git index-pack --index-version=1) gives the same objects', () => {
  const packPath = onlyPack(repo);
  const v1Path = path.join(os.tmpdir(), `dge-v1-${process.pid}.idx`);
  git(['index-pack', '--index-version=1', '-o', v1Path, packPath]);
  const v1 = parsePackIndex(fs.readFileSync(v1Path));
  const v2 = parsePackIndex(fs.readFileSync(packPath.replace(/\.pack$/, '.idx')));
  fs.rmSync(v1Path);
  assert.equal(v1.version, 1);
  assert.equal(v1.checksumOk, true);
  assert.deepEqual(v1.oids, v2.oids);
  assert.deepEqual(v1.packOffsets, v2.packOffsets);
  assert.match(formatPackIndex(v1), /version 1: no header/);
});

test('.pack entries match git verify-pack -v (with and without the .idx)', () => {
  const packPath = onlyPack(repo);
  const idxPath = packPath.replace(/\.pack$/, '.idx');
  const buf = fs.readFileSync(packPath);
  const idx = parsePackIndex(fs.readFileSync(idxPath));
  const expected = verifyPack(idxPath);
  const p = parsePack(buf, idx);
  assert.equal(p.checksumOk, true);
  assert.equal(p.usedIndex, true);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.entries.length, expected.size);
  let deltas = 0;
  for (const e of p.entries) {
    const v = expected.get(e.oid!)!;
    assert.equal(e.offset, v.offset, e.oid);
    assert.equal(e.end - e.offset, v.inPack, e.oid);
    assert.equal(e.crcStored, e.crcComputed);
    if (e.typeCode === 6) {
      deltas++;
      assert.equal(p.entries.find((b) => b.offset === e.baseOffset)?.oid, v.base);
    } else {
      assert.equal(e.typeName, v.type);
      assert.equal(e.size, v.size);
    }
  }
  assert.ok(deltas > 10, `expected deltas, got ${deltas}`);
  // Without the index, boundaries come from decompressing every entry: same result.
  const p2 = parsePack(buf);
  assert.deepEqual(p2.entries.map((e) => [e.offset, e.end]), p.entries.map((e) => [e.offset, e.end]));
  const text = formatPack(p);
  assert.match(text, /PART 2  FILE LAYOUT/);
  assert.match(text, /ofs-delta/);
  assert.match(text, /crc32 checks       all OK/);
});

test('every packed object resolves to what git cat-file returns', async () => {
  const packPath = onlyPack(repo);
  const reader = await PackReader.open(packPath);
  try {
    for (let i = 0; i < reader.idx.objectCount; i++) {
      const oid = reader.idx.oids[i];
      const r = await reader.resolve(reader.idx.packOffsets[i]);
      assert.equal(r.type, git(['cat-file', '-t', oid]).trim());
      const expected = execFileSync('git', ['cat-file', r.type, oid], { cwd: repo, maxBuffer: 64 << 20 });
      assert.ok(r.content.equals(expected), oid);
    }
  } finally {
    reader.close();
  }
});

test('PackReader.listEntries: headers of every entry in file order, without decompressing', async () => {
  const packPath = onlyPack(repo);
  const expected = verifyPack(packPath.replace(/\.pack$/, '.idx'));
  const reader = await PackReader.open(packPath);
  try {
    const entries = await reader.listEntries();
    assert.equal(entries.length, expected.size);
    const offsets = entries.map((e) => e.offset);
    assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b));
    for (const e of entries) {
      const v = expected.get(e.oid!)!;
      assert.equal(e.offset, v.offset);
      assert.equal(e.end - e.offset, v.inPack);
      if (e.typeCode === 6) {
        assert.equal(reader.oidAt(e.baseOffset!), v.base);
      } else {
        assert.equal(e.typeName, v.type);
        assert.equal(e.size, v.size);
      }
    }
  } finally {
    reader.close();
  }
});

test('entry view: delta instructions, rebuilt object kept apart, id check', async () => {
  const packPath = onlyPack(repo);
  const p = parsePack(fs.readFileSync(packPath), parsePackIndex(fs.readFileSync(packPath.replace(/\.pack$/, '.idx'))));
  const deltaEntry = p.entries.find((e) => e.typeCode === 6)!;
  const reader = await PackReader.open(packPath);
  try {
    const raw = await reader.readEntry(deltaEntry.offset);
    const resolved = await reader.resolve(deltaEntry.offset);
    const text = formatPackEntry(raw, resolved, undefined, { baseOid: reader.oidAt(raw.header.baseOffset!) });
    assert.match(text, /PART 2  ENTRY LAYOUT/);
    assert.match(text, /PART 3  RESOLVED OBJECT  \(rebuilt by this viewer — NOT stored in this entry\)/);
    assert.match(text, /ofs-delta base distance/);
    assert.match(text, /base size/);
    assert.match(text, /(copy|insert) +\[/);
    assert.match(text, /object id    OK/);
    assert.match(text, /crc32 OK/);
    // Part 2 comes before Part 3, and the delta section is in Part 2.
    assert.ok(text.indexOf('base size') < text.indexOf('PART 3  RESOLVED OBJECT'));

    const full = p.entries.find((e) => e.typeName === 'commit')!;
    const fullText = formatPackEntry(await reader.readEntry(full.offset), await reader.resolve(full.offset), undefined);
    assert.doesNotMatch(fullText, /PART 3/);
    assert.match(fullText, /tree       [0-9a-f]{40}/);
    assert.match(fullText, /object id    OK/);
  } finally {
    reader.close();
  }
});

test('ref-delta packs (repack.useDeltaBaseOffset=false)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-refdelta-'));
  try {
    makeHistory(dir);
    git(['-c', 'repack.useDeltaBaseOffset=false', 'repack', '-adfq', '--depth=50'], { cwd: dir });
    const packPath = onlyPack(dir);
    const p = parsePack(fs.readFileSync(packPath), parsePackIndex(fs.readFileSync(packPath.replace(/\.pack$/, '.idx'))));
    const refs = p.entries.filter((e) => e.typeCode === 7);
    assert.ok(refs.length > 0);
    const reader = await PackReader.open(packPath);
    try {
      for (const e of refs) {
        const r = await reader.resolve(e.offset);
        const expected = execFileSync('git', ['cat-file', r.type, e.oid!], { cwd: dir, maxBuffer: 64 << 20 });
        assert.ok(r.content.equals(expected));
      }
      const text = formatPackEntry(await reader.readEntry(refs[0].offset), await reader.resolve(refs[0].offset), undefined);
      assert.match(text, /ref-delta base object/);
    } finally {
      reader.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store: locate and read loose and packed objects', async () => {
  const head = git(['rev-parse', 'HEAD']).trim();
  assert.equal((await locateObject(gitDir, head))?.kind, 'packed');
  const obj = await readAnyObject(gitDir, head);
  assert.equal(obj?.type, 'commit');
  // a new loose object next to the pack
  fs.writeFileSync(path.join(repo, 'loose.txt'), 'loose\n');
  const blob = git(['hash-object', '-w', 'loose.txt']).trim();
  assert.equal((await locateObject(gitDir, blob))?.kind, 'loose');
  assert.equal((await readObjectContent(gitDir, blob))?.content.toString(), 'loose\n');
  assert.equal(await locateObject(gitDir, '0'.repeat(40)), undefined);
  assert.equal((await listPacks(gitDir)).length, 1);
});

test('delta encoding edge cases', () => {
  // base "hello world", result "hello there world": copy 6, insert "there ", copy 5 from 6.
  const delta = Buffer.from([11, 17, 0x90, 6, 6, ...Buffer.from('there '), 0x91, 6, 5]);
  const d = parseDelta(delta);
  assert.equal(d.baseSize, 11);
  assert.equal(d.resultSize, 17);
  assert.deepEqual(d.instructions.map((i) => i.kind), ['copy', 'insert', 'copy']);
  assert.equal(applyDelta(Buffer.from('hello world'), delta).toString(), 'hello there world');
  assert.throws(() => applyDelta(Buffer.from('short'), delta));
  // size 0 in a copy means 0x10000
  const big = Buffer.alloc(0x10000, 1);
  const d2 = Buffer.from([0x80, 0x80, 0x04, 0x80, 0x80, 0x04, 0x80]);
  assert.equal(applyDelta(big, d2).length, 0x10000);
});

test('crc32 known value', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

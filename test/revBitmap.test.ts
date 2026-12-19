// Compares the .rev and .bitmap decoders with git on throwaway repositories.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { bitCount, parseEwah, setBits } from '../src/git/ewah';
import { formatBitmap, parseBitmap, resolveEntry } from '../src/git/bitmapFile';
import { formatRevIndex, parseRevIndex } from '../src/git/revIndex';
import { loadPackContext } from '../src/git/packContext';
import { isPackBitmap, isRevIndex } from '../src/gitDir';

let repo: string;
let packDir: string;
let time = 1700000000;

function git(args: string[], cwd = repo): string {
  time += 60;
  return execFileSync('git', args, {
    cwd,
    maxBuffer: 64 << 20,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    },
  }).toString().trim();
}

function only(ext: string): string {
  const f = fs.readdirSync(packDir).filter((n) => n.startsWith('pack-') && n.endsWith(ext));
  assert.equal(f.length, 1, `one ${ext} expected, got ${f}`);
  return path.join(packDir, f[0]);
}

/** Objects reachable from `rev`, as `git rev-list --objects` lists them. */
function reachable(rev: string): Set<string> {
  return new Set(git(['rev-list', '--objects', rev]).split('\n').map((l) => l.split(' ')[0]));
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-bitmap-'));
  packDir = path.join(repo, '.git', 'objects', 'pack');
  git(['init', '-q', '-b', 'main']);
  git(['config', 'commit.gpgsign', 'false']);
  for (let i = 0; i < 30; i++) {
    fs.mkdirSync(path.join(repo, 'd'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'd', `f${i % 7}.txt`), `content ${i}\n`);
    git(['add', '-A']);
    git(['commit', '-q', '-m', `c${i}`]);
    if (i === 20) {
      git(['tag', '-a', 'v1', '-m', 'tag']);
    }
  }
  git(['-c', 'pack.writeBitmapLookupTable=true', '-c', 'pack.writeReverseIndex=true', 'repack', '-adbq']);
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('path predicates', () => {
  assert.equal(isRevIndex('objects/pack/pack-abc.rev'), true);
  assert.equal(isRevIndex('objects/pack/multi-pack-index-abc.rev'), true);
  assert.equal(isPackBitmap('objects/pack/pack-abc.bitmap'), true);
  assert.equal(isPackBitmap('objects/pack/multi-pack-index-abc.bitmap'), true);
  assert.equal(isPackBitmap('objects/pack/pack-abc.idx'), false);
});

test('.rev lists .idx positions in pack (offset) order', async () => {
  const revPath = only('.rev');
  const r = parseRevIndex(fs.readFileSync(revPath));
  assert.equal(r.checksumOk, true);
  assert.deepEqual(r.warnings, []);
  const ctx = (await loadPackContext(revPath))!;
  assert.equal(r.packChecksum, ctx.checksum);
  // expected: show-index rows sorted by offset
  const byOffset = ctx.oids.map((oid, i) => ({ oid, i, off: ctx.offsets[i] })).sort((a, b) => a.off - b.off);
  assert.deepEqual(r.positions, byOffset.map((x) => x.i));
  const text = formatRevIndex(r, { oids: ctx.oids, offsets: ctx.offsets, indexName: ctx.indexName });
  assert.match(text, /pack order OK/);
  assert.match(text, /PART 2  FILE LAYOUT/);
  assert.match(text, /result       OK/);
});

test('.bitmap: type bitmaps, every commit bitmap equals git rev-list --objects, lookup table and hash cache', async () => {
  const bmPath = only('.bitmap');
  const ctx = (await loadPackContext(bmPath))!;
  const b = parseBitmap(fs.readFileSync(bmPath), 20, ctx.oids.length);
  assert.equal(b.checksumOk, true);
  assert.deepEqual(b.warnings, []);
  assert.equal(b.packChecksum, ctx.checksum);
  assert.ok(b.options & 0x1 && b.options & 0x4 && b.options & 0x10, `options ${b.options}`);
  assert.ok(b.entries.length > 1);
  // type bitmaps match git's object types
  const types = new Map(git(['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)'])
    .split('\n').map((l) => l.split(' ') as [string, string]));
  ['commit', 'tree', 'blob', 'tag'].forEach((t, i) => {
    const fromBits = setBits(b.typeBitmaps[i].bits).map((k) => ctx.packOrderOids[k]).sort();
    const expected = [...types].filter(([, ty]) => ty === t).map(([o]) => o).sort();
    assert.deepEqual(fromBits, expected, t);
  });
  // each entry, with XOR undone, is exactly the reachable set of its commit
  let xored = 0;
  b.entries.forEach((e, i) => {
    if (e.xorOffset) {
      xored++;
    }
    const commit = ctx.oids[e.objectPos];
    const got = new Set(setBits(resolveEntry(b, i)).map((k) => ctx.packOrderOids[k]));
    assert.deepEqual([...got].sort(), [...reachable(commit)].sort(), commit);
  });
  // (small histories may have no XOR-compressed entries; when they do, the equality above covers them)
  void xored;
  assert.equal(b.lookupTable?.length, b.entries.length);
  assert.equal(b.hashCache?.length, ctx.oids.length);
  const text = formatBitmap(b, { oids: ctx.oids, packOrderOids: ctx.packOrderOids });
  assert.match(text, /PART 3  REACHABLE OBJECTS  \(computed by this viewer — NOT stored in this form\)/);
  assert.match(text, /## Lookup table/);
  assert.match(text, /## Name-hash cache/);
  assert.match(text, /RLW  running bit/);
});

test('multi-pack-index .bitmap and .rev use the MIDX order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-midxbm-'));
  try {
    git(['init', '-q', '-b', 'main'], os.tmpdir() === dir ? dir : dir);
    git(['config', 'commit.gpgsign', 'false'], dir);
    for (let p = 0; p < 3; p++) {
      for (let i = 0; i < 3; i++) {
        fs.writeFileSync(path.join(dir, `p${p}-${i}.txt`), `${p} ${i}\n`);
        git(['add', '-A'], dir);
        git(['commit', '-q', '-m', `p${p} c${i}`], dir);
      }
      git(['repack', '-q', '-d'], dir);
    }
    git(['-c', 'pack.writeReverseIndex=true', 'multi-pack-index', 'write', '--bitmap'], dir);
    const pd = path.join(dir, '.git', 'objects', 'pack');
    const bmName = fs.readdirSync(pd).find((n) => /^multi-pack-index-.*\.bitmap$/.test(n));
    assert.ok(bmName, 'midx bitmap expected');
    const bmPath = path.join(pd, bmName!);
    const ctx = (await loadPackContext(bmPath))!;
    assert.equal(ctx.note, undefined);
    const b = parseBitmap(fs.readFileSync(bmPath), 20, ctx.oids.length);
    assert.equal(b.checksumOk, true);
    const head = git(['rev-parse', 'HEAD'], dir);
    const i = b.entries.findIndex((e) => ctx.oids[e.objectPos] === head);
    assert.ok(i >= 0);
    const got = setBits(resolveEntry(b, i)).map((k) => ctx.packOrderOids[k]).sort();
    const expected = git(['rev-list', '--objects', head], dir).split('\n').map((l) => l.split(' ')[0]).sort();
    assert.deepEqual(got, expected);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('EWAH decoding', () => {
  // bit size 130: RLW(running 1 × 1 word, 1 literal), literal 0b101, RLW position 0
  const buf = Buffer.alloc(8 + 16 + 4);
  buf.writeUInt32BE(130, 0);
  buf.writeUInt32BE(2, 4);
  buf.writeBigUInt64BE((1n << 33n) | (1n << 1n) | 1n, 8);
  buf.writeBigUInt64BE(0b101n, 16);
  buf.writeUInt32BE(0, 24);
  const e = parseEwah(buf, 0);
  assert.equal(e.length, 28);
  assert.equal(bitCount(e.bits), 66);
  assert.deepEqual(setBits(e.bits).slice(-2), [64, 66]);
  assert.deepEqual(e.warnings, []);
});

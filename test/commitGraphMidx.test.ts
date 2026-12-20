// Compares the commit-graph and multi-pack-index decoders with git on throwaway repositories.
import { test, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { parseChunkTable } from '../src/git/chunkFile';
import { correctedDate, formatCommitGraph, parentPositions, parseCommitGraph } from '../src/git/commitGraph';
import { formatMultiPackIndex, parseMultiPackIndex } from '../src/git/multiPackIndex';
import { isCommitGraph, isMultiPackIndex } from '../src/gitDir';

let repo: string;
let gitDir: string;
let time = 1700000000;

function git(args: string[], input?: Buffer): string {
  return execFileSync('git', args, {
    cwd: repo,
    input,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_AUTHOR_DATE: `${time} +0900`,
      GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_COMMITTER_DATE: `${time} +0900`,
    },
  }).toString().trim();
}

function commit(msg: string): void {
  time += 60;
  fs.writeFileSync(path.join(repo, `${msg}.txt`), msg + '\n');
  git(['add', '-A']);
  git(['commit', '-q', '-m', msg]);
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dge-cg-'));
  gitDir = path.join(repo, '.git');
  git(['init', '-q', '-b', 'main']);
  git(['config', 'commit.gpgsign', 'false']);
  commit('root');
  for (const b of ['a', 'b', 'c']) {
    git(['checkout', '-q', '-b', b, 'main']);
    commit(`on-${b}`);
  }
  git(['checkout', '-q', 'main']);
  commit('main-2');
  time += 60;
  // octopus merge: 4 parents -> uses the EDGE chunk
  git(['merge', '-q', '--no-edit', 'a', 'b', 'c']);
  // a commit with a clock skew (older than its parent) to exercise corrected dates
  time -= 10000;
  commit('skewed');
  time += 20000;
});

after(() => fs.rmSync(repo, { recursive: true, force: true }));

test('path predicates', () => {
  assert.equal(isCommitGraph('objects/info/commit-graph'), true);
  assert.equal(isCommitGraph('objects/info/commit-graphs/graph-' + 'a'.repeat(40) + '.graph'), true);
  assert.equal(isCommitGraph('objects/info/commit-graphs/commit-graph-chain'), false);
  assert.equal(isMultiPackIndex('objects/pack/multi-pack-index'), true);
  assert.equal(isMultiPackIndex('objects/pack/pack-x.idx'), false);
});

test('commit-graph matches git for every commit (trees, parents, times, levels, corrected dates)', () => {
  git(['commit-graph', 'write', '--reachable', '--changed-paths']);
  git(['commit-graph', 'verify']);
  const g = parseCommitGraph(fs.readFileSync(path.join(gitDir, 'objects', 'info', 'commit-graph')));
  assert.equal(g.checksumOk, true);
  assert.deepEqual(g.warnings, []);
  const all = git(['rev-list', '--all']).split('\n').sort();
  assert.deepEqual(g.oids, all);
  const pos = new Map(g.oids.map((o, i) => [o, i]));
  const level = new Map<string, number>();
  const corrected = new Map<string, number>();
  // walk in topological order (parents first)
  for (const oid of git(['rev-list', '--all', '--topo-order', '--reverse']).split('\n')) {
    const i = pos.get(oid)!;
    const c = g.commits[i];
    assert.equal(c.tree, git(['rev-parse', `${oid}^{tree}`]));
    const parents = git(['rev-list', '--parents', '-n1', oid]).split(' ').slice(1);
    assert.deepEqual(parentPositions(g, i).map((p) => g.oids[p]), parents, oid);
    assert.equal(c.commitTime, Number(git(['log', '-1', '--format=%ct', oid])));
    const lv = 1 + Math.max(0, ...parents.map((p) => level.get(p)!));
    level.set(oid, lv);
    assert.equal(c.topoLevel, lv);
    const cd = Math.max(c.commitTime, ...parents.map((p) => corrected.get(p)! + 1));
    corrected.set(oid, cd);
    assert.equal(correctedDate(g, i), cd);
  }
  // 4 parents: parent 1 in CDAT, parents 2-4 in EDGE
  assert.equal(g.edges?.length, 3);
  assert.equal(g.bloomIndex?.length, g.oids.length);
  assert.equal(g.bloomHeader?.numHashes, 7);
  assert.equal(g.bloomHeader?.bitsPerEntry, 10);
  const text = formatCommitGraph(g);
  assert.match(text, /PART 1  SUMMARY/);
  assert.match(text, /PART 2  FILE LAYOUT/);
  assert.match(text, /## Chunk EDGE/);
  assert.match(text, /more than two parents: EDGE list from entry #0/);
  assert.match(text, /## Chunk BDAT/);
  assert.match(text, /result       OK/);
});

test('split commit-graph chain: BASE chunk and parents in base graphs', () => {
  fs.rmSync(path.join(gitDir, 'objects', 'info', 'commit-graph'));
  git(['commit-graph', 'write', '--reachable', '--split=no-merge']);
  commit('after-split-1');
  commit('after-split-2');
  git(['commit-graph', 'write', '--reachable', '--split=no-merge']);
  const dir = path.join(gitDir, 'objects', 'info', 'commit-graphs');
  const chain = fs.readFileSync(path.join(dir, 'commit-graph-chain'), 'utf8').trim().split('\n');
  assert.equal(chain.length, 2);
  const base = parseCommitGraph(fs.readFileSync(path.join(dir, `graph-${chain[0]}.graph`)));
  const top = parseCommitGraph(fs.readFileSync(path.join(dir, `graph-${chain[1]}.graph`)));
  assert.equal(top.baseCount, 1);
  assert.deepEqual(top.baseGraphs, [chain[0]]);
  assert.equal(top.oids.length, 2);
  // the first new commit's parent is in the base graph
  const first = git(['rev-parse', 'HEAD~1']);
  const i = top.oids.indexOf(first);
  const [p] = parentPositions(top, i);
  assert.ok(p < base.oids.length);
  assert.equal(base.oids[p], git(['rev-parse', 'HEAD~2']));
  assert.match(formatCommitGraph(top, { baseOids: base.oids }), new RegExp(`${git(['rev-parse', 'HEAD~2'])} \\(in a base graph\\)`));
  assert.match(formatCommitGraph(top), /the base graphs were not read/);
});

test('multi-pack-index matches the .idx files of every pack', () => {
  // three disjoint packs
  git(['repack', '-q', '-d']);
  commit('pack-2');
  git(['repack', '-q', '-d']);
  commit('pack-3');
  git(['repack', '-q', '-d']);
  git(['multi-pack-index', 'write', '--bitmap']);
  git(['multi-pack-index', 'verify']);
  const packDir = path.join(gitDir, 'objects', 'pack');
  const m = parseMultiPackIndex(fs.readFileSync(path.join(packDir, 'multi-pack-index')));
  assert.equal(m.checksumOk, true);
  assert.deepEqual(m.warnings, []);
  const idxNames = fs.readdirSync(packDir).filter((n) => n.endsWith('.idx')).sort();
  assert.ok(idxNames.length >= 3);
  assert.deepEqual(m.packNames.map((p) => p.name), idxNames);
  const expected = new Map<string, string>();
  idxNames.forEach((name, id) => {
    for (const line of git(['show-index'], fs.readFileSync(path.join(packDir, name))).split('\n')) {
      const [off, oid] = line.split(' ');
      expected.set(oid, `${id} ${off}`);
    }
  });
  assert.equal(m.objects.length, expected.size);
  for (const o of m.objects) {
    assert.equal(`${o.packId} ${o.offset}`, expected.get(o.oid), o.oid);
  }
  assert.ok(m.reverseIndex && m.reverseIndex.length === m.objects.length, 'RIDX expected with --bitmap');
  // RIDX lists objects in pseudo-pack order: the preferred pack first, then the other packs by
  // pack id, by offset inside each pack. Which pack git prefers depends on its version.
  const keys = m.reverseIndex!.map((p) => [m.objects[p].packId, m.objects[p].offset]);
  const preferred = keys[0][0];
  const rank = (id: number) => (id === preferred ? -1 : id);
  for (let k = 1; k < keys.length; k++) {
    const [a, b] = [keys[k - 1], keys[k]];
    assert.ok(rank(a[0]) < rank(b[0]) || (a[0] === b[0] && a[1] < b[1]), `RIDX row ${k}`);
  }
  const text = formatMultiPackIndex(m);
  assert.match(text, /PART 1  SUMMARY/);
  assert.match(text, /## Chunk PNAM/);
  assert.match(text, /## Chunk OOFF/);
  assert.match(text, /## Chunk RIDX/);
  assert.match(text, /result       OK/);
});

test('chunk table: bad terminator and ranges are reported', () => {
  const b = Buffer.alloc(36);
  b.write('ABCD', 0, 'latin1');
  b.writeBigUInt64BE(100n, 4);
  b.write('XXXX', 12, 'latin1');
  b.writeBigUInt64BE(50n, 16);
  const t = parseChunkTable(b, 0, 1);
  assert.equal(t.chunks[0].id, 'ABCD');
  assert.ok(t.warnings.some((w) => /terminating/.test(w)));
  assert.ok(t.warnings.some((w) => /invalid range/.test(w)));
});

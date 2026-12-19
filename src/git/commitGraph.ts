// Decode commit-graph files (.git/objects/info/commit-graph and the split chain files
// .git/objects/info/commit-graphs/graph-*.graph), keeping the offset of every field, and render
// them as text without hiding or changing any value. No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitformat-commit-graph

import { T, tr } from './i18n';
import { createHash } from 'crypto';
import { Chunk, ChunkTable, findChunk, parseChunkTable } from './chunkFile';
import { hex, hexdumpLines } from './looseObjectFile';

export const GRAPH_PARENT_NONE = 0x70000000;
const EXTRA_EDGES = 0x80000000;
const LAST_EDGE = 0x80000000;

export interface GraphCommit {
  /** Offset of this commit's row in CDAT. */
  offset: number;
  tree: string;
  parent1: number;
  parent2: number;
  /** The two 4-byte words holding the topological level and commit time. */
  word1: number;
  word2: number;
  /** Topological level ("generation number v1"), top 30 bits of word1. */
  topoLevel: number;
  /** Commit time in seconds (34 bits: low 2 bits of word1, then word2). */
  commitTime: number;
}

export interface CommitGraph {
  /** The whole file (used to show chunks this viewer does not know). */
  raw: Buffer;
  fileSize: number;
  signature: string;
  version: number;
  hashVersion: number;
  hashLength: number;
  chunkCount: number;
  baseCount: number;
  table: ChunkTable;
  fanout?: number[];
  oids: string[];
  commits: GraphCommit[];
  /** GDA2: raw 4-byte corrected commit date offsets (MSB set = index into GDO2). */
  generationData?: number[];
  /** GDO2: 8-byte overflow values. */
  generationOverflow?: number[];
  /** EDGE: raw 4-byte values. */
  edges?: number[];
  /** BIDX: cumulative end offset of each commit's Bloom filter in BDAT's data. */
  bloomIndex?: number[];
  bloomHeader?: { hashVersion: number; numHashes: number; bitsPerEntry: number };
  /** BDAT data (after its 12-byte header). */
  bloomData?: Buffer;
  bloomDataOffset?: number;
  /** BASE: checksums of the base graphs this file builds on (split commit-graph chains). */
  baseGraphs: string[];
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  warnings: string[];
}

export class CommitGraphParseError extends Error {}

export function parseCommitGraph(buf: Buffer): CommitGraph {
  if (buf.length < 8) {
    throw new CommitGraphParseError(`file is too short (${buf.length} bytes)`);
  }
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'CGPH') {
    throw new CommitGraphParseError(`not a commit-graph: signature is "${signature}", expected "CGPH"`);
  }
  const version = buf[4];
  const hashVersion = buf[5];
  const hashLength = hashVersion === 2 ? 32 : 20;
  const chunkCount = buf[6];
  const baseCount = buf[7];
  const table = parseChunkTable(buf, 8, chunkCount);
  const warnings = [...table.warnings];
  if (version !== 1) {
    warnings.push(T`unknown commit-graph version ${version}`);
  }
  const g: CommitGraph = {
    raw: buf, fileSize: buf.length, signature, version, hashVersion, hashLength, chunkCount, baseCount, table,
    oids: [], commits: [], baseGraphs: [],
    checksum: '', checksumOffset: buf.length - hashLength, computedChecksum: '', checksumOk: false, warnings,
  };
  const data = (c: Chunk) => buf.subarray(c.offset, c.offset + c.length);

  const oidf = findChunk(table, 'OIDF');
  if (oidf && oidf.length >= 1024) {
    g.fanout = [];
    for (let i = 0; i < 256; i++) {
      g.fanout.push(buf.readUInt32BE(oidf.offset + i * 4));
    }
  }
  const oidl = findChunk(table, 'OIDL');
  const n = oidl ? Math.floor(oidl.length / hashLength) : 0;
  if (oidl) {
    for (let i = 0; i < n; i++) {
      g.oids.push(buf.toString('hex', oidl.offset + i * hashLength, oidl.offset + (i + 1) * hashLength));
    }
  } else {
    warnings.push(T`required chunk OIDL is missing`);
  }
  if (g.fanout && g.fanout[255] !== n) {
    warnings.push(T`fanout says ${g.fanout[255]} commits, OIDL holds ${n}`);
  }

  const cdat = findChunk(table, 'CDAT');
  if (cdat) {
    const rec = hashLength + 16;
    if (cdat.length !== n * rec) {
      warnings.push(T`CDAT is ${cdat.length} bytes, expected ${n} × ${rec}`);
    }
    for (let i = 0; i < Math.floor(cdat.length / rec); i++) {
      const p = cdat.offset + i * rec;
      const word1 = buf.readUInt32BE(p + hashLength + 8);
      const word2 = buf.readUInt32BE(p + hashLength + 12);
      g.commits.push({
        offset: p,
        tree: buf.toString('hex', p, p + hashLength),
        parent1: buf.readUInt32BE(p + hashLength),
        parent2: buf.readUInt32BE(p + hashLength + 4),
        word1, word2,
        topoLevel: word1 >>> 2,
        commitTime: (word1 & 3) * 2 ** 32 + word2,
      });
    }
  } else {
    warnings.push(T`required chunk CDAT is missing`);
  }

  const gda = findChunk(table, 'GDA2') ?? findChunk(table, 'GDAT');
  if (gda) {
    g.generationData = [];
    for (let i = 0; i < Math.floor(gda.length / 4); i++) {
      g.generationData.push(buf.readUInt32BE(gda.offset + i * 4));
    }
  }
  const gdo = findChunk(table, 'GDO2') ?? findChunk(table, 'GDOV');
  if (gdo) {
    g.generationOverflow = [];
    for (let i = 0; i < Math.floor(gdo.length / 8); i++) {
      g.generationOverflow.push(Number(buf.readBigUInt64BE(gdo.offset + i * 8)));
    }
  }
  const edge = findChunk(table, 'EDGE');
  if (edge) {
    g.edges = [];
    for (let i = 0; i < Math.floor(edge.length / 4); i++) {
      g.edges.push(buf.readUInt32BE(edge.offset + i * 4));
    }
  }
  const bidx = findChunk(table, 'BIDX');
  if (bidx) {
    g.bloomIndex = [];
    for (let i = 0; i < Math.floor(bidx.length / 4); i++) {
      g.bloomIndex.push(buf.readUInt32BE(bidx.offset + i * 4));
    }
  }
  const bdat = findChunk(table, 'BDAT');
  if (bdat && bdat.length >= 12) {
    g.bloomHeader = {
      hashVersion: buf.readUInt32BE(bdat.offset),
      numHashes: buf.readUInt32BE(bdat.offset + 4),
      bitsPerEntry: buf.readUInt32BE(bdat.offset + 8),
    };
    g.bloomDataOffset = bdat.offset + 12;
    g.bloomData = data(bdat).subarray(12);
  }
  const base = findChunk(table, 'BASE');
  if (base) {
    for (let i = 0; i < Math.floor(base.length / hashLength); i++) {
      g.baseGraphs.push(buf.toString('hex', base.offset + i * hashLength, base.offset + (i + 1) * hashLength));
    }
  }
  if (g.baseGraphs.length !== baseCount) {
    warnings.push(T`header says ${baseCount} base graph(s), BASE lists ${g.baseGraphs.length}`);
  }

  if (table.endOffset !== g.checksumOffset) {
    warnings.push(T`chunks end at ${table.endOffset}, but the checksum starts at ${g.checksumOffset}`);
  }
  g.checksum = buf.toString('hex', g.checksumOffset);
  g.computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1').update(buf.subarray(0, g.checksumOffset)).digest('hex');
  g.checksumOk = g.checksum === g.computedChecksum;
  return g;
}

/** Corrected commit date of commit `i` (GDA2/GDO2), or undefined if the file has no generation data. */
export function correctedDate(g: CommitGraph, i: number): number | undefined {
  const raw = g.generationData?.[i];
  if (raw === undefined) {
    return undefined;
  }
  const off = raw & 0x80000000 ? g.generationOverflow?.[raw & 0x7fffffff] : raw;
  return off === undefined ? undefined : g.commits[i].commitTime + off;
}

/** Parent positions of commit `i` (positions count the base graphs' commits first). */
export function parentPositions(g: CommitGraph, i: number): number[] {
  const c = g.commits[i];
  const out: number[] = [];
  if (c.parent1 !== GRAPH_PARENT_NONE) {
    out.push(c.parent1);
  }
  if (c.parent2 === GRAPH_PARENT_NONE) {
    return out;
  }
  if (c.parent2 & EXTRA_EDGES) {
    for (let k = c.parent2 & 0x7fffffff; g.edges && k < g.edges.length; k++) {
      out.push(g.edges[k] & 0x7fffffff);
      if (g.edges[k] & LAST_EDGE) {
        break;
      }
    }
  } else {
    out.push(c.parent2);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text rendering

export interface FormatCommitGraphOptions {
  /** Commit ids of the base graphs, in chain order, so parent positions in them can be named. */
  baseOids?: string[];
  maxRows?: number;
}

const CHUNK_NAMES: Record<string, string> = {
  OIDF: 'OID fanout',
  OIDL: 'OID lookup (sorted commit ids)',
  CDAT: 'commit data',
  GDA2: 'generation data (corrected commit date offsets)',
  GDO2: 'generation data overflow',
  GDAT: 'generation data (old format)',
  GDOV: 'generation data overflow (old format)',
  EDGE: 'extra edges (octopus merges)',
  BIDX: 'Bloom filter index',
  BDAT: 'Bloom filter data (changed paths)',
  BASE: 'base graphs list',
};

function isoTime(sec: number): string {
  return new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
}

export function formatCommitGraph(g: CommitGraph, opts: FormatCommitGraphOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const n = g.commits.length;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const baseOids = opts.baseOids ?? [];
  const posName = (pos: number): string => {
    if (pos < baseOids.length) {
      return T`${baseOids[pos]} (in a base graph)`;
    }
    const local = pos - baseOids.length;
    if (local >= 0 && local < g.oids.length) {
      return g.oids[local];
    }
    return g.baseCount > 0 && !opts.baseOids ? T`(position ${pos}; the base graphs were not read)` : T`(position ${pos} out of range)`;
  };
  const parentText = (raw: number, second: boolean): string => {
    if (raw === GRAPH_PARENT_NONE) {
      return T`none`;
    }
    if (second && raw & EXTRA_EDGES) {
      return T`more than two parents: EDGE list from entry #${raw & 0x7fffffff}`;
    }
    return T`position ${raw} = ${posName(raw)}`;
  };
  const more = (shown: number, total: number) => {
    if (total > shown) {
      L.push(T`... (${total - shown} more rows not shown; this view prints at most ${max} rows per table)`);
    }
  };

  L.push(T`# Git commit-graph — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields`);
  L.push(T`# PART 1 joins the separate chunks of PART 2 into one row per commit; it adds nothing to the file.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer, one row per commit, sorted by id like the file)`);
  L.push(rule);
  L.push(T`version ${g.version}, ${g.hashLength === 32 ? T`SHA-256` : T`SHA-1`}, ${n} commits, ` +
    T`chunks [${g.table.chunks.map((c) => c.id).join(', ')}], ${g.baseCount} base graph(s), checksum ${g.checksumOk ? T`OK` : T`NOT OK`}`);
  for (const w of g.warnings) {
    L.push(T`WARNING      ${w}`);
  }
  L.push('');
  L.push(T`#   [n]  commit / tree / parents / topological level / commit time` +
    (g.generationData ? T` / corrected commit date` : ''));
  for (let i = 0; i < Math.min(n, max); i++) {
    const c = g.commits[i];
    L.push(`${`[${i}]`.padStart(7)}  ${g.oids[i] ?? '?'}`);
    L.push(T`         tree     ${c.tree}`);
    const parents = parentPositions(g, i);
    if (parents.length === 0) {
      L.push(T`         parents  (none: root commit)`);
    }
    parents.forEach((p, k) => L.push(`         ${k === 0 ? T`parents ` : '        '} ${posName(p)}`));
    const cd = correctedDate(g, i);
    L.push(T`         level ${c.topoLevel}, time ${c.commitTime} (${isoTime(c.commitTime)})` +
      (cd !== undefined ? T`, corrected date ${cd} (${isoTime(cd)})` : ''));
  }
  more(Math.min(n, max), n);
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  L.push(T`## Header  ${at(0)}, 8 bytes`);
  L.push(T`signature    ${g.signature}`);
  L.push(T`version      ${g.version}`);
  L.push(T`hash version ${g.hashVersion} (${g.hashVersion === 2 ? T`SHA-256` : g.hashVersion === 1 ? T`SHA-1` : T`unknown`})`);
  L.push(T`chunks       ${g.chunkCount}`);
  L.push(T`base graphs  ${g.baseCount}`);
  L.push('');
  L.push(T`## Chunk table  ${at(g.table.offset)}, ${g.table.rowCount} × 12 bytes  "<4-byte id><8-byte offset>"`);
  for (const c of g.table.chunks) {
    L.push(T`${at(c.rowOffset)}  ${c.id}  offset ${c.offset}  (${c.length} bytes${CHUNK_NAMES[c.id] ? `, ${tr(CHUNK_NAMES[c.id])}` : ''})`);
  }
  L.push(T`${at(g.table.terminatorRowOffset)}  (end) offset ${g.table.endOffset}`);
  L.push('');

  const edgeOwners = new Map<number, number>();
  g.commits.forEach((c, i) => {
    if (c.parent2 !== GRAPH_PARENT_NONE && c.parent2 & EXTRA_EDGES) {
      edgeOwners.set(c.parent2 & 0x7fffffff, i);
    }
  });

  for (const c of [...g.table.chunks].sort((a, b) => a.offset - b.offset)) {
    L.push(T`## Chunk ${c.id}${CHUNK_NAMES[c.id] ? ` — ${tr(CHUNK_NAMES[c.id])}` : ''}  ${at(c.offset)}, ${c.length} bytes`);
    switch (c.id) {
      case 'OIDF':
        if (g.fanout) {
          L.push(T`#   entry [xx] = number of commits whose id starts with a byte <= xx`);
          for (let row = 0; row < 256; row += 8) {
            const cells: string[] = [];
            for (let i = row; i < row + 8; i++) {
              cells.push(`[${i.toString(16).padStart(2, '0')}] ${String(g.fanout[i]).padStart(7)}`);
            }
            L.push(`${at(c.offset + row * 4)}  ${cells.join('  ')}`);
          }
        }
        break;
      case 'OIDL':
        for (let i = 0; i < Math.min(g.oids.length, max); i++) {
          L.push(`${at(c.offset + i * g.hashLength)}  [${i}] ${g.oids[i]}`);
        }
        more(Math.min(g.oids.length, max), g.oids.length);
        break;
      case 'CDAT':
        L.push(T`#   each row: <tree id> <parent 1: 4 bytes> <parent 2: 4 bytes> <level+time: 8 bytes>, ${g.hashLength + 16} bytes`);
        L.push(T`#   parent 0x70000000 = none; parent 2 with the top bit set = index into EDGE (octopus merge)`);
        L.push(T`#   level+time: top 30 bits = topological level, low 34 bits = commit time (seconds)`);
        for (let i = 0; i < Math.min(g.commits.length, max); i++) {
          const cm = g.commits[i];
          L.push(T`${at(cm.offset)}  [${i}] (commit ${g.oids[i] ?? '?'})`);
          L.push(T`    tree       ${cm.tree}`);
          L.push(T`    parent 1   ${hex(cm.parent1, 8)}  (${parentText(cm.parent1, false)})`);
          L.push(T`    parent 2   ${hex(cm.parent2, 8)}  (${parentText(cm.parent2, true)})`);
          L.push(T`    level+time ${hex(cm.word1, 8)} ${hex(cm.word2, 8)}  (level ${cm.topoLevel}, time ${cm.commitTime} = ${isoTime(cm.commitTime)})`);
        }
        more(Math.min(g.commits.length, max), g.commits.length);
        break;
      case 'GDA2':
      case 'GDAT':
        L.push(T`#   one 4-byte value per commit: corrected commit date - commit time; top bit set = index into the overflow chunk`);
        for (let i = 0; i < Math.min(g.generationData?.length ?? 0, max); i++) {
          const raw = g.generationData![i];
          const cd = correctedDate(g, i);
          L.push(`${at(c.offset + i * 4)}  [${i}] ${hex(raw, 8)}  (${raw & 0x80000000 ? T`overflow #${raw & 0x7fffffff}` : T`offset ${raw}`}` +
            `${cd !== undefined ? T`, corrected date ${cd}` : ''})`);
        }
        more(Math.min(g.generationData?.length ?? 0, max), g.generationData?.length ?? 0);
        break;
      case 'GDO2':
      case 'GDOV':
        (g.generationOverflow ?? []).forEach((v, i) => L.push(`${at(c.offset + i * 8)}  #${i} ${v}`));
        break;
      case 'EDGE':
        L.push(T`#   parents 3, 4, ... of octopus merges; the top bit marks the last parent of a commit`);
        (g.edges ?? []).forEach((v, i) => {
          const owner = edgeOwners.get(i);
          L.push(T`${at(c.offset + i * 4)}  #${i} ${hex(v, 8)}  (position ${v & 0x7fffffff} = ${posName(v & 0x7fffffff)}` +
            `${v & LAST_EDGE ? T`, last` : ''}${owner !== undefined ? T`; list of commit [${owner}]` : ''})`);
        });
        break;
      case 'BIDX':
        L.push(T`#   one 4-byte value per commit: end offset of its Bloom filter in BDAT's data (cumulative)`);
        for (let i = 0; i < Math.min(g.bloomIndex?.length ?? 0, max); i++) {
          const end = g.bloomIndex![i];
          const start = i === 0 ? 0 : g.bloomIndex![i - 1];
          L.push(T`${at(c.offset + i * 4)}  [${i}] ${end}  (filter is ${end - start} bytes)`);
        }
        more(Math.min(g.bloomIndex?.length ?? 0, max), g.bloomIndex?.length ?? 0);
        break;
      case 'BDAT':
        if (g.bloomHeader) {
          L.push(T`${at(c.offset)}  hash version   ${g.bloomHeader.hashVersion}`);
          L.push(T`${at(c.offset + 4)}  hash count     ${g.bloomHeader.numHashes}`);
          L.push(T`${at(c.offset + 8)}  bits per entry ${g.bloomHeader.bitsPerEntry}`);
          L.push(T`${at(g.bloomDataOffset!)}  filters (${g.bloomData!.length} bytes), one per commit in id order:`);
          if (g.bloomIndex) {
            for (let i = 0; i < Math.min(g.bloomIndex.length, max); i++) {
              const start = i === 0 ? 0 : g.bloomIndex[i - 1];
              const f = g.bloomData!.subarray(start, g.bloomIndex[i]);
              const shown = [...f.subarray(0, 32)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
              L.push(T`${at(g.bloomDataOffset! + start)}  [${i}] ${f.length} bytes  ${shown}${f.length > 32 ? ' ...' : ''}` +
                `${f.length === 1 && f[0] === 0xff ? T`  (all bits set: too many changes to filter)` : ''}` +
                `${f.length === 0 ? T`  (empty: no changed paths)` : ''}`);
            }
            more(Math.min(g.bloomIndex.length, max), g.bloomIndex.length);
          } else {
            L.push(...hexdumpLines(g.bloomData!, g.bloomDataOffset!, '    ', 64 * 1024));
          }
        }
        break;
      case 'BASE':
        L.push(T`#   checksums of the base graphs (files objects/info/commit-graphs/graph-<checksum>.graph)`);
        g.baseGraphs.forEach((b, i) => L.push(`${at(c.offset + i * g.hashLength)}  #${i} ${b}`));
        break;
      default:
        L.push(T`(chunk not known to this viewer: raw bytes)`);
        L.push(...hexdumpLines(g.raw.subarray(c.offset, c.offset + c.length), c.offset, '    ', 64 * 1024));
    }
    L.push('');
  }

  L.push(T`## Checksum  ${at(g.checksumOffset)}, ${g.hashLength} bytes`);
  L.push(T`stored       ${g.checksum}`);
  L.push(T`computed     ${g.computedChecksum}  (${g.hashLength === 32 ? T`SHA-256` : T`SHA-1`} of all preceding bytes)`);
  L.push(T`result       ${g.checksumOk ? T`OK` : T`MISMATCH`}`);
  L.push('');
  return L.join('\n');
}

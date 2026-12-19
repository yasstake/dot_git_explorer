// Decode reachability bitmap files (.git/objects/pack/pack-*.bitmap and multi-pack-index-*.bitmap)
// and render them as text without hiding or changing any value. No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/bitmap-format

import { createHash } from 'crypto';
import { bitCount, Ewah, parseEwah, setBits, xorBits } from './ewah';
import { hex, hexdumpLines } from './looseObjectFile';

export const BITMAP_OPTIONS: Record<number, string> = {
  0x1: 'FULL_DAG',
  0x4: 'HASH_CACHE',
  0x10: 'LOOKUP_TABLE',
  0x20: 'PSEUDO_MERGES',
};

export interface BitmapEntry {
  offset: number;
  /** Position of the commit in the .idx (or MIDX) id order. */
  objectPos: number;
  xorOffset: number;
  flags: number;
  bitmap: Ewah;
}

export interface LookupRow {
  offset: number;
  commitPos: number;
  entryOffset: number;
  /** Row index of the XOR base, 0xffffffff = none. */
  xorRow: number;
}

export interface BitmapFile {
  raw: Buffer;
  fileSize: number;
  signature: string;
  version: number;
  options: number;
  entryCount: number;
  hashLength: number;
  packChecksum: string;
  /** commits, trees, blobs, tags */
  typeBitmaps: Ewah[];
  entries: BitmapEntry[];
  entriesEnd: number;
  /** Bytes between the entries and the lookup table / hash cache (pseudo-merges or unknown data). */
  extraOffset: number;
  extraLength: number;
  lookupTable?: LookupRow[];
  lookupOffset?: number;
  hashCache?: number[];
  hashCacheOffset?: number;
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  warnings: string[];
}

export class BitmapParseError extends Error {}

/**
 * @param objectCount number of objects in the pack/MIDX (from the .idx); needed to place the
 * hash cache when the file also has pseudo-merges. Inferred otherwise.
 */
export function parseBitmap(buf: Buffer, hashLength = 20, objectCount?: number): BitmapFile {
  if (buf.length < 12 + hashLength) {
    throw new BitmapParseError(`file is too short (${buf.length} bytes)`);
  }
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'BITM') {
    throw new BitmapParseError(`not a bitmap file: signature is "${signature}", expected "BITM"`);
  }
  const version = buf.readUInt16BE(4);
  const options = buf.readUInt16BE(6);
  const entryCount = buf.readUInt32BE(8);
  const warnings: string[] = [];
  if (version !== 1) {
    warnings.push(`unknown bitmap version ${version}`);
  }
  let pos = 12 + hashLength;
  const typeBitmaps: Ewah[] = [];
  for (let i = 0; i < 4; i++) {
    const e = parseEwah(buf, pos);
    typeBitmaps.push(e);
    warnings.push(...e.warnings.map((w) => `type bitmap ${i}: ${w}`));
    pos += e.length;
  }
  const entries: BitmapEntry[] = [];
  for (let i = 0; i < entryCount; i++) {
    if (pos + 6 > buf.length) {
      throw new BitmapParseError(`entry ${i} at offset ${pos} is past the end of the file`);
    }
    const bitmap = parseEwah(buf, pos + 6);
    warnings.push(...bitmap.warnings.map((w) => `entry ${i}: ${w}`));
    entries.push({ offset: pos, objectPos: buf.readUInt32BE(pos), xorOffset: buf[pos + 4], flags: buf[pos + 5], bitmap });
    pos += 6 + bitmap.length;
  }
  const entriesEnd = pos;
  const checksumOffset = buf.length - hashLength;
  let tail = checksumOffset;
  let hashCacheOffset: number | undefined;
  let hashCache: number[] | undefined;
  const lookupBytes = options & 0x10 ? entryCount * 16 : 0;
  if (options & 0x4) {
    const n = objectCount ?? (options & 0x20 ? undefined : (checksumOffset - entriesEnd - lookupBytes) / 4);
    if (n === undefined || !Number.isInteger(n) || n < 0) {
      warnings.push('cannot place the hash cache (object count unknown); it is shown with the unknown bytes');
    } else {
      hashCacheOffset = checksumOffset - n * 4;
      hashCache = [];
      for (let i = 0; i < n; i++) {
        hashCache.push(buf.readUInt32BE(hashCacheOffset + i * 4));
      }
      tail = hashCacheOffset;
    }
  }
  let lookupTable: LookupRow[] | undefined;
  let lookupOffset: number | undefined;
  if (options & 0x10 && tail - lookupBytes >= entriesEnd) {
    lookupOffset = tail - lookupBytes;
    lookupTable = [];
    for (let i = 0; i < entryCount; i++) {
      const p = lookupOffset + i * 16;
      lookupTable.push({ offset: p, commitPos: buf.readUInt32BE(p), entryOffset: Number(buf.readBigUInt64BE(p + 4)), xorRow: buf.readUInt32BE(p + 12) });
    }
    tail = lookupOffset;
    const entryOffsets = new Set(entries.map((e) => e.offset));
    if (lookupTable.some((r) => !entryOffsets.has(r.entryOffset))) {
      warnings.push('lookup table points at offsets where no entry starts');
    }
  }
  if (tail < entriesEnd) {
    warnings.push('optional sections overlap the entries');
  }
  const checksum = buf.toString('hex', checksumOffset);
  const computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1').update(buf.subarray(0, checksumOffset)).digest('hex');
  return {
    raw: buf, fileSize: buf.length, signature, version, options, entryCount, hashLength,
    packChecksum: buf.toString('hex', 12, 12 + hashLength),
    typeBitmaps, entries, entriesEnd,
    extraOffset: entriesEnd, extraLength: Math.max(0, tail - entriesEnd),
    lookupTable, lookupOffset, hashCache, hashCacheOffset,
    checksum, checksumOffset, computedChecksum, checksumOk: checksum === computedChecksum, warnings,
  };
}

/** Bits of entry `i` after undoing the XOR chain (bit k = k-th object in pack order is reachable). */
export function resolveEntry(b: BitmapFile, i: number): Uint8Array {
  let bits = b.entries[i].bitmap.bits;
  let j = i;
  for (let guard = 0; b.entries[j].xorOffset && guard < 10000; guard++) {
    j -= b.entries[j].xorOffset;
    if (j < 0) {
      break;
    }
    bits = xorBits(bits, b.entries[j].bitmap.bits);
  }
  return bits;
}

// ---------------------------------------------------------------------------
// Text rendering

export interface FormatBitmapOptions {
  /** Object ids in .idx/MIDX id order (entries' objectPos indexes this). */
  oids?: string[];
  /** Object ids in pack order (bit k indexes this). */
  packOrderOids?: string[];
  maxRows?: number;
  /** Max reachable objects listed per entry in PART 3. */
  maxListed?: number;
}

const TYPE_NAMES = ['commits', 'trees', 'blobs', 'tags'];

function ewahLines(e: Ewah, prefix: string, maxRuns: number): string[] {
  const L: string[] = [];
  L.push(`${prefix}bit size ${e.bitSize}, ${e.wordCount} word(s), last RLW at word ${e.rlwPosition}, ${bitCount(e.bits)} bit(s) set`);
  const wordAt = (w: number) => `@${hex(e.offset + 8 + w * 8, 8)}`;
  e.runs.slice(0, maxRuns).forEach((r) => {
    L.push(`${prefix}${wordAt(r.wordIndex)}  RLW  running bit ${r.runningBit} × ${r.runLength} word(s), then ${r.literalCount} literal word(s)`);
    r.literals.forEach((lit, k) => L.push(`${prefix}${wordAt(r.wordIndex + 1 + k)}  literal ${lit.toString(16).padStart(16, '0')}`));
  });
  if (e.runs.length > maxRuns) {
    L.push(`${prefix}... (${e.runs.length - maxRuns} more run(s) not shown)`);
  }
  return L;
}

export function formatBitmap(b: BitmapFile, opts: FormatBitmapOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const maxListed = opts.maxListed ?? 200;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const flagNames = Object.entries(BITMAP_OPTIONS).filter(([k]) => b.options & Number(k)).map(([, v]) => v);
  const nameOf = (pos: number) => opts.oids?.[pos] ?? `position ${pos}`;
  const resolved = b.entries.map((_, i) => resolveEntry(b, i));

  L.push('# Git reachability bitmap (.bitmap) — decoded view');
  L.push('# This view has three parts:');
  L.push('#   PART 1  SUMMARY      counts and one row per bitmapped commit (made by this viewer)');
  L.push('#   PART 2  FILE LAYOUT  every byte region of the file, in file order (EWAH words as stored)');
  L.push('#   PART 3  REACHABLE    objects reachable from each commit, computed by this viewer by decoding');
  L.push('#                        the bitmaps and undoing their XOR chains (NOT stored in this form)');
  L.push('# Bit k in every bitmap = the k-th object of the pack in pack (offset) order.');
  L.push('');

  L.push(rule);
  L.push('PART 1  SUMMARY  (made by this viewer)');
  L.push(rule);
  L.push(`version ${b.version}, options [${flagNames.join(', ')}], ${b.entryCount} bitmapped commit(s), checksum ${b.checksumOk ? 'OK' : 'NOT OK'}`);
  L.push(`objects by type: ${b.typeBitmaps.map((t, i) => `${TYPE_NAMES[i]} ${bitCount(t.bits)}`).join(', ')}`);
  if (!opts.oids) {
    L.push('(the matching .idx / multi-pack-index was not found, so positions are not named)');
  }
  for (const w of b.warnings) {
    L.push(`WARNING      ${w}`);
  }
  L.push('');
  L.push('#   [n]  commit  (reachable objects, stored as XOR with entry n-k)');
  b.entries.slice(0, max).forEach((e, i) => {
    L.push(`${`[${i}]`.padStart(7)}  ${nameOf(e.objectPos)}  (${bitCount(resolved[i])} objects${e.xorOffset ? `, XOR with [${i - e.xorOffset}]` : ''})`);
  });
  L.push('');
  L.push('');

  L.push(rule);
  L.push('PART 2  FILE LAYOUT  (everything stored in the file, in byte order)');
  L.push('#   @0x... = byte offset from the start of the file');
  L.push('#   EWAH bitmap = <bit size: 4> <word count: 4> <64-bit words> <last RLW position: 4>');
  L.push('#   RLW (run-length word) = running bit, run length in words, number of literal words after it');
  L.push(rule);
  L.push('');
  L.push(`## Header  ${at(0)}, ${12 + b.hashLength} bytes`);
  L.push(`signature    ${b.signature}`);
  L.push(`version      ${b.version}`);
  L.push(`options      ${hex(b.options, 4)}  (${flagNames.join(', ') || 'none'})`);
  L.push(`entries      ${b.entryCount}`);
  L.push(`pack checksum ${b.packChecksum}`);
  L.push('');
  b.typeBitmaps.forEach((t, i) => {
    L.push(`## Type bitmap: ${TYPE_NAMES[i]}  ${at(t.offset)}, ${t.length} bytes`);
    L.push(...ewahLines(t, '', max));
    L.push('');
  });
  L.push(`## Entries (${b.entries.length})`);
  b.entries.slice(0, max).forEach((e, i) => {
    L.push(`### [${i}]  ${at(e.offset)}, ${6 + e.bitmap.length} bytes`);
    L.push(`object pos   ${e.objectPos}  (${nameOf(e.objectPos)})`);
    L.push(`xor offset   ${e.xorOffset}${e.xorOffset ? `  (stored as XOR with entry [${i - e.xorOffset}])` : '  (stored as is)'}`);
    L.push(`flags        ${hex(e.flags, 2)}${e.flags & 1 ? '  (REUSE)' : ''}`);
    L.push(`bitmap       ${at(e.bitmap.offset)}, ${e.bitmap.length} bytes`);
    L.push(...ewahLines(e.bitmap, '  ', 64));
    L.push('');
  });
  if (b.extraLength) {
    L.push(`## ${b.options & 0x20 ? 'Pseudo-merge data (not decoded by this viewer)' : 'Unknown data'}  ${at(b.extraOffset)}, ${b.extraLength} bytes`);
    L.push(...hexdumpLines(b.raw.subarray(b.extraOffset, b.extraOffset + b.extraLength), b.extraOffset, '    ', 64 * 1024));
    L.push('');
  }
  if (b.lookupTable) {
    L.push(`## Lookup table  ${at(b.lookupOffset!)}, ${b.lookupTable.length} × 16 bytes  "<commit pos: 4> <entry offset: 8> <xor row: 4>"`);
    b.lookupTable.forEach((r, i) =>
      L.push(`${at(r.offset)}  #${i} commit ${r.commitPos} (${nameOf(r.commitPos)})  entry ${at(r.entryOffset)}  xor row ${r.xorRow === 0xffffffff ? 'none' : r.xorRow}`));
    L.push('');
  }
  if (b.hashCache) {
    L.push(`## Name-hash cache  ${at(b.hashCacheOffset!)}, ${b.hashCache.length} × 4 bytes  (one per object in .idx order; hash of the path it was packed under)`);
    b.hashCache.slice(0, max).forEach((h, i) => L.push(`${at(b.hashCacheOffset! + i * 4)}  [${i}] ${hex(h, 8)}  (${nameOf(i)})`));
    if (b.hashCache.length > max) {
      L.push(`... (${b.hashCache.length - max} more rows not shown)`);
    }
    L.push('');
  }
  L.push(`## Checksum  ${at(b.checksumOffset)}, ${b.hashLength} bytes`);
  L.push(`stored       ${b.checksum}`);
  L.push(`computed     ${b.computedChecksum}  (${b.hashLength === 32 ? 'SHA-256' : 'SHA-1'} of all preceding bytes)`);
  L.push(`result       ${b.checksumOk ? 'OK' : 'MISMATCH'}`);
  L.push('');
  L.push('');

  L.push(rule);
  L.push('PART 3  REACHABLE OBJECTS  (computed by this viewer — NOT stored in this form)');
  L.push(rule);
  L.push('');
  b.entries.slice(0, max).forEach((e, i) => {
    const bits = setBits(resolved[i]);
    L.push(`### [${i}] ${nameOf(e.objectPos)}: ${bits.length} reachable object(s)`);
    for (const k of bits.slice(0, maxListed)) {
      L.push(`    bit ${String(k).padStart(6)}  ${opts.packOrderOids?.[k] ?? ''}`);
    }
    if (bits.length > maxListed) {
      L.push(`    ... (${bits.length - maxListed} more)`);
    }
    L.push('');
  });
  return L.join('\n');
}

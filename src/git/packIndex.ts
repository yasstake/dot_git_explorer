// Decode a pack index file (.git/objects/pack/pack-*.idx), versions 1 and 2, keeping the
// byte offset of every table, and render it as text without hiding or changing any value.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitformat-pack

import { T } from './i18n';
import { createHash } from 'crypto';
import { hex } from './looseObjectFile';

export interface PackIndex {
  fileSize: number;
  version: 1 | 2;
  hashLength: number;
  /** fanout[i] = number of objects whose first byte is <= i. */
  fanout: number[];
  fanoutOffset: number;
  objectCount: number;
  /** Sorted object ids. */
  oids: string[];
  oidsOffset: number;
  /** v2 only: CRC-32 of each packed entry (header + compressed data). */
  crcs?: number[];
  crcsOffset?: number;
  /** Offset of each object in the .pack file (large offsets already resolved). */
  packOffsets: number[];
  /** v2: raw 4-byte values of the offset table (MSB set = index into the large offset table). */
  rawOffsets?: number[];
  offsetsOffset: number;
  /** v2: 8-byte offsets for packs larger than 2 GiB. */
  largeOffsets: number[];
  largeOffsetsOffset?: number;
  /** v1: offset of the interleaved "<4-byte offset><oid>" table (same as oidsOffset). */
  packChecksum: string;
  packChecksumOffset: number;
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  /** Problems found while reading (fanout not monotonic, oids not sorted, ...). */
  warnings: string[];
}

export class PackIndexParseError extends Error {}

const V2_MAGIC = 0xff744f63; // "\377tOc"

function need(buf: Buffer, pos: number, n: number, what: string): void {
  if (pos + n > buf.length) {
    throw new PackIndexParseError(`unexpected end of file while reading ${what} at offset ${pos}`);
  }
}

export function parsePackIndex(buf: Buffer, hashLength = 20): PackIndex {
  need(buf, 0, 8, 'header');
  const isV2 = buf.readUInt32BE(0) === V2_MAGIC;
  if (isV2 && buf.readUInt32BE(4) !== 2) {
    throw new PackIndexParseError(`unsupported pack index version ${buf.readUInt32BE(4)}`);
  }
  const fanoutOffset = isV2 ? 8 : 0;
  need(buf, fanoutOffset, 1024, 'fanout table');
  const fanout: number[] = [];
  for (let i = 0; i < 256; i++) {
    fanout.push(buf.readUInt32BE(fanoutOffset + i * 4));
  }
  const n = fanout[255];
  const warnings: string[] = [];
  for (let i = 1; i < 256; i++) {
    if (fanout[i] < fanout[i - 1]) {
      warnings.push(T`fanout[${hex(i, 2)}] = ${fanout[i]} is smaller than fanout[${hex(i - 1, 2)}] = ${fanout[i - 1]}`);
      break;
    }
  }

  const oids: string[] = [];
  const packOffsets: number[] = [];
  let pos = fanoutOffset + 1024;
  const oidsOffset = pos;
  let crcs: number[] | undefined;
  let crcsOffset: number | undefined;
  let rawOffsets: number[] | undefined;
  let offsetsOffset: number;
  const largeOffsets: number[] = [];
  let largeOffsetsOffset: number | undefined;

  if (isV2) {
    need(buf, pos, n * (hashLength + 8), 'object tables');
    for (let i = 0; i < n; i++) {
      oids.push(buf.toString('hex', pos, pos + hashLength));
      pos += hashLength;
    }
    crcsOffset = pos;
    crcs = [];
    for (let i = 0; i < n; i++) {
      crcs.push(buf.readUInt32BE(pos));
      pos += 4;
    }
    offsetsOffset = pos;
    rawOffsets = [];
    let largeCount = 0;
    for (let i = 0; i < n; i++) {
      const v = buf.readUInt32BE(pos);
      rawOffsets.push(v);
      if (v & 0x80000000) {
        largeCount = Math.max(largeCount, (v & 0x7fffffff) + 1);
      }
      pos += 4;
    }
    largeOffsetsOffset = pos;
    need(buf, pos, largeCount * 8, 'large offset table');
    for (let i = 0; i < largeCount; i++) {
      largeOffsets.push(Number(buf.readBigUInt64BE(pos)));
      pos += 8;
    }
    for (const v of rawOffsets) {
      packOffsets.push(v & 0x80000000 ? largeOffsets[v & 0x7fffffff] : v);
    }
  } else {
    offsetsOffset = pos;
    need(buf, pos, n * (4 + hashLength), 'object table');
    for (let i = 0; i < n; i++) {
      packOffsets.push(buf.readUInt32BE(pos));
      oids.push(buf.toString('hex', pos + 4, pos + 4 + hashLength));
      pos += 4 + hashLength;
    }
  }
  for (let i = 1; i < n; i++) {
    if (oids[i] <= oids[i - 1]) {
      warnings.push(T`object ids are not strictly sorted at position ${i}`);
      break;
    }
  }

  need(buf, pos, hashLength * 2, 'trailing checksums');
  const packChecksumOffset = pos;
  const packChecksum = buf.toString('hex', pos, pos + hashLength);
  pos += hashLength;
  const checksumOffset = pos;
  const checksum = buf.toString('hex', pos, pos + hashLength);
  pos += hashLength;
  if (pos !== buf.length) {
    warnings.push(T`${buf.length - pos} unexpected byte(s) after the index checksum`);
  }
  const computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1')
    .update(buf.subarray(0, checksumOffset)).digest('hex');

  return {
    fileSize: buf.length,
    version: isV2 ? 2 : 1,
    hashLength,
    fanout,
    fanoutOffset,
    objectCount: n,
    oids,
    oidsOffset,
    crcs,
    crcsOffset,
    packOffsets,
    rawOffsets,
    offsetsOffset,
    largeOffsets,
    largeOffsetsOffset,
    packChecksum,
    packChecksumOffset,
    checksum,
    checksumOffset,
    computedChecksum,
    checksumOk: checksum === computedChecksum,
    warnings,
  };
}

/** Binary search for an object id; returns its position in the index or -1. */
export function findInIndex(idx: PackIndex, oid: string): number {
  const first = parseInt(oid.slice(0, 2), 16);
  let lo = first === 0 ? 0 : idx.fanout[first - 1];
  let hi = idx.fanout[first] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = idx.oids[mid];
    if (c === oid) {
      return mid;
    }
    if (c < oid) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Text rendering

export interface FormatPackIndexOptions {
  /** Max rows printed per table (the rest is summarised). Default 20000. */
  maxRows?: number;
}

export function formatPackIndex(idx: PackIndex, opts: FormatPackIndexOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const n = idx.objectCount;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const more = (shown: number) => {
    if (n > shown) {
      L.push(T`... (${n - shown} more rows not shown; this view prints at most ${max} rows per table)`);
    }
  };

  L.push(T`# Git pack index (.idx) — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields`);
  L.push(T`# PART 1 joins the separate tables of PART 2 into one row per object; it adds nothing to the file.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer, one row per object; sorted by object id like the file)`);
  L.push(rule);
  L.push(T`version ${idx.version}, ${n} objects, ${idx.largeOffsets.length} large offset(s), ` +
    T`index checksum ${idx.checksumOk ? T`OK` : T`NOT OK`}`);
  L.push(T`pack file checksum (must equal the last ${idx.hashLength} bytes of the .pack): ${idx.packChecksum}`);
  for (const w of idx.warnings) {
    L.push(T`WARNING      ${w}`);
  }
  L.push('');
  L.push(T`#     [n]  object${' '.repeat(idx.hashLength * 2 - 6)}  offset in .pack${idx.crcs ? T`  crc32` : ''}`);
  for (let i = 0; i < Math.min(n, max); i++) {
    L.push(`${`[${i}]`.padStart(9)}  ${idx.oids[i]}  ${String(idx.packOffsets[i]).padStart(14)}` +
      (idx.crcs ? `  ${hex(idx.crcs[i], 8)}` : ''));
  }
  more(Math.min(n, max));
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  let sec = 1;
  if (idx.version === 2) {
    L.push(T`## ${sec++}. Header  ${at(0)}, 8 bytes`);
    L.push(T`magic        ff 74 4f 63  ("\\377tOc")`);
    L.push(T`version      2`);
    L.push('');
  } else {
    L.push(T`(version 1: no header; the file starts with the fanout table)`);
    L.push('');
  }

  L.push(T`## ${sec++}. Fanout table  ${at(idx.fanoutOffset)}, 256 × 4 bytes`);
  L.push(T`#   entry [xx] = number of objects whose id starts with a byte <= xx`);
  for (let row = 0; row < 256; row += 8) {
    const cells: string[] = [];
    for (let i = row; i < row + 8; i++) {
      cells.push(`[${i.toString(16).padStart(2, '0')}] ${String(idx.fanout[i]).padStart(7)}`);
    }
    L.push(`${at(idx.fanoutOffset + row * 4)}  ${cells.join('  ')}`);
  }
  L.push('');

  if (idx.version === 2) {
    L.push(T`## ${sec++}. Object ids  ${at(idx.oidsOffset)}, ${n} × ${idx.hashLength} bytes  (sorted)`);
    for (let i = 0; i < Math.min(n, max); i++) {
      L.push(`${at(idx.oidsOffset + i * idx.hashLength)}  [${i}] ${idx.oids[i]}`);
    }
    more(Math.min(n, max));
    L.push('');
    L.push(T`## ${sec++}. CRC-32 of each packed entry  ${at(idx.crcsOffset!)}, ${n} × 4 bytes  (same order as the ids)`);
    for (let i = 0; i < Math.min(n, max); i++) {
      L.push(`${at(idx.crcsOffset! + i * 4)}  [${i}] ${hex(idx.crcs![i], 8)}`);
    }
    more(Math.min(n, max));
    L.push('');
    L.push(T`## ${sec++}. Offsets into the .pack  ${at(idx.offsetsOffset)}, ${n} × 4 bytes  (same order as the ids)`);
    L.push(T`#   if the top bit is set, the low 31 bits index the large offset table`);
    for (let i = 0; i < Math.min(n, max); i++) {
      const v = idx.rawOffsets![i];
      L.push(`${at(idx.offsetsOffset + i * 4)}  [${i}] ${hex(v, 8)}` +
        (v & 0x80000000 ? T`  (large offset #${v & 0x7fffffff} = ${idx.packOffsets[i]})` : `  (${v})`));
    }
    more(Math.min(n, max));
    L.push('');
    L.push(T`## ${sec++}. Large offsets  ${at(idx.largeOffsetsOffset!)}, ${idx.largeOffsets.length} × 8 bytes`);
    if (idx.largeOffsets.length === 0) {
      L.push(T`(empty: the pack is smaller than 2 GiB)`);
    }
    idx.largeOffsets.forEach((v, i) => L.push(`${at(idx.largeOffsetsOffset! + i * 8)}  #${i} ${v}`));
    L.push('');
  } else {
    const rec = 4 + idx.hashLength;
    L.push(T`## ${sec++}. Objects  ${at(idx.offsetsOffset)}, ${n} × ${rec} bytes  "<4-byte offset in .pack><object id>"`);
    for (let i = 0; i < Math.min(n, max); i++) {
      L.push(T`${at(idx.offsetsOffset + i * rec)}  [${i}] offset ${String(idx.packOffsets[i]).padStart(10)}  ${idx.oids[i]}`);
    }
    more(Math.min(n, max));
    L.push('');
  }

  L.push(T`## ${sec++}. Pack checksum  ${at(idx.packChecksumOffset)}, ${idx.hashLength} bytes`);
  L.push(T`stored       ${idx.packChecksum}  (copy of the checksum at the end of the .pack file)`);
  L.push('');
  L.push(T`## ${sec++}. Index checksum  ${at(idx.checksumOffset)}, ${idx.hashLength} bytes`);
  L.push(T`stored       ${idx.checksum}`);
  L.push(T`computed     ${idx.computedChecksum}  (${idx.hashLength === 32 ? T`SHA-256` : T`SHA-1`} of all preceding bytes)`);
  L.push(T`result       ${idx.checksumOk ? T`OK` : T`MISMATCH`}`);
  L.push('');
  return L.join('\n');
}

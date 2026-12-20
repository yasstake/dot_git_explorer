// Decode multi-pack-index files (.git/objects/pack/multi-pack-index), keeping the offset of
// every field, and render them as text without hiding or changing any value.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitformat-pack (multi-pack-index section)

import { T, tr } from './i18n';
import { createHash } from 'crypto';
import { ChunkTable, findChunk, parseChunkTable } from './chunkFile';
import { hex, hexdumpLines } from './looseObjectFile';

export interface MidxObject {
  oid: string;
  packId: number;
  /** Raw 4-byte offset value (top bit set = index into LOFF). */
  rawOffset: number;
  offset: number;
}

export interface MultiPackIndex {
  raw: Buffer;
  fileSize: number;
  signature: string;
  version: number;
  oidVersion: number;
  hashLength: number;
  chunkCount: number;
  baseCount: number;
  packCount: number;
  table: ChunkTable;
  /** PNAM: pack index names with the offset of each name. */
  packNames: { name: string; offset: number }[];
  /** Bytes after the last name in PNAM (padding). */
  packNamesPadding: number;
  fanout?: number[];
  objects: MidxObject[];
  largeOffsets: number[];
  /** RIDX: object positions in pseudo-pack order (preferred pack first, then pack id, then offset). */
  reverseIndex?: number[];
  /** BTMP: per pack, first bit position and number of objects. */
  bitmappedPacks?: { bitmapPos: number; count: number }[];
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  warnings: string[];
}

export class MultiPackIndexParseError extends Error {}

export function parseMultiPackIndex(buf: Buffer): MultiPackIndex {
  if (buf.length < 12) {
    throw new MultiPackIndexParseError(`file is too short (${buf.length} bytes)`);
  }
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'MIDX') {
    throw new MultiPackIndexParseError(`not a multi-pack-index: signature is "${signature}", expected "MIDX"`);
  }
  const version = buf[4];
  const oidVersion = buf[5];
  const hashLength = oidVersion === 2 ? 32 : 20;
  const chunkCount = buf[6];
  const baseCount = buf[7];
  const packCount = buf.readUInt32BE(8);
  const table = parseChunkTable(buf, 12, chunkCount);
  const warnings = [...table.warnings];
  if (version !== 1) {
    warnings.push(T`unknown multi-pack-index version ${version}`);
  }
  const m: MultiPackIndex = {
    raw: buf, fileSize: buf.length, signature, version, oidVersion, hashLength, chunkCount, baseCount, packCount, table,
    packNames: [], packNamesPadding: 0, objects: [], largeOffsets: [],
    checksum: '', checksumOffset: buf.length - hashLength, computedChecksum: '', checksumOk: false, warnings,
  };

  const pnam = findChunk(table, 'PNAM');
  if (pnam) {
    let pos = pnam.offset;
    const end = pnam.offset + pnam.length;
    while (pos < end && m.packNames.length < packCount) {
      const nul = buf.indexOf(0, pos);
      if (nul < 0 || nul >= end) {
        warnings.push(T`PNAM: unterminated pack name`);
        break;
      }
      m.packNames.push({ name: buf.toString('utf8', pos, nul), offset: pos });
      pos = nul + 1;
    }
    m.packNamesPadding = end - pos;
    if (m.packNames.length !== packCount) {
      warnings.push(T`header says ${packCount} packs, PNAM lists ${m.packNames.length}`);
    }
  } else {
    warnings.push(T`required chunk PNAM is missing`);
  }

  const oidf = findChunk(table, 'OIDF');
  if (oidf && oidf.length >= 1024) {
    m.fanout = [];
    for (let i = 0; i < 256; i++) {
      m.fanout.push(buf.readUInt32BE(oidf.offset + i * 4));
    }
  }
  const oidl = findChunk(table, 'OIDL');
  const ooff = findChunk(table, 'OOFF');
  const loff = findChunk(table, 'LOFF');
  if (loff) {
    for (let i = 0; i < Math.floor(loff.length / 8); i++) {
      m.largeOffsets.push(Number(buf.readBigUInt64BE(loff.offset + i * 8)));
    }
  }
  const n = oidl ? Math.floor(oidl.length / hashLength) : 0;
  if (!oidl || !ooff) {
    warnings.push(T`required chunk OIDL or OOFF is missing`);
  } else {
    if (ooff.length !== n * 8) {
      warnings.push(T`OOFF is ${ooff.length} bytes, expected ${n} × 8`);
    }
    for (let i = 0; i < n; i++) {
      const p = ooff.offset + i * 8;
      const rawOffset = p + 8 <= ooff.offset + ooff.length ? buf.readUInt32BE(p + 4) : 0;
      m.objects.push({
        oid: buf.toString('hex', oidl.offset + i * hashLength, oidl.offset + (i + 1) * hashLength),
        packId: p + 4 <= ooff.offset + ooff.length ? buf.readUInt32BE(p) : -1,
        rawOffset,
        offset: rawOffset & 0x80000000 ? m.largeOffsets[rawOffset & 0x7fffffff] ?? -1 : rawOffset,
      });
    }
  }
  if (m.fanout && m.fanout[255] !== n) {
    warnings.push(T`fanout says ${m.fanout[255]} objects, OIDL holds ${n}`);
  }
  const ridx = findChunk(table, 'RIDX');
  if (ridx) {
    m.reverseIndex = [];
    for (let i = 0; i < Math.floor(ridx.length / 4); i++) {
      m.reverseIndex.push(buf.readUInt32BE(ridx.offset + i * 4));
    }
  }
  const btmp = findChunk(table, 'BTMP');
  if (btmp) {
    m.bitmappedPacks = [];
    for (let i = 0; i < Math.floor(btmp.length / 8); i++) {
      m.bitmappedPacks.push({ bitmapPos: buf.readUInt32BE(btmp.offset + i * 8), count: buf.readUInt32BE(btmp.offset + i * 8 + 4) });
    }
  }

  if (table.endOffset !== m.checksumOffset) {
    warnings.push(T`chunks end at ${table.endOffset}, but the checksum starts at ${m.checksumOffset}`);
  }
  m.checksum = buf.toString('hex', m.checksumOffset);
  m.computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1').update(buf.subarray(0, m.checksumOffset)).digest('hex');
  m.checksumOk = m.checksum === m.computedChecksum;
  return m;
}

// ---------------------------------------------------------------------------
// Text rendering

const CHUNK_NAMES: Record<string, string> = {
  PNAM: 'pack names',
  OIDF: 'OID fanout',
  OIDL: 'OID lookup (sorted object ids)',
  OOFF: 'object offsets (pack id + offset)',
  LOFF: 'large offsets',
  RIDX: 'reverse index (objects in pack order)',
  BTMP: 'bitmapped packs',
};

export function formatMultiPackIndex(m: MultiPackIndex, opts: { maxRows?: number } = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const n = m.objects.length;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const packName = (id: number) => m.packNames[id]?.name ?? T`(pack #${id} not in PNAM)`;
  const more = (shown: number, total: number) => {
    if (total > shown) {
      L.push(T`... (${total - shown} more rows not shown; this view prints at most ${max} rows per table)`);
    }
  };

  L.push(T`# Git multi-pack-index — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields`);
  L.push(T`# PART 1 joins the separate chunks of PART 2 into one row per object; it adds nothing to the file.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer, one row per object, sorted by id like the file)`);
  L.push(rule);
  L.push(T`version ${m.version}, ${m.hashLength === 32 ? T`SHA-256` : T`SHA-1`}, ${m.packCount} pack(s), ${n} objects, ` +
    T`chunks [${m.table.chunks.map((c) => c.id).join(', ')}], checksum ${m.checksumOk ? T`OK` : T`NOT OK`}`);
  for (const w of m.warnings) {
    L.push(T`WARNING      ${w}`);
  }
  L.push('');
  L.push(T`#   packs`);
  m.packNames.forEach((p, i) => L.push(T`    #${i}  ${p.name}  (${m.objects.filter((o) => o.packId === i).length} objects)`));
  L.push('');
  L.push(T`#      [n]  object${' '.repeat(m.hashLength * 2 - 6)}  pack  offset in that pack`);
  for (let i = 0; i < Math.min(n, max); i++) {
    const o = m.objects[i];
    L.push(`${`[${i}]`.padStart(10)}  ${o.oid}  #${String(o.packId).padEnd(4)} ${o.offset}`);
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
  L.push(T`## Header  ${at(0)}, 12 bytes`);
  L.push(T`signature    ${m.signature}`);
  L.push(T`version      ${m.version}`);
  L.push(T`oid version  ${m.oidVersion} (${m.oidVersion === 2 ? T`SHA-256` : m.oidVersion === 1 ? T`SHA-1` : T`unknown`})`);
  L.push(T`chunks       ${m.chunkCount}`);
  L.push(T`base files   ${m.baseCount}`);
  L.push(T`packs        ${m.packCount}`);
  L.push('');
  L.push(T`## Chunk table  ${at(m.table.offset)}, ${m.table.rowCount} × 12 bytes  "<4-byte id><8-byte offset>"`);
  for (const c of m.table.chunks) {
    L.push(T`${at(c.rowOffset)}  ${c.id}  offset ${c.offset}  (${c.length} bytes${CHUNK_NAMES[c.id] ? `, ${tr(CHUNK_NAMES[c.id])}` : ''})`);
  }
  L.push(T`${at(m.table.terminatorRowOffset)}  (end) offset ${m.table.endOffset}`);
  L.push('');

  for (const c of [...m.table.chunks].sort((a, b) => a.offset - b.offset)) {
    L.push(T`## Chunk ${c.id}${CHUNK_NAMES[c.id] ? ` — ${tr(CHUNK_NAMES[c.id])}` : ''}  ${at(c.offset)}, ${c.length} bytes`);
    switch (c.id) {
      case 'PNAM':
        L.push(T`#   NUL-terminated .idx names, sorted`);
        m.packNames.forEach((p, i) => L.push(`${at(p.offset)}  #${i} ${p.name}\\0`));
        if (m.packNamesPadding) {
          L.push(T`${at(c.offset + c.length - m.packNamesPadding)}  (${m.packNamesPadding} padding byte(s))`);
        }
        break;
      case 'OIDF':
        if (m.fanout) {
          L.push(T`#   entry [xx] = number of objects whose id starts with a byte <= xx`);
          for (let row = 0; row < 256; row += 8) {
            const cells: string[] = [];
            for (let i = row; i < row + 8; i++) {
              cells.push(`[${i.toString(16).padStart(2, '0')}] ${String(m.fanout[i]).padStart(7)}`);
            }
            L.push(`${at(c.offset + row * 4)}  ${cells.join('  ')}`);
          }
        }
        break;
      case 'OIDL':
        for (let i = 0; i < Math.min(n, max); i++) {
          L.push(`${at(c.offset + i * m.hashLength)}  [${i}] ${m.objects[i].oid}`);
        }
        more(Math.min(n, max), n);
        break;
      case 'OOFF':
        L.push(T`#   each row: <pack id: 4 bytes> <offset: 4 bytes; top bit set = index into LOFF>`);
        for (let i = 0; i < Math.min(n, max); i++) {
          const o = m.objects[i];
          L.push(T`${at(c.offset + i * 8)}  [${i}] pack ${o.packId}  offset ${hex(o.rawOffset, 8)}  ` +
            `(${packName(o.packId)}, ${o.rawOffset & 0x80000000 ? T`large offset #${o.rawOffset & 0x7fffffff} = ` : ''}${o.offset})`);
        }
        more(Math.min(n, max), n);
        break;
      case 'LOFF':
        if (m.largeOffsets.length === 0) {
          L.push(T`(empty)`);
        }
        m.largeOffsets.forEach((v, i) => L.push(`${at(c.offset + i * 8)}  #${i} ${v}`));
        break;
      case 'RIDX':
        L.push(T`#   object positions ([n] in OIDL) in pseudo-pack order: the preferred pack first, then the other packs by pack id, by offset inside each pack`);
        for (let i = 0; i < Math.min(m.reverseIndex?.length ?? 0, max); i++) {
          const pos = m.reverseIndex![i];
          const o = m.objects[pos];
          L.push(`${at(c.offset + i * 4)}  #${i} ${pos}  (${o ? T`${o.oid}, pack ${o.packId}, offset ${o.offset}` : T`out of range`})`);
        }
        more(Math.min(m.reverseIndex?.length ?? 0, max), m.reverseIndex?.length ?? 0);
        break;
      case 'BTMP':
        L.push(T`#   each row: <first bit position of the pack's objects> <number of objects>`);
        (m.bitmappedPacks ?? []).forEach((b, i) =>
          L.push(T`${at(c.offset + i * 8)}  pack #${i}  bit ${b.bitmapPos}  count ${b.count}  (${packName(i)})`));
        break;
      default:
        L.push(T`(chunk not known to this viewer: raw bytes)`);
        L.push(...hexdumpLines(m.raw.subarray(c.offset, c.offset + c.length), c.offset, '    ', 64 * 1024));
    }
    L.push('');
  }

  L.push(T`## Checksum  ${at(m.checksumOffset)}, ${m.hashLength} bytes`);
  L.push(T`stored       ${m.checksum}`);
  L.push(T`computed     ${m.computedChecksum}  (${m.hashLength === 32 ? T`SHA-256` : T`SHA-1`} of all preceding bytes)`);
  L.push(T`result       ${m.checksumOk ? T`OK` : T`MISMATCH`}`);
  L.push('');
  return L.join('\n');
}

// Decode packfiles (.git/objects/pack/pack-*.pack): the file header, every entry's header
// (type, size, delta base), delta instructions, and objects resolved through delta chains.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/gitformat-pack

import { T } from './i18n';
import { checksumResultLines, trailingHashWhat } from './checksum';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import {
  formatBodyLines, formatZlibLines, hex, hexdumpLines, parseObjectBody, parseZlibStream, ZlibLayout,
} from './looseObjectFile';
import { objectDirsOf } from './gitPaths';
import { findInIndex, PackIndex, parsePackIndex } from './packIndex';

export const PACK_TYPE_NAMES: Record<number, string> = {
  1: 'commit', 2: 'tree', 3: 'blob', 4: 'tag', 6: 'ofs-delta', 7: 'ref-delta',
};

export class PackParseError extends Error {}

export interface PackEntryHeader {
  /** Offset of the entry in the .pack file. */
  offset: number;
  typeCode: number;
  typeName: string;
  /** Size of the decompressed data (for deltas: of the delta itself, not the result). */
  size: number;
  /** The variable-length "type + size" bytes. */
  sizeBytes: Buffer;
  /** ofs-delta: the encoded negative offset bytes, its value, and the absolute base offset. */
  ofsBytes?: Buffer;
  ofsDistance?: number;
  baseOffset?: number;
  /** ref-delta: base object id. */
  baseOid?: string;
  /** Offset where the zlib stream starts. */
  dataOffset: number;
}

/** Parse the header of the entry at `pos`. */
export function parseEntryHeader(buf: Buffer, pos: number, hashLength = 20, absOffset = pos): PackEntryHeader {
  const start = pos;
  if (pos >= buf.length) {
    throw new PackParseError(`entry header at offset ${absOffset} is past the end of the data`);
  }
  let c = buf[pos++];
  const typeCode = (c >> 4) & 7;
  let size = c & 0x0f;
  let mul = 16;
  while (c & 0x80) {
    if (pos >= buf.length) {
      throw new PackParseError(`truncated entry header at offset ${absOffset}`);
    }
    c = buf[pos++];
    size += (c & 0x7f) * mul;
    mul *= 128;
  }
  const h: PackEntryHeader = {
    offset: absOffset,
    typeCode,
    typeName: PACK_TYPE_NAMES[typeCode] ?? `invalid (${typeCode})`,
    size,
    sizeBytes: buf.subarray(start, pos),
    dataOffset: 0,
  };
  if (typeCode === 6) {
    const ofsStart = pos;
    c = buf[pos++];
    let dist = c & 0x7f;
    while (c & 0x80) {
      if (pos >= buf.length) {
        throw new PackParseError(`truncated ofs-delta offset at offset ${absOffset}`);
      }
      c = buf[pos++];
      dist = (dist + 1) * 128 + (c & 0x7f);
    }
    h.ofsBytes = buf.subarray(ofsStart, pos);
    h.ofsDistance = dist;
    h.baseOffset = absOffset - dist;
  } else if (typeCode === 7) {
    if (pos + hashLength > buf.length) {
      throw new PackParseError(`truncated ref-delta base at offset ${absOffset}`);
    }
    h.baseOid = buf.toString('hex', pos, pos + hashLength);
    pos += hashLength;
  }
  h.dataOffset = absOffset + (pos - start);
  return h;
}

// ---------------------------------------------------------------------------
// Delta data

export interface DeltaInstruction {
  /** Offset in the decompressed delta data. */
  offset: number;
  /** Bytes used by the instruction (opcode + arguments + literal data). */
  length: number;
  opcode: number;
  kind: 'copy' | 'insert' | 'reserved';
  /** copy: range of the base object. */
  copyOffset?: number;
  copySize?: number;
  /** insert: literal bytes. */
  data?: Buffer;
}

export interface DeltaLayout {
  baseSize: number;
  baseSizeBytes: number;
  resultSize: number;
  resultSizeBytes: number;
  instructions: DeltaInstruction[];
}

function readSizeVarint(buf: Buffer, pos: number): { value: number; next: number } {
  let value = 0, mul = 1, c: number;
  do {
    if (pos >= buf.length) {
      throw new PackParseError('truncated size in delta data');
    }
    c = buf[pos++];
    value += (c & 0x7f) * mul;
    mul *= 128;
  } while (c & 0x80);
  return { value, next: pos };
}

export function parseDelta(delta: Buffer): DeltaLayout {
  const b = readSizeVarint(delta, 0);
  const r = readSizeVarint(delta, b.next);
  const instructions: DeltaInstruction[] = [];
  let pos = r.next;
  while (pos < delta.length) {
    const start = pos;
    const op = delta[pos++];
    if (op & 0x80) {
      let off = 0, size = 0;
      for (let i = 0; i < 4; i++) {
        if (op & (1 << i)) {
          off += delta[pos++] * 2 ** (8 * i);
        }
      }
      for (let i = 0; i < 3; i++) {
        if (op & (0x10 << i)) {
          size += delta[pos++] * 2 ** (8 * i);
        }
      }
      if (pos > delta.length) {
        throw new PackParseError(`truncated copy instruction at delta offset ${start}`);
      }
      instructions.push({ offset: start, length: pos - start, opcode: op, kind: 'copy', copyOffset: off, copySize: size || 0x10000 });
    } else if (op !== 0) {
      if (pos + op > delta.length) {
        throw new PackParseError(`truncated insert instruction at delta offset ${start}`);
      }
      instructions.push({ offset: start, length: 1 + op, opcode: op, kind: 'insert', data: delta.subarray(pos, pos + op) });
      pos += op;
    } else {
      instructions.push({ offset: start, length: 1, opcode: 0, kind: 'reserved' });
    }
  }
  return {
    baseSize: b.value, baseSizeBytes: b.next,
    resultSize: r.value, resultSizeBytes: r.next - b.next,
    instructions,
  };
}

export function applyDelta(base: Buffer, delta: Buffer): Buffer {
  const d = parseDelta(delta);
  if (d.baseSize !== base.length) {
    throw new PackParseError(`delta expects a ${d.baseSize}-byte base, got ${base.length} bytes`);
  }
  const out = Buffer.alloc(d.resultSize);
  let pos = 0;
  for (const ins of d.instructions) {
    if (ins.kind === 'copy') {
      if (ins.copyOffset! + ins.copySize! > base.length) {
        throw new PackParseError(`delta copies past the end of the base at delta offset ${ins.offset}`);
      }
      base.copy(out, pos, ins.copyOffset!, ins.copyOffset! + ins.copySize!);
      pos += ins.copySize!;
    } else if (ins.kind === 'insert') {
      ins.data!.copy(out, pos);
      pos += ins.data!.length;
    } else {
      throw new PackParseError(`reserved delta opcode 0 at delta offset ${ins.offset}`);
    }
  }
  if (pos !== d.resultSize) {
    throw new PackParseError(`delta produced ${pos} bytes, expected ${d.resultSize}`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// CRC-32 (zlib polynomial), used by .idx v2 to check each entry.

let crcTable: Uint32Array | undefined;
export function crc32(buf: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Whole-file layout (for the .pack view)

export interface PackEntrySummary extends PackEntryHeader {
  /** End offset (exclusive) of the entry. */
  end: number;
  /** From the .idx, when available. */
  oid?: string;
  crcStored?: number;
  crcComputed?: number;
}

export interface PackLayout {
  fileSize: number;
  signature: string;
  version: number;
  objectCount: number;
  hashLength: number;
  entries: PackEntrySummary[];
  checksum: string;
  checksumOffset: number;
  computedChecksum: string;
  checksumOk: boolean;
  /** Whether a matching .idx was used to find entry boundaries. */
  usedIndex: boolean;
  warnings: string[];
}

function inflatedLength(buf: Buffer, start: number): number {
  const r = zlib.inflateSync(buf.subarray(start), { info: true } as zlib.ZlibOptions) as unknown as {
    engine: { bytesWritten: number };
  };
  return r.engine.bytesWritten;
}

export function parsePack(buf: Buffer, idx?: PackIndex, hashLength = 20): PackLayout {
  if (buf.length < 12 + hashLength) {
    throw new PackParseError(`file is too short for a packfile (${buf.length} bytes)`);
  }
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'PACK') {
    throw new PackParseError(`not a packfile: signature is "${signature}", expected "PACK"`);
  }
  const version = buf.readUInt32BE(4);
  const objectCount = buf.readUInt32BE(8);
  const checksumOffset = buf.length - hashLength;
  const checksum = buf.toString('hex', checksumOffset);
  const warnings: string[] = [];
  const computedChecksum = createHash(hashLength === 32 ? 'sha256' : 'sha1')
    .update(buf.subarray(0, checksumOffset)).digest('hex');

  const entries: PackEntrySummary[] = [];
  const usedIndex = !!idx && idx.packChecksum === checksum && idx.objectCount === objectCount;
  if (idx && !usedIndex) {
    warnings.push(T`the .idx next to this pack does not match it (different checksum or object count); ` +
      T`entry boundaries were found by decompressing each entry instead`);
  }
  if (usedIndex) {
    const order = idx!.packOffsets.map((off, i) => ({ off, i })).sort((a, b) => a.off - b.off);
    order.forEach(({ off, i }, k) => {
      const end = k + 1 < order.length ? order[k + 1].off : checksumOffset;
      const h = parseEntryHeader(buf, off, hashLength);
      const e: PackEntrySummary = { ...h, end, oid: idx!.oids[i] };
      if (idx!.crcs) {
        e.crcStored = idx!.crcs[i];
        e.crcComputed = crc32(buf.subarray(off, end));
      }
      entries.push(e);
    });
    if (order.length && order[0].off !== 12) {
      warnings.push(T`the first entry starts at offset ${order[0].off}, not 12`);
    }
  } else {
    let pos = 12;
    for (let i = 0; i < objectCount && pos < checksumOffset; i++) {
      const h = parseEntryHeader(buf, pos, hashLength);
      let end: number;
      try {
        end = h.dataOffset + inflatedLength(buf, h.dataOffset);
      } catch (err) {
        warnings.push(T`entry at offset ${pos}: ${err instanceof Error ? err.message : String(err)}; stopped here`);
        break;
      }
      entries.push({ ...h, end });
      pos = end;
    }
    if (entries.length && entries[entries.length - 1].end !== checksumOffset) {
      warnings.push(T`${checksumOffset - entries[entries.length - 1].end} byte(s) between the last entry and the checksum`);
    }
  }
  if (entries.length !== objectCount) {
    warnings.push(T`header says ${objectCount} objects, found ${entries.length}`);
  }
  return {
    fileSize: buf.length, signature, version, objectCount, hashLength, entries,
    checksum, checksumOffset, computedChecksum, checksumOk: checksum === computedChecksum,
    usedIndex, warnings,
  };
}

// ---------------------------------------------------------------------------
// Random access to packed objects (reads only the needed byte ranges)

export interface ResolvedObject {
  type: string;
  content: Buffer;
  /** Entries visited, from the requested one down to the full (non-delta) base. */
  chain: { offset: number; typeName: string; oid?: string }[];
}

export interface RawEntry {
  header: PackEntryHeader;
  end: number;
  /** The entry bytes from `header.offset` to `end`. */
  bytes: Buffer;
  zlib: ZlibLayout;
  /** Decompressed data (object body, or delta instructions). */
  data: Buffer;
  oid?: string;
  crcStored?: number;
}

/** Shift every absolute offset in a ZlibLayout parsed from a window of the file. */
function shiftZlib(z: ZlibLayout, by: number, fileSize: number): ZlibLayout {
  return {
    ...z,
    fileSize,
    offset: z.offset + by,
    deflateOffset: z.deflateOffset + by,
    adlerOffset: z.adlerOffset + by,
  };
}

export class PackReader {
  private readonly ends = new Map<number, number>();
  private readonly offsetToIndex = new Map<number, number>();
  private readonly cache = new Map<number, { type: string; content: Buffer }>();
  readonly packSize: number;

  private constructor(
    readonly packPath: string,
    readonly idx: PackIndex,
    private readonly fd: number,
    readonly hashLength: number,
    /** Resolves ref-delta bases that live outside this pack (thin packs are rare on disk). */
    private readonly external?: (oid: string) => Promise<{ type: string; content: Buffer } | undefined>,
  ) {
    this.packSize = fs.fstatSync(fd).size;
    const sorted = [...idx.packOffsets].sort((a, b) => a - b);
    sorted.forEach((off, k) => this.ends.set(off, k + 1 < sorted.length ? sorted[k + 1] : this.packSize - hashLength));
    idx.packOffsets.forEach((off, i) => this.offsetToIndex.set(off, i));
  }

  static async open(
    packPath: string, hashLength = 20,
    external?: (oid: string) => Promise<{ type: string; content: Buffer } | undefined>,
  ): Promise<PackReader> {
    const idxPath = packPath.replace(/\.pack$/, '.idx');
    const idx = parsePackIndex(await fs.promises.readFile(idxPath), hashLength);
    return new PackReader(packPath, idx, fs.openSync(packPath, 'r'), hashLength, external);
  }

  close(): void {
    fs.closeSync(this.fd);
  }

  oidAt(offset: number): string | undefined {
    const i = this.offsetToIndex.get(offset);
    return i === undefined ? undefined : this.idx.oids[i];
  }

  offsetOf(oid: string): number | undefined {
    const i = findInIndex(this.idx, oid);
    return i < 0 ? undefined : this.idx.packOffsets[i];
  }

  async readEntry(offset: number): Promise<RawEntry> {
    const end = this.ends.get(offset);
    if (end === undefined) {
      throw new PackParseError(`no entry starts at offset ${offset} in ${path.basename(this.packPath)}`);
    }
    const bytes = Buffer.alloc(end - offset);
    let got = 0;
    while (got < bytes.length) {
      const { bytesRead } = await new Promise<{ bytesRead: number }>((res, rej) =>
        fs.read(this.fd, bytes, got, bytes.length - got, offset + got, (err, n) => (err ? rej(err) : res({ bytesRead: n }))));
      if (bytesRead === 0) {
        throw new PackParseError(`unexpected end of pack at offset ${offset + got}`);
      }
      got += bytesRead;
    }
    const header = parseEntryHeader(bytes, 0, this.hashLength, offset);
    const { zlib: z, output } = parseZlibStream(bytes, header.dataOffset - offset);
    const i = this.offsetToIndex.get(offset);
    return {
      header, end, bytes,
      zlib: shiftZlib(z, offset, this.packSize),
      data: output,
      oid: i === undefined ? undefined : this.idx.oids[i],
      crcStored: i === undefined || !this.idx.crcs ? undefined : this.idx.crcs[i],
    };
  }

  /** Read only the header of the entry at `offset` (no decompression). */
  async readHeader(offset: number): Promise<PackEntryHeader & { end: number; oid?: string }> {
    const end = this.ends.get(offset);
    if (end === undefined) {
      throw new PackParseError(`no entry starts at offset ${offset} in ${path.basename(this.packPath)}`);
    }
    const buf = Buffer.alloc(Math.min(end - offset, 16 + this.hashLength));
    await new Promise<void>((res, rej) =>
      fs.read(this.fd, buf, 0, buf.length, offset, (err) => (err ? rej(err) : res())));
    return { ...parseEntryHeader(buf, 0, this.hashLength, offset), end, oid: this.oidAt(offset) };
  }

  /** Headers of all entries, in file order. */
  async listEntries(): Promise<(PackEntryHeader & { end: number; oid?: string })[]> {
    const offsets = [...this.idx.packOffsets].sort((a, b) => a - b);
    const out = [];
    for (const off of offsets) {
      out.push(await this.readHeader(off));
    }
    return out;
  }

  /** Read the object at `offset`, applying deltas down to the base. */
  async resolve(offset: number): Promise<ResolvedObject> {
    const chain: ResolvedObject['chain'] = [];
    const deltas: Buffer[] = [];
    let cur = offset;
    let base: { type: string; content: Buffer } | undefined;
    for (let depth = 0; ; depth++) {
      if (depth > 10000) {
        throw new PackParseError('delta chain is too long (loop?)');
      }
      const cached = this.cache.get(cur);
      if (cached) {
        chain.push({ offset: cur, typeName: cached.type, oid: this.oidAt(cur) });
        base = cached;
        break;
      }
      const e = await this.readEntry(cur);
      chain.push({ offset: cur, typeName: e.header.typeName, oid: e.oid });
      if (e.header.typeCode >= 1 && e.header.typeCode <= 4) {
        base = { type: e.header.typeName, content: e.data };
        break;
      }
      deltas.push(e.data);
      if (e.header.typeCode === 6) {
        cur = e.header.baseOffset!;
      } else if (e.header.typeCode === 7) {
        const inPack = this.offsetOf(e.header.baseOid!);
        if (inPack !== undefined) {
          cur = inPack;
        } else {
          base = this.external ? await this.external(e.header.baseOid!) : undefined;
          if (!base) {
            throw new PackParseError(`ref-delta base ${e.header.baseOid} was not found`);
          }
          break;
        }
      } else {
        throw new PackParseError(`invalid entry type ${e.header.typeCode} at offset ${cur}`);
      }
    }
    let content = base.content;
    for (let i = deltas.length - 1; i >= 0; i--) {
      content = applyDelta(content, deltas[i]);
    }
    const result = { type: base.type, content };
    if (this.cache.size > 64) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(offset, result);
    return { ...result, chain };
  }
}

/** Object id of `content` stored as `type` ("<type> <size>\0<content>"). */
export function hashObject(type: string, content: Buffer, hashLength = 20): string {
  return createHash(hashLength === 32 ? 'sha256' : 'sha1')
    .update(`${type} ${content.length}\0`).update(content).digest('hex');
}

// ---------------------------------------------------------------------------
// Text rendering

export interface FormatPackOptions {
  /** Max entries printed (the rest is summarised). Default 20000. */
  maxRows?: number;
}

export function formatPack(p: PackLayout, opts: FormatPackOptions = {}): string {
  const L: string[] = [];
  const max = opts.maxRows ?? 20000;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const byOffset = new Map(p.entries.map((e) => [e.offset, e]));

  L.push(T`# Git packfile (.pack) — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      counts made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order`);
  L.push(T`# Each entry's compressed data is not expanded here: click its object id to open the entry.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`version ${p.version}, ${p.objectCount} objects, ${p.fileSize} bytes, checksum ${p.checksumOk ? T`OK` : T`NOT OK`}`);
  const counts = new Map<string, number>();
  for (const e of p.entries) {
    counts.set(e.typeName, (counts.get(e.typeName) ?? 0) + 1);
  }
  L.push(T`#   stored as        entries`);
  for (const t of ['commit', 'tree', 'blob', 'tag', 'ofs-delta', 'ref-delta']) {
    if (counts.has(t)) {
      L.push(`    ${t.padEnd(16)} ${counts.get(t)}`);
      counts.delete(t);
    }
  }
  for (const [t, c] of counts) {
    L.push(`    ${t.padEnd(16)} ${c}`);
  }
  const crcBad = p.entries.filter((e) => e.crcStored !== undefined && e.crcStored !== e.crcComputed).length;
  L.push(T`entry boundaries   ${p.usedIndex ? T`from the matching .idx` : T`found by decompressing each entry (no matching .idx)`}`);
  if (p.usedIndex) {
    L.push(T`crc32 checks       ${crcBad === 0 ? T`all OK` : T`${crcBad} MISMATCH(ES)`} (against the .idx)`);
  }
  for (const w of p.warnings) {
    L.push(T`WARNING            ${w}`);
  }
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  L.push(T`## 1. Header  ${at(0)}, 12 bytes`);
  L.push(T`signature    ${p.signature}`);
  L.push(T`version      ${p.version}`);
  L.push(T`objects      ${p.objectCount}`);
  L.push('');
  L.push(T`## 2. Entries (${p.entries.length})  ${at(12)}`);
  L.push(T`#   each entry: <type+size bytes> [<ofs-delta distance bytes> | <ref-delta base id>] <zlib stream>`);
  L.push(T`#   columns: offset  header bytes  stored type  size  base  zlib bytes  object id (from .idx)  crc`);
  L.push('');
  p.entries.slice(0, max).forEach((e) => {
    const hdr = [...e.sizeBytes, ...(e.ofsBytes ?? [])].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    let base = '';
    if (e.baseOffset !== undefined) {
      const b = byOffset.get(e.baseOffset);
      base = `  base -${e.ofsDistance} = ${at(e.baseOffset)}${b?.oid ? ` (${b.oid})` : ''}`;
    } else if (e.baseOid) {
      base = `  base ${e.baseOid}`;
    }
    const crc = e.crcStored === undefined ? '' : e.crcStored === e.crcComputed ? '  crc OK' : '  crc MISMATCH';
    L.push(T`${at(e.offset)}  [${hdr}]  ${e.typeName.padEnd(9)} size ${e.size}${base}  ` +
      T`zlib ${e.end - e.dataOffset} bytes${e.oid ? `  ${e.oid}` : ''}${crc}`);
  });
  if (p.entries.length > max) {
    L.push(T`... (${p.entries.length - max} more entries not shown; this view prints at most ${max})`);
  }
  L.push('');
  L.push(T`## 3. Checksum  ${at(p.checksumOffset)}, ${p.hashLength} bytes`);
  L.push(T`stored       ${p.checksum}`);
  L.push(...checksumResultLines(p.computedChecksum, p.checksumOk, trailingHashWhat(p.hashLength)));
  L.push('');
  return L.join('\n');
}

export interface FormatPackEntryOptions {
  packName?: string;
  labels?: Map<string, string[]>;
  maxBodyBytes?: number;
  /** Object id of the base entry (ofs-delta), for display. */
  baseOid?: string;
}

/** Render one packed entry: its stored bytes, and (for deltas) the object the viewer rebuilt. */
export function formatPackEntry(e: RawEntry, resolved: ResolvedObject | undefined, resolveError: string | undefined,
  opts: FormatPackEntryOptions = {}): string {
  const L: string[] = [];
  const h = e.header;
  const max = opts.maxBodyBytes ?? 1024 * 1024;
  const rule = '='.repeat(78);
  const at = (off: number) => `@${hex(off, 8)}`;
  const isDelta = h.typeCode === 6 || h.typeCode === 7;
  const hashLength = e.oid ? e.oid.length / 2 : 20;
  const computedOid = resolved ? hashObject(resolved.type, resolved.content, hashLength) : undefined;
  const crc = crc32(e.bytes);
  const adlerOk = e.zlib.adlerStored === e.zlib.adlerComputed;

  L.push(T`# Git packed object — entry at ${at(h.offset)} in ${opts.packName ?? T`the pack`}`);
  L.push(T`# This view has ` + (isDelta ? T`three` : T`two`) + T` parts:`);
  L.push(T`#   PART 1  SUMMARY       a short table made by this viewer`);
  L.push(T`#   PART 2  ENTRY LAYOUT  every byte of this entry in the .pack, in file order`);
  if (isDelta) {
    L.push(T`#   PART 3  RESOLVED      the object rebuilt by this viewer by applying the delta chain`);
    L.push(T`#                         (NOT stored in this entry; shown for reading only)`);
  }
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`object       ${e.oid ?? T`(not in the .idx)`}`);
  L.push(T`stored as    ${h.typeName}${isDelta ? T` (only the differences from a base object are stored)` : ''}`);
  if (resolved) {
    L.push(T`object type  ${resolved.type}`);
    L.push(T`object size  ${resolved.content.length} bytes`);
  }
  L.push(T`in pack      ${e.end - h.offset} bytes at ${at(h.offset)}`);
  if (resolved && isDelta) {
    L.push(T`delta chain  ${resolved.chain.length - 1} step(s):`);
    resolved.chain.forEach((c, i) =>
      L.push(`             ${i === 0 ? T`this ` : '  -> '}${at(c.offset)}  ${c.typeName.padEnd(9)} ${c.oid ?? ''}`));
  }
  if (resolveError) {
    L.push(T`ERROR        could not rebuild the object: ${resolveError}`);
  }
  if (computedOid && e.oid) {
    L.push(T`object id    ${computedOid === e.oid ? T`OK — hash of the rebuilt object equals the id in the .idx` : T`MISMATCH — rebuilt object hashes to ${computedOid}`}`);
  }
  L.push(T`checks       zlib header ${e.zlib.headerCheckOk ? T`OK` : T`BAD`}, adler-32 ${adlerOk ? T`OK` : T`MISMATCH`}, ` +
    T`size ${e.data.length === h.size ? T`OK` : T`MISMATCH`}` +
    (e.crcStored === undefined ? '' : T`, crc32 ${e.crcStored === crc ? T`OK` : T`MISMATCH`}`));
  const labels = e.oid ? opts.labels?.get(e.oid) : undefined;
  L.push(T`refs here    ${labels && labels.length ? labels.join(', ') : T`(none)`}`);
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  ENTRY LAYOUT  (everything stored in this entry, in byte order)`);
  L.push(T`#   @0x...  = byte offset in the .pack file`);
  L.push(T`#   @d0x... = byte offset in the decompressed data of this entry`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  L.push(T`## 1. Entry header  ${at(h.offset)}, ${h.dataOffset - h.offset} bytes`);
  L.push(T`#   first byte: bit 7 = more bytes follow, bits 6-4 = type, bits 3-0 = size bits 0-3;`);
  L.push(T`#   next bytes: bit 7 = more bytes follow, bits 6-0 = the next 7 size bits`);
  [...h.sizeBytes].forEach((b, i) => {
    const bits = b.toString(2).padStart(8, '0');
    const note = i === 0
      ? T`more=${b >> 7}, type=${(b >> 4) & 7} (${h.typeName}), size bits=${b & 0x0f}`
      : T`more=${b >> 7}, size bits=${b & 0x7f}`;
    L.push(`${at(h.offset + i)}  ${hex(b, 2)}  ${bits}  (${note})`);
  });
  L.push(T`(type ${h.typeCode} = ${h.typeName}, size ${h.size} = length of the decompressed data below)`);
  if (h.ofsBytes) {
    const start = h.offset + h.sizeBytes.length;
    L.push('');
    L.push(T`### ofs-delta base distance  ${at(start)}, ${h.ofsBytes.length} bytes`);
    L.push(T`bytes        ${[...h.ofsBytes].map((b) => b.toString(16).padStart(2, '0')).join(' ')}`);
    L.push(T`distance     ${h.ofsDistance}  (base entry = ${h.offset} - ${h.ofsDistance} = ${at(h.baseOffset!)}` +
      `${opts.baseOid ? T`, object ${opts.baseOid}` : ''})`);
  }
  if (h.baseOid) {
    L.push('');
    L.push(T`### ref-delta base object  ${at(h.offset + h.sizeBytes.length)}, ${hashLength} bytes`);
    L.push(T`base         ${h.baseOid}`);
  }
  L.push('');
  L.push(T`## 2. zlib stream  ${at(e.zlib.offset)}, ${e.zlib.length} bytes`);
  L.push('');
  L.push(...formatZlibLines(e.zlib, '2', 'section 3'));
  if (e.end > e.zlib.offset + e.zlib.length) {
    const extra = e.bytes.subarray(e.zlib.offset + e.zlib.length - h.offset);
    L.push(T`### 2.4 bytes after the zlib stream  ${at(e.zlib.offset + e.zlib.length)}, ${extra.length} bytes`);
    L.push(T`(not part of the entry; git normally writes none)`);
    L.push(...hexdumpLines(extra, e.zlib.offset + e.zlib.length, '    '));
    L.push('');
  }

  L.push(T`## 3. Decompressed data  @d${hex(0, 6)}, ${e.data.length} bytes`);
  if (!isDelta) {
    L.push(T`#   packed objects have no "<type> <size>\\0" prefix: type and size are in the entry header`);
    L.push('');
    L.push(...formatBodyLines(h.typeName, e.data, 0, parseObjectBody(h.typeName, e.data, 0, hashLength), max, hashLength * 2));
  } else {
    L.push(...formatDeltaLines(e.data, max));
  }
  L.push('');

  if (isDelta && resolved) {
    L.push('');
    L.push(rule);
    L.push(T`PART 3  RESOLVED OBJECT  (rebuilt by this viewer — NOT stored in this entry)`);
    L.push(T`#   ${resolved.type}, ${resolved.content.length} bytes, made by applying ${resolved.chain.length - 1} delta(s) to ` +
      T`the ${resolved.type} at ${at(resolved.chain[resolved.chain.length - 1].offset)}`);
    L.push(T`#   @d0x... here = byte offset in the rebuilt object`);
    L.push(rule);
    L.push('');
    L.push(...formatBodyLines(resolved.type, resolved.content, 0,
      parseObjectBody(resolved.type, resolved.content, 0, hashLength), max, hashLength * 2));
    L.push('');
  }
  return L.join('\n');
}

function formatDeltaLines(delta: Buffer, max: number): string[] {
  const L: string[] = [];
  let d: DeltaLayout;
  try {
    d = parseDelta(delta);
  } catch (err) {
    L.push(T`(could not decode the delta: ${err instanceof Error ? err.message : String(err)})`);
    L.push(...hexdumpLines(delta, 0, '    ', max));
    return L;
  }
  L.push(T`#   delta = <base size> <result size> then instructions:`);
  L.push(T`#     copy   (opcode bit 7 = 1): copy <size> bytes from <offset> in the base object`);
  L.push(T`#     insert (opcode 1-127)    : append the next <opcode> bytes as they are`);
  L.push('');
  L.push(T`@d${hex(0, 6)}  base size    ${d.baseSize}  (${d.baseSizeBytes} byte varint)`);
  L.push(T`@d${hex(d.baseSizeBytes, 6)}  result size  ${d.resultSize}  (${d.resultSizeBytes} byte varint)`);
  L.push('');
  let out = 0;
  let shownBytes = 0;
  for (const ins of d.instructions) {
    const at = `@d${hex(ins.offset, 6)}`;
    const opBytes = [...delta.subarray(ins.offset, ins.offset + (ins.kind === 'insert' ? 1 : ins.length))]
      .map((b) => b.toString(16).padStart(2, '0')).join(' ');
    if (ins.kind === 'copy') {
      L.push(T`${at}  copy    [${opBytes}]  base offset ${ins.copyOffset}, size ${ins.copySize}   (result bytes ${out}..${out + ins.copySize! - 1})`);
      out += ins.copySize!;
    } else if (ins.kind === 'insert') {
      const text = ins.data!.toString('latin1');
      const printable = /^[\x20-\x7e\t\n]*$/.test(text);
      L.push(T`${at}  insert  [${opBytes}]  ${ins.data!.length} bytes   (result bytes ${out}..${out + ins.data!.length - 1})`);
      if (shownBytes < max) {
        if (printable) {
          for (const line of ins.data!.toString('utf8').split('\n').slice(0, 200)) {
            L.push(`            | ${line}`);
          }
        } else {
          L.push(...hexdumpLines(ins.data!, ins.offset + 1, '            ', 4096));
        }
        shownBytes += ins.data!.length;
      }
      out += ins.data!.length;
    } else {
      L.push(T`${at}  reserved opcode 0x00 (invalid)`);
    }
  }
  return L;
}

// ---------------------------------------------------------------------------
// Finding objects in all packs of a repository

/** List pack files that have an .idx next to them, in every object directory git reads for this git dir. */
export async function listPacks(gitDir: string): Promise<string[]> {
  return (await Promise.all((await objectDirsOf(gitDir)).map(packsIn))).flat();
}

async function packsIn(objectDir: string): Promise<string[]> {
  const dir = path.join(objectDir, 'pack');
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.pack') && names.includes(n.replace(/\.pack$/, '.idx')))
    .sort()
    .map((n) => path.join(dir, n));
}

/** Locate an object in any pack of the repository. */
export async function findPackedObject(gitDir: string, oid: string, hashLength = 20, packs?: string[]):
  Promise<{ packPath: string; offset: number } | undefined> {
  for (const packPath of packs ?? await listPacks(gitDir)) {
    try {
      const idx = await loadIndexCached(packPath.replace(/\.pack$/, '.idx'), hashLength);
      const i = findInIndex(idx, oid);
      if (i >= 0) {
        return { packPath, offset: idx.packOffsets[i] };
      }
    } catch {
      // unreadable index: skip
    }
  }
  return undefined;
}

const indexCache = new Map<string, { mtimeMs: number; idx: PackIndex }>();
async function loadIndexCached(idxPath: string, hashLength: number): Promise<PackIndex> {
  const st = await fs.promises.stat(idxPath);
  const hit = indexCache.get(idxPath);
  if (hit && hit.mtimeMs === st.mtimeMs) {
    return hit.idx;
  }
  const idx = parsePackIndex(await fs.promises.readFile(idxPath), hashLength);
  indexCache.set(idxPath, { mtimeMs: st.mtimeMs, idx });
  return idx;
}

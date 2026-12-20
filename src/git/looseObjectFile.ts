// Decode a loose object file (.git/objects/xx/yyyy...) keeping the byte offset of every
// field, and render it as text without hiding or changing any stored value.
// No VS Code dependency.
//
// A loose object file is a zlib stream (RFC 1950) whose decompressed content is
//   "<type> <size>\0<body>"
// and whose object id is the SHA-1 (or SHA-256) of that decompressed content.

import { T, tr } from './i18n';
import { checksumResultLines } from './checksum';
import { createHash } from 'crypto';
import * as zlib from 'zlib';
import { parseSignature } from './objects';

export interface ZlibLayout {
  /** Total size of the file on disk. */
  fileSize: number;
  /** Offset of the zlib stream in the file (0 for loose objects). */
  offset: number;
  /** Length of the zlib stream (header + deflate data + adler-32). */
  length: number;
  cmf: number;
  flg: number;
  /** 8 = deflate. */
  method: number;
  /** LZ77 window size in bytes (2^(CINFO+8)). */
  windowSize: number;
  /** FLG bit 5: a preset dictionary id follows the header. */
  hasDictionary: boolean;
  dictId?: number;
  /** FLG bits 6-7: 0 fastest .. 3 maximum compression. */
  level: number;
  /** (CMF*256 + FLG) must be a multiple of 31. */
  headerCheckOk: boolean;
  /** Offset and length of the raw deflate data. */
  deflateOffset: number;
  deflateLength: number;
  adlerOffset: number;
  adlerStored: number;
  adlerComputed: number;
  /** Bytes after the end of the zlib stream (normally none). */
  trailing: Buffer;
}

export interface HeaderLine {
  /** Offset in the decompressed content. */
  offset: number;
  /** Length including the terminating "\n" (if present). */
  length: number;
  /** "continuation" lines start with a space and belong to the previous header. */
  continuation: boolean;
  key: string;
  value: string;
}

export interface TreeEntryLayout {
  offset: number;
  length: number;
  mode: string;
  name: string;
  oid: string;
}

/** Field layout of a commit/tag/tree body. Offsets are in the decompressed content. */
export interface ObjectBodyLayout {
  /** commit / tag */
  headerLines?: HeaderLine[];
  /** Offset of the blank line separating headers from the message (-1 if absent). */
  blankLineOffset?: number;
  messageOffset?: number;
  message?: Buffer;
  /** tree */
  treeEntries?: TreeEntryLayout[];
  /** Body bytes after the last complete tree entry, if the tree is truncated. */
  treeTrailing?: Buffer;
}

export interface LooseObjectLayout extends ObjectBodyLayout {
  zlib: ZlibLayout;
  /** Decompressed content (header + body). */
  content: Buffer;
  /** Object id computed from the content. */
  computedOid: string;
  type: string;
  /** Size as written in the header. */
  declaredSize: number;
  /** Length of "<type> <size>\0". */
  headerLength: number;
  body: Buffer;
}

export class LooseObjectParseError extends Error {}

export function adler32(buf: Buffer): number {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Inflate a zlib stream, returning the output and how many input bytes the stream used. */
function inflateWithLength(buf: Buffer): { output: Buffer; consumed: number } {
  // `info: true` makes inflateSync return { buffer, engine }; engine.bytesWritten is the
  // number of compressed bytes consumed, which tells us where the stream ends.
  const r = zlib.inflateSync(buf, { info: true } as zlib.ZlibOptions) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  return { output: r.buffer, consumed: r.engine.bytesWritten };
}

/** Decode the zlib stream that starts at `start` in `file` and describe its fields. */
export function parseZlibStream(file: Buffer, start = 0): { zlib: ZlibLayout; output: Buffer } {
  if (file.length - start < 6) {
    throw new LooseObjectParseError(`too short for a zlib stream (${file.length - start} bytes)`);
  }
  let inflated: { output: Buffer; consumed: number };
  try {
    inflated = inflateWithLength(start === 0 ? file : file.subarray(start));
  } catch (err) {
    throw new LooseObjectParseError(`zlib inflate failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const content = inflated.output;
  const cmf = file[start];
  const flg = file[start + 1];
  const hasDictionary = (flg & 0x20) !== 0;
  const deflateOffset = start + (hasDictionary ? 6 : 2);
  const end = start + inflated.consumed;
  const adlerOffset = end - 4;
  const z: ZlibLayout = {
    fileSize: file.length,
    offset: start,
    length: inflated.consumed,
    cmf,
    flg,
    method: cmf & 0x0f,
    windowSize: 1 << ((cmf >> 4) + 8),
    hasDictionary,
    dictId: hasDictionary ? file.readUInt32BE(start + 2) : undefined,
    level: flg >> 6,
    headerCheckOk: ((cmf << 8) | flg) % 31 === 0,
    deflateOffset,
    deflateLength: adlerOffset - deflateOffset,
    adlerOffset,
    adlerStored: file.readUInt32BE(adlerOffset),
    adlerComputed: adler32(content),
    trailing: file.subarray(end),
  };
  return { zlib: z, output: content };
}

export function parseLooseObjectFile(file: Buffer, hashLength = 20): LooseObjectLayout {
  const { zlib: z, output: content } = parseZlibStream(file, 0);

  const nul = content.indexOf(0);
  if (nul < 0) {
    throw new LooseObjectParseError('decompressed content has no NUL after the "<type> <size>" header');
  }
  const header = content.toString('latin1', 0, nul);
  const m = /^(\S+) (\d+)$/.exec(header);
  if (!m) {
    throw new LooseObjectParseError(`invalid object header "${header}"`);
  }
  const body = content.subarray(nul + 1);
  const layout: LooseObjectLayout = {
    zlib: z,
    content,
    computedOid: createHash(hashLength === 32 ? 'sha256' : 'sha1').update(content).digest('hex'),
    type: m[1],
    declaredSize: Number(m[2]),
    headerLength: nul + 1,
    body,
  };

  Object.assign(layout, parseObjectBody(layout.type, content, layout.headerLength, hashLength));
  return layout;
}

/** Find the fields of a commit/tag/tree body that starts at `start` in `content`. */
export function parseObjectBody(type: string, content: Buffer, start: number, hashLength = 20): ObjectBodyLayout {
  if (type === 'commit' || type === 'tag') {
    return parseHeaderBody(content, start);
  }
  if (type === 'tree') {
    return parseTreeBody(content, start, hashLength);
  }
  return {};
}

function parseHeaderBody(content: Buffer, start: number): ObjectBodyLayout {
  const layout: ObjectBodyLayout = {};
  const lines: HeaderLine[] = [];
  let pos = start;
  layout.blankLineOffset = -1;
  while (pos < content.length) {
    const nl = content.indexOf(0x0a, pos);
    const end = nl < 0 ? content.length : nl;
    if (end === pos) {
      layout.blankLineOffset = pos;
      pos = end + 1;
      break;
    }
    const text = content.toString('utf8', pos, end);
    const continuation = text.startsWith(' ');
    const sp = text.indexOf(' ', continuation ? 1 : 0);
    lines.push({
      offset: pos,
      length: (nl < 0 ? end : end + 1) - pos,
      continuation,
      key: continuation ? '' : sp < 0 ? text : text.slice(0, sp),
      value: continuation ? text.slice(1) : sp < 0 ? '' : text.slice(sp + 1),
    });
    pos = nl < 0 ? content.length : nl + 1;
  }
  layout.headerLines = lines;
  layout.messageOffset = Math.min(pos, content.length);
  layout.message = content.subarray(layout.messageOffset);
  return layout;
}

function parseTreeBody(content: Buffer, start: number, hashLength: number): ObjectBodyLayout {
  const layout: ObjectBodyLayout = {};
  const entries: TreeEntryLayout[] = [];
  let pos = start;
  while (pos < content.length) {
    const sp = content.indexOf(0x20, pos);
    const nul = sp < 0 ? -1 : content.indexOf(0, sp + 1);
    if (sp < 0 || nul < 0 || nul + 1 + hashLength > content.length) {
      break;
    }
    entries.push({
      offset: pos,
      length: nul + 1 + hashLength - pos,
      mode: content.toString('latin1', pos, sp),
      name: content.toString('utf8', sp + 1, nul),
      oid: content.toString('hex', nul + 1, nul + 1 + hashLength),
    });
    pos = nul + 1 + hashLength;
  }
  layout.treeEntries = entries;
  if (pos < content.length) {
    layout.treeTrailing = content.subarray(pos);
  }
  return layout;
}

// ---------------------------------------------------------------------------
// Text rendering

export interface FormatLooseObjectOptions {
  /** Object id taken from the file path (objects/ab/cdef... -> abcdef...). */
  oidFromPath?: string;
  /** Ref labels from refs.buildRefLabels(), shown only in the summary. */
  labels?: Map<string, string[]>;
  /** Max bytes of blob/message shown before truncating. */
  maxBodyBytes?: number;
}

export function hex(n: number, width: number): string {
  return '0x' + n.toString(16).padStart(width, '0');
}

export function hexdumpLines(buf: Buffer, baseOffset: number, prefix: string, max = 64 * 1024): string[] {
  const out: string[] = [];
  const shown = buf.subarray(0, max);
  for (let i = 0; i < shown.length; i += 16) {
    const chunk = shown.subarray(i, i + 16);
    const hexStr = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...chunk].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
    out.push(`${prefix}${(baseOffset + i).toString(16).padStart(8, '0')}  ${hexStr.padEnd(47)}  ${ascii}`);
  }
  if (buf.length > max) {
    out.push(T`${prefix}... (${buf.length - max} more bytes not shown)`);
  }
  return out;
}

/** Same heuristic as git: a NUL byte in the first 8000 bytes means binary. */
export function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0);
}

/** Show text verbatim, one stored line per output line, with its offset. */
function textLines(buf: Buffer, baseOffset: number, max: number): string[] {
  const out: string[] = [];
  const shown = buf.subarray(0, max);
  let pos = 0;
  while (pos < shown.length) {
    const nl = shown.indexOf(0x0a, pos);
    const end = nl < 0 ? shown.length : nl;
    const text = shown.toString('utf8', pos, end);
    out.push(`  @d${hex(baseOffset + pos, 6)} | ${text}${nl < 0 ? T`   (no newline at end)` : ''}`);
    pos = end + 1;
  }
  if (buf.length > max) {
    out.push(T`  ... (${buf.length - max} more bytes not shown)`);
  }
  return out;
}

function describeTreeMode(mode: string): string {
  switch (mode) {
    case '40000': return 'tree (directory)';
    case '100644': return 'blob (regular file)';
    case '100755': return 'blob (executable file)';
    case '120000': return 'blob (symbolic link)';
    case '160000': return 'commit (submodule)';
    default: return 'unusual mode';
  }
}

/** "Name <email> 1700000000 +0900" -> "2023-11-15 07:13:20 +0900" */
function describeSignature(value: string): string | undefined {
  const sig = parseSignature(value);
  if (!sig) {
    return undefined;
  }
  const sign = sig.timezone.startsWith('-') ? -1 : 1;
  const offsetMin = sign * (Number(sig.timezone.slice(1, 3)) * 60 + Number(sig.timezone.slice(3, 5)));
  const d = new Date((sig.timestamp + offsetMin * 60) * 1000);
  return d.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '') + ' ' + sig.timezone;
}

export const FLEVEL_NAMES = ['fastest', 'fast', 'default', 'maximum'];

const SIGNATURE_KEYS = new Set(['author', 'committer', 'tagger']);

/** Render a loose object file as text. Every stored field is shown, in file order. */
export function formatLooseObject(o: LooseObjectLayout, opts: FormatLooseObjectOptions = {}): string {
  const L: string[] = [];
  const z = o.zlib;
  const max = opts.maxBodyBytes ?? 1024 * 1024;
  const rule = '='.repeat(78);
  const oidMatches = opts.oidFromPath === undefined || opts.oidFromPath === o.computedOid;
  const adlerOk = z.adlerStored === z.adlerComputed;
  const sizeOk = o.declaredSize === o.body.length;

  L.push(T`# Git loose object — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields`);
  L.push(T`# PART 1 repeats or derives a few values for a quick look; it adds nothing to the file.`);
  L.push('');

  // ---- PART 1
  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`object       ${o.computedOid}`);
  L.push(T`type         ${o.type}`);
  L.push(T`size         ${o.body.length} bytes (decompressed body)`);
  L.push(T`on disk      ${z.fileSize} bytes (zlib, FLEVEL ${z.level} = ${tr(FLEVEL_NAMES[z.level])})`);
  L.push(T`object id    ${oidMatches ? T`OK` : T`MISMATCH`} — hash of the decompressed content` +
    (opts.oidFromPath ? (oidMatches ? T` equals the file name` : T`; file name says ${opts.oidFromPath}`) : ''));
  L.push(T`checks       zlib header ${z.headerCheckOk ? T`OK` : T`BAD`}, adler-32 ${adlerOk ? T`OK` : T`MISMATCH`}, ` +
    T`size ${sizeOk ? T`OK` : T`MISMATCH`}${z.trailing.length ? T`, ${z.trailing.length} trailing byte(s)` : ''}`);
  const labels = opts.labels?.get(o.computedOid);
  L.push(T`refs here    ${labels && labels.length ? labels.join(', ') : T`(none)`}`);
  if (o.headerLines) {
    const first = o.message?.toString('utf8').split('\n')[0] ?? '';
    L.push(T`subject      ${first}`);
  }
  if (o.treeEntries) {
    L.push(T`entries      ${o.treeEntries.length}`);
  }
  if (o.type === 'blob') {
    L.push(T`content      ${isBinary(o.body) ? T`binary (contains NUL bytes)` : T`text`}`);
  }
  L.push('');
  L.push('');

  // ---- PART 2
  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x...  = byte offset in the file on disk (compressed)`);
  L.push(T`#   @d0x... = byte offset in the decompressed content`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');

  L.push(T`## 1. zlib stream (on disk)  @${hex(0, 8)}, ${z.fileSize} bytes`);
  L.push('');
  L.push(...formatZlibLines(z, '1', 'section 2'));
  if (z.trailing.length) {
    L.push(T`### 1.4 bytes after the zlib stream  @${hex(z.adlerOffset + 4, 8)}, ${z.trailing.length} bytes`);
    L.push(T`(not part of the object; git normally writes none)`);
    L.push(...hexdumpLines(z.trailing, z.adlerOffset + 4, '    '));
    L.push('');
  }

  L.push(T`## 2. Decompressed content  @d${hex(0, 6)}, ${o.content.length} bytes`);
  L.push(T`#   the object id is the ${o.computedOid.length === 64 ? T`SHA-256` : T`SHA-1`} of these bytes`);
  L.push('');
  L.push(T`### 2.1 object header  @d${hex(0, 6)}, ${o.headerLength} bytes  "<type> <size>\\0"`);
  L.push(T`type         ${o.type}`);
  L.push(T`(space)`);
  L.push(T`size         ${o.declaredSize}  (${sizeOk ? T`matches` : T`does NOT match: body is ${o.body.length} bytes`})`);
  L.push(T`(NUL)`);
  L.push('');
  L.push(T`### 2.2 body (${o.type})  @d${hex(o.headerLength, 6)}, ${o.body.length} bytes`);

  L.push(...formatBodyLines(o.type, o.content, o.headerLength, o, max, o.computedOid.length));
  L.push('');
  return L.join('\n');
}

/**
 * Lines describing the fields of a zlib stream (header, deflate range, adler-32).
 * @param section section number prefix, e.g. "1" -> "### 1.1 zlib header"
 */
export function formatZlibLines(z: ZlibLayout, section: string, resultName: string): string[] {
  const L: string[] = [];
  const adlerOk = z.adlerStored === z.adlerComputed;
  L.push(T`### ${section}.1 zlib header  @${hex(z.offset, 8)}, ${z.hasDictionary ? 6 : 2} bytes`);
  L.push(T`CMF          ${hex(z.cmf, 2)}`);
  L.push(T`  method       ${z.method}${z.method === 8 ? T` (deflate)` : T` (unknown)`}`);
  L.push(T`  window       ${z.cmf >> 4} (${z.windowSize} bytes)`);
  L.push(T`FLG          ${hex(z.flg, 2)}`);
  L.push(T`  check bits   ${z.flg & 0x1f} (${z.headerCheckOk ? T`OK` : T`BAD`}: CMF*256+FLG ${z.headerCheckOk ? T`is` : T`is not`} a multiple of 31)`);
  L.push(T`  dictionary   ${z.hasDictionary ? T`yes` : T`no`}`);
  L.push(T`  FLEVEL       ${z.level} (${tr(FLEVEL_NAMES[z.level])}; informational, set by the compressor)`);
  if (z.dictId !== undefined) {
    L.push(T`DICTID       ${hex(z.dictId, 8)}`);
  }
  L.push('');
  L.push(T`### ${section}.2 deflate data  @${hex(z.deflateOffset, 8)}, ${z.deflateLength} bytes`);
  L.push(T`(compressed bit stream; its decompressed result is ${resultName}. Raw bytes: right-click → Open Raw File)`);
  L.push('');
  L.push(T`### ${section}.3 adler-32 checksum  @${hex(z.adlerOffset, 8)}, 4 bytes`);
  L.push(T`stored       ${hex(z.adlerStored, 8)}`);
  L.push(...checksumResultLines(hex(z.adlerComputed, 8), adlerOk, T`adler-32 of the decompressed content`));
  L.push('');
  return L;
}

/** Lines describing an object body (commit/tag header lines + message, tree entries, blob content). */
export function formatBodyLines(
  type: string, content: Buffer, start: number, b: ObjectBodyLayout, max: number, oidLength: number,
): string[] {
  const L: string[] = [];
  const body = content.subarray(start);
  if (b.headerLines) {
    L.push(T`#   header lines are "<key> <value>\\n"; a line starting with a space continues the previous value`);
    L.push('');
    for (const h of b.headerLines) {
      const at = `@d${hex(h.offset, 6)}`;
      if (h.continuation) {
        L.push(`${at}  ${''.padEnd(10)} ${h.value}`);
        continue;
      }
      const note = SIGNATURE_KEYS.has(h.key) ? describeSignature(h.value) : undefined;
      L.push(`${at}  ${h.key.padEnd(10)} ${h.value}${note ? `   (${note})` : ''}`);
    }
    if (b.blankLineOffset !== undefined && b.blankLineOffset >= 0) {
      L.push(T`@d${hex(b.blankLineOffset, 6)}  (empty line: end of headers)`);
      L.push('');
      L.push(T`message  @d${hex(b.messageOffset!, 6)}, ${b.message!.length} bytes`);
      L.push(...textLines(b.message!, b.messageOffset!, max));
    } else {
      L.push(T`(no empty line: this object has no message)`);
    }
  } else if (b.treeEntries) {
    L.push(T`#   each entry is "<mode> <name>\\0" followed by the raw object id bytes`);
    L.push('');
    L.push(T`#  offset     mode    object${' '.repeat(oidLength - 6)}  name   (kind)`);
    for (const e of b.treeEntries) {
      L.push(`@d${hex(e.offset, 6)}  ${e.mode.padStart(6)}  ${e.oid}  ${e.name}   (${describeTreeMode(e.mode)})`);
    }
    if (b.treeTrailing) {
      L.push(T`(${b.treeTrailing.length} byte(s) at the end do not form a complete entry)`);
      L.push(...hexdumpLines(b.treeTrailing, content.length - b.treeTrailing.length, '    '));
    }
  } else if (type === 'blob' && !isBinary(body)) {
    L.push(T`#   text content, one stored line per line below`);
    L.push(...textLines(body, start, max));
  } else {
    L.push(type === 'blob' ? T`#   binary content (hex dump, offsets in the decompressed content)` :
      T`#   unknown object type "${type}" (hex dump)`);
    L.push(...hexdumpLines(body, start, '    ', max));
  }
  return L;
}

// Decode the binary `.git/index` file (the staging area / "dircache") into plain data,
// and render it as text without hiding or changing any field.
// No VS Code dependency.
//
// Format reference: https://git-scm.com/docs/index-format

import { T, tr } from './i18n';
import { createHash } from 'crypto';
import { Ewah, ewahLines, parseEwah, setBits } from './ewah';

export interface IndexEntry {
  /** Byte offset of the entry from the start of the file. */
  offset: number;
  /** Byte length of the entry, including padding. */
  length: number;
  ctimeSec: number;
  ctimeNsec: number;
  mtimeSec: number;
  mtimeNsec: number;
  dev: number;
  ino: number;
  /** Raw 32-bit mode (object type bits + unix permission bits). */
  mode: number;
  uid: number;
  gid: number;
  /** File size on disk, truncated to 32 bits. */
  size: number;
  oid: string;
  /** Raw 16-bit flags field. */
  flags: number;
  assumeValid: boolean;
  extended: boolean;
  /** 0 = normal, 1 = base, 2 = ours, 3 = theirs (merge conflicts). */
  stage: number;
  /** Name length stored in the flags (0xFFF means "4095 or more"). */
  nameLength: number;
  /** Raw 16-bit extended flags (version 3+ and only when `extended`). */
  extendedFlags?: number;
  skipWorktree: boolean;
  intentToAdd: boolean;
  /** Version 4 only: number of bytes removed from the previous path. */
  prefixStrip?: number;
  /** Version 4 only: the suffix actually stored in the file. */
  storedSuffix?: string;
  path: string;
}

export interface TreeCacheEntry {
  path: string;
  /** -1 means the entry is invalidated (no oid stored). */
  entryCount: number;
  subtreeCount: number;
  oid?: string;
}

export interface ResolveUndoEntry {
  path: string;
  /** Octal mode strings for stages 1, 2, 3 ("0" = missing). */
  modes: [string, string, string];
  oids: [string | undefined, string | undefined, string | undefined];
}

export interface IndexExtension {
  offset: number;
  signature: string;
  size: number;
  /** Optional extensions start with an uppercase letter and may be ignored by git. */
  optional: boolean;
  data: Buffer;
  tree?: TreeCacheEntry[];
  resolveUndo?: ResolveUndoEntry[];
  /** EOIE: offset of the end of entries. */
  endOfIndexOffset?: number;
  endOfIndexHash?: string;
  /** FSMN: what the file system monitor last told git. */
  fsmonitor?: FsmonitorExtension;
  /** Set when a known extension could not be decoded; the raw data is still shown. */
  decodeError?: string;
}

/**
 * FSMN extension (core.fsmonitor): <version: 4> then, for version 1, <timestamp in ns: 8>, for version 2,
 * <token: NUL-terminated string>; then <bitmap size: 4> <EWAH bitmap>. Bit i set = entry i was not
 * reported unchanged, so git must check that file itself. Reference: fsmonitor.c, index-format.
 */
export interface FsmonitorExtension {
  version: number;
  /** Offsets in the index file. */
  versionOffset: number;
  tokenOffset: number;
  /** Version 1: nanoseconds since 1970 when the monitor was last asked. */
  timestampNs?: bigint;
  /** Version 2: the token to hand back to the monitor next time. */
  token?: string;
  bitmapSizeOffset: number;
  bitmapSize: number;
  bitmap: Ewah;
  /** Entry numbers whose bit is set. */
  dirty: number[];
}

function parseFsmonitorExtension(buf: Buffer, start: number, end: number): FsmonitorExtension {
  let pos = start;
  const need = (n: number, what: string) => {
    if (pos + n > end) throw new Error(`FSMN: truncated ${what}`);
  };
  need(4, 'version');
  const version = buf.readUInt32BE(pos);
  const versionOffset = pos;
  pos += 4;
  const tokenOffset = pos;
  const ext: Partial<FsmonitorExtension> = { version, versionOffset, tokenOffset };
  if (version === 1) {
    need(8, 'timestamp');
    ext.timestampNs = buf.readBigUInt64BE(pos);
    pos += 8;
  } else if (version === 2) {
    const nul = buf.indexOf(0, pos);
    if (nul < 0 || nul >= end) throw new Error('FSMN: unterminated token');
    ext.token = buf.toString('utf8', pos, nul);
    pos = nul + 1;
  } else {
    throw new Error(`FSMN: unknown version ${version}`);
  }
  need(4, 'bitmap size');
  ext.bitmapSizeOffset = pos;
  ext.bitmapSize = buf.readUInt32BE(pos);
  pos += 4;
  need(ext.bitmapSize, 'bitmap');
  ext.bitmap = parseEwah(buf.subarray(0, pos + ext.bitmapSize), pos);
  ext.dirty = setBits(ext.bitmap.bits);
  return ext as FsmonitorExtension;
}

export interface GitIndex {
  fileSize: number;
  signature: string;
  version: number;
  entryCount: number;
  hashLength: number;
  entries: IndexEntry[];
  extensions: IndexExtension[];
  checksum: string;
  computedChecksum: string;
  checksumOk: boolean;
}

export class IndexParseError extends Error {}

/** Read the variable-width offset integer used by index v4 (same encoding as OFS_DELTA). */
function readVarint(buf: Buffer, pos: number): { value: number; next: number } {
  let c = buf[pos++];
  let value = c & 0x7f;
  while (c & 0x80) {
    if (pos >= buf.length) {
      throw new IndexParseError('truncated varint');
    }
    c = buf[pos++];
    value = ((value + 1) * 128) + (c & 0x7f);
  }
  return { value, next: pos };
}

function need(buf: Buffer, pos: number, n: number, what: string): void {
  if (pos + n > buf.length) {
    throw new IndexParseError(`unexpected end of file while reading ${what} at offset ${pos}`);
  }
}

/**
 * Parse an index file.
 * @param hashLength 20 for SHA-1 repositories (default), 32 for SHA-256.
 */
export function parseIndex(buf: Buffer, hashLength = 20): GitIndex {
  need(buf, 0, 12 + hashLength, 'header');
  const signature = buf.toString('latin1', 0, 4);
  if (signature !== 'DIRC') {
    throw new IndexParseError(`not an index file: signature is "${signature}", expected "DIRC"`);
  }
  const version = buf.readUInt32BE(4);
  if (version < 2 || version > 4) {
    throw new IndexParseError(`unsupported index version ${version}`);
  }
  const entryCount = buf.readUInt32BE(8);
  const end = buf.length - hashLength;

  const entries: IndexEntry[] = [];
  let pos = 12;
  let prevPath = '';
  for (let i = 0; i < entryCount; i++) {
    const start = pos;
    need(buf, pos, 40 + hashLength + 2, `entry #${i}`);
    const u32 = (k: number) => buf.readUInt32BE(start + k * 4);
    const ctimeSec = u32(0), ctimeNsec = u32(1), mtimeSec = u32(2), mtimeNsec = u32(3);
    const dev = u32(4), ino = u32(5), mode = u32(6), uid = u32(7), gid = u32(8), size = u32(9);
    pos += 40;
    const oid = buf.toString('hex', pos, pos + hashLength);
    pos += hashLength;
    const flags = buf.readUInt16BE(pos);
    pos += 2;
    const extended = (flags & 0x4000) !== 0;
    let extendedFlags: number | undefined;
    if (extended) {
      if (version < 3) {
        throw new IndexParseError(`entry #${i} has the extended flag set in a version ${version} index`);
      }
      need(buf, pos, 2, `extended flags of entry #${i}`);
      extendedFlags = buf.readUInt16BE(pos);
      pos += 2;
    }

    let entryPath: string;
    let prefixStrip: number | undefined;
    let storedSuffix: string | undefined;
    if (version === 4) {
      const v = readVarint(buf, pos);
      prefixStrip = v.value;
      pos = v.next;
      const nul = buf.indexOf(0, pos);
      if (nul < 0 || nul >= end) {
        throw new IndexParseError(`unterminated path in entry #${i}`);
      }
      storedSuffix = buf.toString('utf8', pos, nul);
      const prev = Buffer.from(prevPath, 'utf8');
      if (prefixStrip > prev.length) {
        throw new IndexParseError(`entry #${i} strips ${prefixStrip} bytes from a ${prev.length}-byte path`);
      }
      entryPath = Buffer.concat([prev.subarray(0, prev.length - prefixStrip), buf.subarray(pos, nul)]).toString('utf8');
      pos = nul + 1;
    } else {
      const nul = buf.indexOf(0, pos);
      if (nul < 0 || nul >= end) {
        throw new IndexParseError(`unterminated path in entry #${i}`);
      }
      entryPath = buf.toString('utf8', pos, nul);
      // 1-8 NUL bytes so that the entry length is a multiple of 8.
      const len = nul - start;
      pos = start + ((len + 8) & ~7);
    }
    prevPath = entryPath;

    entries.push({
      offset: start,
      length: pos - start,
      ctimeSec, ctimeNsec, mtimeSec, mtimeNsec, dev, ino, mode, uid, gid, size, oid,
      flags,
      assumeValid: (flags & 0x8000) !== 0,
      extended,
      stage: (flags >> 12) & 0x3,
      nameLength: flags & 0xfff,
      extendedFlags,
      skipWorktree: extendedFlags !== undefined && (extendedFlags & 0x4000) !== 0,
      intentToAdd: extendedFlags !== undefined && (extendedFlags & 0x2000) !== 0,
      prefixStrip,
      storedSuffix,
      path: entryPath,
    });
  }

  const extensions: IndexExtension[] = [];
  while (pos + 8 <= end) {
    const offset = pos;
    const sig = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32BE(pos + 4);
    pos += 8;
    need(buf, pos, size, `extension "${sig}"`);
    if (pos + size > end) {
      throw new IndexParseError(`extension "${sig}" runs into the trailing checksum`);
    }
    const data = buf.subarray(pos, pos + size);
    pos += size;
    const ext: IndexExtension = { offset, signature: sig, size, optional: sig[0] >= 'A' && sig[0] <= 'Z', data };
    try {
      if (sig === 'TREE') {
        ext.tree = parseTreeExtension(data, hashLength);
      } else if (sig === 'REUC') {
        ext.resolveUndo = parseResolveUndo(data, hashLength);
      } else if (sig === 'FSMN') {
        ext.fsmonitor = parseFsmonitorExtension(buf, pos - size, pos);
      } else if (sig === 'EOIE' && data.length >= 4) {
        ext.endOfIndexOffset = data.readUInt32BE(0);
        ext.endOfIndexHash = data.toString('hex', 4);
      }
    } catch (err) {
      ext.decodeError = String(err instanceof Error ? err.message : err);
    }
    extensions.push(ext);
  }
  if (pos !== end) {
    throw new IndexParseError(`${end - pos} unexpected byte(s) before the trailing checksum at offset ${pos}`);
  }

  const checksum = buf.toString('hex', end);
  const algo = hashLength === 32 ? 'sha256' : 'sha1';
  const computedChecksum = createHash(algo).update(buf.subarray(0, end)).digest('hex');
  return {
    fileSize: buf.length,
    signature,
    version,
    entryCount,
    hashLength,
    entries,
    extensions,
    checksum,
    computedChecksum,
    // git may write an all-zero checksum when index.skipHash is enabled.
    checksumOk: checksum === computedChecksum,
  };
}

function parseTreeExtension(data: Buffer, hashLength: number): TreeCacheEntry[] {
  const out: TreeCacheEntry[] = [];
  let pos = 0;
  while (pos < data.length) {
    const nul = data.indexOf(0, pos);
    if (nul < 0) throw new Error('TREE: unterminated path');
    const p = data.toString('utf8', pos, nul);
    pos = nul + 1;
    const nl = data.indexOf(0x0a, pos);
    if (nl < 0) throw new Error('TREE: missing newline');
    const [countStr, subStr] = data.toString('latin1', pos, nl).split(' ');
    pos = nl + 1;
    const entryCount = Number(countStr);
    const subtreeCount = Number(subStr);
    let oid: string | undefined;
    if (entryCount >= 0) {
      if (pos + hashLength > data.length) throw new Error('TREE: truncated object name');
      oid = data.toString('hex', pos, pos + hashLength);
      pos += hashLength;
    }
    out.push({ path: p, entryCount, subtreeCount, oid });
  }
  return out;
}

function parseResolveUndo(data: Buffer, hashLength: number): ResolveUndoEntry[] {
  const out: ResolveUndoEntry[] = [];
  let pos = 0;
  const cstr = () => {
    const nul = data.indexOf(0, pos);
    if (nul < 0) throw new Error('REUC: unterminated string');
    const s = data.toString('utf8', pos, nul);
    pos = nul + 1;
    return s;
  };
  while (pos < data.length) {
    const p = cstr();
    const modes = [cstr(), cstr(), cstr()] as [string, string, string];
    const oids = modes.map((m) => {
      if (parseInt(m, 8) === 0) return undefined;
      if (pos + hashLength > data.length) throw new Error('REUC: truncated object name');
      const oid = data.toString('hex', pos, pos + hashLength);
      pos += hashLength;
      return oid;
    }) as [string | undefined, string | undefined, string | undefined];
    out.push({ path: p, modes, oids });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text rendering

const EXTENSION_NAMES: Record<string, string> = {
  TREE: 'cache tree',
  REUC: 'resolve undo',
  link: 'split index',
  UNTR: 'untracked cache',
  FSMN: 'file system monitor cache',
  EOIE: 'end of index entry',
  IEOT: 'index entry offset table',
  sdir: 'sparse directory entries',
};

const STAGE_NAMES = ['0 (normal)', '1 (base)', '2 (ours)', '3 (theirs)'];

function hex(n: number, width: number): string {
  return '0x' + n.toString(16).padStart(width, '0');
}

function describeMode(mode: number): string {
  const octal = mode.toString(8).padStart(6, '0');
  const type = (mode >> 12) & 0xf;
  const kind =
    type === 0b1000 ? ((mode & 0o111) ? 'regular file, executable' : 'regular file') :
    type === 0b1010 ? 'symbolic link' :
    type === 0b1110 ? 'gitlink (submodule)' :
    'unknown type';
  return `${octal} (${kind})`;
}

function describeTime(sec: number, nsec: number): string {
  const iso = sec === 0 && nsec === 0 ? 'unset' : new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
  return `${sec}.${String(nsec).padStart(9, '0')}  (${iso})`;
}

function yesNo(b: boolean): string {
  return b ? 'yes' : 'no';
}

function hexdumpLines(buf: Buffer, baseOffset: number, max = 4096): string[] {
  const out: string[] = [];
  const shown = buf.subarray(0, max);
  for (let i = 0; i < shown.length; i += 16) {
    const chunk = shown.subarray(i, i + 16);
    const hexStr = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...chunk].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
    out.push(`    ${(baseOffset + i).toString(16).padStart(8, '0')}  ${hexStr.padEnd(47)}  ${ascii}`);
  }
  if (buf.length > max) {
    out.push(`    ... (${buf.length - max} more bytes)`);
  }
  return out;
}

function fsmonitorLines(f: FsmonitorExtension, idx: GitIndex, at: (off: number) => string): string[] {
  const L: string[] = [];
  L.push(T`# Written when core.fsmonitor is set: a file system monitor (git's built-in fsmonitor--daemon,`);
  L.push(T`# Watchman, or a hook) tells git which files changed, so git status need not check every file.`);
  L.push(T`version      ${f.version}  ${at(f.versionOffset)}  (${f.version === 1 ? T`1 = time stamp` : T`2 = opaque token`})`);
  if (f.timestampNs !== undefined) {
    const ms = Number(f.timestampNs / 1000000n);
    L.push(T`timestamp    ${f.timestampNs}  ${at(f.tokenOffset)}  (nanoseconds; ${new Date(ms).toISOString()})`);
  } else {
    const m = /^builtin:([^:]*):(\d+)$/.exec(f.token ?? '');
    const what = m
      ? T`built-in fsmonitor--daemon: token id ${m[1]}, sequence number ${m[2]}`
      : T`token of a hook or Watchman; its meaning is up to the monitor`;
    L.push(T`token        "${f.token}"  ${at(f.tokenOffset)}, ${Buffer.byteLength(f.token ?? '') + 1} bytes with the NUL  (${what})`);
  }
  L.push(T`# Next time git hands this token back to the monitor and asks: "what changed since then?"`);
  L.push(T`bitmap size  ${f.bitmapSize}  ${at(f.bitmapSizeOffset)}`);
  L.push(T`bitmap       ${at(f.bitmap.offset)}, ${f.bitmap.length} bytes (EWAH; bit n = entry [n])`);
  L.push(...ewahLines(f.bitmap, '  ', 64));
  for (const w of f.bitmap.warnings) {
    L.push(T`  WARNING: ${w}`);
  }
  L.push(T`# bit set   = git must check the file itself (the monitor did not vouch for it)`);
  L.push(T`# bit clear = the monitor reported no change, so git trusts the entry without stat()`);
  L.push(T`# (shown as lowercase "h" by \`git ls-files -f\`)`);
  L.push(T`(entries to check: ${f.dirty.length} of ${idx.entryCount} — interpretation, not stored)`);
  for (const n of f.dirty.slice(0, 2000)) {
    L.push(`  [${n}] ${idx.entries[n]?.path ?? T`(no such entry)`}`);
  }
  if (f.dirty.length > 2000) {
    L.push(T`  ... (${f.dirty.length - 2000} more)`);
  }
  return L;
}

/** Render a parsed index as text. Every field stored in the file is shown. */
export function formatIndex(idx: GitIndex): string {
  const L: string[] = [];
  const at = (off: number) => `@${hex(off, 8)}`;

  const rule = '='.repeat(78);
  L.push(T`# Git index (.git/index) — decoded view`);
  L.push(T`# This view has two parts:`);
  L.push(T`#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)`);
  L.push(T`#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields`);
  L.push(T`# PART 1 repeats a few fields of PART 2 for a quick look; it adds no data of its own.`);
  L.push('');

  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer, one line per entry; details: see [n] in PART 2)`);
  L.push(rule);
  L.push(T`version ${idx.version}, ${idx.entryCount} entries, ${idx.extensions.length} extension(s)` +
    (idx.extensions.length ? ` [${idx.extensions.map((x) => x.signature).join(', ')}]` : '') +
    T`, checksum ${idx.checksumOk ? T`OK` : T`NOT OK`}`);
  L.push('');
  L.push(T`#   [n]  mode   object                                   stage  path`);
  L.push(T`#        (same columns as \`git ls-files --stage\`)`);
  idx.entries.forEach((e, i) => {
    L.push(`${`[${i}]`.padStart(5)}  ${e.mode.toString(8).padStart(6, '0')} ${e.oid} ${e.stage}      ${e.path}`);
  });
  L.push('');
  L.push('');

  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file`);
  L.push(T`#   text in (parentheses) is an interpretation; everything else is the stored value`);
  L.push(rule);
  L.push('');
  L.push(T`## 1. Header  ${at(0)}, 12 bytes`);
  L.push(T`signature    ${idx.signature}`);
  L.push(T`version      ${idx.version}`);
  L.push(T`entries      ${idx.entryCount}`);
  L.push(T`(file size   ${idx.fileSize} bytes — not stored, size of the whole file)`);
  L.push('');

  L.push(T`## 2. Entries (${idx.entries.length})  ${at(12)}`);
  L.push('');
  idx.entries.forEach((e, i) => {
    L.push(T`### [${i}] ${e.path}  ${at(e.offset)}, ${e.length} bytes`);
    L.push(T`ctime        ${describeTime(e.ctimeSec, e.ctimeNsec)}`);
    L.push(T`mtime        ${describeTime(e.mtimeSec, e.mtimeNsec)}`);
    L.push(T`dev          ${e.dev}`);
    L.push(T`ino          ${e.ino}`);
    L.push(T`mode         ${describeMode(e.mode)}`);
    L.push(T`uid          ${e.uid}`);
    L.push(T`gid          ${e.gid}`);
    L.push(T`size         ${e.size}`);
    L.push(T`object       ${e.oid}`);
    L.push(T`flags        ${hex(e.flags, 4)}`);
    L.push(T`  assume-valid   ${yesNo(e.assumeValid)}`);
    L.push(T`  extended       ${yesNo(e.extended)}`);
    L.push(T`  stage          ${tr(STAGE_NAMES[e.stage] ?? String(e.stage))}`);
    L.push(T`  name length    ${e.nameLength}${e.nameLength === 0xfff ? T` (4095 or longer)` : ''}`);
    if (e.extendedFlags !== undefined) {
      L.push(T`extended flags ${hex(e.extendedFlags, 4)}`);
      L.push(T`  skip-worktree  ${yesNo(e.skipWorktree)}`);
      L.push(T`  intent-to-add  ${yesNo(e.intentToAdd)}`);
    }
    if (e.prefixStrip !== undefined) {
      L.push(T`path prefix  strip ${e.prefixStrip} byte(s) from previous path, then append "${e.storedSuffix}"`);
    }
    L.push(T`path         ${e.path}`);
    L.push('');
  });

  L.push(T`## 3. Extensions (${idx.extensions.length})`);
  L.push('');
  for (const x of idx.extensions) {
    const name = EXTENSION_NAMES[x.signature] && tr(EXTENSION_NAMES[x.signature]);
    L.push(T`### ${x.signature}${name ? ` — ${name}` : ''}  ${at(x.offset)}, ${x.size} bytes of data${x.optional ? T` (optional)` : ''}`);
    if (x.decodeError) {
      L.push(T`(could not decode: ${x.decodeError})`);
    }
    if (x.tree) {
      L.push(T`# <path>  entries=<index entries covered>  subtrees=<n>  <tree object>`);
      for (const t of x.tree) {
        const p = t.path === '' ? '(root)' : t.path;
        const oid = t.oid ?? '(invalidated)';
        L.push(T`${p.padEnd(24)} entries=${String(t.entryCount).padEnd(4)} subtrees=${String(t.subtreeCount).padEnd(3)} ${oid}`);
      }
    } else if (x.resolveUndo) {
      for (const r of x.resolveUndo) {
        L.push(T`path ${r.path}`);
        r.modes.forEach((m, s) => L.push(T`  stage ${s + 1}  mode ${m.padStart(6)}  ${r.oids[s] ?? '-'}`));
      }
    } else if (x.fsmonitor) {
      L.push(...fsmonitorLines(x.fsmonitor, idx, at));
    } else if (x.endOfIndexOffset !== undefined) {
      L.push(T`end of entries offset  ${x.endOfIndexOffset} (${hex(x.endOfIndexOffset, 8)})`);
      L.push(T`extensions hash        ${x.endOfIndexHash}`);
    } else {
      L.push(T`(raw data)`);
      L.push(...hexdumpLines(x.data, x.offset + 8));
    }
    L.push('');
  }

  L.push(T`## 4. Checksum  ${at(idx.fileSize - idx.hashLength)}, ${idx.hashLength} bytes`);
  L.push(T`stored       ${idx.checksum}`);
  const algo = idx.hashLength === 32 ? T`SHA-256` : T`SHA-1`;
  if (idx.checksumOk) {
    // The value the viewer computed equals the stored one, so it is not shown a second time.
    L.push(T`result       OK  (the ${algo} of all preceding bytes, computed by this viewer, equals the stored value)`);
  } else {
    L.push(T`computed     ${idx.computedChecksum}  (${algo} of all preceding bytes)`);
    L.push(/^0+$/.test(idx.checksum)
      ? T`result       not stored (all zeros; index.skipHash is probably enabled)`
      : T`result       MISMATCH`);
  }
  L.push('');
  return L.join('\n');
}

// Decoding of git loose objects (.git/objects/xx/yyyy...).
// This module has no VS Code dependency so it can be unit tested with plain Node.

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

export type ObjectType = 'commit' | 'tree' | 'blob' | 'tag';

export interface RawObject {
  type: ObjectType;
  size: number;
  /** Object body (everything after the "<type> <size>\0" header). */
  body: Buffer;
}

export interface Signature {
  name: string;
  email: string;
  /** Seconds since epoch. */
  timestamp: number;
  /** Timezone as written by git, e.g. "+0900". */
  timezone: string;
  /** The original header value, kept for display. */
  raw: string;
}

export interface CommitObject {
  type: 'commit';
  oid: string;
  tree: string;
  parents: string[];
  author?: Signature;
  committer?: Signature;
  /** Headers other than tree/parent/author/committer (e.g. gpgsig, encoding, mergetag). */
  extraHeaders: { key: string; value: string }[];
  message: string;
}

export interface TagObject {
  type: 'tag';
  oid: string;
  object: string;
  objectType: string;
  tag: string;
  tagger?: Signature;
  extraHeaders: { key: string; value: string }[];
  message: string;
}

export type TreeEntryKind = 'blob' | 'tree' | 'commit' | 'symlink' | 'unknown';

export interface TreeEntry {
  /** Octal mode as stored, e.g. "100644", "40000". */
  mode: string;
  kind: TreeEntryKind;
  name: string;
  oid: string;
}

export interface TreeObject {
  type: 'tree';
  oid: string;
  entries: TreeEntry[];
}

export interface BlobObject {
  type: 'blob';
  oid: string;
  size: number;
  isBinary: boolean;
  content: Buffer;
}

export type GitObject = CommitObject | TagObject | TreeObject | BlobObject;

const OID_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

export function isOid(s: string): boolean {
  return OID_RE.test(s);
}

/** Path of a loose object inside a .git directory. */
export function looseObjectPath(gitDir: string, oid: string): string {
  return path.join(gitDir, 'objects', oid.slice(0, 2), oid.slice(2));
}

/**
 * If `filePath` points at a loose object file inside `gitDir`
 * (objects/ab/cdef...), return its object id; otherwise undefined.
 */
export function oidFromLoosePath(gitDir: string, filePath: string): string | undefined {
  const rel = path.relative(path.join(gitDir, 'objects'), filePath);
  const parts = rel.split(path.sep);
  if (parts.length !== 2) {
    return undefined;
  }
  const [dir, rest] = parts;
  if (!/^[0-9a-f]{2}$/.test(dir)) {
    return undefined;
  }
  const oid = dir + rest;
  return isOid(oid) ? oid : undefined;
}

/** Inflate and split the "<type> <size>\0" header of a loose object. */
export function decodeLooseObject(compressed: Buffer): RawObject {
  const data = zlib.inflateSync(compressed);
  const nul = data.indexOf(0);
  if (nul < 0) {
    throw new Error('Invalid git object: missing header terminator');
  }
  const header = data.subarray(0, nul).toString('ascii');
  const m = /^(commit|tree|blob|tag) (\d+)$/.exec(header);
  if (!m) {
    throw new Error(`Invalid git object header: "${header}"`);
  }
  const body = data.subarray(nul + 1);
  const size = Number(m[2]);
  if (body.length !== size) {
    throw new Error(`Git object size mismatch: header says ${size}, body is ${body.length}`);
  }
  return { type: m[1] as ObjectType, size, body };
}

/**
 * Read only the type from a loose object file ("<type> <size>\0" at the start of the inflated
 * data), inflating as little as possible. Returns undefined if the file is not a valid object.
 */
export async function readLooseObjectType(filePath: string): Promise<ObjectType | undefined> {
  const fh = await fs.promises.open(filePath, 'r');
  try {
    for (const want of [512, Infinity]) {
      const size = want === Infinity ? (await fh.stat()).size : want;
      const buf = Buffer.alloc(size);
      const { bytesRead } = await fh.read(buf, 0, size, 0);
      let data: Buffer;
      try {
        // Z_SYNC_FLUSH: return what can be inflated so far instead of failing on a cut-off stream.
        data = zlib.inflateSync(buf.subarray(0, bytesRead), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
      } catch {
        return undefined;
      }
      const m = /^(commit|tree|blob|tag) \d+\0/.exec(data.subarray(0, 32).toString('latin1'));
      if (m) {
        return m[1] as ObjectType;
      }
      if (bytesRead < size || data.length >= 32) {
        return undefined;
      }
    }
    return undefined;
  } finally {
    await fh.close();
  }
}

export async function readLooseObject(gitDir: string, oid: string): Promise<RawObject> {
  const compressed = await fs.promises.readFile(looseObjectPath(gitDir, oid));
  return decodeLooseObject(compressed);
}

export function parseSignature(raw: string): Signature | undefined {
  // "Name <email> 1700000000 +0900"
  const m = /^(.*) <([^>]*)> (-?\d+) ([+-]\d{4})$/.exec(raw);
  if (!m) {
    return undefined;
  }
  return { name: m[1], email: m[2], timestamp: Number(m[3]), timezone: m[4], raw };
}

/**
 * Parse the header block shared by commits and tags.
 * Continuation lines (starting with a space, used by gpgsig/mergetag) are joined with "\n".
 */
function parseHeaders(body: Buffer): { headers: { key: string; value: string }[]; message: string } {
  const text = body.toString('utf8');
  const sep = text.indexOf('\n\n');
  const headerText = sep >= 0 ? text.slice(0, sep) : text;
  const message = sep >= 0 ? text.slice(sep + 2) : '';
  const headers: { key: string; value: string }[] = [];
  for (const line of headerText.split('\n')) {
    if (line.startsWith(' ') && headers.length > 0) {
      headers[headers.length - 1].value += '\n' + line.slice(1);
      continue;
    }
    const sp = line.indexOf(' ');
    if (sp < 0) {
      headers.push({ key: line, value: '' });
    } else {
      headers.push({ key: line.slice(0, sp), value: line.slice(sp + 1) });
    }
  }
  return { headers, message };
}

export function parseCommit(oid: string, body: Buffer): CommitObject {
  const { headers, message } = parseHeaders(body);
  const commit: CommitObject = { type: 'commit', oid, tree: '', parents: [], extraHeaders: [], message };
  for (const h of headers) {
    switch (h.key) {
      case 'tree': commit.tree = h.value; break;
      case 'parent': commit.parents.push(h.value); break;
      case 'author': commit.author = parseSignature(h.value); break;
      case 'committer': commit.committer = parseSignature(h.value); break;
      default: commit.extraHeaders.push(h);
    }
  }
  return commit;
}

export function parseTag(oid: string, body: Buffer): TagObject {
  const { headers, message } = parseHeaders(body);
  const tag: TagObject = { type: 'tag', oid, object: '', objectType: '', tag: '', extraHeaders: [], message };
  for (const h of headers) {
    switch (h.key) {
      case 'object': tag.object = h.value; break;
      case 'type': tag.objectType = h.value; break;
      case 'tag': tag.tag = h.value; break;
      case 'tagger': tag.tagger = parseSignature(h.value); break;
      default: tag.extraHeaders.push(h);
    }
  }
  return tag;
}

function kindFromMode(mode: string): TreeEntryKind {
  if (mode === '40000' || mode === '040000') { return 'tree'; }
  if (mode === '160000') { return 'commit'; }
  if (mode === '120000') { return 'symlink'; }
  if (mode.startsWith('100')) { return 'blob'; }
  return 'unknown';
}

/**
 * Tree body: repeated "<mode> <name>\0<raw oid bytes>".
 * The oid length is 20 bytes for SHA-1 repositories and 32 for SHA-256.
 */
export function parseTree(oid: string, body: Buffer, hashBytes = 20): TreeObject {
  const entries: TreeEntry[] = [];
  let pos = 0;
  while (pos < body.length) {
    const sp = body.indexOf(0x20, pos);
    const nul = body.indexOf(0, sp + 1);
    if (sp < 0 || nul < 0 || nul + 1 + hashBytes > body.length) {
      throw new Error(`Invalid tree object at byte ${pos}`);
    }
    const mode = body.subarray(pos, sp).toString('ascii');
    const name = body.subarray(sp + 1, nul).toString('utf8');
    const entryOid = body.subarray(nul + 1, nul + 1 + hashBytes).toString('hex');
    entries.push({ mode, kind: kindFromMode(mode), name, oid: entryOid });
    pos = nul + 1 + hashBytes;
  }
  return { type: 'tree', oid, entries };
}

/** Same heuristic as git: a NUL byte in the first 8000 bytes means binary. */
export function looksBinary(content: Buffer): boolean {
  return content.subarray(0, 8000).includes(0);
}

export function parseObject(oid: string, raw: RawObject): GitObject {
  switch (raw.type) {
    case 'commit': return parseCommit(oid, raw.body);
    case 'tag': return parseTag(oid, raw.body);
    case 'tree': return parseTree(oid, raw.body, oid.length === 64 ? 32 : 20);
    case 'blob': return { type: 'blob', oid, size: raw.size, isBinary: looksBinary(raw.body), content: raw.body };
  }
}

export async function readObject(gitDir: string, oid: string): Promise<GitObject> {
  return parseObject(oid, await readLooseObject(gitDir, oid));
}

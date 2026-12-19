// One entry point for finding and reading an object, wherever it is stored
// (loose file or any packfile). No VS Code dependency.

import * as fs from 'fs';
import { GitObject, looseObjectPath, parseObject, ObjectType, readLooseObject } from './objects';
import { findPackedObject, PackReader } from './packFile';

export type ObjectLocation =
  | { kind: 'loose'; path: string }
  | { kind: 'packed'; packPath: string; offset: number };

/** @param packs pack list from listPacks(), to avoid listing the directory for every lookup */
export async function locateObject(gitDir: string, oid: string, hashLength = 20, packs?: string[]):
  Promise<ObjectLocation | undefined> {
  const loose = looseObjectPath(gitDir, oid);
  if (await fs.promises.access(loose).then(() => true, () => false)) {
    return { kind: 'loose', path: loose };
  }
  const packed = await findPackedObject(gitDir, oid, hashLength, packs);
  return packed ? { kind: 'packed', ...packed } : undefined;
}

/** Read type and content of any object (loose or packed, deltas resolved). */
export async function readObjectContent(gitDir: string, oid: string, hashLength = 20):
  Promise<{ type: string; content: Buffer } | undefined> {
  const loc = await locateObject(gitDir, oid, hashLength);
  if (!loc) {
    return undefined;
  }
  if (loc.kind === 'loose') {
    const raw = await readLooseObject(gitDir, oid);
    return { type: raw.type, content: raw.body };
  }
  const reader = await PackReader.open(loc.packPath, hashLength, (base) => readObjectContent(gitDir, base, hashLength));
  try {
    const r = await reader.resolve(loc.offset);
    return { type: r.type, content: r.content };
  } finally {
    reader.close();
  }
}

/** Read and parse any object (loose or packed). */
export async function readAnyObject(gitDir: string, oid: string, hashLength = 20): Promise<GitObject | undefined> {
  const r = await readObjectContent(gitDir, oid, hashLength);
  return r && parseObject(oid, { type: r.type as ObjectType, size: r.content.length, body: r.content });
}

/** Type, location and a one-line description of an object, for summaries and tree labels. */
export async function describeObject(gitDir: string, oid: string, hashLength = 20, packs?: string[]):
  Promise<{ type?: string; summary?: string; where?: 'loose' | 'packed'; content?: Buffer }> {
  const loc = await locateObject(gitDir, oid, hashLength, packs);
  if (!loc) {
    return {};
  }
  const r = await readObjectContent(gitDir, oid, hashLength).catch(() => undefined);
  if (!r) {
    return { where: loc.kind };
  }
  let summary: string | undefined;
  if (r.type === 'commit' || r.type === 'tag') {
    const text = r.content.toString('utf8');
    const sep = text.indexOf('\n\n');
    summary = sep >= 0 ? text.slice(sep + 2).split('\n')[0] : '';
    if (r.type === 'tag') {
      const target = /^object (\S+)/m.exec(text)?.[1];
      const ttype = /^type (\S+)/m.exec(text)?.[1];
      summary = `${summary}${target ? ` -> ${ttype ?? 'object'} ${target}` : ''}`;
    }
  } else if (r.type === 'blob') {
    summary = `${r.content.length} bytes`;
  } else if (r.type === 'tree') {
    summary = 'directory listing';
  }
  return { type: r.type, summary, where: loc.kind, content: r.content };
}

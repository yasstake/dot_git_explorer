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

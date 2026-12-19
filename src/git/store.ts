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

/**
 * Resolve abbreviated object ids (as in rebase todo lists or diff "index" lines) to full ids.
 * Only unique matches are returned. Pack indexes larger than `maxIdxBytes` are skipped.
 */
export async function resolveAbbrevs(gitDir: string, prefixes: string[], hashLength = 20, maxIdxBytes = 64 << 20):
  Promise<Map<string, string>> {
  const { parsePackIndex } = await import('./packIndex');
  const path = await import('path');
  const found = new Map<string, Set<string>>();
  const want = prefixes.filter((p) => /^[0-9a-f]{4,}$/.test(p) && p.length < hashLength * 2);
  const add = (p: string, oid: string) => {
    let set = found.get(p);
    if (!set) {
      found.set(p, (set = new Set()));
    }
    set.add(oid);
  };
  for (const p of want) {
    const dir = path.join(gitDir, 'objects', p.slice(0, 2));
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    for (const n of names) {
      const oid = p.slice(0, 2) + n;
      if (oid.startsWith(p) && oid.length === hashLength * 2) {
        add(p, oid);
      }
    }
  }
  const packDir = path.join(gitDir, 'objects', 'pack');
  const idxNames = (await fs.promises.readdir(packDir).catch(() => [] as string[])).filter((n) => n.endsWith('.idx'));
  for (const n of idxNames) {
    const file = path.join(packDir, n);
    const st = await fs.promises.stat(file).catch(() => undefined);
    if (!st || st.size > maxIdxBytes || want.length === 0) {
      continue;
    }
    try {
      const idx = parsePackIndex(await fs.promises.readFile(file), hashLength);
      for (const p of want) {
        // Binary search for the first oid >= p, then walk while it matches.
        let lo = 0;
        let hi = idx.oids.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (idx.oids[mid] < p) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        for (let i = lo; i < idx.oids.length && idx.oids[i].startsWith(p); i++) {
          add(p, idx.oids[i]);
        }
      }
    } catch {
      // unreadable index: skip
    }
  }
  const out = new Map<string, string>();
  for (const [p, set] of found) {
    if (set.size === 1) {
      out.set(p, [...set][0]);
    }
  }
  return out;
}

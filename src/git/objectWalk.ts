// What a ref points to, and the objects an object points to (commit -> tree, parents;
// tree -> entries; tag -> target), for browsing them as a tree. No VS Code dependency.

import * as fs from 'fs';
import * as path from 'path';
import { refOfFile } from './gitPaths';
import { parseIndex } from './indexFile';
import { parseCommit, parseTag, parseTree } from './objects';
import { parseRefFile } from './refFile';
import { resolveRefChain } from './refs';
import { describeObject } from './store';

export interface ObjectLink {
  /** How the parent refers to it: "tree", "parent 1", a file name, a ref name, ... */
  name: string;
  oid: string;
  /** Type known without reading the object (from a tree entry mode), if any. */
  typeHint?: string;
  /** Tree entry mode, for display. */
  mode?: string;
  /** Index entries only: merge stage (0 normal, 1 base, 2 ours, 3 theirs). */
  stage?: number;
  /** Index only: the link comes from the TREE (cache tree) extension, not from an entry. */
  cacheTree?: boolean;
}

/** Object type implied by the mode bits of an index entry. */
export function indexModeType(mode: number): string {
  switch (mode >>> 12) {
    case 0o16: return 'commit (submodule)';
    case 0o04: return 'tree'; // sparse directory entry (sparse index)
    default: return 'blob'; // regular file (0o10) or symlink (0o12)
  }
}

/** What is wrong (or needs attention) in the index file as a whole. */
export interface IndexHealth {
  entryCount: number;
  /** The file could not be decoded at all (message of the error). */
  unreadable?: string;
  /** The stored trailing checksum differs from the computed one (all zeros = index.skipHash, not a problem). */
  checksumMismatch: boolean;
  /** Signatures of known extensions that could not be decoded. */
  badExtensions: string[];
  /** Paths with merge conflict stages (1, 2, 3). */
  conflictedPaths: number;
}

/** Check an index file: decodable, checksum, extensions, conflicts. Undefined when there is no index file. */
export async function indexHealth(gitDir: string, hashLength = 20): Promise<IndexHealth | undefined> {
  const buf = await fs.promises.readFile(path.join(gitDir, 'index')).catch(() => undefined);
  if (!buf) {
    return undefined;
  }
  try {
    const idx = parseIndex(buf, hashLength);
    return {
      entryCount: idx.entryCount,
      checksumMismatch: !idx.checksumOk && !/^0+$/.test(idx.checksum),
      badExtensions: idx.extensions.filter((x) => x.decodeError).map((x) => x.signature),
      conflictedPaths: new Set(idx.entries.filter((e) => e.stage > 0).map((e) => e.path)).size,
    };
  } catch (err) {
    return {
      entryCount: buf.length >= 12 ? buf.readUInt32BE(8) : 0,
      unreadable: err instanceof Error ? err.message : String(err),
      checksumMismatch: false, badExtensions: [], conflictedPaths: 0,
    };
  }
}

/**
 * Objects the index (staging area) points to: the root of the TREE extension (when it is valid),
 * then one link per entry in file order. Undefined when there is no index file.
 */
export async function indexTargets(gitDir: string, hashLength = 20): Promise<ObjectLink[] | undefined> {
  const buf = await fs.promises.readFile(path.join(gitDir, 'index')).catch(() => undefined);
  if (!buf) {
    return undefined;
  }
  const idx = parseIndex(buf, hashLength);
  const links: ObjectLink[] = [];
  const root = idx.extensions.find((x) => x.signature === 'TREE')?.tree?.[0];
  if (root?.oid && root.path === '') {
    links.push({ name: 'TREE', oid: root.oid, typeHint: 'tree', cacheTree: true });
  }
  for (const e of idx.entries) {
    links.push({
      name: e.path, oid: e.oid, typeHint: indexModeType(e.mode), mode: e.mode.toString(8).padStart(6, '0'), stage: e.stage,
    });
  }
  return links;
}

/** Objects a ref file leads to: one for HEAD / refs/..., one per line for packed-refs and FETCH_HEAD. */
export async function refTargets(gitDir: string, filePath: string): Promise<ObjectLink[]> {
  const { name, gitDir: refGitDir } = await refOfFile(gitDir, filePath);
  if (name === 'packed-refs' || name === 'FETCH_HEAD') {
    const r = parseRefFile(await fs.promises.readFile(filePath), name);
    return r.lines
      .filter((l) => (l.kind === 'packed' || l.kind === 'fetch') && l.oid)
      .map((l) => ({ name: l.kind === 'packed' ? l.ref! : (l.text ?? '').replace(/^branch '([^']+)' of /, '$1 of '), oid: l.oid! }));
  }
  const lines = parseRefFile(await fs.promises.readFile(filePath), name).lines.filter((l) => l.kind === 'oid');
  if (lines.length > 1) {
    // MERGE_HEAD of an octopus merge: one commit per line.
    return lines.map((l, i) => ({ name: `${name} #${i + 1}`, oid: l.oid! }));
  }
  const chain = await resolveRefChain(refGitDir, name);
  const last = chain.steps[chain.steps.length - 1];
  if (!last?.oid) {
    return [];
  }
  const via = chain.steps.slice(1).map((s) => s.name).join(' -> ');
  return [{ name: via || name, oid: last.oid }];
}

/** Read an object and list what it points to. */
export async function objectChildren(gitDir: string, oid: string, hashLength = 20, packs?: string[]):
  Promise<{ type?: string; summary?: string; children: ObjectLink[] }> {
  const d = await describeObject(gitDir, oid, hashLength, packs);
  if (!d.type || !d.content) {
    return { children: [] };
  }
  const children: ObjectLink[] = [];
  if (d.type === 'commit') {
    const c = parseCommit(oid, d.content);
    children.push({ name: 'tree', oid: c.tree, typeHint: 'tree' });
    c.parents.forEach((p, i) => children.push({ name: c.parents.length > 1 ? `parent ${i + 1}` : 'parent', oid: p, typeHint: 'commit' }));
  } else if (d.type === 'tree') {
    for (const e of parseTree(oid, d.content, hashLength).entries) {
      children.push({
        name: e.name, oid: e.oid, mode: e.mode,
        typeHint: e.kind === 'tree' ? 'tree' : e.kind === 'commit' ? 'commit (submodule)' : 'blob',
      });
    }
  } else if (d.type === 'tag') {
    const t = parseTag(oid, d.content);
    children.push({ name: `object (${t.objectType})`, oid: t.object, typeHint: t.objectType });
  }
  return { type: d.type, summary: d.summary, children };
}

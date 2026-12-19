// What a ref points to, and the objects an object points to (commit -> tree, parents;
// tree -> entries; tag -> target), for browsing them as a tree. No VS Code dependency.

import * as fs from 'fs';
import * as path from 'path';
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
}

/** Objects a ref file leads to: one for HEAD / refs/..., one per line for packed-refs and FETCH_HEAD. */
export async function refTargets(gitDir: string, filePath: string): Promise<ObjectLink[]> {
  const name = path.relative(gitDir, filePath).split(path.sep).join('/').replace(/^worktrees\/[^/]+\//, '');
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
  const chain = await resolveRefChain(gitDir, name);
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

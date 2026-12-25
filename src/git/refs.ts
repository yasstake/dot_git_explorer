// Reading HEAD, loose refs and packed-refs, and building "which refs point here" labels.
// No VS Code dependency.

import * as fs from 'fs';
import * as path from 'path';
import { DISK, FileSource } from './fileSource';
import { commonDirOf, isPerWorktreeRef } from './gitPaths';
import { isOid } from './objects';

export interface Ref {
  /** Full name, e.g. "refs/heads/main" or "HEAD". */
  name: string;
  /** Object id the ref resolves to (after following symbolic refs). Undefined if dangling. */
  oid?: string;
  /** For symbolic refs (HEAD -> refs/heads/main), the target ref name. */
  symbolicTarget?: string;
  /** For annotated tags in packed-refs: the commit the tag object points to ("^" line). */
  peeled?: string;
  source: 'loose' | 'packed';
}

async function readText(files: FileSource, file: string): Promise<string | undefined> {
  try {
    return (await files.read(file)).toString('utf8');
  } catch {
    return undefined;
  }
}

/** Parse .git/packed-refs. Lines: "<oid> <refname>", optional "^<peeled oid>" after a tag. */
export function parsePackedRefs(text: string): Ref[] {
  const refs: Ref[] = [];
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('^')) {
      if (refs.length > 0) {
        refs[refs.length - 1].peeled = line.slice(1).trim();
      }
      continue;
    }
    const sp = line.indexOf(' ');
    if (sp < 0) {
      continue;
    }
    refs.push({ name: line.slice(sp + 1).trim(), oid: line.slice(0, sp), source: 'packed' });
  }
  return refs;
}

async function walkLooseRefs(gitDir: string, dir: string, out: string[]): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(path.join(gitDir, dir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const rel = dir + '/' + e.name;
    if (e.isDirectory()) {
      await walkLooseRefs(gitDir, rel, out);
    } else if (e.isFile()) {
      out.push(rel);
    }
  }
}

/** A linked worktree has its own HEAD and a few refs; the others and packed-refs are in the main git dir. */
interface RefStore {
  gitDir: string;
  commonDir: string;
  packed: Map<string, Ref>;
  files: FileSource;
}

async function openRefStore(gitDir: string, files = DISK): Promise<RefStore> {
  const commonDir = await commonDirOf(gitDir);
  const text = (await readText(files, path.join(commonDir, 'packed-refs'))) ?? '';
  return { gitDir, commonDir, files, packed: new Map(parsePackedRefs(text).map((r) => [r.name, r])) };
}

/** The file a ref is read from: its loose file, or packed-refs. */
export function refFilePath(gitDir: string, commonDir: string, name: string, source: 'loose' | 'packed'): string {
  return source === 'packed' ? path.join(commonDir, 'packed-refs')
    : path.join(isPerWorktreeRef(name) ? gitDir : commonDir, ...name.split('/'));
}

/** Raw content of a ref: either an oid or "ref: <target>". */
async function readRefValue(store: RefStore, name: string):
  Promise<{ oid?: string; symbolicTarget?: string; source: 'loose' | 'packed' } | undefined> {
  const text = await readText(store.files, refFilePath(store.gitDir, store.commonDir, name, 'loose'));
  if (text !== undefined) {
    const v = text.trim();
    if (v.startsWith('ref:')) {
      return { symbolicTarget: v.slice(4).trim(), source: 'loose' };
    }
    return { oid: isOid(v) ? v : undefined, source: 'loose' };
  }
  const p = store.packed.get(name);
  return p ? { oid: p.oid, source: 'packed' } : undefined;
}

/** Follow symbolic refs (bounded, to avoid loops). */
async function resolve(store: RefStore, name: string): Promise<Ref | undefined> {
  const first = await readRefValue(store, name);
  if (!first) {
    return undefined;
  }
  const ref: Ref = { name, source: first.source, symbolicTarget: first.symbolicTarget, oid: first.oid };
  let target = first.symbolicTarget;
  for (let depth = 0; target && depth < 5; depth++) {
    const next = await readRefValue(store, target);
    if (!next) {
      break; // e.g. HEAD -> refs/heads/main on a fresh repo with no commits
    }
    ref.oid = next.oid;
    target = next.symbolicTarget;
  }
  return ref;
}

/**
 * List HEAD and all refs (loose refs override packed ones with the same name).
 * Guess: we also include other top-level pseudo refs that commonly exist
 * (ORIG_HEAD, FETCH_HEAD's first line is not handled, MERGE_HEAD, CHERRY_PICK_HEAD).
 */
export async function listRefs(gitDir: string): Promise<Ref[]> {
  const store = await openRefStore(gitDir);
  const { packed, commonDir } = store;

  let looseNames: string[] = [];
  await walkLooseRefs(commonDir, 'refs', looseNames);
  if (commonDir !== gitDir) {
    const own: string[] = [];
    await walkLooseRefs(gitDir, 'refs', own);
    looseNames = [...looseNames.filter((n) => !isPerWorktreeRef(n)), ...own.filter(isPerWorktreeRef)];
  }
  const names = new Set<string>([...packed.keys(), ...looseNames]);

  const result: Ref[] = [];
  for (const pseudo of ['HEAD', 'ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD']) {
    const r = await resolve(store, pseudo);
    if (r) {
      result.push(r);
    }
  }
  for (const name of [...names].sort()) {
    const r = await resolve(store, name);
    if (r) {
      const p = packed.get(name);
      if (p?.peeled && r.source === 'packed') {
        r.peeled = p.peeled;
      }
      result.push(r);
    }
  }
  return result;
}

/** Short display name: refs/heads/main -> main, refs/remotes/origin/x -> origin/x, refs/tags/v1 -> tag: v1. */
export function shortRefName(name: string): string {
  if (name.startsWith('refs/heads/')) { return name.slice('refs/heads/'.length); }
  if (name.startsWith('refs/remotes/')) { return name.slice('refs/remotes/'.length); }
  if (name.startsWith('refs/tags/')) { return 'tag: ' + name.slice('refs/tags/'.length); }
  return name;
}

/**
 * Map object id -> labels of refs pointing at it, like `git log --decorate`
 * ("HEAD -> main", "origin/main", "tag: v1.0").
 * Peeled targets of annotated tags are labelled too (with a "^{}" suffix).
 */
export function buildRefLabels(refs: Ref[]): Map<string, string[]> {
  const labels = new Map<string, string[]>();
  const add = (oid: string | undefined, label: string) => {
    if (!oid) { return; }
    const list = labels.get(oid) ?? [];
    list.push(label);
    labels.set(oid, list);
  };
  const head = refs.find(r => r.name === 'HEAD');
  for (const r of refs) {
    if (r.name === 'HEAD') {
      if (!r.symbolicTarget) {
        add(r.oid, 'HEAD (detached)');
      }
      continue;
    }
    const short = shortRefName(r.name);
    const label = head?.symbolicTarget === r.name ? `HEAD -> ${short}` : short;
    add(r.oid, label);
    if (r.peeled) {
      add(r.peeled, `${short}^{}`);
    }
  }
  return labels;
}

export interface RefStep {
  name: string;
  /** Where the value was read: a loose ref file or a packed-refs line. */
  source: 'loose' | 'packed';
  /** "ref: <target>" for symbolic refs. */
  symbolicTarget?: string;
  oid?: string;
}

/**
 * Follow a ref the way git does, recording every step: e.g.
 * HEAD (loose, ref: refs/heads/main) -> refs/heads/main (packed, <oid>).
 * The last step has `oid` set, or neither field when the target does not exist yet.
 */
export async function resolveRefChain(gitDir: string, name: string, files = DISK): Promise<{ steps: RefStep[]; missing?: string }> {
  const store = await openRefStore(gitDir, files);
  const steps: RefStep[] = [];
  let cur: string | undefined = name;
  for (let depth = 0; cur && depth < 10; depth++) {
    const v = await readRefValue(store, cur);
    if (!v) {
      return { steps, missing: cur };
    }
    steps.push({ name: cur, source: v.source, symbolicTarget: v.symbolicTarget, oid: v.oid });
    cur = v.symbolicTarget;
  }
  return { steps };
}

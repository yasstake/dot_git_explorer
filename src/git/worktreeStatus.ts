// The state of every file in the working tree, worked out from the files themselves, the index and
// HEAD, the way `git status --short --ignored` reports it (XY codes). Read-only: unlike git status,
// it never rewrites the index. No VS Code dependency.

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseIndex, IndexEntry } from './indexFile';
import { IgnoreRule, matchIgnore, parseIgnore } from './ignore';
import { parseCommit, parseTree } from './objects';
import { resolveRefChain } from './refs';
import { readObjectContent } from './store';

/**
 * Two letters as in `git status --short`: X = index compared with HEAD, Y = working tree compared
 * with the index. ' ' = unchanged, M modified, T type changed, A added, D deleted, U unmerged,
 * '??' untracked, '!!' ignored. Tracked files with no change are not listed.
 */
export type StatusCode = string;

export interface FileStatus {
  code: StatusCode;
  /** Object ids, when the file is in the index / in HEAD's tree (stage 0, or stage 2 for conflicts). */
  indexOid?: string;
  headOid?: string;
  /** 'D ' only: a new, untracked file has the same name (`git status` lists it again as '??'). */
  untrackedToo?: boolean;
  /** Ignored: the pattern that ignores it, as "source:line: pattern". */
  ignoredBy?: string;
}

export interface WorktreeStatus {
  workTree: string;
  /** By path relative to the working tree, '/'-separated. Folders that are wholly untracked or ignored
   *  and not walked into are listed with a trailing '/'. */
  files: Map<string, FileStatus>;
  /** HEAD's commit (undefined before the first commit). */
  headCommit?: string;
  /** The walk stopped early because the working tree has more entries than the limit. */
  truncated: boolean;
}

/** The git dir holding objects and refs: the main one for a linked worktree (`commondir` file). */
export async function commonDirOf(gitDir: string): Promise<string> {
  const text = await fs.promises.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => undefined);
  return text?.trim() ? path.resolve(gitDir, text.trim()) : gitDir;
}

/** The working tree of a git dir, or undefined for a bare repository. */
export async function workTreeOf(gitDir: string, root: string): Promise<string | undefined> {
  const config = await fs.promises.readFile(path.join(await commonDirOf(gitDir), 'config'), 'utf8').catch(() => '');
  const bare = /^\s*bare\s*=\s*true\s*$/im.test(config);
  if (path.resolve(root) !== path.resolve(gitDir)) {
    return root; // a folder holding .git, or a .git file pointing elsewhere
  }
  if (!bare && path.basename(gitDir) === '.git') {
    return path.dirname(gitDir); // the .git folder itself was opened
  }
  return undefined;
}

/** Every blob path in HEAD's tree, with mode and object id. */
const headCache = new Map<string, Map<string, { mode: number; oid: string }>>();

async function headTree(gitDir: string, hashLength: number): Promise<{ commit?: string; files: Map<string, { mode: number; oid: string }> }> {
  const common = await commonDirOf(gitDir);
  let { steps, missing } = await resolveRefChain(gitDir, 'HEAD');
  if (missing && missing !== 'HEAD' && common !== gitDir) {
    // Linked worktree: HEAD is its own, the branch it names is in the main git dir.
    ({ steps } = await resolveRefChain(common, missing));
  }
  const commit = steps[steps.length - 1]?.oid;
  if (!commit) {
    return { files: new Map() };
  }
  const key = `${common}\0${commit}`;
  const cached = headCache.get(key);
  if (cached) {
    return { commit, files: cached };
  }
  const files = new Map<string, { mode: number; oid: string }>();
  const c = await readObjectContent(common, commit, hashLength);
  if (c?.type === 'commit') {
    const walk = async (treeOid: string, prefix: string): Promise<void> => {
      const t = await readObjectContent(common, treeOid, hashLength);
      if (t?.type !== 'tree') {
        return;
      }
      for (const e of parseTree(treeOid, t.content, hashLength).entries) {
        const p = prefix + e.name;
        if (e.kind === 'tree') {
          await walk(e.oid, p + '/');
        } else {
          files.set(p, { mode: parseInt(e.mode, 8), oid: e.oid });
        }
      }
    };
    await walk(parseCommit(commit, c.content).tree, '');
  }
  if (headCache.size > 16) {
    headCache.clear();
  }
  headCache.set(key, files);
  return { commit, files };
}

/** The object id a file would get with `git hash-object` (no filters such as autocrlf applied). */
export function blobOid(content: Buffer, hashLength: number): string {
  return createHash(hashLength === 32 ? 'sha256' : 'sha1')
    .update(`blob ${content.length}\0`).update(content).digest('hex');
}

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const S_IFGITLINK = 0o160000;

/** Code of an unmerged path from the stages present (as in git's wt-status.c). */
function unmergedCode(stages: Set<number>): string {
  const has = (n: number) => stages.has(n);
  if (has(1) && has(2) && has(3)) return 'UU';
  if (!has(1) && has(2) && has(3)) return 'AA';
  if (has(1) && has(2)) return 'UD';
  if (has(1) && has(3)) return 'DU';
  if (has(2)) return 'AU';
  if (has(3)) return 'UA';
  return 'DD';
}

async function readIgnoreFile(file: string, base: string, source: string): Promise<IgnoreRule[]> {
  const text = await fs.promises.readFile(file, 'utf8').catch(() => undefined);
  return text === undefined ? [] : parseIgnore(text, base, source);
}

/** The global excludes file: core.excludesFile from the repository or user config, else $XDG_CONFIG_HOME/git/ignore. */
async function globalExcludes(commonDir: string): Promise<string> {
  const home = os.homedir();
  const configs = [path.join(commonDir, 'config'), path.join(home, '.gitconfig'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'config')];
  for (const c of configs) {
    const text = await fs.promises.readFile(c, 'utf8').catch(() => '');
    const m = /^\s*excludesfile\s*=\s*"?(.+?)"?\s*$/im.exec(text);
    if (m) {
      return m[1].startsWith('~/') ? path.join(home, m[1].slice(2)) : m[1];
    }
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'git', 'ignore');
}

export interface StatusOptions {
  hashLength?: number;
  /** Stop after this many entries in the working tree (default 50000). */
  maxEntries?: number;
}

/** Work out the status of every file in the working tree. */
export async function worktreeStatus(workTree: string, gitDir: string, opts: StatusOptions = {}): Promise<WorktreeStatus> {
  const hashLength = opts.hashLength ?? 20;
  const maxEntries = opts.maxEntries ?? 50000;
  const common = await commonDirOf(gitDir);
  const config = await fs.promises.readFile(path.join(common, 'config'), 'utf8').catch(() => '');
  const fileMode = !/^\s*filemode\s*=\s*false\s*$/im.test(config);

  const indexBuf = await fs.promises.readFile(path.join(gitDir, 'index')).catch(() => undefined);
  const indexStat = await fs.promises.stat(path.join(gitDir, 'index')).catch(() => undefined);
  const entries: IndexEntry[] = indexBuf ? parseIndex(indexBuf, hashLength).entries : [];
  const stage0 = new Map<string, IndexEntry>();
  const conflicts = new Map<string, Set<number>>();
  const conflictOid = new Map<string, string>();
  for (const e of entries) {
    if (e.stage === 0) {
      stage0.set(e.path, e);
    } else {
      const s = conflicts.get(e.path) ?? new Set<number>();
      s.add(e.stage);
      conflicts.set(e.path, s);
      if (e.stage === 2) {
        conflictOid.set(e.path, e.oid);
      }
    }
  }
  // Folders holding tracked files: walked even when ignored.
  const trackedDirs = new Set<string>();
  for (const p of [...stage0.keys(), ...conflicts.keys()]) {
    for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
      trackedDirs.add(p.slice(0, i));
    }
  }

  const head = await headTree(gitDir, hashLength).catch(() => ({ commit: undefined, files: new Map<string, { mode: number; oid: string }>() }));
  const files = new Map<string, FileStatus>();
  const seen = new Set<string>();
  let count = 0;
  let truncated = false;

  const baseRules = [
    ...(await readIgnoreFile(await globalExcludes(common), '', 'core.excludesFile')),
    ...(await readIgnoreFile(path.join(common, 'info', 'exclude'), '', '.git/info/exclude')),
  ];
  const describe = (r: IgnoreRule) => `${r.source}:${r.line}: ${r.pattern}`;

  /** Compare a tracked file on disk with its index entry: ' ' same, 'M' content or mode, 'T' type. */
  const compare = async (full: string, st: fs.Stats, e: IndexEntry): Promise<string> => {
    const type = e.mode & S_IFMT;
    if (type === S_IFGITLINK) {
      return st.isDirectory() ? ' ' : 'T';
    }
    const isLink = st.isSymbolicLink();
    if ((type === S_IFLNK) !== isLink || (!isLink && !st.isFile())) {
      return 'T';
    }
    if (type === S_IFREG && fileMode && ((e.mode & 0o111) !== 0) !== ((st.mode & 0o111) !== 0)) {
      return 'M';
    }
    if (!isLink && (st.size >>> 0) !== e.size) {
      return 'M';
    }
    // Same size and time as recorded, and written before the index was: unchanged without reading it
    // (a file written in the same second as the index may have changed after it: "racy git").
    const mtimeSec = Math.floor(st.mtimeMs / 1000);
    const sameTime = mtimeSec === e.mtimeSec && (e.mtimeNsec === 0 || Math.abs((st.mtimeMs % 1000) * 1e6 - e.mtimeNsec) < 1e6);
    if (!isLink && sameTime && indexStat && st.mtimeMs < Math.floor(indexStat.mtimeMs / 1000) * 1000) {
      return ' ';
    }
    const content = isLink ? Buffer.from(await fs.promises.readlink(full)) : await fs.promises.readFile(full);
    return blobOid(content, hashLength) === e.oid ? ' ' : 'M';
  };

  const walk = async (dir: string, rel: string, rules: IgnoreRule[], inIgnored: IgnoreRule | undefined): Promise<void> => {
    if (truncated) {
      return;
    }
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (!inIgnored) {
      rules = [...rules, ...(await readIgnoreFile(path.join(dir, '.gitignore'), rel, rel ? `${rel}/.gitignore` : '.gitignore'))];
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of dirents) {
      if (d.name === '.git') {
        continue; // never part of the working tree
      }
      if (++count > maxEntries) {
        truncated = true;
        return;
      }
      const full = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      const tracked = stage0.get(r);
      if (d.isDirectory() && !(tracked && (tracked.mode & S_IFMT) === S_IFGITLINK)) {
        const ignoredBy = inIgnored ?? (() => { const m = matchIgnore(rules, r, true); return m && !m.negate ? m : undefined; })();
        const nested = await fs.promises.access(path.join(full, '.git')).then(() => true, () => false);
        if (!trackedDirs.has(r)) {
          if (ignoredBy) {
            files.set(r + '/', { code: '!!', ignoredBy: describe(ignoredBy) });
            continue;
          }
          if (nested) {
            files.set(r + '/', { code: '??' }); // another repository inside: not walked, as git does
            continue;
          }
        }
        await walk(full, r, rules, ignoredBy);
        continue;
      }
      if (tracked || conflicts.has(r)) {
        seen.add(r);
        if (conflicts.has(r) || !tracked) {
          continue; // reported below
        }
        if (tracked.intentToAdd) {
          continue;
        }
        let st: fs.Stats;
        try {
          st = await fs.promises.lstat(full);
        } catch {
          seen.delete(r);
          continue;
        }
        const y = await compare(full, st, tracked).catch(() => 'M');
        if (y !== ' ') {
          files.set(r, { code: ` ${y}` });
        }
        continue;
      }
      const ignoredBy = inIgnored ?? (() => { const m = matchIgnore(rules, r, false); return m && !m.negate ? m : undefined; })();
      files.set(r, ignoredBy ? { code: '!!', ignoredBy: describe(ignoredBy) } : { code: '??' });
    }
  };
  await walk(workTree, '', baseRules, undefined);

  // Index compared with HEAD (X), combined with the working tree letter (Y) found above.
  for (const [p, e] of stage0) {
    const h = head.files.get(p);
    let x = ' ';
    if (e.intentToAdd) {
      x = ' ';
    } else if (!h) {
      x = 'A';
    } else if (h.oid !== e.oid || h.mode !== e.mode) {
      x = (h.mode & S_IFMT) !== (e.mode & S_IFMT) ? 'T' : 'M';
    }
    let y = files.get(p)?.code[1] ?? ' ';
    if (e.intentToAdd) {
      y = 'A';
    } else if (!seen.has(p) && !truncated && !e.skipWorktree) {
      y = 'D';
    }
    if (x !== ' ' || y !== ' ') {
      files.set(p, { code: x + y, indexOid: e.oid, headOid: h?.oid });
    }
  }
  for (const [p, stages] of conflicts) {
    files.set(p, { code: unmergedCode(stages), indexOid: conflictOid.get(p), headOid: head.files.get(p)?.oid });
  }
  for (const [p, h] of head.files) {
    if (!stage0.has(p) && !conflicts.has(p)) {
      // Removed from the index (git rm). A file left on disk with that name is also untracked.
      const onDisk = files.get(p);
      files.set(p, { code: 'D ', headOid: h.oid, untrackedToo: onDisk?.code === '??' || undefined });
    }
  }
  return { workTree, files, headCommit: head.commit, truncated };
}

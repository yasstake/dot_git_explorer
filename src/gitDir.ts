// Pure Node.js helpers (no `vscode` import) so they can be unit-tested.
import { T } from './git/i18n';
import * as fs from 'fs';
import * as path from 'path';
import { stateFileSpec } from './git/stateFiles';

export interface DirEntry {
  name: string;
  fullPath: string;
  isDirectory: boolean;
  /** A symbolic link (its target is in `linkTarget`, resolved to an absolute path). */
  isSymlink?: boolean;
  linkTarget?: string;
}

/**
 * Find the git directory for a working tree folder.
 *
 * - `<folder>/.git` is a directory  -> that directory.
 * - `<folder>/.git` is a file containing `gitdir: <path>` (worktrees, submodules)
 *   -> the path it points to (relative paths are resolved against `folder`).
 * - Otherwise -> undefined.
 */
export async function resolveGitDir(folder: string): Promise<string | undefined> {
  const dotGit = path.join(folder, '.git');
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(dotGit);
  } catch {
    return undefined;
  }
  if (stat.isDirectory()) {
    return dotGit;
  }
  if (stat.isFile()) {
    const content = await fs.promises.readFile(dotGit, 'utf8');
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(content);
    if (!match) {
      return undefined;
    }
    const target = path.resolve(folder, match[1]);
    try {
      if ((await fs.promises.stat(target)).isDirectory()) {
        return target;
      }
    } catch {
      // fall through
    }
  }
  return undefined;
}

/** A git directory found for a folder, and where it was found. */
export interface FoundGitDir {
  gitDir: string;
  /** The folder that holds it (the working tree), or the git dir itself for a bare repository. */
  root: string;
  /** How it relates to the folder that was searched. */
  where: 'self' | 'gitDir' | 'child' | 'parent';
}

async function isFile(p: string): Promise<boolean> {
  return fs.promises.stat(p).then((s) => s.isFile(), () => false);
}

async function isDirectory(p: string): Promise<boolean> {
  return fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
}

/** `dir` itself is a git directory (an opened .git folder, or a bare repository): HEAD, objects/, refs/. */
export async function isGitDirectory(dir: string): Promise<boolean> {
  return (await isFile(path.join(dir, 'HEAD'))) && (await isDirectory(path.join(dir, 'objects')))
    && (await isDirectory(path.join(dir, 'refs')));
}

/** Folders not searched for repositories below an opened folder: large and never repositories of interest. */
const SKIP_DIRS = new Set(['node_modules', 'bower_components', 'vendor', 'target', 'dist', 'build', 'out']);

/**
 * Find the git directories to show for an opened folder, the way a person would expect:
 *
 * 1. the folder's own `.git` (directory, or `gitdir:` file),
 * 2. the folder itself when it is a git directory (an opened `.git` folder, or a bare repository),
 * 3. repositories in sub-folders, up to `maxDepth` levels down (a folder holding several repositories),
 * 4. otherwise the repository the folder is inside (a sub-folder of a repository was opened),
 *    including a folder inside a `.git` directory.
 *
 * Only reads the file system. Results are in that order, without duplicates.
 */
export async function findGitDirs(folder: string, maxDepth = 2, maxDirs = 2000): Promise<FoundGitDir[]> {
  const own = await resolveGitDir(folder);
  if (own) {
    return [{ gitDir: own, root: folder, where: 'self' }];
  }
  if (await isGitDirectory(folder)) {
    return [{ gitDir: folder, root: folder, where: 'gitDir' }];
  }

  // Breadth first, so nearer repositories come first; a repository's own folders are not searched further.
  const found: FoundGitDir[] = [];
  let level = [folder];
  let visited = 0;
  for (let depth = 1; depth <= maxDepth && level.length > 0 && visited < maxDirs; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      let dirents: fs.Dirent[];
      try {
        dirents = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const d of dirents) {
        if (!d.isDirectory() || d.name.startsWith('.') || SKIP_DIRS.has(d.name) || ++visited > maxDirs) {
          continue;
        }
        const child = path.join(dir, d.name);
        const gitDir = await resolveGitDir(child);
        if (gitDir) {
          found.push({ gitDir, root: child, where: 'child' });
        } else if (await isGitDirectory(child)) {
          found.push({ gitDir: child, root: child, where: 'child' });
        } else {
          next.push(child);
        }
      }
    }
    level = next;
  }
  if (found.length > 0) {
    return found;
  }

  for (let dir = path.dirname(folder), prev = folder; dir !== prev; prev = dir, dir = path.dirname(dir)) {
    if (path.basename(prev) === '.git' && (await isGitDirectory(prev))) {
      return [{ gitDir: prev, root: dir, where: 'parent' }];
    }
    const gitDir = await resolveGitDir(dir);
    if (gitDir) {
      return [{ gitDir, root: dir, where: 'parent' }];
    }
  }
  return [];
}

/** List a directory: folders first, then files, each sorted by name. */
export async function listDir(dir: string): Promise<DirEntry[]> {
  const dirents = await fs.promises.readdir(dir, { withFileTypes: true });
  const entries: DirEntry[] = [];
  for (const d of dirents) {
    const fullPath = path.join(dir, d.name);
    let isDirectory = d.isDirectory();
    let linkTarget: string | undefined;
    if (d.isSymbolicLink()) {
      try {
        linkTarget = path.resolve(dir, await fs.promises.readlink(fullPath));
        isDirectory = (await fs.promises.stat(fullPath)).isDirectory();
      } catch {
        isDirectory = false; // broken link: show as file
      }
    }
    entries.push({ name: d.name, fullPath, isDirectory, isSymlink: d.isSymbolicLink(), linkTarget });
  }
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) {
      return a.isDirectory ? -1 : 1;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return entries;
}

/**
 * Short, human-friendly hint shown next to well-known .git entries.
 * Returns undefined for entries we have nothing to say about.
 */
export function describeEntry(relPath: string): string | undefined {
  const p = relPath.split(path.sep).join('/');
  const known: Record<string, string> = {
    'HEAD': T`current branch`,
    'config': T`repository config`,
    'description': T`used by GitWeb`,
    'index': T`staging area (binary)`,
    'packed-refs': T`packed references`,
    'FETCH_HEAD': T`last fetch result`,
    'ORIG_HEAD': T`HEAD before risky op`,
    'MERGE_HEAD': T`merge in progress`,
    'COMMIT_EDITMSG': T`last commit message`,
    'refs': T`branches, tags, remotes`,
    'refs/heads': T`local branches`,
    'refs/tags': T`tags`,
    'refs/remotes': T`remote-tracking branches`,
    'objects': T`object database`,
    'objects/pack': T`packfiles`,
    'objects/info': T`object db info`,
    'objects/info/commit-graph': T`commit-graph (binary)`,
    'objects/info/commit-graphs': T`split commit-graph`,
    'objects/pack/multi-pack-index': T`multi-pack-index (binary)`,
    'hooks': T`client/server hooks`,
    'info': T`exclude etc.`,
    'logs': T`reflogs`,
    'worktrees': T`linked worktrees`,
    'modules': T`submodule repos`,
    'branches': T`old remote shorthands (unused)`,
    'rebase-merge': T`rebase in progress (interactive / merge backend)`,
    'rebase-apply': T`rebase --apply or git am in progress`,
    'sequencer': T`cherry-pick / revert in progress`,
    'rr-cache': T`recorded conflict resolutions (rerere)`,
    'REBASE_HEAD': T`commit being rebased`,
    'CHERRY_PICK_HEAD': T`commit being cherry-picked`,
    'REVERT_HEAD': T`commit being reverted`,
    'AUTO_MERGE': T`tree of the conflicted merge`,
    'BISECT_HEAD': T`bisect --no-checkout position`,
    'fsmonitor--daemon': T`fsmonitor daemon working dir`,
    'fsmonitor--daemon/cookies': T`fsmonitor sync cookies (short-lived)`,
  };
  if (known[p]) {
    return known[p];
  }
  if (/^objects\/[0-9a-f]{2}$/.test(p)) {
    return T`loose objects`;
  }
  if (/^objects\/[0-9a-f]{2}\/[0-9a-f]{38}$/.test(p)) {
    return T`loose object (zlib)`;
  }
  if (/^objects\/pack\/[^/]+\.mtimes$/.test(p)) {
    return T`cruft pack mtimes (binary)`;
  }
  if (/^worktrees\/[^/]+$/.test(p)) {
    return T`linked worktree state`;
  }
  if (/^modules\/[^/]+$/.test(p)) {
    return T`submodule`;
  }
  return stateFileSpec(relPath)?.short;
}

/** True if the file under .git is known to be binary and should not open as text. */
export function isKnownBinary(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return (
    p === 'index' ||
    /^objects\/[0-9a-f]{2}\/[0-9a-f]{38,62}$/.test(p) ||
    /^objects\/pack\/.+\.(pack|idx|rev|bitmap|mtimes)$/.test(p) ||
    isCommitGraph(p) ||
    isRevIndex(p) ||
    isPackBitmap(p) ||
    isMultiPackIndex(p) ||
    /^modules\/.+\/index$/.test(p)
  );
}

/** True for loose object files (objects/xx/yyyy...), SHA-1 or SHA-256. */
export function isLooseObject(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/[0-9a-f]{2}\/(?:[0-9a-f]{38}|[0-9a-f]{62})$/.test(p);
}

/** True for packfiles (objects/pack/*.pack). */
export function isPackFile(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/pack\/[^/]+\.pack$/.test(p);
}

/** True for pack index files (objects/pack/*.idx). */
export function isPackIndex(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/pack\/[^/]+\.idx$/.test(p);
}

/** True for commit-graph files (single file or split chain members). */
export function isCommitGraph(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return p === 'objects/info/commit-graph' || /^objects\/info\/commit-graphs\/graph-[0-9a-f]{40,64}\.graph$/.test(p);
}

/** True for multi-pack-index files. */
export function isMultiPackIndex(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return p === 'objects/pack/multi-pack-index' || /^objects\/pack\/multi-pack-index\.d\/[^/]+\.midx$/.test(p);
}

/** True for reflog files (logs/HEAD, logs/refs/..., also inside linked worktrees). */
export function isReflog(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^(?:worktrees\/[^/]+\/)?logs\/.+/.test(p);
}

/** True for reverse index files (pack-*.rev, multi-pack-index-*.rev). */
export function isRevIndex(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/pack\/(?:pack|multi-pack-index)-[^/]+\.rev$/.test(p);
}

/** True for reachability bitmap files (pack-*.bitmap, multi-pack-index-*.bitmap). */
export function isPackBitmap(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/pack\/(?:pack|multi-pack-index)-[^/]+\.bitmap$/.test(p);
}

/** True for ref files: HEAD-like files at the top, refs/..., packed-refs (also in linked worktrees). */
export function isRefFile(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/').replace(/^worktrees\/[^/]+\//, '');
  return (
    /^(?:HEAD|ORIG_HEAD|FETCH_HEAD|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|BISECT_HEAD|AUTO_MERGE|NOTES_MERGE_PARTIAL|NOTES_MERGE_REF|packed-refs)$/.test(p) ||
    /^refs\/.+/.test(p)
  );
}

/** True for index files (the staging area) that can be shown with the decoded index view. */
export function isIndexFile(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return (
    p === 'index' ||
    /^sharedindex\.[0-9a-f]{40,64}$/.test(p) ||
    /^worktrees\/[^/]+\/index$/.test(p) ||
    /^(?:worktrees\/[^/]+\/)?rebase-apply\/patch-merge-index$/.test(p) ||
    /^(?:worktrees\/[^/]+\/)?index\.stash\.\d+$/.test(p) ||
    /^modules\/.+\/index$/.test(p)
  );
}

/** True for cruft pack modification times (objects/pack/*.mtimes). */
export function isMtimes(relPath: string): boolean {
  const p = relPath.split(path.sep).join('/');
  return /^objects\/pack\/[^/]+\.mtimes$/.test(p);
}

/**
 * True for a submodule's own git dir under modules/ (it has HEAD and objects/): the tree shows
 * its contents with that directory as the git dir, so every view works inside it too.
 */
export async function isNestedGitDir(gitDir: string, dir: string): Promise<boolean> {
  const rel = path.relative(gitDir, dir).split(path.sep).join('/');
  if (!/^modules\/.+/.test(rel)) {
    return false;
  }
  const ok = (p: string, wantDir: boolean) =>
    fs.promises.stat(path.join(dir, p)).then((st) => (wantDir ? st.isDirectory() : st.isFile()), () => false);
  return (await ok('HEAD', false)) && (await ok('objects', true));
}

/** A file that points somewhere else: a symbolic link, a symbolic ref, or a path stored in the file. */
export interface FileLink {
  kind: 'symlink' | 'symref' | 'path';
  /** Absolute path the link leads to; undefined when it does not exist (e.g. a branch with no commit yet). */
  target?: string;
  /** What to show: the stored text (ref name or path). */
  shown: string;
}

/**
 * Where a file of the git dir points, if it is a link:
 * symbolic links; HEAD-like files holding "ref: <name>" (to the loose ref file, else packed-refs);
 * worktrees/<n>/gitdir and commondir; the first entry of objects/info/alternates.
 */
export async function fileLink(gitDir: string, fullPath: string): Promise<FileLink | undefined> {
  const st = await fs.promises.lstat(fullPath).catch(() => undefined);
  if (!st) {
    return undefined;
  }
  const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);
  if (st.isSymbolicLink()) {
    const shown = await fs.promises.readlink(fullPath);
    const target = path.resolve(path.dirname(fullPath), shown);
    return ((await exists(target)) ? { kind: 'symlink', shown, target } : { kind: 'symlink', shown });
  }
  if (!st.isFile() || st.size > 64 * 1024) {
    return undefined;
  }
  const rel = path.relative(gitDir, fullPath).split(path.sep).join('/');
  const p = rel.replace(/^worktrees\/[^/]+\//, '');
  const firstLine = async () => (await fs.promises.readFile(fullPath, 'utf8')).split('\n').map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (isRefFile(rel) && p !== 'packed-refs' && p !== 'FETCH_HEAD') {
    const m = /^ref: (\S+)/.exec((await firstLine()) ?? '');
    if (!m) {
      return undefined;
    }
    // A linked worktree keeps its own HEAD but shares refs/ with the main git dir.
    const common = await fs.promises.readFile(path.join(gitDir, 'commondir'), 'utf8')
      .then((c) => path.resolve(gitDir, c.trim()), () => gitDir);
    for (const base of [gitDir, common]) {
      const loose = path.join(base, ...m[1].split('/'));
      if (await exists(loose)) {
        return { kind: 'symref', shown: m[1], target: loose };
      }
    }
    for (const base of [gitDir, common]) {
      const packed = path.join(base, 'packed-refs');
      if ((await exists(packed)) && (await fs.promises.readFile(packed, 'utf8')).includes(` ${m[1]}\n`)) {
        return { kind: 'symref', shown: m[1], target: packed };
      }
    }
    return { kind: 'symref', shown: m[1] };
  }
  if (/^worktrees\/[^/]+\/(gitdir|commondir)$/.test(rel) || ((p === 'commondir' || p === 'gitdir') && rel === p)) {
    const line = await firstLine();
    if (!line) {
      return undefined;
    }
    const target = path.resolve(path.dirname(fullPath), line);
    return ((await exists(target)) ? { kind: 'path', shown: line, target } : { kind: 'path', shown: line });
  }
  if (p === 'objects/info/alternates') {
    const line = await firstLine();
    if (!line) {
      return undefined;
    }
    const target = path.resolve(path.dirname(fullPath), '..', line);
    return ((await exists(target)) ? { kind: 'path', shown: line, target } : { kind: 'path', shown: line });
  }
  return undefined;
}

/** Object hash length for a git directory: 32 when `extensions.objectFormat = sha256`, else 20. */
export async function hashLengthFor(gitDir: string): Promise<number> {
  try {
    const config = await fs.promises.readFile(path.join(gitDir, 'config'), 'utf8');
    return /^\s*objectformat\s*=\s*sha256\s*$/im.test(config) ? 32 : 20;
  } catch {
    return 20;
  }
}

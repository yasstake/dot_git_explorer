// Pure Node.js helpers (no `vscode` import) so they can be unit-tested.
import * as fs from 'fs';
import * as path from 'path';
import { stateFileSpec } from './git/stateFiles';

export interface DirEntry {
  name: string;
  fullPath: string;
  isDirectory: boolean;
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

/** List a directory: folders first, then files, each sorted by name. */
export async function listDir(dir: string): Promise<DirEntry[]> {
  const dirents = await fs.promises.readdir(dir, { withFileTypes: true });
  const entries: DirEntry[] = [];
  for (const d of dirents) {
    const fullPath = path.join(dir, d.name);
    let isDirectory = d.isDirectory();
    if (d.isSymbolicLink()) {
      try {
        isDirectory = (await fs.promises.stat(fullPath)).isDirectory();
      } catch {
        isDirectory = false; // broken link: show as file
      }
    }
    entries.push({ name: d.name, fullPath, isDirectory });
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
    'HEAD': 'current branch',
    'config': 'repository config',
    'description': 'used by GitWeb',
    'index': 'staging area (binary)',
    'packed-refs': 'packed references',
    'FETCH_HEAD': 'last fetch result',
    'ORIG_HEAD': 'HEAD before risky op',
    'MERGE_HEAD': 'merge in progress',
    'COMMIT_EDITMSG': 'last commit message',
    'refs': 'branches, tags, remotes',
    'refs/heads': 'local branches',
    'refs/tags': 'tags',
    'refs/remotes': 'remote-tracking branches',
    'objects': 'object database',
    'objects/pack': 'packfiles',
    'objects/info': 'object db info',
    'objects/info/commit-graph': 'commit-graph (binary)',
    'objects/info/commit-graphs': 'split commit-graph',
    'objects/pack/multi-pack-index': 'multi-pack-index (binary)',
    'hooks': 'client/server hooks',
    'info': 'exclude etc.',
    'logs': 'reflogs',
    'worktrees': 'linked worktrees',
    'modules': 'submodule repos',
    'branches': 'old remote shorthands (unused)',
    'rebase-merge': 'rebase in progress (interactive / merge backend)',
    'rebase-apply': 'rebase --apply or git am in progress',
    'sequencer': 'cherry-pick / revert in progress',
    'rr-cache': 'recorded conflict resolutions (rerere)',
    'REBASE_HEAD': 'commit being rebased',
    'CHERRY_PICK_HEAD': 'commit being cherry-picked',
    'REVERT_HEAD': 'commit being reverted',
    'AUTO_MERGE': 'tree of the conflicted merge',
    'BISECT_HEAD': 'bisect --no-checkout position',
  };
  if (known[p]) {
    return known[p];
  }
  if (/^objects\/[0-9a-f]{2}$/.test(p)) {
    return 'loose objects';
  }
  if (/^objects\/[0-9a-f]{2}\/[0-9a-f]{38}$/.test(p)) {
    return 'loose object (zlib)';
  }
  if (/^objects\/pack\/[^/]+\.mtimes$/.test(p)) {
    return 'cruft pack mtimes (binary)';
  }
  if (/^worktrees\/[^/]+$/.test(p)) {
    return 'linked worktree state';
  }
  if (/^modules\/[^/]+$/.test(p)) {
    return 'submodule';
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

/** Object hash length for a git directory: 32 when `extensions.objectFormat = sha256`, else 20. */
export async function hashLengthFor(gitDir: string): Promise<number> {
  try {
    const config = await fs.promises.readFile(path.join(gitDir, 'config'), 'utf8');
    return /^\s*objectformat\s*=\s*sha256\s*$/im.test(config) ? 32 : 20;
  } catch {
    return 20;
  }
}

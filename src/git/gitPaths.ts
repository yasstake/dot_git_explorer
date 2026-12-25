// Where a git dir keeps its objects and refs: a linked worktree shares those of the main git dir
// (`commondir`), and objects may be borrowed from other stores (`objects/info/alternates`).
// No VS Code dependency.

import * as fs from 'fs';
import * as path from 'path';

/** git follows alternates of alternates up to this depth. */
const MAX_ALTERNATE_DEPTH = 5;

/** The git dir holding objects and refs: the main one for a linked worktree (`commondir` file). */
export async function commonDirOf(gitDir: string): Promise<string> {
  const text = await fs.promises.readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => undefined);
  return text?.trim() ? path.resolve(gitDir, text.trim()) : gitDir;
}

/** Every object directory git reads for this git dir: its own (or the main git dir's), then the alternates. */
export async function objectDirsOf(gitDir: string): Promise<string[]> {
  const dirs: string[] = [];
  const add = async (dir: string, depth: number): Promise<void> => {
    if (dirs.includes(dir)) {
      return;
    }
    dirs.push(dir);
    if (depth >= MAX_ALTERNATE_DEPTH) {
      return;
    }
    const text = await fs.promises.readFile(path.join(dir, 'info', 'alternates'), 'utf8').catch(() => '');
    for (const line of text.split('\n')) {
      if (line && !line.startsWith('#')) {
        await add(path.resolve(dir, line), depth + 1); // relative paths start at the object directory
      }
    }
  };
  await add(path.join(await commonDirOf(gitDir), 'objects'), 0);
  return dirs;
}

/** True for refs each worktree has of its own: HEAD and the like, refs/bisect, refs/worktree, refs/rewritten. */
export function isPerWorktreeRef(name: string): boolean {
  return !name.startsWith('refs/') || /^refs\/(bisect|worktree|rewritten)\//.test(name);
}

function relativeInside(dir: string, filePath: string): string | undefined {
  const rel = path.relative(dir, filePath);
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? undefined : rel;
}

/**
 * Path of a file as seen from the git dir it is stored in, e.g. "objects/ab/cdef..." also when the
 * object is in the main git dir of a linked worktree or in an alternate object store.
 */
export async function pathInGitDir(gitDir: string, filePath: string): Promise<string> {
  const own = relativeInside(gitDir, filePath) ?? relativeInside(await commonDirOf(gitDir), filePath);
  if (own !== undefined) {
    return own;
  }
  for (const dir of await objectDirsOf(gitDir)) {
    const rel = relativeInside(dir, filePath);
    if (rel !== undefined) {
      return path.join('objects', rel);
    }
  }
  return path.relative(gitDir, filePath);
}

/** The ref a file holds, and the git dir to resolve it from: worktrees/<n>/HEAD is the HEAD of that worktree. */
export async function refOfFile(gitDir: string, filePath: string): Promise<{ gitDir: string; name: string }> {
  const rel = (await pathInGitDir(gitDir, filePath)).split(path.sep).join('/');
  const m = /^(worktrees\/[^/]+)\/(.+)$/.exec(rel);
  return m ? { gitDir: path.join(await commonDirOf(gitDir), m[1]), name: m[2] } : { gitDir, name: rel };
}

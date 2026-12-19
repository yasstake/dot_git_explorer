// One line saying what a file of the git dir is for, shown at the very top of every view.
// No VS Code dependency.

import { T, tr } from './i18n';
import * as path from 'path';
import { stateFileSpec } from './stateFiles';

const REF_PURPOSE: [RegExp, string][] = [
  [/^HEAD$/, 'Says what is checked out now: a branch ("ref: refs/heads/...") or, when detached, a commit id.'],
  [/^ORIG_HEAD$/, 'Where HEAD was before the last risky command (reset, rebase, merge), so you can go back to it.'],
  [/^FETCH_HEAD$/, 'What the last git fetch brought in; git pull merges the lines not marked not-for-merge.'],
  [/^MERGE_HEAD$/, 'The commit(s) being merged into HEAD by the merge in progress (one per merged branch).'],
  [/^CHERRY_PICK_HEAD$/, 'The commit being cherry-picked; present while the cherry-pick waits for you (e.g. a conflict).'],
  [/^REVERT_HEAD$/, 'The commit being reverted; present while the revert waits for you (e.g. a conflict).'],
  [/^REBASE_HEAD$/, 'The commit the rebase is applying at the moment it stopped.'],
  [/^AUTO_MERGE$/, 'A tree with the result of the conflicted merge as git wrote it to the work tree, conflict markers included.'],
  [/^BISECT_HEAD$/, 'The commit being tested by git bisect --no-checkout.'],
  [/^NOTES_MERGE_(PARTIAL|REF)$/, 'State of a git notes merge in progress.'],
  [/^packed-refs$/, 'Many refs stored in one file (faster than one file each); a loose file under refs/ wins over a line here.'],
  [/^refs\/heads\//, 'A local branch: the commit it points to. A new commit on the branch moves it forward.'],
  [/^refs\/tags\//, 'A tag: a fixed name for an object (usually a commit, or an annotated tag object).'],
  [/^refs\/remotes\/[^/]+\/HEAD$/, 'The default branch of the remote, as last seen.'],
  [/^refs\/remotes\//, 'A remote-tracking branch: where the branch was on the remote at the last fetch or push.'],
  [/^refs\/stash$/, 'The latest stash entry (older ones are in its reflog, logs/refs/stash).'],
  [/^refs\/notes\//, 'Notes: the commit holding the notes attached to other objects.'],
  [/^refs\/bisect\//, 'A commit marked good or bad by the bisect in progress.'],
  [/^refs\/replace\//, 'Replacement: git uses the object it points to instead of the object named by the file name.'],
  [/^refs\//, 'A ref: a name for an object id.'],
];

/**
 * What a file is for, in one line.
 * @param relPath path relative to the git dir
 * @param packedEntry true when the view shows one object inside a .pack (relPath is the pack)
 */
export function filePurpose(relPath: string, packedEntry = false): string {
  const full = relPath.split(path.sep).join('/');
  const p = full.replace(/^worktrees\/[^/]+\//, '');
  if (packedEntry) {
    return T`One object (commit, tree, blob or tag) stored inside a packfile, possibly as a delta against another object.`;
  }
  if (p === 'index' || /^sharedindex\./.test(p) || /index\.stash\.\d+$/.test(p) || p.endsWith('patch-merge-index')) {
    return T`The staging area: every tracked file (path, mode, blob id, file stats) that the next commit will be made from.`;
  }
  if (/^objects\/[0-9a-f]{2}\/[0-9a-f]{38,62}$/.test(p)) {
    return T`One object (commit, tree, blob or tag) stored on its own, zlib-compressed; the file name is the hash of its content.`;
  }
  if (/^objects\/pack\/[^/]+\.pack$/.test(p)) {
    return T`Many objects stored together, compressed and often as deltas against each other, to save space and to send over the network.`;
  }
  if (/^objects\/pack\/[^/]+\.idx$/.test(p)) {
    return T`Index of a packfile: for each object id (sorted), where its entry starts in the .pack, so objects are found without reading the pack.`;
  }
  if (/^objects\/pack\/[^/]+\.rev$/.test(p)) {
    return T`Reverse index: the objects in pack order mapped to their position in the index, to get from an offset to an object id quickly.`;
  }
  if (/^objects\/pack\/[^/]+\.bitmap$/.test(p)) {
    return T`Reachability bitmaps: for chosen commits, which objects they can reach, so clone / fetch / counting need not walk history.`;
  }
  if (/^objects\/pack\/[^/]+\.mtimes$/.test(p)) {
    return T`Last-modified time of each object in a cruft pack (unreachable objects), so git gc can still expire them by age.`;
  }
  if (p === 'objects/info/commit-graph' || /^objects\/info\/commit-graphs\/graph-[^/]+\.graph$/.test(p)) {
    return T`Cache of every commit's parents, tree, date and generation number, so git log and merge-base need not open each commit.`;
  }
  if (p === 'objects/pack/multi-pack-index' || /^objects\/pack\/multi-pack-index\.d\/.+\.midx$/.test(p)) {
    return T`One index over several packfiles, so an object is found without searching the .idx of every pack.`;
  }
  if (/^logs\//.test(p)) {
    const ref = p.slice(5);
    return T`History of where ${ref} pointed: one line per change, oldest first. Used by git reflog and ${ref === 'HEAD' ? T`HEAD` : ref.replace(/^refs\/(heads|remotes)\//, '')}@{n}.`;
  }
  for (const [re, text] of REF_PURPOSE) {
    if (re.test(p)) {
      return tr(text);
    }
  }
  const spec = stateFileSpec(full);
  if (spec) {
    return spec.about;
  }
  return T`A file of the git directory.`;
}

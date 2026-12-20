// Decode the small text files of a git directory that have no binary format of their own:
// config, description, info/*, hooks, commit/merge messages, rebase / cherry-pick / am / bisect
// state, shallow, worktree links, objects/info/*, pack .keep / .promisor files.
// Every file is shown line by line with its byte offset (PART 2) and a viewer-made summary
// (PART 1). Nothing is changed. No VS Code dependency.
//
// References: https://git-scm.com/docs/gitrepository-layout, githooks(5), gitignore(5),
// gitattributes(5), git-rebase(1), git-bisect(1), git-sparse-checkout(1), sequencer.c, builtin/am.c

import { T, tr } from './i18n';
import { rawTextIntro, rawTextSection } from './rawText';
import * as path from 'path';
import { formatConfig, parseConfig } from './configFile';

// ---------------------------------------------------------------------------
// Which file is which

export type StateKind =
  | 'config' | 'description' | 'exclude' | 'attributes' | 'sparse' | 'hook' | 'message' | 'mergeMode'
  | 'todo' | 'oid' | 'oidList' | 'refName' | 'number' | 'flag' | 'value' | 'authorScript' | 'rewritten'
  | 'updateRefs' | 'patch' | 'mbox' | 'amInfo' | 'bisectLog' | 'bisectTerms' | 'infoPacks' | 'alternates'
  | 'keep' | 'promisor' | 'shallow' | 'infoRefs' | 'grafts' | 'pathLink' | 'graphChain' | 'text'
  | 'socket' | 'cookie';

export interface StateFileSpec {
  kind: StateKind;
  /** One-line title shown at the top of the view. */
  title: string;
  /** What the file is for (shown in PART 1). */
  about: string;
  /** Also shown in the tree, next to the file name. */
  short: string;
  /** Hooks: an inactive .sample file. */
  sample?: boolean;
}

const s = (kind: StateKind, title: string, short: string, about: string): StateFileSpec => ({ kind, title, short, about });

/** Files directly under the git dir (or under worktrees/<name>/ for per-worktree files). */
const TOP: Record<string, StateFileSpec> = {
  'config': s('config', 'Repository config', 'repository config', 'Settings of this repository (read after the global ~/.gitconfig and system config, so it wins over them).'),
  'config.worktree': s('config', 'Per-worktree config', 'per-worktree config', 'Settings that apply only to this worktree (read when extensions.worktreeConfig is true).'),
  'description': s('description', 'Repository description', 'used by GitWeb', 'A one-line description shown by GitWeb and some hosting tools. git itself never reads it.'),
  'COMMIT_EDITMSG': s('message', 'Last commit message', 'last commit message', 'The message of the last `git commit`, as it was in the editor (comment lines included). git writes it before opening the editor and leaves it afterwards.'),
  'MERGE_MSG': s('message', 'Merge message in progress', 'merge message', 'The message prepared for the commit that will finish the merge, cherry-pick or revert in progress. `git commit` starts from it.'),
  'SQUASH_MSG': s('message', 'Squash message', 'squash message', 'The message prepared by `git merge --squash`; the next `git commit` starts from it.'),
  'TAG_EDITMSG': s('message', 'Last tag message', 'last tag message', 'The message of the last annotated tag, as it was in the editor.'),
  'NOTES_EDITMSG': s('message', 'Last note message', 'last note message', 'The text of the last `git notes` edit, as it was in the editor.'),
  'EDIT_DESCRIPTION': s('message', 'Branch description being edited', 'branch description', 'Written by `git branch --edit-description`; the result is stored in config as branch.<name>.description.'),
  'MERGE_MODE': s('mergeMode', 'Merge mode', 'merge options', 'Options of the merge in progress that the final `git commit` must remember.'),
  'MERGE_RR': s('text', 'rerere: conflicts being recorded', 'rerere state', 'Conflicts that `git rerere` is recording in this merge: "<conflict id>\\t<path>" records, NUL-terminated. Resolutions are kept in rr-cache/<conflict id>/.'),
  'BISECT_LOG': s('bisectLog', 'Bisect log', 'bisect log', 'Every step of the `git bisect` in progress, as commands that `git bisect replay` can run again.'),
  'BISECT_START': s('refName', 'Bisect start point', 'bisect start', 'Where HEAD was when `git bisect start` ran; `git bisect reset` returns there.'),
  'BISECT_TERMS': s('bisectTerms', 'Bisect terms', 'bisect terms', 'The two words used for this bisect (bad/good, or new/old, or your own).'),
  'BISECT_NAMES': s('text', 'Bisect paths', 'bisect paths', 'The pathspec given to `git bisect start -- <paths>`: only commits touching them are tested.'),
  'BISECT_EXPECTED_REV': s('oid', 'Bisect: commit being tested', 'commit to test', 'The commit that bisect checked out for testing.'),
  'BISECT_ANCESTORS_OK': s('flag', 'Bisect: ancestors checked', 'flag', 'Present once bisect checked that the good commits are ancestors of the bad one.'),
  'BISECT_FIRST_PARENT': s('flag', 'Bisect: --first-parent', 'flag', 'Present when bisect follows only the first parent of merges.'),
  'shallow': s('shallow', 'Shallow boundary', 'shallow clone boundary', 'Commits whose parents were not downloaded (shallow clone or fetch with --depth). git treats them as having no parents.'),
  'gitdir': s('pathLink', 'Worktree location', 'where the worktree is', 'Absolute path of the .git FILE in this linked worktree. `git worktree prune` removes this entry when that file is gone.'),
  'commondir': s('pathLink', 'Common git dir', 'main git dir', 'Path (relative to this directory) of the main git dir that holds the shared objects and refs.'),
  'locked': s('text', 'Worktree lock', 'worktree locked', 'Present when the worktree is locked (`git worktree lock`): it will not be pruned or moved. The content is the reason, if one was given.'),
  'info/exclude': s('exclude', 'Repository-local ignore patterns', 'local ignore patterns', 'Ignore patterns like .gitignore, but only for this clone (never committed). Lower priority than .gitignore files.'),
  'info/attributes': s('attributes', 'Repository-local attributes', 'local attributes', 'Attributes like .gitattributes, but only for this clone; they win over every .gitattributes file.'),
  'info/sparse-checkout': s('sparse', 'Sparse-checkout patterns', 'sparse-checkout paths', 'Which paths are checked out when core.sparseCheckout is true; other files stay only in the index.'),
  'info/refs': s('infoRefs', 'Ref list for dumb HTTP', 'refs for dumb HTTP', 'Written by `git update-server-info`: the refs of this repository, for clients that fetch over plain HTTP without git on the server.'),
  'info/grafts': s('grafts', 'Grafts (deprecated)', 'grafts (deprecated)', 'Replaces the parents of commits. Deprecated in favour of `git replace --graft`.'),
  'objects/info/packs': s('infoPacks', 'Pack list for dumb HTTP', 'pack list for dumb HTTP', 'Written by `git update-server-info`: the packfiles of this repository, for clients that fetch over plain HTTP.'),
  'objects/info/alternates': s('alternates', 'Alternate object stores', 'borrowed object stores', 'Other object directories this repository reads objects from (clone --shared / --reference). Objects found there are not copied here.'),
  'objects/info/http-alternates': s('alternates', 'Alternate object stores (HTTP)', 'borrowed object stores', 'Like alternates, but URLs used by dumb HTTP clients.'),
  'objects/info/commit-graphs/commit-graph-chain': s('graphChain', 'Commit-graph chain', 'split commit-graph layers', 'The layers of a split commit-graph, oldest (base) first. Each line names objects/info/commit-graphs/graph-<hash>.graph.'),
  'fsmonitor--daemon.ipc': s('socket', 'fsmonitor daemon socket', 'fsmonitor daemon socket', 'The Unix domain socket through which git commands talk to the running `git fsmonitor--daemon` (core.fsmonitor = true) to ask which files changed since their last token. It is not a regular file and holds no data; it disappears when the daemon stops. Windows uses a named pipe instead, and a repository on a network drive puts it under ~/ or fsmonitor.socketDir.'),
  'objects/pack/multi-pack-index.d/multi-pack-index-chain': s('graphChain', 'Multi-pack-index chain', 'incremental midx layers', 'The layers of an incremental multi-pack-index, oldest first. Each line names multi-pack-index.d/multi-pack-index-<hash>.midx.'),
};

const REBASE_MERGE: Record<string, StateFileSpec> = {
  'git-rebase-todo': s('todo', 'Rebase todo list', 'steps still to do', 'The steps of the interactive rebase that are still to do. `git rebase --edit-todo` edits this file.'),
  'git-rebase-todo.backup': s('todo', 'Rebase todo list (backup)', 'todo before editing', 'The todo list as it was before you edited it.'),
  'done': s('todo', 'Rebase steps done', 'steps already done', 'The steps already done; the last line is the step in progress.'),
  'head-name': s('refName', 'Branch being rebased', 'branch being rebased', 'The branch that will point to the result when the rebase finishes ("detached HEAD" if none).'),
  'onto': s('oid', 'Rebase onto', 'new base', 'The commit the rebased commits are being put on top of.'),
  'orig-head': s('oid', 'Original HEAD', 'HEAD before rebase', 'Where the branch pointed before the rebase; `git rebase --abort` goes back there.'),
  'stopped-sha': s('oid', 'Stopped at', 'commit stopped at', 'The commit whose step stopped the rebase (conflict, edit, or break).'),
  'amend': s('oid', 'Commit to amend', 'commit to amend', 'Written when stopping for "edit": the commit that `git commit --amend` is expected to amend.'),
  'autostash': s('oid', 'Autostash', 'stashed changes', 'The stash commit holding your uncommitted changes (rebase --autostash); applied again at the end.'),
  'squash-onto': s('oid', 'Squash onto', 'root squash base', 'Used with --root: the empty commit the root commit is squashed onto.'),
  'msgnum': s('number', 'Current step', 'current step number', 'Number of the step in progress.'),
  'end': s('number', 'Number of steps', 'total steps', 'Total number of steps.'),
  'interactive': s('flag', 'Interactive', 'flag', 'Present for an interactive rebase (rebase -i).'),
  'quiet': s('flag', 'Quiet', 'flag', 'Present when the rebase runs with --quiet.'),
  'verbose': s('flag', 'Verbose', 'flag', 'Present when the rebase runs with --verbose.'),
  'signoff': s('flag', 'Sign-off', 'flag', 'Present when the rebase adds Signed-off-by trailers (--signoff).'),
  'drop_redundant_commits': s('flag', 'Drop redundant commits', 'flag', 'Present when commits that become empty are dropped.'),
  'keep_redundant_commits': s('flag', 'Keep redundant commits', 'flag', 'Present when commits that become empty are kept.'),
  'cdate_is_adate': s('flag', 'Committer date = author date', 'flag', '--committer-date-is-author-date was given.'),
  'ignore_date': s('flag', 'Ignore date', 'flag', '--ignore-date / --reset-author-date was given.'),
  'reschedule-failed-exec': s('flag', 'Reschedule failed exec', 'flag', 'Failed "exec" steps are put back in the todo list.'),
  'no-reschedule-failed-exec': s('flag', 'Do not reschedule failed exec', 'flag', 'Failed "exec" steps are not put back.'),
  'rebase-merges': s('flag', 'Rebase merges', 'flag', '--rebase-merges was given.'),
  'author-script': s('authorScript', 'Author of the stopped commit', 'author to reuse', 'Shell assignments of the author of the commit being redone, so the new commit keeps its author and date.'),
  'message': s('message', 'Message of the stopped commit', 'commit message', 'The message of the commit being redone.'),
  'message-squash': s('message', 'Combined squash message', 'squash message', 'The messages being combined by squash/fixup steps.'),
  'message-fixup': s('message', 'Fixup message', 'fixup message', 'The message of the commit that fixups are applied to.'),
  'rewritten-list': s('rewritten', 'Rewritten commits', 'old -> new commits', 'Each line maps a commit before the rebase to the commit that replaced it (used by post-rewrite hooks and notes).'),
  'rewritten-pending': s('oidList', 'Rewritten (pending)', 'pending rewrites', 'Commits rewritten by a squash/fixup chain that is not finished yet.'),
  'current-fixups': s('todo', 'Current fixups', 'fixups in this chain', 'The squash/fixup steps applied so far to the current commit.'),
  'strategy': s('value', 'Merge strategy', 'merge strategy', 'The merge strategy used to apply commits (--strategy).'),
  'strategy_opts': s('value', 'Merge strategy options', 'strategy options', 'Options passed to the merge strategy (--strategy-option).'),
  'allow_rerere_autoupdate': s('value', 'rerere autoupdate', 'rerere option', 'Whether rerere may update the index with recorded resolutions.'),
  'gpg_sign_opt': s('value', 'Signing option', 'signing option', 'The -S option used to sign the new commits.'),
  'patch': s('patch', 'Patch of the stopped commit', 'patch', 'The changes of the commit that stopped the rebase, as a diff.'),
  'update-refs': s('updateRefs', 'Refs to update', 'refs to update', 'Branches that will be moved at the end (--update-refs): ref name, its old value, and its new value.'),
  'stopped-at': s('oid', 'Stopped at', 'commit stopped at', 'The commit the rebase stopped at.'),
};

const REBASE_APPLY: Record<string, StateFileSpec> = {
  'next': s('number', 'Next patch', 'patch number in progress', 'Number of the patch being applied.'),
  'last': s('number', 'Last patch', 'number of patches', 'Number of the last patch.'),
  'info': s('amInfo', 'Author of the current patch', 'author and subject', 'Author, email, date and subject read from the current patch.'),
  'msg': s('message', 'Message of the current patch', 'commit message', 'The commit message read from the current patch.'),
  'msg-clean': s('message', 'Cleaned message', 'commit message', 'The commit message with whitespace cleaned.'),
  'final-commit': s('message', 'Final commit message', 'commit message', 'The message the commit will get.'),
  'patch': s('patch', 'Diff of the current patch', 'diff to apply', 'The diff part of the current patch.'),
  'head-name': s('refName', 'Branch being rebased', 'branch being rebased', 'The branch that will point to the result.'),
  'onto': s('oid', 'Rebase onto', 'new base', 'The commit the patches are applied on top of.'),
  'orig-head': s('oid', 'Original HEAD', 'HEAD before rebase', 'Where the branch pointed before; --abort goes back there.'),
  'abort-safety': s('oid', 'Abort safety', 'HEAD after last step', 'HEAD as am last left it; --abort refuses to move HEAD if you committed something else since.'),
  'original-commit': s('oid', 'Original commit', 'commit being replayed', 'The commit the current patch was made from.'),
  'author-script': s('authorScript', 'Author of the current patch', 'author to reuse', 'Shell assignments of the author of the current patch.'),
  'rewritten': s('rewritten', 'Rewritten commits', 'old -> new commits', 'Each line maps an original commit to the commit that replaced it.'),
  'applying': s('flag', 'Applying (git am)', 'flag', 'Present when the patches come from `git am` (mailbox).'),
  'rebasing': s('flag', 'Rebasing', 'flag', 'Present when this is `git rebase --apply`, not `git am`.'),
  'threeway': s('flag', 'Three-way merge', 'option', '"t": fall back to a 3-way merge when a patch does not apply (-3).'),
  'quiet': s('flag', 'Quiet', 'option', '"t" when --quiet was given.'),
  'sign': s('flag', 'Sign-off', 'option', '"t" when --signoff was given.'),
  'utf8': s('flag', 'Re-code to UTF-8', 'option', '"t": the message is re-coded to UTF-8 (-u, default).'),
  'keep': s('flag', 'Keep subject', 'option', '"t" (-k) or "b" (--keep-non-patch): how much of the subject prefix to keep.'),
  'messageid': s('flag', 'Message-ID', 'option', '"t": add the Message-ID header to the message (-m).'),
  'keepcr': s('flag', 'Keep CR', 'option', '"t": keep CR at line ends.'),
  'scissors': s('flag', 'Scissors', 'option', '"t": cut the message at a scissors line.'),
  'quoted-cr': s('value', 'Quoted CR', 'option', 'What to do with CR in quoted-printable mails.'),
  'apply-opt': s('value', 'git apply options', 'apply options', 'Options passed to `git apply`.'),
  'dirtyindex': s('flag', 'Dirty index', 'flag', 'The index was not clean when am started.'),
};

const SEQUENCER: Record<string, StateFileSpec> = {
  'todo': s('todo', 'Cherry-pick / revert todo list', 'steps still to do', 'The commits still to cherry-pick or revert. The first line is the one in progress.'),
  'done': s('todo', 'Cherry-pick / revert steps done', 'steps already done', 'The steps already done.'),
  'head': s('oid', 'HEAD before the sequence', 'HEAD before start', 'Where HEAD was when the cherry-pick / revert started; --abort goes back there.'),
  'abort-safety': s('oid', 'Abort safety', 'HEAD after last step', 'HEAD after the last step; --abort refuses to move HEAD if you committed something else since.'),
  'opts': s('config', 'Cherry-pick / revert options', 'options', 'Options of the sequence (mainline, strategy, signoff, ...), written in config file syntax.'),
};

const HOOKS: Record<string, string> = {
  'applypatch-msg': 'git am, before the message is used: may edit or reject it',
  'pre-applypatch': 'git am, after a patch is applied, before committing: may reject it',
  'post-applypatch': 'git am, after the commit is made',
  'pre-commit': 'git commit, before asking for the message: may reject the commit (e.g. lint)',
  'pre-merge-commit': 'git merge, before the merge commit is made: may reject it',
  'prepare-commit-msg': 'git commit, before the editor opens: may fill in the message',
  'commit-msg': 'git commit, after the message is written: may edit or reject it',
  'post-commit': 'git commit, after the commit is made',
  'pre-rebase': 'git rebase, before it starts: may refuse the rebase',
  'post-checkout': 'git checkout / switch / clone, after the work tree is updated',
  'post-merge': 'git merge / pull, after a successful merge',
  'pre-push': 'git push, before anything is sent: may stop the push',
  'pre-receive': 'server side: before any ref is updated by a push; may reject the whole push',
  'update': 'server side: once per ref being pushed; may reject that ref',
  'proc-receive': 'server side: handles special refs in a push (e.g. refs/for/*)',
  'post-receive': 'server side: after all refs of a push are updated',
  'post-update': 'server side: after refs are updated (often runs git update-server-info)',
  'reference-transaction': 'whenever refs are changed in a transaction (prepared / committed / aborted)',
  'push-to-checkout': 'server side: a push to the checked-out branch of a non-bare repository',
  'pre-auto-gc': 'git gc --auto, before it runs: may stop it',
  'post-rewrite': 'git commit --amend / git rebase, after commits are rewritten',
  'sendemail-validate': 'git send-email, for each patch before sending: may reject it',
  'fsmonitor-watchman': 'asked for files changed since a time (core.fsmonitor)',
  'post-index-change': 'after the index is written',
  'p4-changelist': 'git p4 submit, after the changelist message is edited',
  'p4-prepare-changelist': 'git p4 submit, before the changelist editor opens',
  'p4-post-changelist': 'git p4 submit, after the submit succeeded',
  'p4-pre-submit': 'git p4 submit, before submitting: may stop it',
};

/** What kind of state file this is (path relative to the git dir, "/" or OS separators). */
function rawStateFileSpec(relPath: string): StateFileSpec | undefined {
  const full = relPath.split(path.sep).join('/');
  if (full.startsWith('modules/')) {
    return undefined; // a submodule's git dir: shown with that git dir as its own root
  }
  const wt = /^worktrees\/[^/]+\/(.+)$/.exec(full);
  const p = wt ? wt[1] : full;
  // gitdir / commondir / locked: under worktrees/<name>/, or at the top when the workspace is itself a
  // linked worktree (its git dir is then the main repository's worktrees/<name>).
  if (TOP[p]) {
    return TOP[p];
  }
  let m: RegExpExecArray | null;
  if ((m = /^rebase-merge\/([^/]+)$/.exec(p))) {
    return REBASE_MERGE[m[1]];
  }
  if ((m = /^rebase-apply\/([^/]+)$/.exec(p))) {
    if (/^\d{4}$/.test(m[1])) {
      return s('mbox', T`Patch ${m[1]} (mail format)`, T`patch mail`, T`One commit as a mail (like \`git format-patch\` output): headers, message, then the diff. \`git am\` / \`git rebase --apply\` applies it.`);
    }
    return REBASE_APPLY[m[1]];
  }
  if ((m = /^sequencer\/([^/]+)$/.exec(p))) {
    return SEQUENCER[m[1]];
  }
  if ((m = /^hooks\/([^/]+)$/.exec(p)) && !wt) {
    const name = m[1].replace(/\.sample$/, '');
    const when = HOOKS[name] && tr(HOOKS[name]);
    return { ...s('hook', T`Hook script: ${m[1]}`, m[1].endsWith('.sample') ? T`sample (inactive)` : when ? T`hook` : T`not a known hook name`,
      when ? T`Runs on: ${when}.` : T`git runs hooks only by their documented names; this name is not one of them.`), sample: m[1].endsWith('.sample') };
  }
  if ((m = /^fsmonitor--daemon\/cookies\/([^/]+)$/.exec(p)) && !wt) {
    return s('cookie', T`fsmonitor sync cookie ${m[1]}`, T`fsmonitor cookie (short-lived)`, T`An empty file the fsmonitor daemon creates and deletes right away. When the daemon sees its own cookie appear in the file system events, it knows it has received every change made before the request. The name is <process id>-<sequence number>.`);
  }
  if ((m = /^objects\/pack\/([^/]+)\.keep$/.exec(p)) && !wt) {
    return s('keep', T`Pack keep marker`, T`pack is kept`, T`Marks ${m[1]}.pack as kept: git repack / gc never deletes it or repacks its objects into another pack.`);
  }
  if ((m = /^objects\/pack\/([^/]+)\.promisor$/.exec(p)) && !wt) {
    return s('promisor', T`Promisor pack marker`, T`from a promisor remote`, T`Marks ${m[1]}.pack as fetched from a promisor remote (partial clone): objects it refers to but does not contain may be fetched later on demand.`);
  }
  return undefined;
}

/** What kind of state file this is, with its texts in the display language. */
export function stateFileSpec(relPath: string): StateFileSpec | undefined {
  const spec = rawStateFileSpec(relPath);
  return spec && { ...spec, title: tr(spec.title), short: tr(spec.short), about: tr(spec.about) };
}

// ---------------------------------------------------------------------------
// Decoding into rows

export interface StateRow {
  offset: number;
  /** 1-based line number. */
  line: number;
  /** The stored text of the line, without the newline. */
  raw: string;
  hasNewline: boolean;
  /** Interpretation of the line, made by the viewer. */
  note?: string;
  /** Machine-readable role, where code needs one (the note is translated). */
  role?: 'trailer';
  warnings?: string[];
}

export interface StateContext {
  /** Directory the file is in (for resolving relative paths). */
  fileDir?: string;
  /** File mode (hooks: is it executable?). */
  mode?: number;
  /** Object id length in hex: 40 (SHA-1) or 64 (SHA-256). */
  hexLength?: number;
  /** Abbreviated object ids found in the file, resolved to full ids. */
  abbrev?: Map<string, string>;
  /** Type and subject of full object ids found in the file. */
  objects?: Map<string, { type?: string; summary?: string }>;
  /** core.commentChar (default "#"). */
  commentChar?: string;
}

export interface StateDoc {
  spec: StateFileSpec;
  fileSize: number;
  /** The stored bytes, for the raw text section. */
  source?: Buffer;
  summary: string[];
  rows: StateRow[];
  /** Config files have their own renderer. */
  rendered?: string;
}

export function splitLines(buf: Buffer): StateRow[] {
  const rows: StateRow[] = [];
  let pos = 0;
  let line = 1;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    const end = nl < 0 ? buf.length : nl;
    rows.push({ offset: pos, line: line++, raw: buf.toString('utf8', pos, end), hasNewline: nl >= 0 });
    pos = nl < 0 ? buf.length : nl + 1;
  }
  return rows;
}

const OID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ABBREV_RE = /^[0-9a-f]{4,64}$/;

function objectNote(oid: string, ctx: StateContext): string {
  if (/^0+$/.test(oid)) {
    return T`all zeros: no object`;
  }
  const full = OID_RE.test(oid) ? oid : ctx.abbrev?.get(oid);
  const o = full ? ctx.objects?.get(full) : undefined;
  const parts: string[] = [];
  if (full && full !== oid) {
    parts.push(`= ${full}`);
  }
  if (o) {
    parts.push(o.type ? `${o.type}${o.summary ? `: ${o.summary}` : ''}` : T`not found in this repository`);
  } else if (!full && ABBREV_RE.test(oid) && ctx.abbrev) {
    parts.push(T`abbreviated id not found`);
  }
  return parts.join(', ');
}

function withObject(note: string, oid: string, ctx: StateContext): string {
  const o = objectNote(oid, ctx);
  return o ? `${note}; ${o}` : note;
}

const TODO_COMMANDS: Record<string, [string, string]> = {
  p: ['pick', 'use the commit'], pick: ['pick', 'use the commit'],
  r: ['reword', 'use the commit, but edit its message'], reword: ['reword', 'use the commit, but edit its message'],
  e: ['edit', 'use the commit, then stop so it can be amended'], edit: ['edit', 'use the commit, then stop so it can be amended'],
  s: ['squash', 'meld into the previous commit, combining the messages'], squash: ['squash', 'meld into the previous commit, combining the messages'],
  f: ['fixup', 'meld into the previous commit, keeping the previous message'], fixup: ['fixup', 'meld into the previous commit, keeping the previous message'],
  x: ['exec', 'run a shell command'], exec: ['exec', 'run a shell command'],
  b: ['break', 'stop here (continue with `git rebase --continue`)'], break: ['break', 'stop here (continue with `git rebase --continue`)'],
  d: ['drop', 'remove the commit'], drop: ['drop', 'remove the commit'],
  l: ['label', 'give the current HEAD a name'], label: ['label', 'give the current HEAD a name'],
  t: ['reset', 'move HEAD to a label'], reset: ['reset', 'move HEAD to a label'],
  m: ['merge', 'create a merge commit'], merge: ['merge', 'create a merge commit'],
  u: ['update-ref', 'move this ref to the current HEAD at the end'], 'update-ref': ['update-ref', 'move this ref to the current HEAD at the end'],
  revert: ['revert', 'revert the commit'],
  noop: ['noop', 'do nothing'],
};

function todoRow(r: StateRow, ctx: StateContext, cc: string): void {
  const t = r.raw.trim();
  if (!t) {
    r.note = T`blank`;
    return;
  }
  if (t.startsWith(cc)) {
    r.note = T`comment`;
    return;
  }
  const [word, ...rest] = t.split(/\s+/);
  const cmd = TODO_COMMANDS[word];
  if (!cmd) {
    r.note = T`unknown command`;
    r.warnings = [T`"${word}" is not a todo command`];
    return;
  }
  const [name, whatEn] = cmd;
  const what = tr(whatEn);
  let note = `${name}${word !== name ? T` (short "${word}")` : ''}: ${what}`;
  if (['pick', 'reword', 'edit', 'squash', 'fixup', 'drop', 'revert'].includes(name)) {
    let i = 0;
    if (name === 'fixup' && (rest[0] === '-C' || rest[0] === '-c')) {
      note += rest[0] === '-C' ? T`, using this commit's message` : T`, using and editing this commit's message`;
      i = 1;
    }
    if (rest[i]) {
      note = withObject(note, rest[i], ctx);
    }
  } else if (name === 'merge') {
    if (rest[0] === '-C' || rest[0] === '-c') {
      note = withObject(T`${note} reusing the message of ${rest[1]}`, rest[1], ctx);
    }
  }
  r.note = note;
}

function patternRow(r: StateRow, kind: 'exclude' | 'sparse'): void {
  const raw = r.raw.replace(/\r$/, '');
  if (!raw.trim()) {
    r.note = T`blank`;
    return;
  }
  if (raw.startsWith('#')) {
    r.note = T`comment`;
    return;
  }
  let p = raw;
  const parts: string[] = [];
  // Trailing spaces are ignored unless escaped with a backslash.
  const trimmed = p.replace(/(?<!\\)\s+$/, '');
  if (trimmed !== p) {
    parts.push(T`trailing spaces ignored`);
    p = trimmed;
  }
  let negate = false;
  if (p.startsWith('!')) {
    negate = true;
    p = p.slice(1);
  } else if (p.startsWith('\\#') || p.startsWith('\\!')) {
    parts.push(T`leading "${p[1]}" is literal`);
  }
  const dirOnly = p.endsWith('/');
  const body = dirOnly ? p.slice(0, -1) : p;
  const anchored = body.includes('/');
  const what = kind === 'sparse' ? (negate ? T`do not check out` : T`check out`) : negate ? T`re-include (not ignored)` : T`ignore`;
  const where = anchored ? T`relative to the repository root` : T`at any depth`;
  const wild = /[*?[]/.test(body) ? (body.includes('**') ? T`, "**" matches any number of directories` : T`, with wildcards`) : '';
  r.note = T`${what} ${dirOnly ? T`directories` : T`files and directories`} matching "${body}" ${where}${wild}${parts.length ? `; ${parts.join(', ')}` : ''}`;
}

function attributesRow(r: StateRow): void {
  const raw = r.raw.replace(/\r$/, '');
  if (!raw.trim()) {
    r.note = T`blank`;
    return;
  }
  if (raw.trimStart().startsWith('#')) {
    r.note = T`comment`;
    return;
  }
  const [pattern, ...attrs] = raw.trim().split(/\s+/);
  const explain = attrs.map((a) => a.startsWith('-') ? T`${a.slice(1)} unset` : a.startsWith('!') ? T`${a.slice(1)} unspecified`
    : a.includes('=') ? `${a.split('=')[0]} = "${a.slice(a.indexOf('=') + 1)}"` : T`${a} set`);
  const macro = /^\[attr\](.+)$/.exec(pattern);
  r.note = macro ? T`macro "${macro[1]}" stands for: ${explain.join(', ')}` : T`paths matching "${pattern}": ${explain.join(', ') || T`(no attributes)`}`;
}

function messageRows(rows: StateRow[], cc: string): string[] {
  const summary: string[] = [];
  let subject: string | undefined;
  let bodyLines = 0;
  let cut = false;
  const kept: StateRow[] = [];
  for (const r of rows) {
    const t = r.raw.replace(/\r$/, '');
    if (cut) {
      r.note = T`below the scissors line: removed`;
      continue;
    }
    if (t === `${cc} ------------------------ >8 ------------------------`) {
      r.note = T`scissors line: this line and everything below it is removed from the message`;
      cut = true;
      continue;
    }
    if (t.startsWith(cc)) {
      r.note = T`comment: removed from the message (lines starting with "${cc}")`;
      continue;
    }
    kept.push(r);
  }
  // Trailers: the last paragraph, when every line looks like "Key: value".
  let lastPara: StateRow[] = [];
  for (const r of kept) {
    if (!r.raw.trim()) {
      if (lastPara.length) {
        lastPara = [];
      }
      continue;
    }
    lastPara.push(r);
  }
  const isTrailers = lastPara.length > 0 && lastPara !== kept && lastPara[0] !== kept.find((r) => r.raw.trim())
    && lastPara.every((r) => /^[A-Za-z0-9-]+: /.test(r.raw));
  let seenSubject = false;
  let blankAfterSubject = false;
  for (const r of kept) {
    if (!seenSubject) {
      if (!r.raw.trim()) {
        r.note = T`blank: removed (leading blank lines)`;
        continue;
      }
      seenSubject = true;
      subject = r.raw;
      r.note = T`subject (first line): shown by \`git log --oneline\``;
      continue;
    }
    if (!r.raw.trim()) {
      r.note = !blankAfterSubject && bodyLines === 0 ? T`blank line separating the subject from the body` : T`blank`;
      blankAfterSubject = true;
      continue;
    }
    if (isTrailers && lastPara.includes(r)) {
      r.note = T`trailer "${r.raw.slice(0, r.raw.indexOf(':'))}"`;
      r.role = 'trailer';
    } else {
      r.note = T`body`;
      bodyLines++;
    }
  }
  summary.push(subject !== undefined ? T`Subject: ${subject}` : T`No message text (only comments or blank lines): git would abort the commit.`);
  if (subject !== undefined) {
    summary.push(T`Body: ${bodyLines} line(s)${isTrailers ? T`, trailers: ${lastPara.map((r) => r.raw.slice(0, r.raw.indexOf(':'))).join(', ')}` : ''}`);
  }
  return summary;
}

function patchRows(rows: StateRow[], ctx: StateContext): { files: string[]; added: number; removed: number } {
  const files: string[] = [];
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const r of rows) {
    const t = r.raw;
    let m: RegExpExecArray | null;
    if ((m = /^diff --git a\/(.+) b\/(.+)$/.exec(t))) {
      files.push(m[2]);
      r.note = T`start of the changes to ${m[2]}`;
      inHunk = false;
    } else if ((m = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: (\d+))?$/.exec(t))) {
      const a = objectNote(m[1], ctx);
      const b = objectNote(m[2], ctx);
      r.note = T`blob before ${m[1]}${a ? ` (${a})` : ''}, blob after ${m[2]}${b ? ` (${b})` : ''}${m[3] ? T`, mode ${m[3]}` : ''}`;
    } else if (!inHunk && /^(new|deleted) file mode \d+$/.test(t)) {
      r.note = t.startsWith('new') ? T`file added` : T`file deleted`;
    } else if (!inHunk && /^(old|new) mode \d+$/.test(t)) {
      r.note = T`mode change`;
    } else if (!inHunk && /^(rename|copy) (from|to) /.test(t)) {
      r.note = T`rename / copy`;
    } else if (!inHunk && /^similarity index \d+%$/.test(t)) {
      r.note = T`how similar the renamed file is`;
    } else if (!inHunk && t.startsWith('--- ')) {
      r.note = T`old file name`;
    } else if (!inHunk && t.startsWith('+++ ')) {
      r.note = T`new file name`;
    } else if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(t))) {
      r.note = T`hunk: old lines ${m[1]}+${m[2] ?? 1}, new lines ${m[3]}+${m[4] ?? 1}`;
      inHunk = true;
    } else if (inHunk && t.startsWith('+')) {
      added++;
    } else if (inHunk && t.startsWith('-')) {
      removed++;
    } else if (t === '\\ No newline at end of file') {
      r.note = T`the line above has no newline at the end`;
    } else if (/^Binary files /.test(t) || t === 'GIT binary patch') {
      r.note = T`binary change`;
    }
  }
  return { files, added, removed };
}

function mboxRows(rows: StateRow[], ctx: StateContext, cc: string): string[] {
  const summary: string[] = [];
  let state: 'headers' | 'message' | 'stat' | 'diff' | 'sig' = 'headers';
  let subject: string | undefined;
  const msg: StateRow[] = [];
  const diff: StateRow[] = [];
  for (const r of rows) {
    const t = r.raw;
    let m: RegExpExecArray | null;
    if (state === 'headers') {
      if (r.line === 1 && (m = /^From ([0-9a-f]{40}|[0-9a-f]{64}) (.+)$/.exec(t))) {
        r.note = withObject(T`mbox separator: the commit this patch was made from (the date "${m[2]}" is a fixed marker)`, m[1], ctx);
      } else if (!t.trim()) {
        r.note = T`end of the mail headers`;
        state = 'message';
      } else if ((m = /^([A-Za-z-]+): /.exec(t))) {
        if (m[1] === 'Subject') {
          subject = t.slice(9).replace(/^\[PATCH[^\]]*\]\s*/, '');
        }
        r.note = T`mail header ${m[1]}${m[1] === 'Subject' ? T` (becomes the commit subject, "[PATCH]" removed)` : m[1] === 'From' ? T` (becomes the author)` : m[1] === 'Date' ? T` (becomes the author date)` : ''}`;
      } else if (/^\s/.test(t)) {
        r.note = T`header continued`;
      }
      continue;
    }
    if (state === 'message') {
      if (t === '---') {
        r.note = T`end of the message; a diffstat follows`;
        state = 'stat';
      } else if (t.startsWith('diff --git ')) {
        state = 'diff';
        diff.push(r);
      } else {
        msg.push(r);
      }
      continue;
    }
    if (state === 'sig') {
      r.note = T`signature (usually the git version): ignored`;
      continue;
    }
    if (state === 'stat' && !t.startsWith('diff --git ')) {
      r.note = T`diffstat (ignored when applying)`;
      continue;
    }
    state = 'diff';
    if (t === '-- ') {
      r.note = T`signature separator: the rest is ignored`;
      state = 'sig';
      continue;
    }
    diff.push(r);
  }
  const body = messageRows(msg, cc);
  if (subject !== undefined) {
    summary.push(T`Subject: ${subject}`);
    const isComment = (r: StateRow) => r.raw.startsWith(cc);
    summary.push(T`Body: ${msg.filter((r) => r.raw.trim() && !isComment(r)).length} line(s) after the headers`);
    // In a mail the first message line is part of the body, not the subject.
    msg.forEach((r) => (r.note = r.raw.trim() ? (r.role === 'trailer' || isComment(r) ? r.note : T`message body`) : T`blank`));
  } else {
    summary.push(...body);
  }
  const p = patchRows(diff, ctx);
  summary.push(T`Changes: ${p.files.length} file(s), +${p.added} -${p.removed} lines${p.files.length ? `: ${p.files.join(', ')}` : ''}`);
  return summary;
}

function shQuoted(v: string): string {
  // '...' with '\'' for a single quote, as git writes it (sq_quote_buf).
  const m = /^'(.*)'$/.exec(v);
  return m ? m[1].replace(/'\\''/g, '\'') : v;
}

/** Decode one state file. `relPath` is relative to the git dir. */
export function decodeStateFile(relPath: string, buf: Buffer, ctx: StateContext = {}): StateDoc | undefined {
  const spec = stateFileSpec(relPath);
  if (!spec) {
    return undefined;
  }
  return decodeAs(spec, buf, ctx);
}

export function decodeAs(spec: StateFileSpec, buf: Buffer, ctx: StateContext = {}): StateDoc {
  const doc: StateDoc = { spec, fileSize: buf.length, summary: [], rows: [], source: buf };
  if (spec.kind === 'config') {
    doc.rendered = formatConfig(parseConfig(buf), { name: spec.title });
    return doc;
  }
  const rows = (doc.rows = spec.kind === 'text' && buf.includes(0) ? [] : splitLines(buf));
  const sum = doc.summary;
  const cc = ctx.commentChar ?? '#';
  const content = rows.map((r) => r.raw);
  const nonEmpty = rows.filter((r) => r.raw.trim());
  const oidCheck = (r: StateRow, what: string) => {
    const v = r.raw.trim();
    if (OID_RE.test(v)) {
      r.note = withObject(what, v, ctx);
    } else if (ABBREV_RE.test(v)) {
      r.note = withObject(T`${what} (abbreviated)`, v, ctx);
    } else if (v) {
      r.note = what;
      r.warnings = [T`not an object id`];
    } else {
      r.note = T`blank`;
    }
  };

  switch (spec.kind) {
    case 'description': {
      const text = buf.toString('utf8').trim();
      sum.push(text.startsWith('Unnamed repository')
        ? T`Not set: this is the default text written by \`git init\`.`
        : T`Description: ${text || T`(empty)`}`);
      rows.forEach((r) => (r.note = r.raw.startsWith('Unnamed repository') ? T`default text from git init` : T`description text`));
      break;
    }
    case 'exclude':
    case 'sparse': {
      rows.forEach((r) => patternRow(r, spec.kind as 'exclude' | 'sparse'));
      const pats = rows.filter((r) => r.raw.trim() && !r.raw.startsWith('#'));
      sum.push(T`${pats.length} pattern(s)${pats.length === 0 ? (spec.kind === 'exclude' ? T`: nothing is ignored by this file` : '') : ''}`);
      if (spec.kind === 'sparse') {
        const t = content.map((c) => c.trim()).filter(Boolean);
        if (t[0] === '/*' && t[1] === '!/*/') {
          // "/X/" followed by "!/X/*/" is a parent of a checked-out directory: only its own files.
          const parents = new Set(t.filter((x) => /^!\/.+\/\*\/$/.test(x)).map((x) => x.slice(1, -2)));
          const dirs = t.slice(2).filter((x) => !x.startsWith('!') && x.endsWith('/') && !parents.has(x));
          sum.push(T`Cone mode layout: files at the top level are always checked out; then whole directories are added.`);
          sum.push(T`Directories checked out: ${dirs.length ? dirs.join(', ') : T`(none, only top-level files)`}`);
          for (const r of rows) {
            const x = r.raw.trim();
            if (x === '/*') {
              r.note = T`cone: every file at the top level`;
            } else if (x === '!/*/') {
              r.note = T`cone: but no directory at the top level (except those added below)`;
            } else if (/^\/.+\/\*$/.test(x)) {
              r.note = T`cone: files directly in ${x.slice(1, -2)}/ (a parent of a checked-out directory)`;
            } else if (/^!\/.+\/\*\/$/.test(x)) {
              r.note = T`cone: but not the other directories inside ${x.slice(2, -3)}/`;
            } else if (parents.has(x)) {
              r.note = T`cone: files directly in ${x.slice(1, -1)}/ (a parent of a checked-out directory)`;
            } else if (/^\/.+\/$/.test(x)) {
              r.note = T`cone: the whole directory ${x.slice(1, -1)}/`;
            }
          }
        } else {
          sum.push(T`Non-cone layout: every pattern is matched like .gitignore (slower for big repositories).`);
        }
      }
      break;
    }
    case 'attributes': {
      rows.forEach(attributesRow);
      sum.push(T`${rows.filter((r) => r.raw.trim() && !r.raw.trimStart().startsWith('#')).length} attribute line(s)`);
      break;
    }
    case 'hook': {
      const sample = spec.sample === true;
      const exec = ctx.mode !== undefined ? (ctx.mode & 0o111) !== 0 : undefined;
      const shebang = content[0]?.startsWith('#!') ? content[0].slice(2).trim() : undefined;
      sum.push(spec.about);
      sum.push(sample ? T`Inactive: files ending in .sample are never run. Remove ".sample" (and keep it executable) to enable it.`
        : exec === false ? T`Not executable: git ignores it (and prints a hint) until you chmod +x it.`
          : exec ? T`Active: git runs this file.` : '');
      sum.push(T`Interpreter: ${shebang ?? T`(no #! line: run by the shell)`}  ${rows.length} line(s)`);
      if (rows[0] && shebang) {
        rows[0].note = T`interpreter line (#!)`;
      }
      break;
    }
    case 'message':
      sum.push(...messageRows(rows, cc));
      break;
    case 'mergeMode':
      rows.forEach((r) => (r.note = r.raw === 'no-ff' ? T`--no-ff: always make a merge commit` : T`merge option`));
      sum.push(content.includes('no-ff') ? T`The merge was started with --no-ff: the commit will be a merge commit even if a fast-forward was possible.`
        : buf.length === 0 ? T`Empty: no special options.` : T`Options: ${content.join(' ')}`);
      break;
    case 'todo': {
      rows.forEach((r) => todoRow(r, ctx, cc));
      const steps = rows.filter((r) => r.raw.trim() && !r.raw.trim().startsWith(cc));
      const counts = new Map<string, number>();
      for (const r of steps) {
        const name = TODO_COMMANDS[r.raw.trim().split(/\s+/)[0]]?.[0] ?? '?';
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      sum.push(T`${steps.length} step(s)${counts.size ? `: ${[...counts].map(([k, v]) => `${v} ${k}`).join(', ')}` : ''}`);
      break;
    }
    case 'oid':
      rows.forEach((r) => oidCheck(r, T`object id`));
      sum.push(nonEmpty[0] ? withObject(T`Points to ${nonEmpty[0].raw.trim()}`, nonEmpty[0].raw.trim(), ctx) : T`Empty.`);
      break;
    case 'oidList':
    case 'shallow': {
      rows.forEach((r) => oidCheck(r, spec.kind === 'shallow' ? T`commit treated as having no parents` : T`object id`));
      sum.push(T`${nonEmpty.length} object id(s)`);
      break;
    }
    case 'graphChain':
      rows.forEach((r, i) => (r.note = r.raw.trim() ? T`layer ${i + 1}${i === 0 ? T` (base)` : ''}: file named by this hash` : T`blank`));
      sum.push(T`${nonEmpty.length} layer(s)`);
      break;
    case 'refName': {
      const v = content[0]?.trim() ?? '';
      rows.forEach((r) => (r.note = OID_RE.test(r.raw.trim()) ? withObject(T`object id (detached HEAD)`, r.raw.trim(), ctx)
        : r.raw.trim() === 'detached HEAD' ? T`no branch: HEAD was detached` : r.raw.trim() ? T`ref name` : T`blank`));
      sum.push(T`Value: ${v || T`(empty)`}`);
      break;
    }
    case 'number':
      rows.forEach((r) => {
        r.note = /^\s*\d+\s*$/.test(r.raw) ? T`decimal number` : r.raw ? T`value` : T`blank`;
      });
      sum.push(T`Value: ${content.join(' ').trim() || T`(empty)`}`);
      break;
    case 'flag':
      sum.push(buf.length === 0 ? T`Empty file: only its presence matters (it means "yes").` : T`Value: ${content.join(' ').trim()}`);
      rows.forEach((r) => (r.note = r.raw === 't' ? T`"t" = true` : r.raw === 'f' ? T`"f" = false` : T`value`));
      break;
    case 'value':
      sum.push(T`Value: ${content.join(' ').trim() || T`(empty)`}`);
      rows.forEach((r) => (r.note = T`value`));
      break;
    case 'authorScript': {
      for (const r of rows) {
        const m = /^(GIT_AUTHOR_(?:NAME|EMAIL|DATE))=(.*)$/.exec(r.raw);
        if (m) {
          const v = shQuoted(m[2]);
          let note = `${m[1].slice(11).toLowerCase()} = ${v}`;
          const d = /^@(\d+) ([+-]\d{4})$/.exec(v);
          if (d) {
            note += ` (${new Date(Number(d[1]) * 1000).toISOString().replace('.000Z', 'Z')}, zone ${d[2]})`;
          }
          r.note = note;
          sum.push(note);
        } else {
          r.note = r.raw ? T`unknown line` : T`blank`;
        }
      }
      break;
    }
    case 'rewritten':
      for (const r of rows) {
        const [a, b] = r.raw.trim().split(/\s+/);
        r.note = a && b ? T`${objectNote(a, ctx) ? T`old ${a} (${objectNote(a, ctx)})` : T`old ${a}`} was replaced by new ${b}${objectNote(b, ctx) ? ` (${objectNote(b, ctx)})` : ''}` : r.raw ? T`unknown line` : T`blank`;
      }
      sum.push(T`${nonEmpty.length} rewritten commit(s)`);
      break;
    case 'updateRefs':
      rows.forEach((r, i) => {
        r.note = !r.raw ? T`blank` : i % 3 === 0 ? T`ref to update` : i % 3 === 1 ? withObject(T`its value before the rebase`, r.raw, ctx)
          : withObject(T`its new value (all zeros until known)`, r.raw, ctx);
      });
      sum.push(T`${Math.floor(nonEmpty.length / 3)} ref(s)`);
      break;
    case 'patch': {
      const p = patchRows(rows, ctx);
      sum.push(T`${p.files.length} file(s), +${p.added} -${p.removed} lines${p.files.length ? `: ${p.files.join(', ')}` : ''}`);
      break;
    }
    case 'mbox':
      sum.push(...mboxRows(rows, ctx, cc));
      break;
    case 'amInfo':
      for (const r of rows) {
        const m = /^(Author|Email|Subject|Date): ?(.*)$/.exec(r.raw);
        r.note = m ? `${m[1].toLowerCase()}` : r.raw ? T`unknown line` : T`blank`;
        if (m) {
          sum.push(`${m[1]}: ${m[2]}`);
        }
      }
      break;
    case 'bisectLog':
      for (const r of rows) {
        const t = r.raw;
        let m: RegExpExecArray | null;
        if ((m = /^# (bad|good|new|old|skip|[a-z-]+): \[([0-9a-f]+)\] (.*)$/.exec(t))) {
          r.note = withObject(T`comment: commit marked ${m[1]}`, m[2], ctx);
        } else if ((m = /^# first (bad|new|[a-z-]+) commit: \[([0-9a-f]+)\]/.exec(t))) {
          r.note = withObject(T`comment: the commit bisect found`, m[2], ctx);
          sum.push(T`Result: first ${m[1]} commit ${m[2]}`);
        } else if (t.startsWith('#')) {
          r.note = T`comment`;
        } else if ((m = /^git bisect (\S+)/.exec(t))) {
          r.note = T`command: git bisect ${m[1]} (replayed by \`git bisect replay\`)`;
        } else {
          r.note = t ? T`unknown line` : T`blank`;
        }
      }
      sum.unshift(`${rows.filter((r) => r.raw.startsWith('git bisect')).length} bisect command(s)`);
      break;
    case 'bisectTerms':
      rows.forEach((r, i) => (r.note = i === 0 ? T`word for the "bad" (newer) side` : i === 1 ? T`word for the "good" (older) side` : T`extra line`));
      sum.push(T`Terms: ${content[0] ?? '?'} / ${content[1] ?? '?'}`);
      break;
    case 'infoPacks':
      for (const r of rows) {
        const m = /^P (\S+)$/.exec(r.raw);
        r.note = m ? T`pack ${m[1]}` : !r.raw ? T`blank line: end of the list` : T`unknown line`;
      }
      sum.push(T`${rows.filter((r) => r.raw.startsWith('P ')).length} pack(s)`);
      break;
    case 'alternates':
      for (const r of rows) {
        const t = r.raw.trim();
        if (!t) {
          r.note = T`blank`;
        } else if (t.startsWith('#')) {
          r.note = T`comment`;
        } else {
          const unq = t.startsWith('"') ? JSON.parse(t) as string : t;
          const abs = /^[a-z]+:\/\//.test(unq) || !ctx.fileDir ? unq : path.resolve(ctx.fileDir, '..', unq);
          r.note = T`object directory${abs !== unq ? T` (resolved from the objects directory: ${abs})` : ''}`;
          sum.push(T`Borrows objects from ${abs}`);
        }
      }
      if (!sum.length) {
        sum.push(T`No alternates.`);
      }
      break;
    case 'cookie':
      sum.push(spec.about);
      sum.push(buf.length === 0 ? T`Empty, as expected: only its appearance matters.` : T`Not empty (${buf.length} bytes); git writes cookies empty.`);
      rows.forEach((r) => (r.note = T`content`));
      break;
    case 'keep':
      sum.push(spec.about);
      sum.push(buf.length ? T`Reason: ${buf.toString('utf8').trim()}` : T`Empty: no reason recorded (e.g. made by git repack --keep-pack or by hand).`);
      rows.forEach((r) => (r.note = T`reason text`));
      break;
    case 'promisor':
      sum.push(spec.about);
      for (const r of rows) {
        const m = /^([0-9a-f]{40}|[0-9a-f]{64}) (.+)$/.exec(r.raw);
        r.note = m ? withObject(T`ref ${m[2]} pointed here when this pack was fetched`, m[1], ctx) : r.raw ? T`unknown line` : T`blank`;
      }
      sum.push(buf.length ? T`${nonEmpty.length} ref(s) recorded` : T`Empty: no refs recorded.`);
      break;
    case 'infoRefs':
      for (const r of rows) {
        const m = /^([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/.exec(r.raw);
        r.note = m ? withObject(m[2].endsWith('^{}') ? T`${m[2].slice(0, -3)} peeled (what the tag points to)` : T`ref ${m[2]}`, m[1], ctx)
          : r.raw ? T`unknown line` : T`blank`;
      }
      sum.push(T`${nonEmpty.length} line(s)`);
      break;
    case 'grafts':
      for (const r of rows) {
        const [c, ...parents] = r.raw.trim().split(/\s+/);
        r.note = !c ? T`blank` : c.startsWith('#') ? T`comment` : withObject(T`commit ${c} gets ${parents.length ? T`parents ${parents.join(', ')}` : T`no parents`}`, c, ctx);
      }
      break;
    case 'pathLink':
      for (const r of rows) {
        const t = r.raw.trim();
        const abs = ctx.fileDir && t ? path.resolve(ctx.fileDir, t) : t;
        r.note = t ? T`path${abs !== t ? T` (resolved: ${abs})` : ''}` : T`blank`;
        if (t) {
          sum.push(T`Points to ${abs}`);
        }
      }
      break;
    case 'text':
      if (rows.length === 0 && buf.length) {
        sum.push(T`Binary or NUL-separated content (${buf.length} bytes): open the raw file to see it.`);
      } else {
        sum.push(buf.length ? T`${rows.length} line(s)` : T`Empty file.`);
      }
      break;
  }
  if (spec.kind !== 'hook' && spec.kind !== 'keep' && spec.kind !== 'promisor') {
    sum.unshift(spec.about);
  }
  return doc;
}

// ---------------------------------------------------------------------------
// Text rendering

/**
 * A file of the git dir that is not a regular file (a socket or a FIFO): it holds no bytes, so the
 * viewer does not open it and only says what it is.
 */
export function formatSpecialFile(relPath: string, type: 'socket' | 'fifo' | 'other'): string {
  const spec = stateFileSpec(relPath);
  const name = relPath.split(path.sep).join('/');
  const rule = '='.repeat(78);
  const typeText = type === 'socket' ? T`a Unix domain socket` : type === 'fifo' ? T`a named pipe (FIFO)` : T`a special file`;
  const L: string[] = [];
  L.push(T`# ${spec?.title ?? name} (${name}) — decoded view`);
  L.push('');
  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  L.push(T`Type: ${typeText}, not a regular file.`);
  if (spec) {
    L.push(spec.about);
  }
  if (type === 'socket') {
    L.push(T`A program listens on it and others connect to it to exchange messages; the messages are not stored anywhere.`);
  }
  L.push('');
  L.push('');
  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT`);
  L.push(rule);
  L.push(T`(nothing stored: ${typeText} has no content. The viewer did not open it, so nothing was sent to it.)`);
  L.push('');
  return L.join('\n');
}

export function formatStateDoc(doc: StateDoc, opts: { name?: string; maxRows?: number } = {}): string {
  if (doc.rendered) {
    return doc.rendered;
  }
  const L: string[] = [];
  const rule = '='.repeat(78);
  const max = opts.maxRows ?? 20000;
  const at = (n: number) => `@0x${n.toString(16).padStart(8, '0')}`;
  L.push(T`# ${doc.spec.title}${opts.name ? ` (${opts.name})` : ''} — decoded view`);
  L.push(T`# This view has three parts:`);
  L.push(T`#   PART 1  SUMMARY      what the file means (made by this viewer, not stored in the file)`);
  L.push(T`#   PART 2  FILE LAYOUT  every line of the file, in file order, with its byte offset`);
  L.push(rawTextIntro());
  L.push('');
  L.push(rule);
  L.push(T`PART 1  SUMMARY  (made by this viewer)`);
  L.push(rule);
  for (const line of doc.summary.filter(Boolean)) {
    L.push(line);
  }
  L.push('');
  L.push('');
  L.push(rule);
  L.push(T`PART 2  FILE LAYOUT  (everything stored in the file, in byte order)`);
  L.push(T`#   @0x... = byte offset from the start of the file; L<n> = line number`);
  L.push(T`#   each line is shown as stored; text in (parentheses) after it is an interpretation`);
  L.push(rule);
  L.push('');
  if (doc.fileSize === 0) {
    L.push(T`(empty file: 0 bytes)`);
  } else if (doc.rows.length === 0) {
    L.push(T`(${doc.fileSize} bytes that are not line-based text; use Open Raw File)`);
  }
  const width = Math.min(60, Math.max(0, ...doc.rows.slice(0, max).map((r) => r.raw.length)));
  for (const r of doc.rows.slice(0, max)) {
    const text = /[\x00-\x08\x0b-\x1f\x7f]/.test(r.raw) ? JSON.stringify(r.raw) : r.raw;
    const head = `${at(r.offset)} L${String(r.line).padEnd(4)} `;
    const tail = [r.note, r.hasNewline ? '' : T`no newline at the end of the file`].filter(Boolean).join('; ');
    L.push(tail ? `${head}${text.padEnd(width)}   (${tail})` : `${head}${text}`);
    for (const w of r.warnings ?? []) {
      L.push(T`            WARNING: ${w}`);
    }
  }
  if (doc.rows.length > max) {
    L.push(T`... (${doc.rows.length - max} more lines not shown)`);
  }
  L.push(T`(end of file at ${at(doc.fileSize)})`);
  L.push(...rawTextSection(doc.source));
  L.push('');
  return L.join('\n');
}

/** Hex strings in a file that could be object ids (full or abbreviated), for the view to resolve. */
export function candidateOids(buf: Buffer, max = 2000): { full: string[]; abbrev: string[] } {
  const full = new Set<string>();
  const abbrev = new Set<string>();
  const text = buf.toString('utf8');
  const re = /\b[0-9a-f]{7,64}\b/g;
  for (let m = re.exec(text); m && full.size + abbrev.size < max; m = re.exec(text)) {
    (OID_RE.test(m[0]) ? full : abbrev).add(m[0]);
  }
  return { full: [...full], abbrev: [...abbrev] };
}

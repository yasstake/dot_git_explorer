# Changelog

## Unreleased

- fsmonitor (`core.fsmonitor = true`): the `FSMN` index extension is decoded (token or time stamp,
  EWAH bitmap, and the entries git must still check). `fsmonitor--daemon.ipc` opens a view that
  explains the socket without opening it, and `fsmonitor--daemon/cookies/*` are explained.

## 0.0.2

- Snapshot button on the `.git` view title: take a snapshot, run a git command, and see what it
  touched. Files added after the snapshot are green (`A`), changed files yellow (`M`), folders
  holding changes are marked, and the view message counts added / changed / removed files. A list
  command shows every change, removed files included. The stop button clears the snapshot.

## 0.0.1

First release.

- `.git` view: the real files and folders of each repository's git directory, with hints for
  well-known entries, link targets (`→ target`) and auto refresh.
- Git objects view: refs → commits → trees → blobs, and the objects inside each packfile.
- Read-only decoded views, in byte order with offsets, for loose objects, packfiles (`.pack`,
  `.idx`, `.rev`, `.bitmap`, `.mtimes`), `multi-pack-index`, `commit-graph`, `index`, refs,
  `packed-refs`, reflogs, `config` and the other text files git writes (hooks, messages,
  rebase / sequencer / bisect state, worktrees, `shallow`, `info/*`, ...).
- Clickable object ids and ref names.
- English / Japanese display (`dotGitExplorer.language`).

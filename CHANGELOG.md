# Changelog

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

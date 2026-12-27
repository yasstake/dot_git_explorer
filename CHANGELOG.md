# Changelog

## 0.2.1

- Compare mode: files that are already open follow the button. Turning it on replaces the decoded views of
  changed files by their comparison; turning it off, or clearing the snapshot, brings the decoded views back.
  Tabs keep their place, and pinned tabs are left as they are.
- Files in `.git` that the viewer does not know (left there by other tools) open again when clicked. They
  ended in an error instead.
- Everything opened from `.git` is now read-only in the editor too. **Open Raw File**, files the viewer does not
  know and the targets of links used to open as ordinary files, which could be edited and saved by mistake.
  Files in the working directory still open for editing.

## 0.2.0

- **Compare mode**: while there is a snapshot, a new button next to the list of changes turns it on and
  off. With it on, clicking a changed file (`M`) in the `.git` view opens its decoded contents at the
  snapshot next to those now; other files open as usual. It is off at first and when the snapshot is
  cleared, and "Compare mode" is shown next to the view title while it is on.
  Right-click → **Compare with Snapshot** still compares a single file without the mode.
- Files in the working directory, loose objects and packs open as usual in compare mode: the snapshot does not
  keep the contents of the working directory, and objects and packs never change.
- Menus, buttons, command names and view names follow the language chosen with the globe button
  (`dotGitExplorer.language`). They followed VS Code's display language before, so they stayed in English
  with an English VS Code even when Japanese was chosen.

## 0.1.1

- Object ids in the decoded `index` are links too, as in the other decoded views: Cmd/Ctrl+click one to
  open the staged blob.

## 0.1.0

- **Compare with Snapshot**: after taking a snapshot, right-click a file in the `.git` view to see its
  decoded contents at the snapshot next to those now: which entries of `index` changed, where a branch
  or `HEAD` moved, what was added to a reflog, `config`, ... The "now" side follows further changes.
- The list of changes says what each change means: the commit a ref pointed to before and points to now,
  the type and summary of new objects, changed `index` entries, new reflog lines, and the pack a removed
  loose object went to. Object ids are links, and the path of a changed file opens the comparison.
- The snapshot keeps the contents of the files git rewrites in memory only (up to 8 MB per file, 64 MB in
  all) and never writes to disk. They are gone when the snapshot is cleared or the window is reloaded.
- The list of changes is a read-only view that updates itself; closing it no longer asks to save it.
- Snapshot in a linked worktree: objects and branches written to the main git dir are included.

## 0.0.14

- Linked worktrees (`git worktree add`): opening one now shows the branches, tags and objects it shares
  with the main git dir. HEAD could not be resolved and no object was found before.
- `worktrees/<name>/HEAD` opened from the main repository leads to that worktree's commit, not to the
  commit of the main HEAD.
- Clones that borrow objects (`git clone --shared` / `--reference`): objects in the stores listed in
  `objects/info/alternates` are found, and the packfiles there are listed in the Git objects view.

## 0.0.13

- The `.git` and Git objects views moved from the Explorer to their own **Dot Git Explorer** icon in
  the Activity Bar. They no longer show up whenever the Explorer is opened, have the full height of the
  side bar, and one click on the icon brings them back. To have them in the Explorer as before, drag
  their headers onto the Explorer icon.
- Following a link in a decoded view no longer switches the side bar when the `.git` view is not
  shown; the file is selected when you open the view.

## 0.0.12

- Icon colors: both views now use the same icon and color for the same kind of thing. Blobs in the
  `.git` view had a different icon, without a color. Refs, HEAD and reflogs (purple), the index
  (pink), packfiles and the files next to them (beige) and blobs (cyan) are colored too, next to
  commits (blue), trees (green) and tag objects (yellow). Folders and other files stay uncolored.
  The colors can be changed with `workbench.colorCustomizations` (`dotGitExplorer.*Icon`).

## 0.0.11

- Links in decoded views (object ids, ref names): the file a link opens is now also selected and
  highlighted in the `.git` view, with the folders above it expanded. For a packed object, that is
  the `.pack` holding it. The keyboard focus stays in the editor.
  Opening a link to the side (`Ctrl`+`Alt`+click, `Cmd`+`Option`+click on macOS) works as before.

## 0.0.10

- `.git` and Git objects views: the **…** menu of the title bar has **Copy as Markdown (as shown)**
  and **Copy as Markdown (everything expanded)**, which put the view on the clipboard as a nested
  Markdown list (label, description, snapshot marks). "Everything expanded" lists the insides of
  each git object once (repeats say *contents listed above*) and stops at 5,000 rows.

## 0.0.9

- Working directory: changes are now detected like the files in `.git`: the snapshot button marks
  files added (`A`) or changed (`M`) in the working directory after it, folders holding changes get
  `•` / `D`, and the change list includes the working directory. The `git status` letters and colors
  are no longer shown on the rows; the `git status --short` code moved to the tooltip. Deleted files
  are no longer listed (the folder they were in is marked `D`). Folders ignored as a whole (such as
  `node_modules/`) are not watched.

## 0.0.8

- Git objects view: right-click an item → **Reveal in .git View** selects the file that stores it
  in the `.git` view (loose object file, `.pack`, ref file or `packed-refs`, `index`, ...).

## 0.0.7

- `.git` view: a new **Working directory** row at the top (under each repository when several are
  shown) lists the checked-out files. Changed, staged, deleted, untracked, ignored and conflicted
  files are marked with the `git status --short` letters and colors, folders holding changes get a
  dot, and the row shows how many changes there are. The marks update while files are edited or git
  commands run. Deleted tracked files stay listed. The status is worked out from the files, `index`,
  HEAD and the ignore files (`.gitignore`, `info/exclude`, `core.excludesFile`) without running git
  or rewriting `index`.
- Git objects view, index group: problems are colored. Red group = checksum mismatch or data that
  cannot be decoded; red entry = the object it records is missing; orange = merge conflict stages
  (the group shows the number of conflicted paths).

## 0.0.6

- `.git` view: colors from VS Code and other extensions (such as the Git extension's dimmed color
  for ignored files) no longer appear on its rows; only the snapshot marks color them.

## 0.0.5

- Git objects view: a new **Index (staging area) → blobs** group, next to the refs and packfile
  groups. Clicking it opens the decoded `index`; expanding it lists the cache tree root (TREE
  extension) and every entry (path, object id, merge stage), each a link to the object it records.
- Object icons by type: in the `.git` view each loose object under `objects/xx/` shows a commit,
  tree, blob or tag icon (and the type in front of its hint), read from the object header. The
  Git objects view and pack entries use the same icons and colors.

## 0.0.4

- Checksums: when the value the viewer computes equals the stored one, only `result OK` is shown
  (it was printed twice). A different value is still shown next to the stored one. Applies to
  `index`, `.pack`, `.idx`, `.rev`, `.bitmap`, `commit-graph`, `multi-pack-index` and the adler-32
  of loose objects.

## 0.0.3

- Works right after installing: on its first run the extension opens the `.git` view, or explains
  how to open a repository. Repositories are found in sub-folders of the open folder (two levels),
  in the folder above (a sub-folder of a repository was opened), and when the opened folder is a
  `.git` folder or a bare repository. With no folder open, the repository of the active file is
  shown. **Choose a Repository Folder…** on the view title adds any other repository. A repository
  created by `git init` / `git clone` in the open folder appears without pressing Refresh.
- fsmonitor (`core.fsmonitor = true`): the `FSMN` index extension is decoded (token or time stamp,
  EWAH bitmap, and the entries git must still check). `fsmonitor--daemon.ipc` opens a view that
  explains the socket without opening it, and `fsmonitor--daemon/cookies/*` are explained.
- Distributed from GitHub Releases (`.vsix`) while the Marketplace listing is unavailable.
- User guide (`docs/usage.md`, `docs/usage.ja.md`) with a hands-on walkthrough and the snapshot button.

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

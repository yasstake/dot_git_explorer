# Dot Git Explorer user guide

**English** | [日本語](usage.ja.md)

Dot Git Explorer is a VS Code extension that shows every file in a repository's `.git` directory
in human-readable form. It is made for learning git internals, and it **never writes to `.git`**:
every view is a read-only virtual document, and stored contents are shown as they are, never altered.

- [1. Installing](#1-installing)
- [2. Where the views are](#2-where-the-views-are)
- [3. The two views](#3-the-two-views)
- [4. Reading a decoded view (PART 1 / PART 2 / PART 3)](#4-reading-a-decoded-view-part-1--part-2--part-3)
- [5. Links and the context menu](#5-links-and-the-context-menu)
- [6. Display language](#6-display-language)
- [7. Hands-on: what each git command changes in .git](#7-hands-on-what-each-git-command-changes-in-git)
- [8. Troubleshooting](#8-troubleshooting)

## 1. Installing

The extension is not on the Visual Studio Marketplace at the moment. Install it from the `.vsix`
file attached to each GitHub release.

1. Open the [latest release](https://github.com/yasstake/dot_git_explorer/releases/latest) and download `dot-git-explorer-<version>.vsix` under **Assets**.
2. In VS Code, open **Extensions** in the Activity Bar (`Ctrl+Shift+X`, or `Cmd+Shift+X` on macOS).
3. Open the `…` menu at the top right of the Extensions view → **Install from VSIX…** and pick the file.

Or from the command line:

```sh
code --install-extension dot-git-explorer-<version>.vsix
```

To update, download the newer `.vsix` and install it the same way. VS Code does not update
extensions installed from a `.vsix` by itself.

VS Code 1.85 or later is required. The extension itself does not need the git command, but the
hands-on walkthrough (section 7) uses it.

## 2. Where the views are

### Right after installing

The extension needs an **open folder** in VS Code to read a `.git` (with only a file open, it shows
the repository that file is in).

1. In VS Code, open your git repository with **File → Open Folder…** (macOS: **File → Open…**),
   or run `code .` in the repository from a terminal.
2. On its first run the extension opens the **.git** view (Dot Git Explorer icon in the Activity Bar) and tells you which
   repositories it found. With no folder open, it shows a message with **Open Folder…** and
   **Choose a Repository Folder…** buttons.
3. If nothing shows, run **Dot Git Explorer: Show the .git View** from the Command Palette
   (`Ctrl+Shift+P` / `Cmd+Shift+P`). If that doesn't help, run **Developer: Reload Window** and try again.

Repositories are found automatically:

| Folder you opened | What is shown |
| --- | --- |
| A repository (has `.git`) | its `.git` |
| The `.git` folder itself, or a bare repository | that folder |
| A folder holding several repositories | every repository up to two levels down (skipping `node_modules` and folders starting with `.`) |
| A sub-folder of a repository (`src`, ...) | the repository above it |

A repository elsewhere can be added with the folder button on the **.git** view title
(**Choose a Repository Folder…**). It is remembered for this workspace and removed with
**Dot Git Explorer: Stop Showing a Chosen Repository Folder**. A repository created with
`git init` or `git clone` in the open folder appears by itself.

### Finding the views

1. Open a git repository folder (or a folder that contains one) with **File → Open Folder**.
2. Click the **Dot Git Explorer** icon (a folder with branches) in the Activity Bar at the left edge.
3. The side bar shows two sections:
   - **.git**
   - **Git objects (inside files)**

Click a section header to expand it. Collapsing the other one gives it
more room. You can drag a header to reorder the sections, or drop it on another icon, such as the
Explorer, or on the secondary side bar to see it next to your files.

If you can't see the icon, right-click the Activity Bar and make sure **Dot Git Explorer** is checked.
If a section is missing, right-click a section header and check **.git** and **Git objects (inside files)** (see also [section 8](#8-troubleshooting)).

In a multi-root workspace there is one root node per repository. Worktrees (where `.git` is a
file containing `gitdir: …`) and submodules work too.

## 3. The two views

### The .git view: real files and folders

The `.git` directory as a tree, folders first.

- Well-known entries have a short hint next to them (for example `refs/heads` → local branches).
- Loose objects (`objects/xx/…`) have an icon for their object type, which is also shown in front of
  the hint: commit, tree, blob or tag. The **Git objects** view uses the same icons.
- Other binary files such as `index` and packfiles have their own icons.
- Icon colors show the kind of thing, in both views:

  | Color | Kind | Color id |
  | --- | --- | --- |
  | Blue | commit, commit-graph | `dotGitExplorer.commitIcon` |
  | Green | tree | `dotGitExplorer.treeIcon` |
  | Cyan | blob | `dotGitExplorer.blobIcon` |
  | Yellow | annotated tag object | `dotGitExplorer.tagIcon` |
  | Purple | refs (HEAD, branches, tags, `packed-refs`), reflogs | `dotGitExplorer.refIcon` |
  | Pink | index | `dotGitExplorer.indexIcon` |
  | Beige | packfiles and the files next to them (`.idx`, `.rev`, ...) | `dotGitExplorer.packIcon` |

  Folders and other files have no color, except active hooks (yellow). To change a color, set its id
  in `workbench.colorCustomizations` in the VS Code settings.
- **Click a file to open its decoded view** (section 4).
- The tree refreshes by itself when files are created or deleted under `.git`. The **Refresh**
  button (↻) on the view title refreshes it by hand.
- Symbolic refs such as `HEAD` show where they point, like `→ refs/heads/main`.

### Working directory: the checked-out files

The first row of the `.git` view (under each repository when several are shown) is **Working
directory**: the checked-out files that git compares with the index and HEAD. Expand it to browse
them (the `.git` folder itself is not repeated there). Click a file to open it.

Changes are detected the same way as for the files in `.git`: press the snapshot button, and files
added (`A`) or changed (`M`) in the working directory afterwards are marked, with folders holding
changes marked `•` (or `D` when files were removed from them). The list button shows the changes of
`.git` and of the working directory together. Folders that are ignored as a whole (such as
`node_modules/`) and `.git` folders are not watched.

Hover a file to see its `git status --short` code (left: index vs HEAD, right: working tree vs index),
the object ids recorded for it in the index and in HEAD, and, for an ignored file, the pattern that
ignores it. The status is worked out by reading the files, `index` and HEAD only: `index` is never
rewritten. Bare repositories have no working directory, so the row is not shown.

### Snapshot button: see what a command touched

The record button (●, **Take Snapshot**) on the **.git** view title records the state of every
file under `.git`. Run any git command afterwards and the tree shows what it changed:

| Mark | Meaning |
| --- | --- |
| `A` (green) | File added after the snapshot |
| `M` (yellow) | File changed after the snapshot |
| `•` | Folder holding added or changed files |
| `D` | Folder from which files were removed |

- The line at the top of the view counts added / changed / removed files.
- The list button (**List Changes Since Snapshot**) shows every change, removed files included, and what
  it means: the commit a ref pointed to before and now, the type of new objects, changed `index` entries,
  new reflog lines, the pack a loose object went to. Click a path to compare that file.
- Right-click a file → **Compare with Snapshot** shows it decoded, as it was at the snapshot (left) and as
  it is now (right). Objects and packs are not compared: they are only added or removed, never changed.
  Files of the working directory are not compared either.
- The contents are kept in memory only (up to 8 MB per file, 64 MB in all); nothing is written to disk.
  They are gone when the snapshot is cleared or the window is reloaded.
- The stop button (**Clear Snapshot**) clears the marks. Take a new snapshot before the next command.
- A file counts as changed when its size, modification time or inode differs. Git rewrites files
  through a `.lock` file, so even a rewrite with the same content can show as changed.
- Apart from the icon colors, these marks are the only colors in the `.git` view: decorations from VS Code and other
  extensions (for example the Git extension's color for ignored files) are not applied there.

### The Git objects (inside files) view: hierarchies read from inside files

The `.git` view shows only real files. Hierarchies built from the *contents* of files are kept in this second view.

- **Index (staging area) → blobs**: the contents of `.git/index` next to the objects. Click it to
  open the decoded index; expand it to see the root tree of the cache tree (TREE extension, only
  while it is valid) and every entry in file order (path, `blob <id>`, and `stage 1/2/3` during a
  merge conflict). Each entry is a link to the object it records, so a click opens that blob.
  Problems are colored: the group turns **red** when the file's checksum does not match or part of
  it cannot be decoded, an entry turns **red** when the object it records is missing, and conflict
  stages (and the group, with the number of conflicted paths) are **orange**.
- **Refs → commits → trees → blobs**: every ref, loose or packed. Expand to walk
  ref → commit → tree / parents → sub-trees → blobs; annotated tags lead to their target.
- **Objects inside packfiles**: each packfile → the objects stored in it, in file order.

Click any object to open its decoded view. Loose and packed objects open the same way.

## 4. Reading a decoded view (PART 1 / PART 2 / PART 3)

A decoded view opens as a read-only text tab in the editor. Every view has the same shape.

The first line is `# What this file is for: …`, one sentence on why the file exists.

Next comes a comment describing the view's parts, then the parts themselves:

| Part | What it shows | Stored in the file? |
| --- | --- | --- |
| **PART 1 SUMMARY** | A summary made by the viewer: counts, one row per object, where a ref leads, the settings as `git config --list` shows them, and so on | No. It rearranges PART 2 for a quick look |
| **PART 2 FILE LAYOUT** | Every byte region of the file, **in file order**, split into fields, with byte offsets (`@0x…`) | Yes. This is the file itself |
| **PART 3 RAW TEXT** | For text files (config, refs, reflogs, ...), the file **exactly as stored**, without offsets or notes | Yes, verbatim |

For some file types PART 3 is something else:

- A delta object inside a packfile: **PART 3 RESOLVED**, the object rebuilt by applying the delta chain.
- A reachability bitmap: **PART 3 REACHABLE**, the objects reachable from each commit, with the bitmaps decoded.

These are **computed** by the viewer, so they are marked as NOT stored in the file.

Conventions:

- `@0x0000001c` is a byte offset in the file on disk.
- `@d0x000007` is an offset in the zlib-decompressed content (loose objects and pack entries).
- Text in `(parentheses)` is the viewer's interpretation; everything else is the stored value.
- Checksums and hashes show the stored and the computed value side by side, with `OK` or not.

For example, write a file containing the single line `hello`, run `git add`, and open the blob it creates (excerpt):

```text
# Git loose object — decoded view
# This view has two parts:
#   PART 1  SUMMARY      a short table made by this viewer (not stored in the file this way)
#   PART 2  FILE LAYOUT  every byte region of the file, in file order, with all fields

PART 1  SUMMARY  (made by this viewer)
object       ce013625030ba8dba906f756967f9e9ca394464a
type         blob
size         6 bytes (decompressed body)
on disk      21 bytes (zlib, FLEVEL 0 = fastest)
object id    OK — hash of the decompressed content

PART 2  FILE LAYOUT  (everything stored in the file, in byte order)
## 1. zlib stream (on disk)  @0x00000000, 21 bytes
### 1.1 zlib header  @0x00000000, 2 bytes
### 1.2 deflate data  @0x00000002, 15 bytes
### 1.3 adler-32 checksum  @0x00000011, 4 bytes
## 2. Decompressed content  @d0x000000, 13 bytes
### 2.1 object header  @d0x000000, 7 bytes  "<type> <size>\0"
### 2.2 body (blob)  @d0x000007, 6 bytes
  @d0x000007 | hello
```

You can read straight off the view that a loose object is `blob 6\0hello\n` compressed with zlib,
and that its SHA-1 is the file name (`objects/ce/0136…`).

### Main files and what their views show

| File | What the decoded view shows |
| --- | --- |
| `objects/xx/yyyy…` (loose objects) | zlib header, the `<type> <size>\0` header, commit / tag header lines and message, tree entries (mode, name, object id), blob content |
| `index` | Header, every entry with all fields (ctime/mtime, dev/ino, mode, uid/gid, size, object, flags, path), extensions (TREE, REUC, FSMN, ...), checksum. Versions 2–4 |
| `HEAD`, `refs/…`, `packed-refs`, `FETCH_HEAD` | Where each ref leads (`HEAD -> refs/heads/main -> <commit>` with the commit's subject), every line split into fields |
| `ORIG_HEAD`, `MERGE_HEAD`, ... | The ref view (an octopus `MERGE_HEAD` lists one commit per merged branch) |
| `logs/HEAD`, `logs/refs/…` (reflogs) | Newest first like `git reflog` (`main@{0}`, ...), then every line split into old object, new object, name, email, time, timezone and message. Updates when git appends |
| `objects/pack/*.pack` / `*.idx` / `*.rev` / `*.bitmap` / `*.mtimes` | Header, every entry and table, checksums |
| `objects/info/commit-graph`, `multi-pack-index` | One row per commit (or object), the chunk table and every chunk |
| `config`, `description`, `info/exclude`, hooks, `COMMIT_EDITMSG` and other small text files | Each line with its offset and meaning. For config, the `git config --list` style list and notes on well-known keys |
| Rebase / cherry-pick / revert / bisect in progress | What the todo list, onto, orig-head, author-script and the rest mean |
| `fsmonitor--daemon.ipc`, `fsmonitor--daemon/cookies/*` (with `core.fsmonitor = true`) | What the file system monitor's socket and sync cookies are for. The socket is never opened |

See [All features in the README](../README.md#all-features) for the complete list.

## 5. Links and the context menu

### Links inside decoded views

**Object ids and ref names in a decoded view are links.** `Ctrl`+click (`Cmd`+click on macOS)
opens that object's or ref's decoded view, whether the object is loose or packed. Abbreviated ids,
such as those in a rebase todo list, are resolved and linked too.

So you can go `HEAD` → `refs/heads/main` → commit → tree → blob with clicks alone.

The file a link opens is also **selected and highlighted in the .git view** (the folders above it are
expanded). For a packed object, that is the `.pack` holding it.

### Context menu in the .git view

| Menu item | What it does |
| --- | --- |
| **Open Raw File** | Opens the file as it is, without decoding. Binary files open in VS Code's binary view (or the Hex Editor extension). Use it to see the stored bytes. Read-only: it cannot be edited or saved |
| **Follow Link** | For entries that are links (symbolic links, symbolic refs such as `HEAD`, `worktrees/<name>/gitdir`, `commondir`, `objects/info/alternates`): goes to the target. Inside the shown `.git` it is selected in the tree and opened; outside, it opens in the editor or the OS file manager |
| **Open Decoded View** | Clicking a file that stores a path (`gitdir`, `commondir`, `alternates`, ...) goes to where it points. Use this item to see the file itself instead |
| **Reveal in File Explorer** | Shows the entry in the OS file manager |
| **Copy Path** | Copies the absolute path to the clipboard |

Links are shown as `→ target` and are not expanded (with a warning icon when the target is missing).

### Context menu in the Git objects view

| Menu item | What it does |
| --- | --- |
| **Reveal in .git View** | Selects, in the .git view, the file of `.git` that stores the item (expanding the folders above it): the `objects/xx/…` file of a loose object, the `.pack` holding a packed object or pack entry, the ref's file (`packed-refs` when there is no loose file), `index` for the index, and `refs/` / `objects/pack/` for the group rows. Not offered for objects that are not in the repository (such as a submodule commit) |

### Copying a view as Markdown

The **…** menu at the right of the title bar of the **.git** and **Git objects** views has two items.
(VS Code does not let extensions add items to the menu shown by right-clicking a view's title bar,
so they are in the **…** menu.)

| Menu item | What it copies |
| --- | --- |
| **Copy as Markdown (as shown)** | The rows as the view shows them now: only the expanded rows are followed |
| **Copy as Markdown (everything expanded)** | Every row, all folders and objects expanded. In Git objects, a commit or tree that already appeared is not listed again: the repeat says *(contents listed above)*. Stops after 5,000 rows and says so at the end |

The text is a nested list: each row is `` `label` description ``, the snapshot marks (`A`, `M`, `D`, `•`)
are shown in bold in front of the label, and folders end with `/`. Paste it into a note, an issue or a chat.

## 6. Display language

The decoded views and tree descriptions can be shown in **English or 日本語 (Japanese)**.

- Click the **globe button** (Select Display Language) on the title of the **.git** or
  **Git objects** view and pick `English`, `日本語` or `Auto`.
- Or change `dotGitExplorer.language` in Settings (`Ctrl+,` / `Cmd+,`).

| Value | Meaning |
| --- | --- |
| `auto` (default) | Follow VS Code's display language |
| `en` | English |
| `ja` | Japanese |

Open decoded views switch right away. Only the viewer's own words are translated;
**stored file contents are never translated**. Command and view names follow VS Code's display language.

## 7. Hands-on: what each git command changes in .git

Create an empty repository, run one command at a time and look at the `.git` view after each.
The integrated terminal (`` Ctrl+` ``) lets you see the terminal and the tree side by side.

The results below were checked with git 2.43. Object ids are computed from content, author and
time, so apart from the blob, your ids will differ. Details (such as whether a `.rev` file is
written) can vary between git versions.

Tip: press the **Take Snapshot** button before each step, and the files the command wrote are
coloured in the tree. Clear it and take a new one before the next step.

### Setup

```sh
mkdir demo && cd demo
code .
```

Run the rest in VS Code's integrated terminal.

### Step 1: `git init`

```sh
git init -b main
```

The repository appears in the `.git` view with these files:

| File | What to look at |
| --- | --- |
| `HEAD` | `ref: refs/heads/main`. The tree shows `→ refs/heads/main  (no commit yet)`: the branch does not exist yet |
| `config` | The `[core]` section; PART 1 explains `core.bare = false` and the rest |
| `description` | A description used by GitWeb |
| `hooks/*.sample` | Sample hooks, shown as inactive because they end in `.sample` |
| `info/exclude` | Ignore patterns for this repository only |
| `objects/`, `refs/heads/`, `refs/tags/` | Empty folders |

### Step 2: `git add`

```sh
echo hello > hello.txt
git add hello.txt
```

| Change | File | What to look at |
| --- | --- | --- |
| added | `objects/ce/013625030ba8dba906f756967f9e9ca394464a` | The blob of `hello.txt`. **`git add` already creates the object.** This id is the same for everyone |
| added | `index` | The staging area: the entry `hello.txt` with the blob id above, file size, mtime and so on |

Just writing the file (the `echo`) changes nothing in `.git`. With a snapshot taken before the `echo`,
`hello.txt` is marked `A` in **Working directory**; hover it to see its git status change from `??`
(untracked) to `A ` (new file in the index) after `git add`.

### Step 3: `git commit`

```sh
git commit -m "first commit"
```

| Change | File | What to look at |
| --- | --- | --- |
| added | `objects/xx/…` (tree) | A tree with one entry: `100644 hello.txt <blob id>` |
| added | `objects/xx/…` (commit) | `tree <id>`, `author`, `committer`, a blank line and the message. No `parent` line, since it is the first commit |
| added | `refs/heads/main` | One line holding the commit id. **That is all a branch is** |
| added | `logs/HEAD`, `logs/refs/heads/main` | Reflogs: old id `0000…` (created), new id the commit, message `commit (initial): first commit` |
| added | `COMMIT_EDITMSG` | The last commit message used |
| changed | `index` | Same entry, but rewritten (for example with the TREE cache extension) |

`HEAD` now shows `→ refs/heads/main`. Open `HEAD` to see `HEAD -> refs/heads/main -> <commit>  first commit`,
then click the commit id to walk commit → tree → blob. Expanding "Refs → commits → trees → blobs" in the
**Git objects** view follows the same path.

### Step 4: `git branch`

```sh
git branch feature
```

| Change | File | What to look at |
| --- | --- | --- |
| added | `refs/heads/feature` | The same commit id as `main` |
| added | `logs/refs/heads/feature` | `branch: Created from main` |

**No objects are added.** Creating a branch is writing one 41-byte file.

### Step 5: switch branches and commit

```sh
git switch feature
```

| Change | File | What to look at |
| --- | --- | --- |
| changed | `HEAD` | Now `ref: refs/heads/feature`; the tree shows `→ refs/heads/feature` |
| changed | `logs/HEAD` | `checkout: moving from main to feature` |

```sh
echo feat > feature.txt
git add feature.txt
git commit -m "add feature"
```

| Change | File | What to look at |
| --- | --- | --- |
| added | 3 objects | The blob of `feature.txt`, a tree with two entries, a commit with a `parent` line. The blob of `hello.txt` is **reused**, not written again |
| changed | `refs/heads/feature` | The new commit id. `main` does not move |
| changed | `logs/HEAD`, `logs/refs/heads/feature`, `index`, `COMMIT_EDITMSG` | |

### Step 6: back to main, another commit

To get a real merge commit, change something on `main` too.

```sh
git switch main
echo more >> hello.txt
git commit -am "update hello"
```

| Change | File | What to look at |
| --- | --- | --- |
| changed | `HEAD` | Back to `ref: refs/heads/main` |
| added | 3 objects | The new blob of `hello.txt`, a tree, a commit |
| changed | `refs/heads/main`, `logs/HEAD`, `logs/refs/heads/main`, `index`, `COMMIT_EDITMSG` | |

Note that `feature.txt` disappeared from the working tree on `switch`, but its blob is still in `objects/`.

### Step 7: `git merge`

```sh
git merge --no-edit feature
```

| Change | File | What to look at |
| --- | --- | --- |
| added | 2 objects | The merged tree and a commit with **two `parent` lines**. A merge commit is just a commit with two parents |
| added | `ORIG_HEAD` | `main`'s id before the merge. This is what `git reset --hard ORIG_HEAD` goes back to |
| changed | `refs/heads/main` | The merge commit's id |
| changed | `logs/HEAD`, `logs/refs/heads/main` | `merge feature: Merge made by the 'ort' strategy.` |
| changed | `index` | |

Open `logs/refs/heads/main` to see `main@{0}` … `main@{3}`: how the branch has moved.

If the merge stops with a conflict, `MERGE_HEAD`, `MERGE_MSG`, `MERGE_MODE` (and `AUTO_MERGE`) appear
in `.git` until it is resolved. Each opens in a decoded view.

### Step 8: `git gc`

```sh
git gc
```

There are 11 loose objects by now. `gc` repacks them.

| Change | File | What to look at |
| --- | --- | --- |
| deleted | 11 × `objects/xx/…` | All loose objects are gone |
| added | `objects/pack/pack-<hash>.pack` | One packfile holding all 11 objects: each entry's header, type, size and compressed data. Similar objects are stored as **deltas** against another object; even in this small example some older commits become `ofs-delta` entries. Open one to see the copy / insert instructions, and the rebuilt commit in PART 3 RESOLVED |
| added | `objects/pack/pack-<hash>.idx` | Index from object id to offset in the pack (fanout table, ids, CRC-32s, offsets) |
| added | `objects/pack/pack-<hash>.rev` | Reverse index from pack order to `.idx` order (depends on git version) |
| added | `objects/info/commit-graph` | Parents, tree and generation numbers of commits, for fast lookups |
| added | `objects/info/packs` | The list of packfiles |
| added | `packed-refs` | All refs in one text file |
| deleted | `refs/heads/main`, `refs/heads/feature` | Moved into `packed-refs` |
| added | `info/refs` | A ref list for the dumb HTTP protocol |

Things to notice:

- The branch files are gone, yet `HEAD` still points at `refs/heads/main`, which now lives in
  `packed-refs`. Check it in `HEAD`'s decoded view, or with **Follow Link**.
- In the **Git objects** view, expand "Objects inside packfiles" to see the 11 objects in the pack;
  click any to see its content as before. "Refs → commits → trees → blobs" walks exactly as it did
  before `gc`. The storage changed; the data git sees did not.

### More to try

- `git tag -a v1 -m "version 1"`: an annotated tag object and `refs/tags/v1`.
- `git rebase -i HEAD~2`: stop partway and `rebase-merge/` appears with the todo list and other state files.
- `git stash`: `refs/stash`, `logs/refs/stash` and the stash commits.
- `git commit --amend`: the old commit stays as an object, still referenced from the reflog.
- `git config user.name …`: watch `config` and its PART 1 list change.

## 8. Troubleshooting

**I can't find the .git view**
Right-click the Activity Bar and check **Dot Git Explorer**, or run
**Dot Git Explorer: Show the .git View** from the Command Palette.
Running `View: Reset View Locations` from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`)
puts all views back where they started.

**I installed it but nothing shows**
Follow [Right after installing](#right-after-installing) in section 2: check that a folder is open
and the **.git** section under the Dot Git Explorer icon is expanded, then try **Developer: Reload Window**.

**It says "No git repository was found ..."**
There is no repository in the open folders, two levels below them, or above them. Use
**Choose a Repository Folder…** in the view to pick the repository (or its `.git`) folder. Press
**Refresh** on the view title if it doesn't show up right away.

**A file changed but the view looks old**
The tree follows file creation and deletion by itself. Decoded views of `index`, refs, reflogs,
config and other text files update while open when the file is rewritten. Objects never change, so
they need no update. If something still looks stale, close and reopen the tab or press **Refresh**.

**I want the raw bytes of a binary file**
Right-click → **Open Raw File**. Microsoft's Hex Editor extension is handy for a hex view.

**Can the extension damage .git?**
No. It never writes to `.git`, and everything it opens from `.git`, raw files included, is read-only and cannot be saved.
Files in the working directory are your own files: they open as usual and can be edited.

Report bugs or ideas at [GitHub Issues](https://github.com/yasstake/dot_git_explorer/issues).

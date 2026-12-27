> [!WARNING]
> ### Security Notice – December 26, 2026
>
> Dot Git Explorer was removed from the Visual Studio
> Marketplace under the classification "Untrustworthy".
>
> An investigation of the original locally built release
> (v0.0.2) identified an obsolete compiled unit test that
> was unintentionally included due to a stale build artifact.
>
> Subsequent releases have been built in clean environments
> using GitHub Actions.
>
> The distributed v0.0.13 package has been verified to
> contain no such obsolete test file. All 49 JavaScript
> files matched a clean build of the corresponding source.
>
> The specific reason for Microsoft's classification
> remains unknown. A manual review has been requested.
>
> Please refrain from installing the extension pending
> further clarification.
>
> [Investigation details and updates](https://github.com/yasstake/dot_git_explorer/issues/40)



# Dot Git Explorer

![Dot Git Explorer画面](https://github.com/yasstake/dot_git_explorer/blob/main/images/git_explorer.gif?raw=true "")

**English** | [日本語](#日本語) · User guide: [English](docs/usage.md) / [日本語](docs/usage.ja.md)

See what git actually stores. Dot Git Explorer shows every file in your repository's `.git`
directory in an Explorer-like tree, and opens each one decoded into human-readable form:
objects, packfiles, the index, refs, reflogs, config, hooks and the rest, field by field with
byte offsets. It is made for learning how git works inside.

Everything is **read-only**. The extension never writes to `.git`; the decoded views are
virtual documents, and stored contents are shown exactly as they are (the raw bytes or text
are always one click away).

## Why look inside .git?

Every git command is, in the end, reading and writing files in `.git`. A commit is a small
compressed object that names a tree and its parents; a branch is a file holding one object id;
`git add` rewrites the `index`; `git gc` packs loose objects into a packfile. Once you can see
these files change, git stops being a black box.

Run a command in the terminal (`git commit`, `git merge`, `git rebase`, `git gc`, ...) and
watch the tree: new objects appear, refs move, reflogs grow, the index changes. Open any file to
see exactly what was written and why. Understanding the data git stores is the shortest way to
understanding what each command really does.

## Highlights

- **Its own icon in the Activity Bar**, with two views: `.git` (the real files and folders) and
  **Git objects (inside files)** (index entries → blobs, refs → commits → trees → blobs, and the
  objects stored in each packfile). Right-click an item in Git objects → **Reveal in .git View**
  to jump to the file that stores it. The **…** menu of each view copies the view as Markdown
  (as shown, or everything expanded).
- **Decoded views for almost every file git writes**: loose objects (zlib, header, body),
  `.pack` / `.idx` / `.rev` / `.bitmap` / `.mtimes`, `multi-pack-index`, `commit-graph`,
  `index` (v2–v4 with extensions), `HEAD` and refs, `packed-refs`, reflogs, `config`, hooks,
  commit messages, rebase / cherry-pick / bisect state, worktrees, submodules and more.
- **Byte-order layout**: each view first gives a short summary made by the viewer, then every
  stored field in file order with its offset. Anything computed (resolved deltas, bitmap
  contents) is clearly marked as not stored in the file.
- **Clickable object ids and ref names** to walk from a ref to a commit, its tree and blobs,
  whether the objects are loose or packed. The file a link opens is also selected in the `.git` view.
- **English / 日本語** display, switchable from the globe button on the view title.

## Install

The extension is not on the Visual Studio Marketplace at the moment. Download
`dot-git-explorer-<version>.vsix` from the [latest release](https://github.com/yasstake/dot_git_explorer/releases/latest), then in VS Code open the
Extensions view → `…` menu → **Install from VSIX…** (or run
`code --install-extension dot-git-explorer-<version>.vsix`). Requires VS Code 1.85 or later.

## Usage

1. Open a folder that is a git repository (or contains one) with **File → Open Folder…**, or run
   `code .` in the repository. Sub-folders of a repository, a `.git` folder itself and bare repositories work too.
2. Click the **Dot Git Explorer** icon in the Activity Bar (left edge) to open the **.git** view. On the
   first run the extension opens it for you. You can also run **Dot Git Explorer: Show the .git View** from the Command Palette.
   A repository that isn't found can be added with **Choose a Repository Folder…** on the view title.
3. Click a file to open its decoded view. Right-click → **Open Raw File** shows the stored bytes.

Each view starts with one line saying what the file is for (`# What this file is for: ...`).

**See the [user guide](docs/usage.md)** for a tour of the views, how to read them, and a hands-on
walkthrough (`git init` → `add` → `commit` → `branch` → `merge` → `gc`) showing which `.git` files change at each step.

## Settings

| Setting | Values | Description |
| --- | --- | --- |
| `dotGitExplorer.language` | `auto` (default), `en`, `ja` | Language of the decoded views and tree descriptions. `auto` follows VS Code's display language. Stored file contents are never translated. |

## All features

- A **.git** view behind the Dot Git Explorer icon in the Activity Bar.
- Folder/file tree of the git directory, folders first.
- Click a file to open it in the editor. Loose objects have an icon for their type
  (commit, tree, blob, tag). Icons are colored by kind, the same way in both views.
- Click `index` to see the staging area decoded as text: header, every entry with all
  of its fields (ctime/mtime, dev/ino, mode, uid/gid, size, object, flags, path) and byte
  offsets, extensions (TREE, REUC, ... ; unknown ones as a hex dump) and the checksum
  check. Versions 2, 3 and 4 are supported. Right-click → Open Raw File for the bytes.
- Click a loose object (`objects/xx/yyyy...`) to see it decoded: a short summary (type,
  size, hash check, refs that point at it), then the whole file in byte order — the zlib
  header, deflate data range and adler-32 checksum, the `<type> <size>\0` header, and the
  body: every commit/tag header line (including `gpgsig` continuation lines) and the
  message, every tree entry (mode, name, object id), blob text line by line or a hex dump.
  Object ids that exist as loose objects are clickable. Right-click → Open Raw File for the bytes.
- Click a pack index (`objects/pack/*.idx`, versions 1 and 2) to see one row per object
  (id, offset in the pack, CRC-32), then every table in byte order: header, fanout, ids,
  CRC-32s, offsets, large offsets and both checksums.
- Click a packfile (`objects/pack/*.pack`) to see the header, every entry in file order
  (header bytes, stored type, size, ofs-delta / ref-delta base, compressed length, object id,
  CRC check) and the checksum.
- Click an object id in any of these views to open that object, loose or packed. A packed
  entry shows its header bits, delta base, zlib fields and decompressed data (delta
  copy/insert instructions for deltas); for deltas the object rebuilt by applying the delta
  chain is shown separately, marked as not stored in the entry.
- Click the commit-graph (`objects/info/commit-graph`, or the split files in
  `objects/info/commit-graphs/`) to see one row per commit (tree, parents, topological level,
  commit time, corrected commit date), then the header, chunk table and every chunk in byte
  order (OIDF, OIDL, CDAT, GDA2/GDO2, EDGE, BIDX/BDAT Bloom filters, BASE) and the checksum.
- Click `objects/pack/multi-pack-index` to see one row per object (pack and offset), then the
  header, chunk table and every chunk (PNAM, OIDF, OIDL, OOFF, LOFF, RIDX, BTMP) and the checksum.
- Click a reverse index (`objects/pack/*.rev`) to see, for each object in pack order, its
  position in the `.idx` / multi-pack-index with its id and offset, then every field in byte order.
- Click a reachability bitmap (`objects/pack/*.bitmap`) to see the header, the four type
  bitmaps and every commit's bitmap with each EWAH word as stored, the lookup table and the
  name-hash cache. The objects reachable from each bitmapped commit (decoded and with the XOR
  chains undone) are shown separately, marked as computed by the viewer.
- Click `HEAD`, a file under `refs/`, `packed-refs` or `FETCH_HEAD` to see where each ref
  leads (`HEAD -> refs/heads/main -> <commit>`, with the commit's subject), then every stored
  line split into its fields. Ref names and object ids are links.
- The **.git** tree shows only real files and folders. Hierarchies read from inside files are in a
  second view, **Git objects (inside files)**: "Index (staging area) → blobs" (the cache tree root
  and every index entry, each linked to its object), "Refs → commits → trees → blobs" (every loose and
  packed ref; expand to walk ref → commit → tree / parents → sub-trees → blobs, annotated tags →
  their target) and "Objects inside packfiles" (each pack → the objects stored in it, in file
  order). Clicking any object opens its decoded view, whether it is loose or packed.
- Links are shown as links (`→ target`) and are not expanded: a click on a symbolic link,
  `worktrees/<name>/gitdir` / `commondir` or `objects/info/alternates` goes to the place it points
  to (revealed in the tree when it is inside the shown `.git`, otherwise opened / shown in the OS
  file manager). Symbolic refs such as `HEAD` show `→ refs/heads/main`; Follow Link in the context
  menu goes to that ref's file (or `packed-refs`).
- Click a reflog (`logs/HEAD`, `logs/refs/...`) to see the entries newest first like
  `git reflog` (`main@{0}`, `main@{1}`, ...), then every line in file order split into old
  object, new object, name, email, time, timezone and message (created / moved / deleted and
  the action are noted). The view updates when git appends to the log. Right-click → Open Raw
  File for the text itself.
- Click any of the small text files to see each line with its byte offset and what it means,
  under a summary made by the viewer: `config` (and `config.worktree`, `sequencer/opts`: the
  settings as `git config --list` shows them, with notes on well-known keys, then every section,
  key, value and comment as stored, with unquoting and escapes explained and problems that would
  make git refuse the file), `description`, `info/exclude`, `info/attributes`,
  `info/sparse-checkout` (cone mode explained), hooks (which command runs each, and whether it is
  active, a `.sample` or not executable), `COMMIT_EDITMSG` / `MERGE_MSG` / `SQUASH_MSG` / `TAG_EDITMSG`
  (subject, body, trailers, comment and scissors lines), `MERGE_MODE`, the state of a rebase in
  progress (`rebase-merge/`: todo list, done, onto, orig-head, author-script, ...;
  `rebase-apply/`: patch mails, next/last, options), cherry-pick / revert (`sequencer/`), bisect
  (`BISECT_LOG`, `BISECT_TERMS`, ...), `shallow`, linked worktrees (`worktrees/<name>/gitdir`,
  `commondir`, `locked`), `objects/info/packs`, `objects/info/alternates`, `info/refs`, the split
  commit-graph chain, and pack `.keep` / `.promisor` markers. Object ids (also abbreviated ones,
  such as in a rebase todo list or a diff) are resolved and clickable.
- Click a cruft pack's `.mtimes` to see the modification time of every object in it (with its
  object id from the `.idx`), the header and both checksums.
- `MERGE_HEAD`, `ORIG_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `REBASE_HEAD`, `AUTO_MERGE` open in
  the ref view; an octopus `MERGE_HEAD` lists one commit per merged branch.
- Submodules: `modules/<name>` is shown as a git dir of its own, so every view works inside it.
- Every view starts with one line saying what the file is for (`# What this file is for: ...`).
- Every text-file view (config and the other small files, refs, reflogs) ends with PART 3 RAW
  TEXT: the file exactly as stored, without offsets or notes.
- Short hints next to well-known entries (`refs/heads` → local branches, etc.).
- Works with worktrees and submodules (`.git` file containing `gitdir: ...`).
- Multi-root workspaces: one root node per repository.
- Auto refresh when files are created/deleted under `.git`; manual Refresh button.
- Context menu: Reveal in File Explorer, Copy Path.
- **Working directory** row at the top of the **.git** view: browse the checked-out files. The snapshot
  button marks files added or changed there too, like the files in `.git`; the tooltip of a file
  shows its `git status --short` code and the object ids in the index and HEAD.
- Snapshot button (record icon on the **.git** view title) to see what a git command touches. Press it,
  run a command, and files added after the snapshot turn green (`A`), changed files turn yellow
  (`M`), and folders holding changes are marked (`•`, or `D` when files were removed from them). The
  line at the top of the view counts added / changed / removed files, and the list button shows
  every change, removed files included. Press the stop button to clear the snapshot. A file counts as
  changed when its size, modification time or inode differs (git rewrites files via a `.lock` file).
  Right-click a file → **Compare with Snapshot** to see its decoded contents then and now side by side.
  To compare several files, turn on **compare mode** with the button next to the list button: a click on
  a changed file (`M`) in `.git` then opens the comparison, and other files open as usual. Changed files
  that are already open switch along with the button.
  The contents are kept in memory only; nothing is written to disk.
- Display language: English or Japanese (日本語). Use the globe button on the view title
  (Select Display Language) or the setting `dotGitExplorer.language` (`auto` follows VS Code's
  display language). Only the viewer's own words change; stored file contents are never translated.
  Menus, buttons and command names follow it too; only the settings page follows VS Code's display language.

## 日本語

`.git` ディレクトリの中身を、エクスプローラーのようなツリーで眺め、各ファイルを人が読める形に
デコードして表示する VS Code 拡張です。git の内部構造を学ぶためのツールです。

すべて**読み取り専用**です。`.git` には一切書き込みません。デコード表示は仮想ドキュメントで、
保存されている内容はそのまま表示します（右クリック →「生のファイルを開く」でいつでも元のバイト列を確認できます）。

### なぜ .git の中を見るのか

git のコマンドは、結局のところ `.git` の中のファイルを読み書きしているだけです。コミットは
ツリーと親を指す小さな圧縮オブジェクト、ブランチはオブジェクト ID を 1 つ書いただけのファイル、
`git add` は `index` を書き換え、`git gc` はルーズオブジェクトをパックファイルにまとめます。
これらのファイルが変わる様子が見えると、git はブラックボックスではなくなります。

ターミナルで `git commit`、`git merge`、`git rebase`、`git gc` などを実行して、ツリーを見てください。
新しいオブジェクトが現れ、ref が動き、reflog が伸び、index が変わります。どのファイルも開けば、
何がどんな意味で書かれたのかがそのまま分かります。git が保存しているデータを理解することが、
各コマンドが本当は何をしているのかを理解するいちばんの近道です。

### 主な機能

- **アクティビティバーの専用アイコンに 2 つのビュー**：`.git`（実在するファイルとフォルダー）と、
  **Git objects（ファイルの中身）**（index のエントリ → blob、ref → コミット → ツリー → blob、各パックファイルに格納されたオブジェクト）。
  Git objects の項目を右クリック →「.git ビューで表示」で、それを保存しているファイルへジャンプできます。
  各ビューの **…** メニューから、ビューを Markdown でコピーできます（表示どおり／すべて展開）。
- **git が書き込むほぼすべてのファイルをデコード**：ルーズオブジェクト（zlib・ヘッダー・本体）、
  `.pack` / `.idx` / `.rev` / `.bitmap` / `.mtimes`、`multi-pack-index`、`commit-graph`、
  `index`（v2〜v4 と拡張）、`HEAD` と ref、`packed-refs`、reflog、`config`、フック、
  コミットメッセージ、rebase / cherry-pick / bisect の状態、ワークツリー、サブモジュールなど。
- **バイト順のレイアウト**：最初にビューアーが作った要約、続いて保存されている全フィールドを
  ファイル内の順にオフセット付きで表示します。ビューアーが計算したもの（デルタの復元結果、
  ビットマップの中身など）は「ファイルには保存されていない」と明記します。
- **オブジェクト ID と ref 名はクリックできるリンク**：ルーズでもパック済みでも、ref から
  コミット、ツリー、blob へとたどれます。リンクで開いたファイルは `.git` ビューでも選択されます。
- **作業ディレクトリ**：`.git` ビューの先頭でチェックアウトされたファイルをたどれます。スナップショットボタンで、
  `.git` と同じように追加・変更されたファイルに印が付きます。ツールチップに `git status --short` の記号が出ます。
- **スナップショットと比較**：git コマンドの前後で、`index` や ref、reflog などの中身がどう変わったかを、解析した形で
  左右に並べて表示します。変更前の中身はメモリにだけ保持し、ディスクには何も書き込みません。
  一覧ボタンの隣のボタンで**比較モード**をオンにすると、`.git` 内の変化したファイル（`M`）をクリックするだけで比較できます。
  すでに開いているファイルの表示も、ボタンと一緒に切り替わります。
- **日本語 / English** 表示。ビュータイトルの地球儀ボタンで切り替えられます。メニューやボタンの説明も切り替わります。

### インストール

現在、Visual Studio Marketplace には掲載されていません。[最新のリリース](https://github.com/yasstake/dot_git_explorer/releases/latest)から
`dot-git-explorer-<バージョン>.vsix` をダウンロードし、VS Code の拡張機能ビュー →
`…` メニュー →「VSIX からのインストール…」で選んでください（コマンドラインなら
`code --install-extension dot-git-explorer-<バージョン>.vsix`）。VS Code 1.85 以降に対応しています。

### 使い方

1. **ファイル → フォルダーを開く…** で git リポジトリ（またはそれを含むフォルダー）を開きます。リポジトリのフォルダーで
   `code .` と実行しても開けます。リポジトリのサブフォルダー、`.git` フォルダーそのもの、ベアリポジトリでも表示します。
2. 左端のアクティビティバーの **Dot Git Explorer** アイコンをクリックして **.git** ビューを開きます。初回は拡張が自動で開きます。
   コマンドパレットの **Dot Git Explorer: .git ビューを表示** でも開けます。見つからないリポジトリは、ビュータイトルの
   「リポジトリのフォルダーを選ぶ…」で追加できます。
3. ファイルをクリックするとデコード表示が開きます。右クリック →「生のファイルを開く」で保存されたバイト列を表示します。

**詳しくは [使い方ガイド](docs/usage.ja.md)** を参照してください。ビューの見方に加えて、`git init` → `add` → `commit` → `branch` → `merge` → `gc` と
実行しながら `.git` のどのファイルが変わるかを確かめるハンズオンがあります。

### 設定

- `dotGitExplorer.language`：`auto`（既定、VS Code の表示言語に従う）/ `en` / `ja`。
  保存されているファイルの内容は翻訳しません。

## Development

```sh
npm install
npm run compile      # or: npm run watch
npm test             # unit tests (node:test, no VS Code needed)
npm run test:integration   # launches a real VS Code (downloads it on first run)
```

Press `F5` in VS Code to start an Extension Development Host.

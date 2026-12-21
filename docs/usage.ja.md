# Dot Git Explorer 使い方ガイド

[English](usage.md) | **日本語**

Dot Git Explorer は、リポジトリの `.git` ディレクトリにあるすべてのファイルを、人が読める形で
表示する VS Code 拡張です。git の内部構造を学ぶためのツールで、**`.git` には一切書き込みません**。
表示はすべて読み取り専用の仮想ドキュメントで、保存されている内容は書き換えずにそのまま見せます。

- [1. インストール](#1-インストール)
- [2. ビューの場所](#2-ビューの場所)
- [3. 2 つのビュー](#3-2-つのビュー)
- [4. 解析ビューの読み方（PART 1 / PART 2 / PART 3）](#4-解析ビューの読み方part-1--part-2--part-3)
- [5. リンクと右クリックメニュー](#5-リンクと右クリックメニュー)
- [6. 表示言語の切り替え](#6-表示言語の切り替え)
- [7. ハンズオン：コマンドごとに .git の何が変わるか](#7-ハンズオンコマンドごとに-git-の何が変わるか)
- [8. 困ったときは](#8-困ったときは)

## 1. インストール

現在、この拡張は Visual Studio Marketplace には掲載されていません。GitHub のリリースに添付された
`.vsix` ファイルからインストールしてください。

1. [最新のリリース](https://github.com/yasstake/dot_git_explorer/releases/latest)を開き、**Assets** にある `dot-git-explorer-<バージョン>.vsix` をダウンロードします。
2. VS Code の左端のアクティビティバーで **拡張機能**（`Ctrl+Shift+X` / macOS は `Cmd+Shift+X`）を開きます。
3. 拡張機能ビュー右上の `…` メニュー →「VSIX からのインストール…」で、ダウンロードしたファイルを選びます。

コマンドラインからでもインストールできます。

```sh
code --install-extension dot-git-explorer-<バージョン>.vsix
```

更新するときは、新しい `.vsix` をダウンロードして同じ手順でインストールします。`.vsix` から入れた拡張は
VS Code が自動では更新しません。

対応バージョンは VS Code 1.85 以降です。git コマンド自体は拡張には不要ですが、ハンズオン（7 章）では使います。

## 2. ビューの場所

### インストール直後の手順

拡張は .git を読むために、VS Code で **フォルダーを開いている** 必要があります（ファイル単体を開いただけでは、
そのファイルが入っているリポジトリだけを表示します）。

1. VS Code で **ファイル → フォルダーを開く…**（macOS は **ファイル → 開く…**）から、git リポジトリのフォルダーを開きます。
   ターミナルからなら、リポジトリのフォルダーで `code .` と実行します。
2. 初めて起動したときは、拡張が自動でエクスプローラーの **.git** ビューを開き、見つけたリポジトリを通知します。
   フォルダーを開いていないときは「フォルダーを開く…」「リポジトリのフォルダーを選ぶ…」ボタン付きの案内が出ます。
3. 何も出ないときは、コマンドパレット（`Ctrl+Shift+P` / `Cmd+Shift+P`）で **Dot Git Explorer: .git ビューを表示** を実行します。
   それでも出ないときは **Developer: Reload Window**（ウィンドウの再読み込み）を実行してから、もう一度試してください。

リポジトリは次の順で自動的に探します。

| 開いたフォルダー | 表示するもの |
| --- | --- |
| リポジトリのフォルダー（`.git` がある） | その `.git` |
| `.git` フォルダーそのもの、またはベアリポジトリ | そのフォルダー |
| 複数のリポジトリを含むフォルダー | 2 階層下までにあるすべてのリポジトリ（`node_modules` や `.` で始まるフォルダーは除く） |
| リポジトリの中のサブフォルダー（`src` など） | 上にあるリポジトリ |

自動で見つからない場所にあるリポジトリは、**.git** ビューのタイトルのフォルダーボタン（**リポジトリのフォルダーを選ぶ…**）で
追加できます。追加したフォルダーはこのワークスペースで覚えておき、
**Dot Git Explorer: 選んだリポジトリのフォルダーを表示しない** で外せます。
開いたフォルダーで `git init` や `git clone` をすると、新しいリポジトリは自動で表示されます。

### ビューの見つけ方

1. git リポジトリのフォルダー（または git リポジトリを含むフォルダー）を **ファイル → フォルダーを開く** で開きます。
2. 左のアクティビティバーで **エクスプローラー**（`Ctrl+Shift+E` / `Cmd+Shift+E`）を開きます。
3. エクスプローラーのサイドバー下部に、次の 2 つのセクションが追加されています。
   - **.git**
   - **Git objects（ファイルの中身）**（英語表示では **Git objects (inside files)**）

セクションが折りたたまれているときは、見出しをクリックして開きます。ほかのセクション
（フォルダー、アウトライン、タイムラインなど）を折りたたむと広く使えます。見出しをドラッグして
順番を入れ替えたり、別のサイドバーに移したりもできます。

見当たらない場合は、エクスプローラーのセクション見出しを右クリックし、**.git** と
**Git objects（ファイルの中身）** にチェックが入っているか確認してください（[8 章](#8-困ったときは)も参照）。

ワークスペースに複数のフォルダーがある場合は、リポジトリごとにルートノードが表示されます。
ワークツリー（`.git` が `gitdir: …` を書いたファイルになっている場合）やサブモジュールにも対応しています。

## 3. 2 つのビュー

### .git ビュー：実在するファイルとフォルダー

`.git` ディレクトリをそのままツリーで表示します。フォルダーが先、ファイルが後に並びます。

- よく知られた項目には短い説明が付きます（例：`refs/heads` → ローカルブランチ）。
- ルーズオブジェクト（`objects/xx/…`）には、オブジェクトの種類（commit・tree・blob・tag）ごとのアイコンが付き、
  説明の先頭にも種類を表示します。**Git objects** ビューも同じアイコンを使います。
- `index` やパックファイルなど、ほかのバイナリファイルにもそれぞれのアイコンが付きます。
- **ファイルをクリックすると、そのファイルの解析ビューが開きます**（4 章）。
- `.git` の下でファイルが作られたり消えたりすると、ツリーは自動で更新されます。
  ビュータイトルの **更新** ボタン（↻）で手動更新もできます。
- `HEAD` のようなシンボリック ref には `→ refs/heads/main` のように指す先が表示されます。

### スナップショットボタン：コマンドが触ったファイルを見る

**.git** ビューのタイトルにある録画ボタン（●、**スナップショットを取る**）を押すと、`.git` の下の
全ファイルの状態を記録します。その後に git コマンドを実行すると、変化したファイルがツリーに表示されます。

| 印 | 意味 |
| --- | --- |
| `A`（緑） | スナップショット後に追加されたファイル |
| `M`（黄） | スナップショット後に変更されたファイル |
| `•` | 追加・変更されたファイルを含むフォルダー |
| `D` | ファイルが削除されたフォルダー |

- ビュー上部の行に、追加 / 変更 / 削除されたファイルの数が出ます。
- 一覧ボタン（**スナップショットからの変化を一覧表示**）で、削除されたファイルも含めてすべての変化を確認できます。
- 停止ボタン（**スナップショットをクリア**）で印を消します。次のコマンドの前に新しく取り直してください。
- サイズ・更新日時・inode のどれかが違えば「変更」と判定します。git はファイルを `.lock` ファイル経由で
  書き直すので、内容が同じでも書き直されただけで変更として表示されることがあります。
- `.git` ビューで色が付くのはこの印だけです。VS Code や他の拡張の装飾（Git 拡張が無視ファイルに付ける
  薄い色など）はこのビューには付きません。

### Git objects（ファイルの中身）ビュー：ファイルの中から読み取った階層

`.git` ビューには実在するファイルだけを表示し、ファイルの**中身**から組み立てた階層はこちらに分けています。

- **index（ステージングエリア）→ blob**：`.git/index` の中身を object と並べて表示します。クリックすると
  デコードした index が開き、展開すると cache tree のルート（TREE 拡張。有効なときだけ）と、全エントリを
  ファイル内の順に表示します（パス、`blob <id>`、マージ衝突中は `stage 1/2/3`）。各エントリは記録している
  object へのリンクで、クリックするとその blob が開きます。
- **ref → commit → tree → blob**：ルーズ・パック済みを問わずすべての ref を並べ、展開すると
  ref → コミット → ツリー / 親コミット → サブツリー → blob とたどれます。注釈付きタグはその対象へ進みます。
- **packfile の中の object**：パックファイルごとに、格納されている object をファイル内の順に表示します。

どの object もクリックすると解析ビューが開きます。ルーズでもパック済みでも同じように見られます。

## 4. 解析ビューの読み方（PART 1 / PART 2 / PART 3）

解析ビューはエディターのタブとして開くテキストです（読み取り専用）。どのビューも同じ構成です。

1 行目：`# What this file is for: …`（日本語表示では `# このファイルの用途: …`）。そのファイルが何のためにあるかを 1 行で説明します。

続いて、ビューの構成を説明するコメントがあり、本体は次の PART に分かれます。

| PART | 中身 | ファイルに保存されている？ |
| --- | --- | --- |
| **PART 1 SUMMARY** | ビューアーが作った要約。件数、object ごとの 1 行表、ref がたどり着く先、`git config --list` 相当の一覧など | いいえ。PART 2 を見やすく並べ直したもの |
| **PART 2 FILE LAYOUT** | ファイルに保存されているすべてのバイト領域を、**ファイル内の順に**、オフセット（`@0x…`）付きでフィールドごとに表示 | はい。ここが本体 |
| **PART 3 RAW TEXT** | テキストファイル（config、ref、reflog など）のとき、ファイルを**保存されたとおりに**表示（オフセットや注記なし） | はい。そのまま |

ファイルの種類によって PART 3 が別の内容になることがあります。

- パックファイル内のデルタ object：**PART 3 RESOLVED** … デルタの連なりを適用して組み立てた object。
- reachability bitmap：**PART 3 REACHABLE** … 各コミットから到達できる object を展開したもの。

これらはビューアーが**計算した**ものなので、「ファイルには保存されていない（NOT stored）」と明記しています。

読み方の約束事：

- `@0x0000001c` … ディスク上のファイルでのバイトオフセット。
- `@d0x000007` … zlib 展開後の内容でのオフセット（ルーズオブジェクトなど）。
- `（かっこ）` 内の文字はビューアーによる解釈で、それ以外は保存されている値そのものです。
- チェックサムやハッシュは保存値と計算値を並べ、`OK` かどうかを示します。

例：`hello` と 1 行だけ書いたファイルを `git add` してできた blob を開くと、次のように表示されます（抜粋）。

```text
# Git の loose object — 解析ビュー
# このビューは 2 部構成:
#   PART 1  SUMMARY      このビューアが作った短い表（ファイルにこの形では格納されていない）
#   PART 2  FILE LAYOUT  ファイルの全バイト領域を、ファイル内の順に全フィールド付きで表示

PART 1  SUMMARY  （このビューアが作成）
object       ce013625030ba8dba906f756967f9e9ca394464a
種類         blob
サイズ       6 バイト（展開後の本体）
ディスク上   21 バイト（zlib、FLEVEL 0 = 最速）
object id    OK — 展開後の内容のハッシュ

PART 2  FILE LAYOUT  （ファイルに格納されたすべてを、バイト順に表示）
## 1. zlib ストリーム（ディスク上）  @0x00000000、21 バイト
### 1.1 zlib ヘッダー  @0x00000000、2 バイト
### 1.2 deflate データ  @0x00000002、15 バイト
### 1.3 adler-32 チェックサム  @0x00000011、4 バイト
## 2. 展開後の内容  @d0x000000、13 バイト
### 2.1 object ヘッダー  @d0x000000、7 バイト  "<type> <size>\0"
### 2.2 本体 (blob)  @d0x000007、6 バイト
  @d0x000007 | hello
```

ルーズオブジェクトは「zlib で圧縮された `blob 6\0hello\n`」で、その SHA-1 がファイル名
（`objects/ce/0136…`）になっている、ということがそのまま読み取れます。

### 主なファイルと解析ビューの内容

| ファイル | 解析ビューで見えるもの |
| --- | --- |
| `objects/xx/yyyy…`（ルーズオブジェクト） | zlib ヘッダー、`<type> <size>\0` ヘッダー、commit / tag のヘッダー行とメッセージ、tree のエントリ（モード・名前・object id）、blob の中身 |
| `index` | ヘッダー、全エントリの全フィールド（ctime/mtime、dev/ino、モード、uid/gid、サイズ、object、フラグ、パス）、拡張（TREE、REUC、FSMN など）、チェックサム。v2〜v4 |
| `HEAD`、`refs/…`、`packed-refs`、`FETCH_HEAD` | ref のたどり方（`HEAD -> refs/heads/main -> <commit>` とコミットの件名）、各行のフィールド |
| `ORIG_HEAD`、`MERGE_HEAD` など | ref ビュー（octopus マージの `MERGE_HEAD` はブランチごとに 1 行） |
| `logs/HEAD`、`logs/refs/…`（reflog） | `git reflog` と同じ新しい順の一覧（`main@{0}` …）、各行を旧 object・新 object・名前・メール・時刻・タイムゾーン・メッセージに分解。git が追記すると自動更新 |
| `objects/pack/*.pack` / `*.idx` / `*.rev` / `*.bitmap` / `*.mtimes` | ヘッダー、全エントリ・全テーブル、チェックサム |
| `objects/info/commit-graph`、`multi-pack-index` | コミット（または object）ごとの 1 行表、チャンク表と全チャンク |
| `config`、`description`、`info/exclude`、フック、`COMMIT_EDITMSG` などの小さなテキスト | 各行をオフセットと意味付きで表示。config は `git config --list` 相当の一覧と、よく使うキーの説明 |
| rebase / cherry-pick / revert / bisect の途中状態 | todo リスト、onto、orig-head、author-script などの意味 |
| `fsmonitor--daemon.ipc`、`fsmonitor--daemon/cookies/*`（`core.fsmonitor = true` のとき） | ファイルシステムモニタのソケットと同期クッキーの役割。ソケットは開かない |

完全な一覧は [README の All features](../README.md#all-features) を参照してください。

## 5. リンクと右クリックメニュー

### 解析ビューの中のリンク

解析ビューに出てくる **object id と ref 名はリンク**です。`Ctrl`（macOS は `Cmd`）を押しながらクリックすると、
その object や ref の解析ビューが開きます。object がルーズでもパック済みでも開けます。
rebase の todo リストなどにある短縮 id も解決してリンクになります。

たとえば `HEAD` → `refs/heads/main` → コミット → ツリー → blob と、クリックだけでたどれます。

### .git ビューの右クリックメニュー

| メニュー | 動作 |
| --- | --- |
| **生のファイルを開く**（Open Raw File） | 解析せずに、ファイルを VS Code でそのまま開きます。バイナリファイルは VS Code のバイナリ表示（または Hex Editor 拡張）で開かれます。保存されたバイト列を確認したいときに使います |
| **リンク先へ移動**（Follow Link） | リンクになっている項目（シンボリックリンク、`HEAD` のようなシンボリック ref、`worktrees/<name>/gitdir`、`commondir`、`objects/info/alternates`）の指す先へ移動します。表示中の `.git` の中ならツリーで選択して開き、外ならエディターや OS のファイルマネージャーで開きます |
| **解析ビューを開く**（Open Decoded View） | パスを書いたファイル（`gitdir`、`commondir`、`alternates` など）は、クリックするとリンク先へ移動します。ファイル自体の中身を見たいときはこのメニューを使います |
| **ファイルマネージャーで表示** | OS のファイルマネージャーでその場所を開きます |
| **パスをコピー** | ファイルの絶対パスをクリップボードにコピーします |

リンク項目は展開せず、`→ 指す先` と表示します（指す先がないときは警告アイコン）。

## 6. 表示言語の切り替え

解析ビューとツリーの説明は **日本語 / English** を切り替えられます。

- **.git** または **Git objects** ビューのタイトルにある **地球儀ボタン**（表示言語を選ぶ）を押し、
  `日本語` / `English` / `自動` から選びます。
- または設定（`Ctrl+,` / `Cmd+,`）で `dotGitExplorer.language` を変更します。

| 値 | 意味 |
| --- | --- |
| `auto`（既定） | VS Code の表示言語に合わせる |
| `en` | 英語 |
| `ja` | 日本語 |

変更すると、開いている解析ビューもすぐに切り替わります。翻訳されるのはビューアー自身の言葉だけで、
**ファイルに保存されている内容は翻訳しません**。コマンド名・ビュー名は VS Code の表示言語に従います。

## 7. ハンズオン：コマンドごとに .git の何が変わるか

空のリポジトリを作り、コマンドを 1 つ実行するたびに `.git` ビューを見ていきます。
VS Code の統合ターミナル（`` Ctrl+` ``）を使うと、ターミナルとツリーを並べて見られます。

以下の結果は git 2.43 で確認しました。object id はファイルの中身・作者・日時から計算されるので、
blob 以外の id は手元では違う値になります。git のバージョンによって細部（`.rev` ファイルの有無など）が異なることがあります。

ヒント：各 Step の前に **スナップショットを取る** ボタンを押しておくと、そのコマンドが書いたファイルが
ツリーで色付けされます。次の Step の前にクリアして取り直してください。

### 準備

```sh
mkdir demo && cd demo
code .
```

VS Code の統合ターミナルで以降のコマンドを実行します。

### Step 1：`git init`

```sh
git init -b main
```

`.git` ビューにリポジトリが現れます。できるのは次のファイルです。

| ファイル | 開いて確認すること |
| --- | --- |
| `HEAD` | `ref: refs/heads/main`。ツリーには `→ refs/heads/main  (no commit yet)` と表示され、まだブランチの実体がないことが分かります |
| `config` | `[core]` セクション。PART 1 に `core.bare = false` などの意味が出ます |
| `description` | GitWeb 用の説明文 |
| `hooks/*.sample` | フックのサンプル。`.sample` なので無効であることが表示されます |
| `info/exclude` | このリポジトリだけの無視パターン |
| `objects/`、`refs/heads/`、`refs/tags/` | 空のフォルダー |

### Step 2：`git add`

```sh
echo hello > hello.txt
git add hello.txt
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 追加 | `objects/ce/013625030ba8dba906f756967f9e9ca394464a` | `hello.txt` の中身の blob。**`git add` の時点で object が作られる**ことが分かります。この id は誰がやっても同じです |
| 追加 | `index` | ステージングエリア。エントリ `hello.txt` に上の blob の id、ファイルサイズ、mtime などが記録されています |

ファイルを書いただけ（`echo` の時点）では `.git` は何も変わりません。

### Step 3：`git commit`

```sh
git commit -m "first commit"
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 追加 | `objects/xx/…`（tree） | `100644 hello.txt <blob id>` の 1 エントリだけの tree |
| 追加 | `objects/xx/…`（commit） | `tree <id>`、`author`、`committer`、空行、メッセージ。親がないので `parent` 行はありません |
| 追加 | `refs/heads/main` | コミットの id が 1 行書かれただけのファイル。**ブランチの正体はこれだけ** |
| 追加 | `logs/HEAD`、`logs/refs/heads/main` | reflog。旧 id が `0000…`（作成）、新 id がコミット、メッセージ `commit (initial): first commit` |
| 追加 | `COMMIT_EDITMSG` | 最後に使ったコミットメッセージ |
| 変更 | `index` | エントリの内容は同じでも、拡張（TREE キャッシュ）などが書き直されます |

`HEAD` の表示が `→ refs/heads/main` に変わります。`HEAD` を開くと `HEAD -> refs/heads/main -> <commit>  first commit`
とたどり着く先が表示され、コミット id をクリックすると commit → tree → blob と進めます。
**Git objects** ビューの「ref → commit → tree → blob」を展開しても同じ道筋をたどれます。

### Step 4：`git branch`

```sh
git branch feature
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 追加 | `refs/heads/feature` | `main` と同じコミット id が書かれたファイル |
| 追加 | `logs/refs/heads/feature` | `branch: Created from main` |

**object は 1 つも増えません**。ブランチを作るのは 41 バイトのファイルを 1 つ書くだけ、ということが見えます。

### Step 5：ブランチを切り替えてコミット

```sh
git switch feature
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 変更 | `HEAD` | `ref: refs/heads/feature` に。ツリーの表示も `→ refs/heads/feature` に変わります |
| 変更 | `logs/HEAD` | `checkout: moving from main to feature` |

```sh
echo feat > feature.txt
git add feature.txt
git commit -m "add feature"
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 追加 | object 3 つ | `feature.txt` の blob、2 エントリの tree、`parent` 行を持つ commit。`hello.txt` の blob は**再利用**され、新しく作られません |
| 変更 | `refs/heads/feature` | 新しいコミット id に。`main` は動きません |
| 変更 | `logs/HEAD`、`logs/refs/heads/feature`、`index`、`COMMIT_EDITMSG` | |

### Step 6：main に戻って別のコミット

マージコミットを作るため、`main` 側でも変更します。

```sh
git switch main
echo more >> hello.txt
git commit -am "update hello"
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 変更 | `HEAD` | `ref: refs/heads/main` に戻ります |
| 追加 | object 3 つ | 新しい `hello.txt` の blob、tree、commit |
| 変更 | `refs/heads/main`、`logs/HEAD`、`logs/refs/heads/main`、`index`、`COMMIT_EDITMSG` | |

`switch` で作業ツリーの `feature.txt` が消えても、`feature.txt` の blob は `objects/` に残っていることも確認できます。

### Step 7：`git merge`

```sh
git merge --no-edit feature
```

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 追加 | object 2 つ | マージ結果の tree と、**`parent` 行が 2 つある** commit。マージコミットとは「親が 2 つあるコミット」にすぎないことが分かります |
| 追加 | `ORIG_HEAD` | マージ前の `main` の id。`git reset --hard ORIG_HEAD` で戻れるのはこれのおかげです |
| 変更 | `refs/heads/main` | マージコミットの id に |
| 変更 | `logs/HEAD`、`logs/refs/heads/main` | `merge feature: Merge made by the 'ort' strategy.` |
| 変更 | `index` | |

`logs/refs/heads/main` を開くと、`main@{0}` … `main@{3}` とブランチがどう動いてきたかが一覧できます。

コンフリクトが起きた場合は、解決するまで `MERGE_HEAD`、`MERGE_MSG`、`MERGE_MODE`（と `AUTO_MERGE`）が
`.git` に現れます。どれも解析ビューで中身を確認できます。

### Step 8：`git gc`

```sh
git gc
```

ここまでで 11 個のルーズオブジェクトがありました。`gc` はこれらをまとめ直します。

| 変化 | ファイル | 確認すること |
| --- | --- | --- |
| 削除 | `objects/xx/…` 11 個 | ルーズオブジェクトがすべて消えます |
| 追加 | `objects/pack/pack-<hash>.pack` | 11 個の object がまとめて入ったパックファイル。各エントリのヘッダー、種類、サイズ、圧縮データが見えます。似た内容の object は **デルタ**（別の object との差分）で保存されます。この例でも古いコミットのいくつかが `ofs-delta` になり、そのエントリを開くと copy / insert 命令と、PART 3 RESOLVED に復元した commit が表示されます |
| 追加 | `objects/pack/pack-<hash>.idx` | object id → パック内オフセットの索引（fanout テーブル、id、CRC-32、オフセット） |
| 追加 | `objects/pack/pack-<hash>.rev` | パック内の順 → `.idx` の順の逆引き索引（git のバージョンによる） |
| 追加 | `objects/info/commit-graph` | コミットの親・tree・世代番号を高速に引くためのファイル |
| 追加 | `objects/info/packs` | パックファイルの一覧 |
| 追加 | `packed-refs` | ref をまとめた 1 つのテキストファイル |
| 削除 | `refs/heads/main`、`refs/heads/feature` | `packed-refs` に移ったので消えます |
| 追加 | `info/refs` | dumb HTTP プロトコル用の ref 一覧 |

ポイント：

- ブランチのファイルが消えても、`HEAD` はちゃんと `packed-refs` の中の `refs/heads/main` を指しています。
  `HEAD` の解析ビューや **リンク先へ移動** で確かめてください。
- **Git objects** ビューの「packfile の中の object」を展開すると、パックに入った 11 個の object が並び、
  クリックすると今までと同じように中身が見られます。「ref → commit → tree → blob」も gc 前と同じようにたどれます。
  保存の形が変わっても、git から見たデータは変わっていないことが分かります。

### さらに試すとよいこと

- `git tag -a v1 -m "version 1"`：注釈付きタグの object と `refs/tags/v1`。
- `git rebase -i HEAD~2`：途中で止めると `rebase-merge/` に todo リストなどの状態ファイルが現れます。
- `git stash`：`refs/stash` と `logs/refs/stash`、stash 用のコミット。
- `git commit --amend`：古いコミットは object として残り、reflog から参照されていることが分かります。
- `git config user.name …`：`config` の中身と PART 1 の一覧の変化。

## 8. 困ったときは

**.git ビューが見つからない**
エクスプローラーのセクション見出し（「フォルダー」や「アウトライン」など）を右クリックし、**.git** にチェックを入れます。
コマンドパレット（`Ctrl+Shift+P` / `Cmd+Shift+P`）で `View: Reset View Locations` を実行するとビューの配置が初期状態に戻ります。

**インストールしたのに何も表示されない**
[2 章の「インストール直後の手順」](#インストール直後の手順)を順に試してください。VS Code でフォルダーを開いているか、
エクスプローラーの **.git** セクションが折りたたまれていないかを確認し、だめなら **Developer: Reload Window** を実行します。

**「git リポジトリが見つかりません」と表示される**
開いたフォルダーとその 2 階層下、および上のフォルダーにリポジトリがありません。表示されている
**リポジトリのフォルダーを選ぶ…** から、リポジトリ（またはその `.git`）のフォルダーを選んでください。
すぐ下に表示されないときは、ビュータイトルの **更新** ボタンを押します。

**ファイルの中身が変わったのに表示が古い**
ツリーはファイルの作成・削除を自動で反映します。`index`、ref、reflog、config などのテキストファイルの解析ビューは、
開いたままでもファイルが書き換わると自動で更新されます。object は書き換わらないので更新の必要はありません。
それでも古いと感じたら、タブを閉じて開き直すか、**更新** ボタンを押してください。

**バイナリファイルの生の中身を見たい**
右クリック →「生のファイルを開く」を使います。16 進表示で見たい場合は Microsoft の Hex Editor 拡張を入れると便利です。

**拡張が .git を壊さないか心配**
この拡張は `.git` に書き込みません。表示はすべて仮想ドキュメントで、保存もできません。

不具合や要望は [GitHub Issues](https://github.com/yasstake/dot_git_explorer/issues) へどうぞ。

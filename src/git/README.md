# src/git — .git の中身を読むモジュール

VS Code に依存しない純粋な Node モジュール。拡張側（ツリー表示・ビューア）からはここを呼ぶだけにする。

| ファイル | 役割 |
|---|---|
| `objects.ts` | loose object の zlib 展開、`commit` / `tree` / `blob` / `tag` のパース、`objects/xx/yyyy` パス ⇄ oid 変換 |
| `gitPaths.ts` | object と ref の置き場所の解決：linked worktree の共通 git ディレクトリ（`commondir`）と、借用元の object ストア（`objects/info/alternates`、連鎖も） |
| `fileSource.ts` | 読み取り元の切り替え：ディスク、またはスナップショットがメモリに保持した中身 |
| `refs.ts` | `HEAD`・loose refs・`packed-refs` の読み取り、symbolic ref の解決、oid → ラベル（`HEAD -> main`, `tag: v1` など）|
| `looseObjectFile.ts` | loose object ファイルをオフセット付きでバイト順に分解し、全フィールドを表示するテキストに整形（拡張のビューはこれを使う）|
| `packIndex.ts` | pack index（.idx v1/v2）のデコードと表示、oid の二分探索 |
| `packFile.ts` | packfile のエントリヘッダ、delta 命令の解析と適用、範囲読みの `PackReader`（delta チェーン解決）、表示 |
| `chunkFile.ts` | commit-graph と multi-pack-index が共通で使うチャンク表の解析 |
| `commitGraph.ts` | commit-graph（単体・分割チェーン）のデコードと表示 |
| `multiPackIndex.ts` | multi-pack-index のデコードと表示 |
| `reflog.ts` | reflog（`logs/` 配下）の1行ずつの分解と表示 |
| `revIndex.ts` | 逆引きインデックス（.rev）のデコードと表示 |
| `ewah.ts` | EWAH 圧縮ビットマップの展開 |
| `bitmapFile.ts` | 到達可能性ビットマップ（.bitmap）のデコード、XOR チェーンの解決、表示 |
| `packContext.ts` | .rev / .bitmap が対応する .idx / multi-pack-index を探して位置を oid に対応づける |
| `refFile.ts` | HEAD・refs・packed-refs・FETCH_HEAD の1行ずつの分解と表示 |
| `objectWalk.ts` | ref が指す object と、object が指す object（commit → tree・親、tree → エントリ、tag → 対象）の列挙 |
| `store.ts` | loose / pack を問わず oid から object を探して読む入口、短縮 oid の解決 |
| `configFile.ts` | config ファイル（git と同じ規則：セクション、サブセクション、クォート、エスケープ、継続行、コメント）のオフセット付き分解と表示 |
| `stateFiles.ts` | テキスト系の小さなファイル（description、info/*、hooks、各種メッセージ、rebase-merge/・rebase-apply/・sequencer/・bisect の状態、shallow、worktrees/、objects/info/*、.keep、.promisor）の種類判定、1行ずつの解釈、表示 |
| `mtimesFile.ts` | cruft pack の .mtimes のデコードと表示 |
| `indexFile.ts` | `.git/index` のデコードと表示 |
| `ignore.ts` | `.gitignore` / `info/exclude` / `core.excludesFile` のパターン（否定、`/` 付き、`**`、文字クラス）を git と同じ規則で照合 |
| `worktreeStatus.ts` | 作業ディレクトリ・`index`・HEAD のツリーを読み、`git status --short --ignored` と同じ XY 記号を求める（index は書き換えない）|
| `format.ts` | デコード結果を読み取り専用テキストに整形（バイナリ blob は hexdump）|
| `i18n.ts` | 表示言語（en / ja）。表示文言はタグ付きテンプレート ``T`English ${v}` `` で書き、ja のときだけ `i18n.ja.ts` の訳に差し替える。差し込む値（ファイルの中身）は翻訳しない。モジュール読み込み時に作る表は文字列のまま置き、使う所で `tr()` を通す |
| `i18n.ja.ts` | 日本語訳の表。キーは英語原文（`${}` を `{0}`,`{1}`… に置き換えたもの）。`test/i18n.test.ts` がソース中の全キーに訳があり、プレースホルダが一致することを確認する |

## テスト

`npm test`（`test/objects.test.ts`, `test/looseObjectFile.test.ts` など）。一時リポジトリを `git` で作って `git cat-file` / `ls-tree` と照合する。

## 制限（未対応）

- ビットマップの pseudo-merge 拡張（hexdump のみ）の解析。
- `MERGE_RR` と `rr-cache/`（rerere）は中身を解釈しない（行の表示のみ／生ファイル）。
- 増分 multi-pack-index（`multi-pack-index.d/`）は実データで未検証。
- 2 GiB を超える pack の実データでの検証（large offset は単体ロジックのみ）。
- loose な annotated tag の peel（packed-refs の `^` 行があるときだけ peel 先にラベルを付ける）。

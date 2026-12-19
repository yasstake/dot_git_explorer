# src/git — .git の中身を読むモジュール

VS Code に依存しない純粋な Node モジュール。拡張側（ツリー表示・ビューア）からはここを呼ぶだけにする。

| ファイル | 役割 |
|---|---|
| `objects.ts` | loose object の zlib 展開、`commit` / `tree` / `blob` / `tag` のパース、`objects/xx/yyyy` パス ⇄ oid 変換 |
| `refs.ts` | `HEAD`・loose refs・`packed-refs` の読み取り、symbolic ref の解決、oid → ラベル（`HEAD -> main`, `tag: v1` など）|
| `looseObjectFile.ts` | loose object ファイルをオフセット付きでバイト順に分解し、全フィールドを表示するテキストに整形（拡張のビューはこれを使う）|
| `indexFile.ts` | `.git/index` のデコードと表示 |
| `format.ts` | デコード結果を読み取り専用テキストに整形（バイナリ blob は hexdump）|

## テスト

`npm test`（`test/objects.test.ts`, `test/looseObjectFile.test.ts` など）。一時リポジトリを `git` で作って `git cat-file` / `ls-tree` と照合する。

## 制限（未対応）

- packfile 内のオブジェクト（`docs/packfile-plan.md` 参照）。今は loose object のみ。
- loose な annotated tag の peel（packed-refs の `^` 行があるときだけ peel 先にラベルを付ける）。
- `FETCH_HEAD` の解析。
- SHA-256 リポジトリは oid 長から推測して扱うが未検証。

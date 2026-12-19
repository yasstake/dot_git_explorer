# src/git — .git の中身を読むモジュール

VS Code に依存しない純粋な Node モジュール。拡張側（ツリー表示・ビューア）からはここを呼ぶだけにする。

| ファイル | 役割 |
|---|---|
| `objects.ts` | loose object の zlib 展開、`commit` / `tree` / `blob` / `tag` のパース、`objects/xx/yyyy` パス ⇄ oid 変換 |
| `refs.ts` | `HEAD`・loose refs・`packed-refs` の読み取り、symbolic ref の解決、oid → ラベル（`HEAD -> main`, `tag: v1` など）|
| `format.ts` | デコード結果を読み取り専用テキストに整形（バイナリ blob は hexdump）|
| `test/` | 一時リポジトリを `git` で作り、`git cat-file` / `rev-parse` の結果と照合 |

## テスト

拡張のひな形（package.json）ができるまでは単独で動かす:

```sh
npm i --no-save typescript @types/node
npx tsc -p src/git && node --test out-git/test/*.test.js
```

## 拡張への統合案

- `TextDocumentContentProvider`（スキーム例: `git-object:`）で `formatObject()` の結果を表示。
- エクスプローラ風ツリーで `objects/xx/yyyy` を開いたときに `oidFromLoosePath()` で oid を得て上記を開く。
- `refs/` 配下や `HEAD` のノードの description に、`listRefs()` で解決した oid とラベルを出す。
- commit の tree/parent、tree の各エントリを子ノードとして展開できるようにする。

## 制限（未対応）

- packfile 内のオブジェクト（`docs/packfile-plan.md` 参照）。今は loose object のみ。
- loose な annotated tag の peel（packed-refs の `^` 行があるときだけ peel 先にラベルを付ける）。
- `FETCH_HEAD` の解析。
- SHA-256 リポジトリは oid 長から推測して扱うが未検証。

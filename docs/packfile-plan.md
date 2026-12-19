# packfile 対応の計画

> 状況: 手順 1〜5 は実装済み（`src/git/packIndex.ts`, `src/git/packFile.ts`, `src/packView.ts`）。「後回し」の項目は未対応。

`git gc` 後や clone 直後のリポジトリでは、ほとんどのオブジェクトが `.git/objects/pack/pack-*.pack` に入っていて loose object が無い。packfile を読めないと実用上ほぼ何も表示できないので、次の優先課題になる。

## フォーマット要点

- **`.idx` (v2)**: マジック `\377tOc` + version 2、fanout 256×4 バイト、ソート済み oid 一覧、CRC32 一覧、4 バイトオフセット一覧（MSB が立っていれば 8 バイト大オフセット表への添字）。oid → pack 内オフセットを二分探索で引ける。
- **`.pack`**: ヘッダ `PACK` + version + オブジェクト数。各オブジェクトは可変長ヘッダ（型 3bit + サイズ）+ zlib データ。
- 型: 1 commit / 2 tree / 3 blob / 4 tag / 6 `OFS_DELTA`（負の相対オフセットで base を指す）/ 7 `REF_DELTA`（base の oid を指す）。
- delta: base サイズ・結果サイズの varint の後に copy 命令（base から範囲コピー）と insert 命令（リテラル）が続く。

## 段階的な実装

1. **`.idx` の読み取り**: pack 内の oid 一覧とオフセット。ツリー表示で「pack に含まれるオブジェクト一覧」を出せるようにする（これだけでも見る価値がある）。
2. **非 delta オブジェクトの読み取り**: オフセットからヘッダを読み、その位置から zlib 展開。`zlib.inflateSync` は後続データがあっても先頭ストリームだけ展開できる（要確認: 消費バイト数が必要なら `zlib.inflateSync(buf, { info: true })` の `engine.bytesWritten` を使う）。
3. **delta の解決**: `OFS_DELTA` / `REF_DELTA` を再帰的に base まで辿って適用。チェーンが長いので base の小さな LRU キャッシュを持つ。
4. **`readObject()` の統合**: loose → 各 pack の idx の順に探す、という単一の入口にする。UI 側からは格納場所を意識しない。
5. **ビューアでの追加情報**: pack 内オブジェクトについては「格納形式（full / delta）、delta の base、chain の深さ、圧縮後サイズ」を表示する（`git verify-pack -v` 相当）。中身ブラウザとしての付加価値になる。

## 後回し

- `.rev`（逆引きインデックス）、`multi-pack-index`、commit-graph、bitmap: 表示対象として「何のファイルか」の説明だけ出す。
- 大きな pack のメモリ: 最初は `fs.read` で必要な範囲だけ読む。mmap 相当はしない。
- テストは `git gc` / `git repack -adf --depth=50` で delta を強制的に作った一時リポジトリで `git cat-file` と照合する。

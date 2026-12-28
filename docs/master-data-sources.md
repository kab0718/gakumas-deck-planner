# マスターデータの扱い

## 10. 公開サンプルと個人用データ

公開版では `fixtures/hif-v1.json` の架空のカードと育成条件、`fixtures/knowledge-v1.json` の架空の攻略情報を使う。表示名は `src/catalog.ts` で定義する。サンプルの数値は計算の検証用で、実際のゲームの効果を示すものではない。

個人用のデータはリポジトリの外で管理する。出所、利用条件、確認日を記録し、再配布の許可を確認できない画像・データ・攻略記事の本文は公開しない。検算方法は[実装開始ガイド](implementation.md)を参照。

### カード画像の利用条件と配信範囲

個人用のカードサムネイルはリポジトリ外の `gakumas-personal/images/` と出典記録（`sources.json`・`README.md`）で管理する。画像の権利は各権利者に帰属するため、以下の範囲とガードを守る。

- **Git・公開ビルド・クラウド配布に含めない**: `.gitignore` で `gakumas-personal/` と `gakumas-research/` を除外する。`vite.config.mjs` の個人用データ配信プラグインは `apply: "serve"`（ローカル開発サーバ専用）に限定し、本番ビルド（`dist/`）とクラウドビルド（`cloud/public/`）には個人用画像およびローカル専用配信パスへの参照を含めない。
- **端末用マスターとクラウドAPIから除外する**: `hif-device-1` 形式の端末用マスター検証（`src/master.ts`）では `images` が空であることを必須とし、クラウドAPI（`cloud/data.mjs`）は検証用の架空SVG以外は返さない。`scripts/check-cloud.mjs` でクラウド配布物に画像ファイルや禁止文字列が含まれないことを毎回検査する。
- **ローカル表示の制限**: ローカルのレガシー開発モード（`npm run dev:legacy`）に限り、`127.0.0.1` / `localhost` からの同一オリジン `GET` 要求のみ `Cross-Origin-Resource-Policy: same-origin` 付きでサムネイルを返す。手持ち画面ではローカル画像表示のオン/オフを切り替えられる。
- **画像なしでの識別とクラウド配信の前提**: クラウド版・画像欠損時・画像非表示時は、レアリティ・タイプ色・プラン・短縮ID・主要効果タグと、同名／類似名候補の明示バッジで識別する。本人限定の Cloud Storage への画像登録は、出典ごとの利用条件と権利面の確認をユーザーが完了してから行う。

### 旧版バックアップに対応するマスターの登録

旧版の手持ちJSONを読み込めるようにする場合、登録前にリポジトリ外で対応表を作る。次は形式例で、版には実際の40桁の版IDを指定する。

```json
{"fromVersion":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","toVersion":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","aliases":{"old-card":"new-card"}}
```

`node scripts/cloud-personal.mjs --migration <対応表>` で移行元・移行先・件数・検証値を照合する。変更のないIDは省略し、ID変更がない版間では空のオブジェクトを指定する。登録時は通常の `--apply <確認したSHA-256>` の後に同じ `--migration <対応表>` を付ける。登録済みの版には追加・上書きできない。

「保存と復元」で受け付けるのは現行版と明示した移行元の版。旧版の攻略情報は自動適用しない。手持ち・育成状態・編成条件の差分を確認してから復元し、同期は初回差分の確認後に再開する。未知IDや変換先の重複は元データを保持して解決する。

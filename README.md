# 学マス編成プランナー

『学園アイドルマスター』の H.I.F 選抜試験に向けて、自前のサポートカード5枚と助っ人1枚の組み合わせを比較する非公式Webアプリです。「選抜安定」と「本戦高評価」を切り替えて、上位3案の順位や得点の内訳を確認できます。

**公開版は架空のサポートカード10枚とPアイドル3種類で試せます。** ゲームの画像や実際のカードデータは含まれていません。

## ローカルで試す

Node.js 24、npm 11 で動作確認済みです。リポジトリのルートで次のコマンドを実行します。

```sh
npm ci
npm run dev
```

[サンプルを開く](http://127.0.0.1:5173/?sample)（ポートが異なる場合は、ターミナルに表示されたURLの末尾に `?sample` を付けてください）。

初回は自前5枚が固定されています。「選抜安定」で助っ人「放課後のステップ」の想定Lvを31から30に下げると、別の助っ人が1位になります。

自前のカードも入れ替えて試すには「固定をすべて解除」を選びます。気になる編成で「この5枚で助っ人を比較」を選ぶと、自前の5枚を固定して助っ人だけを比較できます。

## 開発

[実用化の優先順位](docs/roadmap.md#実用化の優先順位) · [評価の検証記録](docs/evaluation-audit.md) · [手入力の検証記録](docs/knowledge-manual-verification.md)

| 用途 | 起動と確認 |
| --- | --- |
| 公開サンプル | 上記の `npm run dev` と `?sample`。個人データは不要 |
| ローカル検証 | `npm run dev` でTypeScript APIを起動。個人用はリポジトリ外に調査資料を用意し、クエリなしで開く。手入力・承認・模擬解析を試せる。APIの変更はメモリ上だけに残る |
| Firestore検証 | Java と Git 管理外の `.local/emulators/cloud-firestore-emulator-v1.19.8.jar` を用意し、別ターミナルで `npm run emulator` を起動して、`npm run import:master` の後に `npm run dev:firestore` を実行 |
| 旧環境の復旧 | [Railsの手順](server/README.md)に従って `npm run dev:knowledge` と `npm run dev:legacy` を別々に起動 |
| 本人用Cloud Run | `npm run build:cloud` で配布物をローカル検証。本人認証と配信設定は[移行手順の段階6](docs/migration.md)を参照 |

- `npm test` で編成の探索や保存処理をテストします。
- `npm run build` で型チェックとビルドを実行します。

### 本番リリース

本番への反映と切り戻しは必ず [GitHub Actions](.github/workflows/deploy.yml) 経由で行います。ローカルから本番へ直接デプロイしません。PR ではテストだけを実行します。マージ後、`main` への push でテストが通ると、Cloud Build で一度だけビルドし、同じイメージを非公開ワーカー `planner-analysis`、画面・API `planner` の順に配信します。ドキュメントだけの変更は配信対象外です。

配信は両サービスの更新に成功したことを Actions のログで確認します。途中で失敗した場合は原因を解消して最新の `main` のワークフローを再実行します。切り戻す場合は対象の変更を取り消す PR をマージします。

[仕様書](docs/specification.md) · [データの扱い](docs/master-data-sources.md) · [移行手順](docs/migration.md)

<details>
<summary>クラウド版のテストと設定</summary>

`npm ci --prefix cloud` の後に `npm run test:cloud` を実行すると、配布ファイルと認証処理を検証できます。Cloud Run での起動には `GOOGLE_CLOUD_PROJECT`、`OWNER_EMAIL`、`IAP_AUDIENCE` を設定します。個人用配信では `PRIVATE_VERSION` と `PRIVATE_SHA256` も設定します。ローカルのサンプルには不要です。

</details>

---

本ツールは株式会社バンダイナムコエンターテインメントおよび関係各社とは関係ありません。作品に関する権利は各権利者に帰属します。

# マスターデータの扱い

## 10. 公開サンプルと個人用データ

公開版では `fixtures/hif-v1.json` の架空のカードと育成条件、`fixtures/knowledge-v1.json` の架空の攻略情報を使う。表示名は `src/catalog.ts` で定義する。サンプルの数値は計算の検証用で、実際のゲームの効果を示すものではない。

個人用のデータはリポジトリの外で管理する。出所、利用条件、確認日を記録し、再配布の許可を確認できない画像・データ・攻略記事の本文は公開しない。検算方法は[実装開始ガイド](implementation.md)を参照。

### カード画像の利用条件と配信範囲

個人用のカードサムネイルはリポジトリ外の `gakumas-personal/images/` と出典記録（`sources.json`・`README.md`）で管理する。画像の権利は各権利者に帰属するため、以下の範囲とガードを守る。

- **Git・公開ビルド・クラウド配布に含めない**: `.gitignore` で `gakumas-personal/` と `gakumas-research/` を除外する。`vite.config.mjs` の個人用データ配信プラグインは `apply: "serve"`（ローカル開発サーバ専用）に限定し、本番ビルド（`dist/`）とクラウドビルド（`cloud/public/`）には個人用画像およびローカル専用配信パスへの参照を含めない。
- **端末用マスターとクラウドAPIから除外する**: `hif-device-1` 形式の端末用マスター検証（`src/master.ts`）では `images` が空であることを必須とし、クラウドAPI（`cloud/data.mjs`）は既定で検証用の架空SVG以外は返さない。許可済みの画像を有効化する場合は下記の専用APIを使う。`scripts/check-cloud.mjs` でクラウド配布物に画像ファイルや禁止文字列が含まれないことを毎回検査する。
- **ローカル表示の制限**: ローカルのレガシー開発モード（`npm run dev:legacy`）に限り、`127.0.0.1` / `localhost` からの同一オリジン `GET` 要求のみ `Cross-Origin-Resource-Policy: same-origin` 付きでサムネイルを返す。手持ち画面ではローカル画像表示のオン/オフを切り替えられる。
- **画像なしでの識別とクラウド配信の前提**: クラウド版・画像欠損時・画像非表示時は、レアリティ・タイプ色・プラン・短縮ID・主要効果タグと、同名／類似名候補の明示バッジで識別する。本人限定の Cloud Storage への画像登録は、出典ごとの利用条件と権利面の確認をユーザーが完了してから行う。

### 本人限定画像の利用記録（#47）

2027年1月1日にリポジトリ外の `gakumas-personal/README.md`（確認日2026年12月27日）、`sources.json`、画像ファイルのIDとバイト数を照合した。「個人端末での利用に限る」という記録だけでは次の用途の許可を確認できない。全件を登録対象外とする。

|出典|内訳|クラウド保管|認証後の本人表示|機械照合|
|---|---|---|---|---|
|Aster-gkms / gakumasu-supportcard-comparison|サポカ220 WebP|未確認|未確認|未確認|
|gakumas-tools / gk-img|Pアイドル164 WebP|未確認|未確認|未確認|
|学マス徹底攻略|サポカ2 JPEG、Pアイドル3 PNG|未確認|未確認|未確認|

#### 許可確認後の登録と削除

- 許可記録はリポジトリ外のJSONにIDをキーとして保管する。値は対象版 `revision`、出典台帳と同一の `url`、ファイルの `sha256`、確認日と許諾根拠を記した `evidence`、用途ごとの真偽値 `storage`・`display`・`match`。保管と該当用途の両方が明示的に true の場合に限る。WebP・JPEG のみ対応し PNG は除外する。
- `node scripts/private-images.mjs display <許可記録>` と `node scripts/private-images.mjs match <許可記録>` を別々に試行する。対象版・件数・バケット・マニフェストの SHA-256 を確認する。実登録は許可確認後に専用の非公開バケット名を `PRIVATE_IMAGE_BUCKET` に設定し、同じコマンドに `--apply <確認したSHA-256>` を付ける。実行主体は登録専用とする。バケットの公開アクセス防止と均一なアクセス制御を検査し、[世代条件付き登録](https://cloud.google.com/storage/docs/json_api/v1/objects/insert)で未登録のオブジェクトだけを追加する。
- オブジェクト名は `用途/マスター版/ID/SHA-256`。IDとハッシュだけを含む索引を最後に保存する。通常の除外は許可記録から削除して新版の索引を作り、復帰は全件の許可が有効な旧索引に戻す。許可撤回時は配信停止後、対象の両用途のオブジェクトと古い索引を保管ポリシーに従い削除する。旧世代・ソフト削除・既存リビジョンも確認し、撤回分は復帰させない。
- [公開アクセス防止](https://cloud.google.com/storage/docs/public-access-prevention)を強制し、継承を含むIAM設定を点検する。本人アカウントにもバケットの直接参照権限を与えない。APIとワーカーの実行アカウントを分離し、[権限](https://cloud.google.com/storage/docs/access-control/iam-roles)は `storage.objects.get` だけのカスタムロールに限定する。IAM条件はAPI用に `resource.name.startsWith("projects/_/buckets/BUCKET/objects/display/REVISION/")`、ワーカー用に同じ形式の `match/REVISION/` を指定し、一覧・更新・別用途の読取を許可しない。
- 本番設定は別の設定変更PRから GitHub Actions の deploy.yml を通す。API のみ `DISPLAY_MANIFEST_SHA256` と `PRIVATE_IMAGE_BUCKET` を設定する。照合側は #49 で `imageReader(auth,bucket,revision,"match",hash)` を使う。ワーカーに表示用設定を渡さない。
- 実機確認ではPCとスマホで手持ち・結果・アイドルの表示、欠損時のバッジと順位、別アカウントと未認証時の拒否、バケット直アクセス拒否、ログアウト後の戻る操作・キャッシュ・JSONへの非混入を確認する。現状は模擬応答のみで、権限付与・実登録・実機確認は未実施。

### 旧版バックアップに対応するマスターの登録

旧版の手持ちJSONを読み込めるようにする場合、登録前にリポジトリ外で対応表を作る。次は形式例で、版には実際の40桁の版IDを指定する。

```json
{"fromVersion":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","toVersion":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","aliases":{"old-card":"new-card"}}
```

`node scripts/cloud-personal.mjs --migration <対応表>` で移行元・移行先・件数・検証値を照合する。変更のないIDは省略し、ID変更がない版間では空のオブジェクトを指定する。登録時は通常の `--apply <確認したSHA-256>` の後に同じ `--migration <対応表>` を付ける。登録済みの版には追加・上書きできない。

「保存と復元」で受け付けるのは現行版と明示した移行元の版。旧版の攻略情報は自動適用しない。手持ち・育成状態・編成条件の差分を確認してから復元し、同期は初回差分の確認後に再開する。未知IDや変換先の重複は元データを保持して解決する。

# H.I.F「攻略情報を更新」の初期設定（Google 検索グラウンディング）

**既定は外部AI無効、予算0円。** 今回の実装検証は模擬応答によるもので、実際の API、課金、本番データには接続しない。PR の配信だけで外部APIは有効にならない。

## 方針（#44）

- 「攻略情報を更新」は Gemini API の Google 検索グラウンディング（`google_search`）一本に絞り、`GEMINI_API_KEY` のみで動作させる。`BRAVE_SEARCH_API_KEY`・`YOUTUBE_API_KEY`・`AUTO_SEARCH_YEN` は不要。
- 1回の操作につき「選抜安定」「本戦高評価」の2目標それぞれ1回（計2回）呼び出し、検索から攻略候補の抽出までを一貫して行う。
- 既存の登録URL向け手動更新（「選択して更新」・再試行・YouTube動画 / URL Context 解析、`AI_ALLOWED_HOSTS` 制限付き）と手入力メモ機能はそのまま維持し、累積予算台帳（`analysisBudgets/gemini`）を共有する。
- YouTube 動画の映像・音声そのものの自動検索・解析は対象外とし、実運用後に必要に応じて別 Issue で検討する。

## 有効化前の確認

- #8 でグラウンディング実接続の精度・出典ドメイン検証・検索サジェスト表示・時間・最大費用を確認し、モデル・単価・トークン上限・累積予算上限を決定する。上限未決定の間は `AI_ENABLED` と `AUTO_ENABLED` を無効、`AI_BUDGET_YEN=0` のままにする。
- [Google 検索グラウンディングの利用条件](https://ai.google.dev/gemini-api/terms#grounding-with-google-search)を確認する。検索結果の7日キャッシュや複数回にわたる検索結果URL一覧の長期蓄積は行わず、直近の操作結果（出典・`searchEntryPoint.renderedContent` の無改変表示）と採用・配信された攻略ルール版のみを保持する。
- 本番イメージの配信は既存の GitHub Actions（`.github/workflows/deploy.yml`）のみで行う。個人用マスターの版とハッシュは画面・ワーカーで合わせる。サンプルは検索対象外。

## 本番有効化手順（設定）

API（`planner`）と非公開ワーカー（`planner-analysis`）で共通（非機密）の有効化条件、マスター、モデル、単価・上限・予算を合わせる。API は受付時に非機密設定と検索2回分の予算残額を確認する。ワーカーは `GEMINI_API_KEY` も含めて再検査し、不足時は外部呼び出し前に終了する。

### 共通（非機密：`planner`・`planner-analysis` 両方）

| 設定 | 用途 |
| --- | --- |
| `AI_ENABLED=1`, `AUTO_ENABLED=1`, `AUTO_RIGHTS_CONFIRMED=1` | 利用条件を確認した後の明示的な有効化 |
| `AUTO_MASTER_VERSION` | 許可した個人用マスターの40桁の版。版の切替後は隔離状態を確認し、許可版を更新するまで実行しない |
| `AI_MODEL`, `AI_BUDGET_YEN` | 使用する Gemini モデルと、グラウンディングおよび手動解析を合算した累積上限（正の整数円、または明示的な `unlimited`）。日次リセットなし |
| `AI_INPUT_YEN_PER_MILLION`, `AI_OUTPUT_YEN_PER_MILLION` | 100万トークンあたりの入力・出力単価上限（円・正の整数） |
| `AI_MAX_INPUT_TOKENS`, `AI_MAX_OUTPUT_TOKENS`, `AI_TOOL_YEN` | 既定の入力・出力トークン上限とツール固定費上限（円・0以上の整数）。手動 URL Context を使う場合、`AI_MAX_INPUT_TOKENS` はモデル入力上限以上に設定する |
| `AUTO_MAX_INPUT_TOKENS`, `AUTO_MAX_OUTPUT_TOKENS`, `AUTO_GROUNDING_YEN` | （任意）グラウンディング専用の入力・出力トークン上限と1回あたりの検索グラウンディング単価上限（円）。未指定時はそれぞれ `AI_MAX_INPUT_TOKENS`・`AI_MAX_OUTPUT_TOKENS`・`AI_TOOL_YEN` を使用。URL Context 用の100万トークン上限と分離して現実的な上限を予約できる |

※ 登録URL向け手動更新（URL Context / YouTube）も併用する場合は、既存の `AI_ALLOWED_HOSTS`（許可ホストのカンマ区切り）も設定する。「攻略情報を更新」単独の開始条件には含めない。

### API 側（`planner`）

| 設定 | 用途 |
| --- | --- |
| `ANALYSIS_QUEUE`, `ANALYSIS_URL`, `ANALYSIS_CALLER` | 既存の Cloud Tasks キューの完全名、非公開ワーカーの URL、呼び出し用サービスアカウント |

### ワーカー側（`planner-analysis`）

| 設定 | 用途 |
| --- | --- |
| `GEMINI_API_KEY` | Secret Manager 等からワーカーのみに渡す秘密情報。画面・リポジトリに配置しない |
| `ANALYSIS_QUEUE_NAME`, `ANALYSIS_INVOKER`, `ANALYSIS_AUDIENCE` | ワーカーで照合するキュー名、呼び出し用サービスアカウント、OIDC の audience（ワーカーの URL） |

## 旧設定・旧ジョブがある場合

1. 旧実装の環境変数 `BRAVE_SEARCH_API_KEY`、`YOUTUBE_API_KEY`、`AUTO_SEARCH_YEN` は不要になるため、移行確認後に撤去する。
2. 旧 Cloud Scheduler ジョブ（`/scheduled` 宛て）や `AUTO_JOB`、`AUTO_INVOKER` が残っている場合は停止・削除する。共有の Cloud Tasks キュー、呼び出し用アカウントとその起動権限は残す。
3. 過去の停止状態は次の受付を妨げない。復帰・適用解除による除外条件、要求受付表（`refreshRequests`）、累積費用の台帳（`analysisBudgets/gemini`）は初期化しない。

## 実行と障害対応

本人認証済みの `POST /api/knowledge/refresh` だけが更新を受け付ける。マスターごとに要求IDと実行IDを記録し、実行中の操作は同じ実行にまとめる。実行記録（`automaticRuns`）は直近1回分のみ保持し、次回受付時に前回分を削除する（重複防止用の `refreshRequests` 対応表は保持する）。Cloud Tasks は既存の IAM・OIDC 認証付き `/analysis` に識別子だけを渡す。ワーカーのリクエスト期限は更新タスクの20分に合わせる。

各目標の呼び出し前にモデル情報と `countTokens` を確認し、手動解析と共通の台帳で費用を予約する。課金不明（タイムアウト・5xx等）の呼び出しは自動再送しない。HTTP 402 のみ予約を解除し、解除を確認できない場合は保守的に予約額を残す。最終的な予約残高は Firestore の `analysisBudgets/gemini` の `reservedYen` で確認する。

API障害・検索サジェスト欠落/不正・途中の予算不足・残高不足・課金不明では途中結果を配信せず有効版を維持する。受付後20分を過ぎた未完了の実行は状態確認または次の受付時に中断扱いとし、遅延配送で再実行しない。端末への反映だけが失敗した場合は再検索不要で、接続復帰後に配信版の取得と保存を再試行する。旧版への復帰は進行中の更新を無効にする。詳細は[ボタンからの検索と自動採用](specification.md#ボタンからの検索と自動採用4244)を参照。

## ローカル検証

`npm test` および `npm run test:cloud` は非公開ワーカー、Google 検索グラウンディングの模擬応答、検索サジェストの検証、Firestore の模擬トランザクション、配信 API と編成計算を通して確認する。実際の有効化には #8 での実測と利用条件確認が別途必要。

### 累積上限の切替と利用量の照合（#53・#8）

1. #8 の実接続前に「攻略情報」で累積予約額を控え、受付を停止して処理中のジョブの完了を待つ。両サービスの環境設定を GitHub Actions のリリース手順で合わせる。正の整数（例 `AI_BUDGET_YEN=100`）は有限、完全一致の `AI_BUDGET_YEN=unlimited` だけが累積上限なし。未設定・0・不正値では外部解析を有効にできない。
2. モデル・単価・トークン上限・対象ホスト・利用条件を確認し、手動解析には `AI_ENABLED=1` を設定する。自動検索の有効化は別途判断する。両サービスの版と画面の設定表示を照合する。受付時とワーカーの予算が違う未処理分は設定変更として停止する。既に実行中の旧ワーカーは旧設定で継続しうる。
3. 1件だけ実行し、予約額と [Gemini の usageMetadata](https://ai.google.dev/api/generate-content) の入力（ツールを含む）・出力（思考を含む）、設定単価とツール費による換算額、事業者の請求を別々に照合する。単価換算は請求額を保証しない。過去に記録がない利用量は合計に含まれない。HTTP 402 の生成拒否だけ予約解除し、429・タイムアウト・請求不明では予約を維持する。請求不明は再送しない。
4. 切り戻し時も受付停止・完了確認後に両サービスを有限額に戻す。台帳は削除しない。累積予約額が上限以上なら新規生成は停止する。緊急停止には両方で `AI_ENABLED=0` と `AUTO_ENABLED=0` を使う。

`analysisBudgets/gemini` と配下の予約に集計する。#50・#51 の呼び出し側は予約キーごとに `ledger.record(key, usage)` で実測した `tavilyCredits`、`youtubeQuota`、明示された `freeTierExceeded` を渡す。無料枠超過の累積表示は過去に超過した記録を示す。確認できた請求だけ同じキーで `confirmedYen` を追記する。未確認の請求を0円にしない。各値は同じキーで再送しても加算されず、異なる値への上書きは拒否される。これらの検索API接続と請求明細の自動取込は未実装。

現在の `.github/workflows/deploy.yml` はイメージのみ更新し、既存の環境設定を維持する。設定を切り替える場合は別の設定変更PRで、同ファイルの両サービス共通の `gcloud run services update` に `--update-env-vars=AI_BUDGET_YEN=unlimited` を追加する。有限額に戻す場合は同じ引数を `--update-env-vars=AI_BUDGET_YEN=100` などに置き換える。引数の削除だけでは以前の値に戻らない。停止も同様に `--update-env-vars=AI_ENABLED=0,AUTO_ENABLED=0` を使う。各段階で main の Actions 完了後に両サービスのイメージと設定値を確認する。秘密鍵はPRに記載しない。

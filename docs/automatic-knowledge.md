# H.I.F 定期更新の初期設定

**既定は停止、予算0円。** #8 の実測は未完了。今回の検証は模擬応答によるもので、実際の API、課金、Scheduler、本番データには接続しない。通常の PR 配信で定期処理は有効にならない。

## 有効化前の確認

- #8 で記事・動画それぞれの取得、カード名と条件、出典位置、原著者・転載判定、時間、最大費用を実測する。試験に通ったモデル・単価と累積上限を設定する。上限未決定の間は `AI_ENABLED` と `AUTO_ENABLED` を無効、`AI_BUDGET_YEN=0` のままにする。
- [Brave の保存権](https://brave.com/search/api/)、記事提供者の条件、[YouTube の開発者ポリシー](https://developers.google.com/youtube/terms/developer-policies/)を確認する。検索、GeminiへのURL送信、リンクと要約の版保存、履歴の保持を許可された範囲でのみ使用する。期限付きデータの更新・削除など契約条件を満たせない場合は有効化しない。
- 本番イメージの配信は既存の GitHub Actions のみで行う。個人用マスターの版とハッシュは画面・ワーカーで合わせる。サンプルは定期処理の対象外。

## 非公開ワーカーの設定

| 設定 | 用途 |
| --- | --- |
| `AUTO_ENABLED=1`, `AUTO_RIGHTS_CONFIRMED=1` | 利用条件を確認した後の明示的な有効化 |
| `AUTO_MASTER_VERSION` | 許可した個人用マスターの40桁の版。版の切替後は停止・隔離状態を確認し、許可版を更新するまで実行しない |
| `AUTO_JOB`, `AUTO_INVOKER` | Scheduler ジョブの完全名（`projects/…/locations/…/jobs/…`）と専用サービスアカウントのメールアドレス |
| `ANALYSIS_AUDIENCE` | 既存の非公開 Cloud Run サービスの URL。OIDC の audience と一致させる |
| `BRAVE_SEARCH_API_KEY`, `YOUTUBE_API_KEY`, `GEMINI_API_KEY` | ワーカーのみに渡す秘密情報。画面・リポジトリに配置しない |
| `AI_ALLOWED_HOSTS` | 許可した記事のホストと `www.youtube.com` をカンマ区切りで完全指定 |
| `AUTO_SEARCH_YEN` | 両検索サービスの1リクエストあたりの最大費用を切り上げた正の整数。無料枠でも1円以上予約 |
| `AI_ENABLED=1`, `AI_MODEL`, `AI_BUDGET_YEN` | Gemini の有効化、モデル、検索と手動・自動解析を合算した累積上限（円）。日次リセットなし |
| `AI_INPUT_YEN_PER_MILLION`, `AI_OUTPUT_YEN_PER_MILLION`, `AI_TOOL_YEN`, `AI_MAX_INPUT_TOKENS`, `AI_MAX_OUTPUT_TOKENS` | 既存の解析費用の上限見積もり。記事の入力はモデル上限まで確保する |

[Cloud Scheduler の HTTP ターゲット](https://docs.cloud.google.com/scheduler/docs/creating) を毎日正午（`0 12 * * *`、Asia/Tokyo）、非公開ワーカーの `/scheduled` への POST、再試行0回、期限20分に設定する。ワーカーのリクエスト期限も合わせる。専用アカウントに対象ワーカーの起動権限を付け、[OIDC 認証](https://docs.cloud.google.com/scheduler/docs/http-target-auth)を使う。キュー用アカウントとは分ける。本文や画面操作は不要。予定時刻から1時間を超えた配送は拒否する。

## 障害と停止

UTCの日番号ごとにマスター単位で実行権を取得する。1回に検索2回、解析最大6件。検索と生成の前に共有台帳で費用を予約し、タイムアウトや課金不明時も同じジョブでは再送しない。画面の金額は実費ではなく予約額で、プロセス中断時には集計未完了の場合がある。最終的な予約残高は Firestore の `analysisBudgets/gemini` の `reservedYen` で確認する。上限変更前に請求額と照合し、重複防止用の予約履歴を削除しない。

検索失敗・結果なし・予算不足・残高不足・課金不明では既存版で計算を続ける。次の定期実行は承認不要。停止や旧版への復帰は「攻略情報」から行う。実行済みリクエストの課金は取り消せない。[採用基準と手動修正](specification.md#定期検索と自動採用39)を参照。

## ローカル検証

`npm run test:cloud` は非公開ワーカー、検索と Gemini の模擬応答、Firestore の模擬トランザクション、配信 API と編成計算を通して確認する。実際の有効化には #8 での実測と権利確認が別途必要。

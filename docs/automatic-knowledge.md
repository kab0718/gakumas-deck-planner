# H.I.F「攻略情報を更新」の設定（#46）

既定では検索・外部解析とも無効。登録 URL がなくても、本人が更新ボタンを押した時だけ Cloud Tasks 経由で記事、動画の順に検索する。定期実行と Google 検索グラウンディングは使用しない。個別 URL の更新と手入力は引き続き利用できる。

## 有効化前の確認

1. [記事の利用条件と取得上限](article-discovery.md)、[動画の許可範囲と割当](youtube-discovery.md)、[照合素材の扱い](card-match.md) を確認する。検索、解析、要約の保存をそれぞれ許可された範囲に限る。通信・費用のテストは模擬応答を使っており、実接続の精度と請求は #8 で別途確認する。
2. 旧ワーカーの受付を止め、実行中の処理を完了させる。旧 Google 検索の権利確認フラグだけでは新経路を開始できない。グラウンディング専用の費用設定は不要。旧版・手動ルール・復帰と解除の履歴・累積台帳は維持する。
3. 配信は GitHub Actions の `.github/workflows/deploy.yml` 経由で行う。今回の変更だけでワーカーに秘密情報は渡らない。

## API とワーカーの共通設定

- `AI_ENABLED=1`、`AUTO_ENABLED=1`、`AUTO_RIGHTS_CONFIRMED=1` と、対象ごとの `ARTICLE_RIGHTS_CONFIRMED=1`、`YOUTUBE_RIGHTS_CONFIRMED=1` を確認済みの範囲だけ設定する。少なくとも片方が必要。
- `AUTO_MASTER_VERSION` は本人用マスターの40桁の版。両サービスで版とハッシュを合わせる。
- `AI_MODEL`、`AI_BUDGET_YEN`、`AI_INPUT_YEN_PER_MILLION`、`AI_OUTPUT_YEN_PER_MILLION`、`AI_MAX_INPUT_TOKENS`、`AI_MAX_OUTPUT_TOKENS` を設定する。自動解析のみ `AUTO_MAX_INPUT_TOKENS` と `AUTO_MAX_OUTPUT_TOKENS` で上書きできる。手動 URL 解析は別途 `AI_TOOL_YEN` と `AI_ALLOWED_HOSTS` が必要。
- API に `ANALYSIS_QUEUE`、`ANALYSIS_URL`、`ANALYSIS_CALLER`、ワーカーに `ANALYSIS_QUEUE_NAME`、`ANALYSIS_INVOKER`、`ANALYSIS_AUDIENCE` を指定する。

## ワーカーだけに渡す設定

解析用の `GEMINI_API_KEY`、記事用の `TAVILY_API_KEY`、動画用の `YOUTUBE_API_KEY` は Secret Manager で管理する。記事は `TAVILY_MAX_CREDITS` と `TAVILY_CREDIT_YEN`、動画は `YOUTUBE_MAX_CALLS=3` と許可済みの `YOUTUBE_ANALYSIS_IDS` を指定する。

`VIDEO_MATCHES_JSON` は、許可済み映像から #49 で事前に作った照合結果を渡す非公開の設定。ルートに `revision` と `videos` を置き、`videos` は動画 ID をキー、対応する `matchCards` の結果配列を値とする。フレームや画像は含めない。同一版・同一動画の照合結果がなければ動画の解析は保留する。映像取得や文脈ラベルの自動生成は行わない。

## 実行と障害対応

本人認証済みの `POST /api/knowledge/refresh` だけが更新を受け付ける。マスターごとに要求IDと実行IDを記録し、実行中の操作は同じ実行にまとめる。実行記録（`automaticRuns`）は直近1回分のみ保持し、次回受付時に前回分を削除する（重複防止用の `refreshRequests` 対応表は保持する）。Cloud Tasks は既存の IAM・OIDC 認証付き `/analysis` に識別子だけを渡す。ワーカーのリクエスト期限は更新タスクの20分に合わせる。

各解析の呼び出し前にモデル情報と `countTokens` を確認し、手動解析と共通の台帳で費用を予約する。課金不明（タイムアウト・5xx等）の呼び出しは自動再送しない。Gemini 生成の HTTP 402 のみ予約を解除し、解除を確認できない場合は保守的に予約額を残す。最終的な予約残高は Firestore の `analysisBudgets/gemini` の `reservedYen` で確認する。

両方の検索失敗時は有効版と再照合用キャッシュを維持する。片方に障害があっても確認できた根拠は判定し、取得失敗だけでは失効させない。受付後20分を過ぎた未完了の実行は状態確認または次の受付時に中断扱いとし、遅延配送で再実行しない。端末への反映だけが失敗した場合は再検索不要で、接続復帰後に配信版の取得と保存を再試行する。旧版への復帰は進行中の更新を無効にする。詳細は[ボタンからの検索と自動採用](specification.md)を参照。

## ローカル検証

`npm test` および `npm run test:cloud` は非公開ワーカー、記事・動画の模擬応答、重複排除と失効判定、Firestore の模擬トランザクション、配信 API と編成計算を通して確認する。実際の有効化には #8 での実測と利用条件確認が別途必要。

### 累積上限の切替と利用量の照合（#53・#8）

1. #8 の実接続前に「攻略情報」で累積予約額を控え、受付を停止して処理中のジョブの完了を待つ。両サービスの環境設定を GitHub Actions のリリース手順で合わせる。正の整数（例 `AI_BUDGET_YEN=100`）は有限、完全一致の `AI_BUDGET_YEN=unlimited` だけが累積上限なし。未設定・0・不正値では外部解析を有効にできない。
2. モデル・単価・トークン上限・対象ホスト・利用条件を確認し、手動解析には `AI_ENABLED=1` を設定する。自動検索の有効化は別途判断する。両サービスの版と画面の設定表示を照合する。受付時とワーカーの予算が違う未処理分は設定変更として停止する。既に実行中の旧ワーカーは旧設定で継続しうる。
3. 1件だけ実行し、予約額と [Gemini の usageMetadata](https://ai.google.dev/api/generate-content) の入力（ツールを含む）・出力（思考を含む）、設定単価とツール費による換算額、事業者の請求を別々に照合する。単価換算は請求額を保証しない。過去に記録がない利用量は合計に含まれない。HTTP 402 の生成拒否だけ予約解除し、429・タイムアウト・請求不明では予約を維持する。請求不明は再送しない。
4. 切り戻し時も受付停止・完了確認後に両サービスを有限額に戻す。台帳は削除しない。累積予約額が上限以上なら新規生成は停止する。緊急停止には両方で `AI_ENABLED=0` と `AUTO_ENABLED=0` を使う。

`analysisBudgets/gemini` と配下の予約に集計する。#50・#51 の呼び出し側は予約キーごとに `ledger.record(key, usage)` で実測した `tavilyCredits`、`youtubeQuota`、明示された `freeTierExceeded` を渡す。無料枠超過の累積表示は過去に超過した記録を示す。確認できた請求だけ同じキーで `confirmedYen` を追記する。未確認の請求を0円にしない。各値は同じキーで再送しても加算されず、異なる値への上書きは拒否される。請求明細の自動取込は未実装。

現在の `.github/workflows/deploy.yml` は検索用の環境設定を変更しない。設定を切り替える場合は別の設定変更PRで、同ファイルの両サービス共通の `gcloud run services update` に `--update-env-vars=AI_BUDGET_YEN=unlimited` を追加する。有限額に戻す場合は同じ引数を `--update-env-vars=AI_BUDGET_YEN=100` などに置き換える。引数の削除だけでは以前の値に戻らない。停止も同様に `--update-env-vars=AI_ENABLED=0,AUTO_ENABLED=0` を使う。各段階で main の Actions 完了後に両サービスのイメージと設定値を確認する。秘密鍵はPRに記載しない。

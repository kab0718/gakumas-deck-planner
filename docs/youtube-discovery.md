# H.I.F 動画の検索と照合（#51）

非公開ワーカーの `cloud/videos.mjs` が提供する検索・照合処理。呼び出し元、Cloud Tasks、共通の課金台帳、編成への反映は #52 で接続する。このモジュール単独では外部 API を起動しない。

## 利用条件と有効化

1. [YouTube API 開発者ポリシー III.E](https://developers.google.com/youtube/terms/developer-policies) と [Gemini API の利用条件](https://ai.google.dev/gemini-api/terms) を読み、検索、メタデータ処理、解析、派生した要約の保存の各用途について権利と契約を確認する。公開状態だけで解析可能とは判断しない。未確認なら無効のままにする。
2. Google Cloud で YouTube Data API を有効にし、その API 専用に制限した新しいキーを Secret Manager に登録する。ワーカーのサービスアカウントに当該シークレットの読み取りのみを付与し、GitHub Actions のワーカー更新時に `--update-secrets=YOUTUBE_API_KEY=<シークレット名>:<版>` で渡す。Gemini は別の `GEMINI_API_KEY` と [共通の予算・停止設定](automatic-knowledge.md) を使う。キー、許可リスト、照合素材は Git や公開ビルドに含めない。
3. ワーカーで `YOUTUBE_RIGHTS_CONFIRMED=1`、`YOUTUBE_MAX_CALLS=3` を明示する。検索はチャンネル登録不要。解析を許可できる動画だけを `YOUTUBE_ANALYSIS_IDS` に11文字の動画IDでカンマ区切り、最大30件指定する。未指定では検索と分類まで。停止時は確認フラグを外す。個別許諾を撤回するときはリストからIDを除いて再更新し、必要な削除対象は旧版・端末の保存分も確認する。
4. #49 の `matchCards` に許可済み素材を渡して得た結果を、同一マスター・動画IDに限り `matchesFor({id,url})` で参照させる。映像を取得する機能はここに含めない。API から動画や字幕をダウンロードせず、検索結果の原文・タイトル・チャンネル名は保存しない。非認証 API データの保存は最長30日で更新または削除が必要なため、タイトル・概要欄・公開状態を毎回取得し、操作後は破棄する。キャッシュは設定済みの動画IDと次回の処理順だけ。投稿者の識別用ハッシュは同一実行内の出典集約に限定する。

## 検証と制約

- [割当表](https://developers.google.com/youtube/data/determine_quota_cost) に従い、関連度順・新着順の検索は各1回、詳細照会は最大1回。検索と詳細は別枠で、`usage.youtubeQuota` は試行回数の合計。個別に `diagnostics.searchCalls`、`videoCalls` を確認する。日次残量は Cloud Console と照合する。削除・非公開・対象外・訂正は `removedUrls` で通知する。割当超過・429・通信障害では自動再送しない。
- [Gemini の公開 YouTube URL 入力](https://ai.google.dev/gemini-api/docs/video-understanding) と [GenerateContent の動画区間](https://ai.google.dev/api/generate-content) を使用する。認識済み映像がある場合だけ `analyze({prompt,parts})` を呼ぶ。呼び出し元で countTokens と生成結果の VIDEO トークン、予算予約を検査する。1操作で生成は最大2回。不鮮明な箇所の再解析は指定時刻の前3秒・後4秒、4fps、別予約で行う。
- 解説の整数秒から次の秒の直前までのフレーム（小数秒を保持）で、画面中心座標（各軸の許容差0.035）・文脈・助っ人表示が一致する1件だけを候補にする。理由、必要Lv、投稿者PLv、最低PLv、メモリーレンタル条件を分ける。縛りを表せない場合、未所持例、イベント限定、矛盾、曖昧な照合は保留する。画像の一致度と次点差は精度の実測値ではない。
- `npm run test:cloud` で模擬応答を検証する。#8 の実接続では動画ごとに経過時間（`diagnostics.elapsedMs` は検索を含む操作単位）、正解ラベルに対する一致数・誤認数・保留数、台帳の実測入出力トークン、予約額、通常価格換算額、請求書で確認した実額を分けて記録する。未確認の実額は空欄とする。実動画での精度、費用、本番キーの設定は未検証。

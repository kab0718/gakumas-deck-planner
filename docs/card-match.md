# 許可済み映像のサポカ照合（#49）

## 入力と利用範囲

`cloud/card-match.mjs` は解析ワーカー用。動画の取得や API の有効化は行わない。映像の機械処理が許可され、該当区間の画素が利用できる場合だけ呼び出す。公開 URL や動画の説明文だけで許可を推定しない。フレーム、見本画像、認証情報はログ・Git・バックアップ・公開物に残さない。

- [画像台帳と権限](master-data-sources.md)に従い、ワーカー側だけに `PRIVATE_IMAGE_BUCKET` と照合用 `MATCH_MANIFEST_SHA256` を渡す。`matchReader(auth, revision)` は #47 の `match` 用途に限定し、同じ版の `cards` に含まれる ID だけを照合する。画像取得・検証失敗時は比較候補を減らして続行せず保留。
- `frames` は各要素が `{seconds,width,height,data}` の配列。秒数は動画先頭からの値、data は RGB 3 チャンネルの Uint8Array。1回最大24枚、1枚最大4096²画素。対象区間を短く分け、同一画面の異なる時刻を複数含める。JPEG/WebP のデコードには `decodeImage({bytes})` を利用可能。
- `labelReader(templates)` は版と画面様式に合わせて別途許可を確認した見本を使う。各要素は `{field,value,region,image}`。field は level / limitBreak / rental、value は数値または真偽値、region は絵柄左上を原点に幅・高さで割った [左,上,幅,高さ]、image はその表示全体の RGB 見本。異なる値の見本に同時一致する場合や未提供の項目は不明。画像の文字を外部に送信しない。
- #51 側の説明と同じ時刻・位置で結び付けられる場合だけ context を付ける。used は使用中、recommended は推薦、alternative は代替、unowned は未所持、forbidden は禁止。未確認は unknown。絵柄一致だけで推薦と扱わない。

```js
const read = labelReader(templates);
const results = await matchCards({
  allowed, frames, cards, reader: matchReader(auth, revision),
  readLabels(frame, box) {
    return {...read(frame, box), context: contextAt(frame.seconds, box)};
  },
});
```

## 判定と限界

長辺384画素以内に縮小し、各マスターの縦横比で幅24画素から全画面を探索する。外周・下部を除外し、鮮やかな赤を中間輝度に置換。5×5の明度分布で候補を絞り、10×10で位置・大きさを再調整する。小さな絵柄、切り抜きや大きな重なり、動きの速い画面では見逃し得る。

3秒以内の重なる枠で時刻の違う2枚以上の一致を要求。相関0.95以上、次点との差0.05以上は #49 の仮値。別投稿者での検証が済むまで本番の自動採用は有効化しない。各結果の seconds、box（元画素の [左,上,幅,高さ]）、center（0〜1の中心座標）、score、margin は先頭の検出を示す。保留時は id が null で reason に理由が入る。Lv、凸、助っ人、文脈は各々2回以上一致した値だけを返し、上限に矛盾するLvと凸はともに不明にする。

## 未使用サンプルの検証

`node --test cloud/card-match.test.mjs` は合成図形のみ。実写の精度を示すものではない。別投稿者の許可済みサンプルは未入手。

1. 閾値設定に使った2動画と投稿者が異なる素材を、ゲーム画面・スライド・縦動画に分ける。別の人が枠、時刻、ID、各表示と文脈を目視し、未知カードには id を null と記録する。
2. リポジトリ外で区間ごとに `{expected,results}` を作り、配列にまとめる。expected は正解枠の配列、results は上記の照合結果。各正解に seconds、box、id と判別可能な項目だけを記録する。
3. `node scripts/evaluate-card-match.mjs /path/to/private/annotations.json` で集計する。時刻差1秒以内かつ枠の交差面積÷和集合面積0.5以上を一対一で対応付ける。検出率は対応枠数÷正解枠数、誤採用率は余計な採用を含めた誤ID数÷全採用数、保留率は未検出・ID保留枠数÷正解枠数。項目ごとに正解データ数、回答数、正答数、回答中の精度を示す。分母0は null。

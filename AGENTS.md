# 本番リリース

- 本番への配信・再配信・切り戻しは必ず GitHub Actions の `.github/workflows/deploy.yml` 経由で行う。ローカルから本番用のビルドを送信したり、Cloud Run の本番サービスを更新したりしない。
- 変更は作業ブランチから PR にする。PR 作成の依頼だけではマージしない。
- リリース時は `main` の Actions で `planner-analysis` と `planner` が同じイメージに更新されたことを確認する。

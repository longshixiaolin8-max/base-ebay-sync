---
name: ship-pr
description: Runs every local check for a pull request in this repo, waits for CI, squash-merges it and verifies the production deploy. Use when a draft PR from this session's claude/ branch is ready to go live, or with --check-only to run just the local checks. Merging needs the user's standing or explicit permission.
---

# PR を確認して本番に入れる

main に入ると本番に自動で反映される。**マージしてよいのは、利用者が自動マージを認めている作業か、「マージして」と言われた PR だけ。** どちらでもなければ `--check-only` で止める。

1. コミットしてプッシュし、下書きの PR を作る。作業ツリーに変更を残さない。
2. 裏で動かす(約10分。`timeout` は 2400000):
   ```bash
   bash .claude/skills/ship-pr/scripts/ship.sh <PR番号> <HEADのSHA>
   ```
3. `local checks ok` が出るまで、作業ツリーとブランチを変えない。出たあとは次の作業を始めてよい。
4. 最後に **マージ後のコミット**の `deploy completed:success` と `live and verified` が出たことを見てから「本番に反映した」と報告する。`no deploy` で終わったら、本番で動く部分は変わっていない。

スクリプトは次のとき、マージせずに終わる:
- DB の構造変更、料金・Stripe、依存関係、CI や Workers の設定が差分に入っている(`guarded files`)。利用者がその変更を名指しで認めたときだけ `ALLOW_GUARDED=1` を付ける
- 確認・CI・1つ前の反映のどれかが成功していない

反映に失敗したら、`git revert` の PR を作って同じ手順で入れる。強制プッシュはしない。

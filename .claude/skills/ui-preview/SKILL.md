---
name: ui-preview
description: Opens the admin screens of this repo locally in a real browser with fake data and takes phone and desktop screenshots, without touching production, BASE or eBay. Use after changing anything under apps/admin, before saying a screen works, or to reproduce a screen problem the user reports.
---

# 画面を手元で確かめる

型と試験が通っても、二重に描かれる・押しても動かない・スマホではみ出す、は見つからない。画面を変えたら必ず開いて押す。

1. 起動: `bash .claude/skills/ui-preview/scripts/start.sh`(偽のログイン用サーバーと `next dev`)
2. 見たい画面の台本を、リポジトリの外(スクラッチパッド)に `.cjs` で書く。例:
   ```js
   const { preview } = require("/absolute/path/to/.claude/skills/ui-preview/scripts/preview.cjs");
   preview({
     path: "/products/detail/?id=p0",
     out: __dirname + "/shots",
     waitFor: ".product-edit", // この部品が出るまで待つ(省略可)
     // GET の答え。キーは URL の終わり。値は JSON か (request) => JSON
     get: { "/admin/products/p0": { product: { id: "p0", title: "見本" }, listings: [], draft: null } },
     run: async ({ page, shot, sent }) => {
       await page.getByRole("button", { name: "編集する" }).tap();
       await shot("edit");
       console.log(sent); // 保存ボタンが送ろうとした中身
     },
   });
   ```
   答えの形は、その画面が呼ぶ `services/lambdas/admin-api/src` の処理と試験で確かめる。
3. 実行: `timeout 100 node <台本>.cjs`。`warn` の行(画面のエラー、同じ `key`、答えのない GET、横はみ出し、`squeezed` = 文字が縦に並ぶ、`moves sideways` = 横に動かす表)が無いことを確かめ、**撮った写真を実際に見る**。
4. 終了: `bash .claude/skills/ui-preview/scripts/stop.sh`

- 狭いスマホは `PHONE_WIDTH=360` を付けて実行する。
- 書き込みは台本の中ですべて止まり、`sent` に残るだけ。本番の URL を開かない。
- `ship-pr` の手元の確認と同時に動かさない(`.next` を取り合う)。
- 確かめたのは見本のデータでの動き。「本番の画面で確認した」とは書かない。
- ボタンは `button:text-is("確定する")` のように種類まで指定して押す。`text=確定する` は、説明文の中の同じ言葉を先に押し、何も起きないまま成功に見える。押したあとは送られた中身を必ず見る。
- スマホとパソコンは同じ台本を続けて動かす。台本の中で変えた見本データは、`run` の最後に元に戻す(戻さないと、パソコンは前の続きから始まり、嘘の結果になる)。

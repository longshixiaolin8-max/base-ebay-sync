---
name: listing-text-check
description: Runs a product's Japanese title and description through this repo's real drafting rules and prints the English title, item specifics, description, gaps and warnings. Use after changing the glossary, hallmark, disclosure, condition or item-specifics rules, or when the user asks how a product's text will come out on eBay.
---

# 実際の文で出品文を確かめる

部品ごとの試験が通っていても、本物の文を通すと抜けが見つかる(かっこの中の刻印、英語の見出し、「動作は未確認」)。出品文の規則を変えたら、文を丸ごと通す。

1. `pnpm --filter @ai-ec/core run build`
2. 商品の文をスクラッチパッドの JSON に書く。**本物の商品の文はリポジトリに入れない**(公開のため)。
   ```json
   { "titleJa": "...", "descriptionJa": "...", "priceJpy": 5000, "imageCount": 3,
     "glossary": { "ストリートファイター": "Street Fighter" },
     "specs": { "Platform": ["Sony PlayStation 4"], "Brand": [] } }
   ```
   `glossary` は、普段は AI が訳す言葉の代わり。`specs` は eBay の必須項目と選択肢の見本。
3. `node .claude/skills/listing-text-check/scripts/draft.mjs <ファイル>...`
4. 日本語と並べて、上から1文ずつ見る:
   - 日本語にあるのに、英語に無い事実(傷・欠品・未確認・刻印・寸法)
   - 英語にあるのに、日本語に無い事実
   - 間違った注意
5. 見つけたら、個人情報を除いた短い文で試験を先に足してから直す。否定・仮定・別の意味の文も足す。

確かめられるのは規則の部分だけ。AI の訳と、eBay の本物の選択肢は確かめていないと報告する。

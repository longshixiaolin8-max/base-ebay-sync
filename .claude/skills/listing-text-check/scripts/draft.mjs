// draft.mjs <product.json>...  Prints what the drafting rules make of each product. Reads and writes nothing else.
import { readFileSync } from "node:fs";
const c = await import(new URL("../../../../packages/core/dist/index.js", import.meta.url).href);

if (process.argv.length < 3) { console.error("usage: draft.mjs <product.json>..."); process.exit(2); }
for (const file of process.argv.slice(2)) {
  const { glossary = {}, specs: wanted = {}, category = "sample", ...given } = JSON.parse(readFileSync(file, "utf8"));
  const p = { brand: null, material: null, sizeLabel: null, priceJpy: 1000, imageCount: 1, estimateAspects: true, ...given };
  const specs = Object.entries(wanted).map(([name, values]) => ({ name, required: true, selectionOnly: false, multi: false, values }));
  const a = c.analyzeProduct(p, { ...c.BUILTIN_GLOSSARY, ...glossary });
  const r = c.assembleRuleListing(p, a, { ebayCategoryId: category, label: category }, specs.map((s) => s.name), { specs, merchant: null });
  console.log(`\n##### ${p.titleJa}`);
  console.log({ category: a.category?.query ?? null, condition: a.condition, gaps: a.gaps, seemsAnotherProduct: c.otherProductNames(p.titleJa, p.descriptionJa) });
  if (!r.ok) { console.log("NO DRAFT", { gaps: r.gaps, missingAspects: r.missingAspects, untranslated: c.translateJa(p.titleJa).untranslated }); continue; }
  const [english] = r.listing.descriptionHtmlEn.split("<h3>Original description");
  console.log(r.listing.titleEn, r.listing.itemSpecifics, "\n" + english.replace(/<li>/g, "\n- ").replace(/<\/(h2|ul|p)>/g, "\n").replace(/<[^>]+>/g, ""), r.listing.reviewNotes);
}

import type { AspectCorrection, ItemAspectSpec } from "@ai-ec/core";

const SHOWN = 12;

/** Why typed item specifics were not saved, in the seller's words: eBay's choices when it has a fixed list. */
export function refusedAspectsJa(corrections: readonly AspectCorrection[], specs: readonly ItemAspectSpec[] | null): string {
  const reasons = corrections.flatMap((c) => {
    if (!c.after) return [];
    const spec = specs?.find((s) => s.name.toLowerCase() === c.name.toLowerCase());
    if (!spec?.selectionOnly || spec.values.length === 0) return [];
    if (spec.values.some((v) => v.toLowerCase() === c.after!.toLowerCase())) return [];
    const more = spec.values.length > SHOWN ? " など" : "";
    return [`「${c.name}」は eBay の選択肢から選ぶ決まりです。使える言葉: ${spec.values.slice(0, SHOWN).join("、")}${more}`];
  });
  if (reasons.length > 0) return reasons.join("\n");
  return `${corrections.map((c) => `「${c.name}」`).join("")}の名前か内容が長すぎます。短くしてください。`;
}

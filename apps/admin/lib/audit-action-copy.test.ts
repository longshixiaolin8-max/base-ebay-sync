import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABEL, auditActorText, auditEntryText } from "./audit-action-copy";
import { auditDetails } from "./audit-details";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "dist") return [];
    const path = `${dir}/${name}`;
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") && !name.includes(".test.") ? [path] : [];
  });
}

/** Every action the services record for a shop (one without a shop is never shown to one). */
function recordedActions(): string[] {
  const files = ["packages/db/src", ...readdirSync(`${ROOT}services/lambdas`).map((d) => `services/lambdas/${d}/src`)]
    .filter((d) => { try { return statSync(ROOT + d).isDirectory(); } catch { return false; } })
    .flatMap((d) => sources(ROOT + d))
    .map((f) => readFileSync(f, "utf8"));
  const constants = new Map(files.flatMap((s) => [...s.matchAll(/const (\w+_ACTION) = "(\w+)"/g)].map((m) => [m[1]!, m[2]!] as const)));
  const found = new Set<string>();
  for (const s of files) {
    for (const call of s.matchAll(/(?:recordAuditLog\(|insert\(auditLog\)\.values\()/g)) {
      const block = s.slice(call.index, call.index + 900).split(/\n\s*(?:\}\);|\);)|\}\);/)[0]!;
      if (/tenantId: null/.test(block)) continue;
      const action = block.match(/action:\s*([^\n]+?)(?:,\s*entityType|,?\n)/)?.[1];
      if (!action) continue;
      for (const m of action.matchAll(/"(\w+)"/g)) found.add(m[1]!);
      for (const m of action.matchAll(/\b(\w+_ACTION)\b/g)) found.add(constants.get(m[1]!)!);
    }
  }
  return [...found].sort();
}

const entry = (over: Record<string, unknown>) => ({ action: "x", entityType: "product", before: null, after: null, ...over });
const shown = (over: Record<string, unknown>) => auditDetails(entry(over)).map((d) => `${d.label}: ${d.text}`);

describe("audit entry wording", () => {
  it("names the shop that was connected", () => {
    expect(auditEntryText({ action: "oauth_connected", entityId: "ebay/abc" })).toBe("eBay をつなぎました");
    expect(auditEntryText({ action: "oauth_connected", entityId: "base/abc" })).toBe("BASE をつなぎました");
    expect(auditEntryText({ action: "oauth_connected", entityId: null })).toBe("外部アカウントを接続しました");
    expect(auditEntryText({ action: "oauth_disconnected", entityId: "ebay" })).toBe("eBay との接続を解除しました");
  });

  it("never shows a seller the internal name of an action", () => {
    expect(auditEntryText({ action: "unknown_action", entityId: "x" })).toBe("そのほかの操作");
  });

  it("has words for every action the services record for a shop", () => {
    const recorded = recordedActions();
    expect(recorded.length).toBeGreaterThan(75);
    for (const known of ["order_restocked", "ebay_watcher_offer_sent", "product_candidate_unpinned", "inventory_immediate_sync_after_sale", "terms_accepted"]) expect(recorded).toContain(known);
    expect(recorded.filter((a) => !AUDIT_ACTION_LABEL[a])).toEqual([]);
  });

  it("says who did it without the names of the services", () => {
    expect(auditActorText("seller@example.com")).toBe("seller@example.com");
    expect(auditActorText("signup:seller@example.com")).toBe("seller@example.com");
    expect(auditActorText("system:ebay-sync-worker")).toBe("自動");
    expect(auditActorText("operator:")).toBe("サービスの運営");
    expect(auditActorText("unknown-admin")).toBe("不明");
  });
});

describe("auditDetails", () => {
  it("writes money, stock and shares the way a seller reads them", () => {
    expect(shown({ action: "product_price_changed", before: { priceJpy: 5000 }, after: { priceJpy: 5500 } })).toEqual(["価格: 5,000円 → 5,500円"]);
    expect(shown({ action: "price_raised_to_profit_floor", before: { priceUsdCents: 4000 }, after: { priceUsdCents: 4550, floorUsdCents: 4500, profitJpy: 620 } })).toEqual([
      "eBay の価格: $40.00 → $45.50",
      "赤字にならない価格: $45.00",
      "見込みの利益: 620円",
    ]);
    // The same key holds dollars here, although its name does not say cents.
    expect(shown({ action: "dynamic_price_applied", before: { suggestedPriceUsd: 4000 }, after: { suggestedPriceUsd: 4200 } })).toEqual(["eBay の価格: $40.00 → $42.00"]);
    expect(shown({ action: "ebay_listing_published", after: { externalId: "110000000001", priceUsd: 45.5 } })).toEqual(["eBay の価格: $45.50", "出品の番号: 110000000001"]);
    expect(shown({ action: "product_stock_edited", before: { stock: 3 }, after: { stock: 0, changeId: "11111111-1111-4111-8111-111111111111", base: "applied", ebay: "queued" } })).toEqual(["在庫: 3個 → 0個", "BASE: 反映しました", "eBay: 送っています"]);
    expect(shown({ action: "pricing_config_updated", after: { shippingCostUsdCents: null, targetMarginBasisPoints: 2500 } })).toEqual(["海外への送料: 設定なし", "上乗せする割合: 25%"]);
  });

  it("does not mistake an unset value before for a value of nothing", () => {
    expect(shown({ action: "order_cost_changed", entityType: "order", before: { costJpy: null }, after: { costJpy: 1200 } })).toEqual(["仕入れ値: 未入力 → 1,200円"]);
    expect(shown({ action: "order_cost_changed", entityType: "order", before: { costJpy: 0 }, after: { costJpy: null } })).toEqual(["仕入れ値: 0円 → 未入力"]);
  });

  it("puts statuses, reasons and conditions in words", () => {
    expect(shown({ action: "order_status_changed", entityType: "order", after: { status: "SHIPPED" } })).toEqual(["状態: 発送済み"]);
    expect(shown({ action: "ai_draft_condition_corrected", before: { condition: "NEW" }, after: { condition: "FOR_PARTS_OR_NOT_WORKING" } })[0]).toMatch(/^商品の状態: 新品.* → ジャンク・部品取り$/);
    expect(shown({ action: "ebay_auto_publish_held", after: { reasons: ["no_category", "cost_unknown", "something_new"], matchedKeywords: [] } })).toEqual(["理由: eBayカテゴリが決まっていません、仕入れ値が未入力です"]);
    expect(shown({ action: "anomaly_detected_sync_paused", after: { reasons: ["price would change 80% versus the last price synced to eBay (¥1000 -> ¥1800, threshold 50%)"] } })).toEqual(["理由: 価格が急に大きく変わりました"]);
    expect(shown({ action: "auto_publish_policy_updated", before: { enabled: false, maxPerDay: 2 }, after: { enabled: true, maxPerDay: 10000 } })).toEqual(["使うかどうか: オフ → オン", "1日に出す数: 2件 → 10,000件"]);
  });

  it("leaves out what did not change between two settings", () => {
    expect(shown({ action: "auto_publish_policy_updated", before: { enabled: true, maxPerDay: 2 }, after: { enabled: true, maxPerDay: 5 } })).toEqual(["1日に出す数: 2件 → 5件"]);
  });

  it("lists the item details that changed", () => {
    expect(shown({ action: "ai_draft_item_specifics_corrected", entityType: "ai_listing_draft", before: { itemSpecifics: { Brand: null, Color: "Red" } }, after: { itemSpecifics: { Brand: "Unbranded", Color: "Red" } } })).toEqual(["ブランド: 空欄 → Unbranded"]);
    expect(shown({ action: "merchant_aspects_updated", after: { aspects: { Brand: "Unbranded" } } })).toEqual(["ブランド: Unbranded"]);
  });

  it("shows nothing for a record it has no words for: no key, no JSON, no id, no English message", () => {
    expect(auditDetails(entry({ after: { someNewKey: "abc", changeId: "11111111-1111-4111-8111-111111111111" } }))).toEqual([]);
    expect(auditDetails(entry({ action: "auto_rollback_applied", after: { reason: "PUT failed: 400" } }))).toEqual([]);
    expect(auditDetails(entry({ after: "text" }))).toEqual([]);
    expect(auditDetails(entry({ action: "product_price_changed", after: { priceJpy: { a: 1 } } }))).toEqual([]);
  });
});

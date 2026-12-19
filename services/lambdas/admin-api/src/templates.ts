/**
 * V2 専用テンプレート (spec 6): the shop's fixed text, saved by the seller per channel and eBay
 * category, and a suggestion found from the shop's own BASE descriptions by counting (no AI).
 */
import { checkTemplate, suggestBoilerplate, TEMPLATE_CHANNELS, type TemplateChannel } from "@ai-ec/core";
import {
  countOtherListingTemplates,
  type Database,
  deleteListingTemplate,
  type ListingTemplateRow,
  MAX_TEMPLATES_PER_TENANT,
  recentBaseDescriptions,
  saveListingTemplate,
} from "@ai-ec/db";

/** Enough of the shop's descriptions to see its usual text, small enough for one request. */
export const SUGGESTION_SAMPLE = 60;

export class TemplateError extends Error {
  constructor(
    readonly code: "invalid" | "too_many" | "not_found",
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

export function templateView(row: ListingTemplateRow) {
  return { id: row.id, channel: row.channel, ebayCategoryId: row.ebayCategoryId, body: row.body, updatedAt: row.updatedAt };
}

export interface TemplateInput {
  channel: TemplateChannel;
  ebayCategoryId: string;
  body: string;
}

export function validateTemplateInput(raw: unknown): TemplateInput {
  if (typeof raw !== "object" || raw === null) throw new TemplateError("invalid", "保存する内容がありません。");
  const r = raw as Record<string, unknown>;
  if (typeof r.channel !== "string" || !(TEMPLATE_CHANNELS as readonly string[]).includes(r.channel)) {
    throw new TemplateError("invalid", "BASE 用か eBay 用かを選んでください。");
  }
  const channel = r.channel as TemplateChannel;
  const category = r.ebayCategoryId === undefined || r.ebayCategoryId === null ? "" : r.ebayCategoryId;
  if (typeof category !== "string" || !/^\d{0,10}$/.test(category.trim())) {
    throw new TemplateError("invalid", "eBay のカテゴリ番号は数字で入力してください(空欄なら全カテゴリ)。");
  }
  if (channel === "base" && category.trim() !== "") throw new TemplateError("invalid", "BASE の定型文はカテゴリごとには分けられません。");
  if (typeof r.body !== "string") throw new TemplateError("invalid", "定型文を入力してください。");
  // Line endings as the browser sends them vary; store one kind.
  const body = r.body.replace(/\r\n?/g, "\n").trim();
  const problems = checkTemplate(channel, body);
  if (problems.length > 0) throw new TemplateError("invalid", problems[0]!, problems);
  return { channel, ebayCategoryId: category.trim(), body };
}

export async function saveTemplate(db: Database, tenantId: string, input: TemplateInput): Promise<ListingTemplateRow> {
  if ((await countOtherListingTemplates(db, tenantId, input.channel, input.ebayCategoryId)) >= MAX_TEMPLATES_PER_TENANT) {
    throw new TemplateError("too_many", `定型文は${MAX_TEMPLATES_PER_TENANT}件までです。使わないものを削除してください。`);
  }
  return saveListingTemplate(db, tenantId, input.channel, input.ebayCategoryId, input.body);
}

export async function removeTemplate(db: Database, tenantId: string, id: string): Promise<void> {
  if (!(await deleteListingTemplate(db, tenantId, id))) throw new TemplateError("not_found", "定型文が見つかりません。");
}

/**
 * The shop's usual BASE text, found in its own descriptions: lines most of its products
 * share, without condition words (those belong to each item). Null when there is nothing to
 * suggest; `descriptions` says how many products were read.
 */
export async function suggestBaseTemplate(db: Database, tenantId: string) {
  const descriptions = await recentBaseDescriptions(db, tenantId, SUGGESTION_SAMPLE);
  const found = suggestBoilerplate(descriptions);
  return {
    descriptions: descriptions.length,
    body: found ? found.lines.join("\n") : null,
    lines: found ? found.lines.map((line, i) => ({ line, count: found.counts[i]! })) : [],
  };
}

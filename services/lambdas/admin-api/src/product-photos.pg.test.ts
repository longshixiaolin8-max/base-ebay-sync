import { appProductContentHash, baseItemContentHash, channelListings, createDbClient, hasPendingChange, listProductChanges, productMaster, type Database } from "@ai-ec/db";
import type { ExternalProduct } from "@ai-ec/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nextReorderStep, reorderProgress, type BaseItemPhotos, type PhotoReorderDeps } from "./base-photo-reorder.js";
import { continueProductPhotos, editProductPhotos, validatePhotoOrderEdit } from "./product-photos.js";

const P = ["https://i.ebayimg.com/a.jpg", "https://i.ebayimg.com/b.jpg", "https://i.ebayimg.com/c.jpg"];
const B = [1, 2, 3, 4].map((n) => `https://base-ec2.akamaized.net/images/item/origin/b${n}.jpg`);

describe("validatePhotoOrderEdit", () => {
  it("takes two lists of https photo links, and refuses anything else in Japanese", () => {
    expect(validatePhotoOrderEdit({ seen: P, images: [P[1]] })).toEqual({ seen: P, images: [P[1]] });
    expect(() => validatePhotoOrderEdit({ seen: P })).toThrow("読み込み直して");
    expect(() => validatePhotoOrderEdit({ seen: P, images: ["http://x/a.jpg"] })).toThrow("読み込み直して");
    expect(() => validatePhotoOrderEdit(null)).toThrow("読み込み直して");
  });
});

describe("the next step of a BASE photo reorder", () => {
  const slots = (list: Array<string | null>) => [...list, ...Array(20 - list.length).fill(null)];
  const job = { beforeImages: ["a", "b", "c", "d"], photoOrder: [0, 3, 2], keep: 1, copies: [] as string[], phase: "copy" };
  it("copies the photos to put back, then deletes from the end, then adds into the first empty number", () => {
    expect(nextReorderStep(job, slots(["a", "b", "c", "d"]))).toEqual({ kind: "copy", photo: "d", index: 0 });
    expect(nextReorderStep({ ...job, copies: ["x", "y"] }, slots(["a", "b", "c", "d"]))).toEqual({ kind: "phase", phase: "delete" });
    expect(nextReorderStep({ ...job, copies: ["x", "y"], phase: "delete" }, slots(["a", "b", "c", "d"]))).toEqual({ kind: "delete", imageNo: 4 });
    expect(nextReorderStep({ ...job, copies: ["x", "y"], phase: "delete" }, slots(["a"]))).toEqual({ kind: "phase", phase: "add" });
    expect(nextReorderStep({ ...job, copies: ["x", "y"], phase: "add" }, slots(["a"]))).toEqual({ kind: "add", imageNo: 2, copy: "x" });
    expect(nextReorderStep({ ...job, copies: ["x", "y"], phase: "add" }, slots(["a", "X"]))).toEqual({ kind: "add", imageNo: 3, copy: "y" });
    expect(nextReorderStep({ ...job, copies: ["x", "y"], phase: "add" }, slots(["a", "X", "Y"]))).toEqual({ kind: "done", images: ["a", "X", "Y"] });
  });
  it("stops when BASE's photos are not what the reorder expects", () => {
    expect(nextReorderStep(job, slots(["z", "b", "c", "d"]))).toEqual({ kind: "conflict" });
    expect(nextReorderStep(job, slots(["a", null, "c"]))).toEqual({ kind: "conflict" });
    expect(nextReorderStep({ ...job, phase: "delete", copies: ["x", "y"] }, slots(["a", "b", "q"]))).toEqual({ kind: "conflict" });
    expect(nextReorderStep({ ...job, phase: "add", copies: ["x", "y"] }, slots(["a", "X", "Y", "Z"]))).toEqual({ kind: "conflict" });
  });
  it("counts the steps done", () => {
    expect(reorderProgress(job, slots(["a", "b", "c", "d"]))).toEqual({ done: 0, total: 7 });
    expect(reorderProgress({ ...job, copies: ["x", "y"], phase: "delete" }, slots(["a", "b"]))).toEqual({ done: 4, total: 7 });
    expect(reorderProgress({ ...job, copies: ["x", "y"], phase: "add" }, slots(["a", "X"]))).toEqual({ done: 6, total: 7 });
  });
});

/** BASE as its documentation describes it: numbered photos, a deletion leaves its number empty. */
class FakeBase {
  slots: Array<string | null> = Array(20).fill(null);
  /** What each photo is a copy of, by its BASE address. */
  content = new Map<string, string>();
  item: Omit<ExternalProduct, "images"> = { externalId: "160273554", title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, quantity: 1, updatedAt: new Date("2026-12-23T00:00:00Z") };
  calls: string[] = [];
  addsIntoTaken = 0;
  loseNextAnswer = false;
  added = 0;
  constructor(photos: string[]) {
    photos.forEach((url, i) => {
      this.slots[i] = url;
      this.content.set(url, url.split("/").pop()!);
    });
  }
  answer(): BaseItemPhotos {
    return { item: { ...this.item, images: this.slots.filter(Boolean) as string[] }, slots: [...this.slots] };
  }
  private done(): BaseItemPhotos {
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false;
      throw new Error("network: answer lost");
    }
    return this.answer();
  }
  access(copies: Map<string, string>) {
    return {
      read: async () => {
        this.calls.push("read");
        return this.answer();
      },
      deleteImage: async (_: string, no: number) => {
        this.calls.push(`delete ${no}`);
        this.slots[no - 1] = null;
        return this.done();
      },
      addImage: async (_: string, no: number, url: string) => {
        this.calls.push(`add ${no}`);
        if (this.slots[no - 1]) this.addsIntoTaken += 1;
        const path = new URL(url).searchParams.get("path")!;
        const fresh = `https://base-ec2.akamaized.net/images/item/origin/new${++this.added}.jpg`;
        this.slots[no - 1] = fresh;
        this.content.set(fresh, copies.get(path)!);
        return this.done();
      },
    };
  }
  /** The photos BASE shows, by what they are copies of. */
  shown(): string[] {
    return (this.slots.filter(Boolean) as string[]).map((u) => this.content.get(u)!);
  }
}

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "product-photos-api-test";

describe.skipIf(!DATABASE_URL)("editProductPhotos (real Postgres, fake BASE)", () => {
  let db: Database;
  let tenantId: string;
  let base: FakeBase;
  let stored: Map<string, string>;
  let budget: number;
  const enqueueEbayUpdate = vi.fn<(productId: string, changeId: string | null) => Promise<void>>();
  const deps = (): PhotoReorderDeps => ({
    db,
    tenantId,
    actor: "owner@example.com",
    baseItem: async () => null,
    enqueueEbayUpdate,
    basePhotos: async () => base.access(stored),
    copies: {
      put: async (path, bytes) => {
        stored.set(path, new TextDecoder().decode(bytes.slice(3)));
      },
      link: async (path) => (stored.has(path) ? `https://storage.example/sign?path=${encodeURIComponent(path)}` : null),
      removeAll: async (paths) => {
        for (const p of paths) stored.delete(p);
      },
    },
    // A JPEG's first bytes, then which photo it is.
    fetchPhoto: async (url) => new Uint8Array([0xff, 0xd8, 0xff, ...new TextEncoder().encode(base.content.get(url) ?? "?")]),
    canCall: (n) => {
      if (budget < n) return false;
      budget -= n;
      return true;
    },
  });

  async function product(sku: string, sourceChannel: string, images: string[], listed: Array<[string, string, string?]>): Promise<string> {
    const hash =
      sourceChannel === "base"
        ? baseItemContentHash({ title: "ブレスレット", descriptionHtml: "d", priceJpy: 56000, images })
        : appProductContentHash({ title: "ブレスレット", descriptionJa: "d", priceJpy: 56000, images });
    const [p] = await db
      .insert(productMaster)
      .values({ tenantId, sku, sourceChannel, title: "ブレスレット", descriptionJa: "d", priceJpy: 56000, images, contentHash: hash })
      .returning({ id: productMaster.id });
    for (const [channel, status, externalId] of listed) {
      await db.insert(channelListings).values({ tenantId, productId: p!.id, channel, status, externalId: externalId ?? (status === "published" ? `x-${channel}` : null) });
    }
    return p!.id;
  }
  const row = async (id: string) => (await db.select().from(productMaster).where(eq(productMaster.id, id)))[0]!;
  const job = async (id: string) => (await db.execute<{ phase: string; copies: string[] }>(sql`SELECT phase, copies FROM base_photo_reorders WHERE product_id = ${id}`))[0];
  async function runToEnd(id: string, first: Awaited<ReturnType<typeof editProductPhotos>>) {
    let outcome = first.base!;
    for (let i = 0; i < 60 && (outcome.status === "running" || outcome.status === "error"); i++) {
      budget = 5;
      outcome = await continueProductPhotos(deps(), id);
    }
    return outcome;
  }

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  beforeEach(async () => {
    for (const table of ["base_photo_reorders", "product_change_targets", "product_changes", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId}`);
    }
    enqueueEbayUpdate.mockReset().mockResolvedValue(undefined);
    stored = new Map();
    budget = 1000;
  });

  afterAll(async () => {
    if (!db) return;
    for (const table of ["base_photo_reorders", "product_change_targets", "product_changes", "channel_listings", "product_master"]) {
      await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`);
    }
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("an eBay-only product: saves the new order here and sends it to eBay", async () => {
    const id = await product("app-1", "ebay", P, [["ebay", "published"]]);
    base = new FakeBase([]);
    const r = await editProductPhotos(deps(), id, { seen: P, images: [P[2]!, P[0]!] });
    expect(r.ebay?.status).toBe("queued");
    expect((await row(id)).images).toEqual([P[2], P[0]]);
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(id, r.changeId);
    expect(base.calls).toEqual([]);
  });

  it("a BASE product: BASE gets the new order without ever adding into a taken number, then the product and eBay follow", async () => {
    const id = await product("base-160273554", "base", B, [["ebay", "published"]]);
    base = new FakeBase(B);
    const r = await editProductPhotos(deps(), id, { seen: B, images: [B[3]!, B[0]!, B[2]!] });
    expect(r.base).toEqual({ status: "done", ebay: "queued" });
    expect(base.shown()).toEqual(["b4.jpg", "b1.jpg", "b3.jpg"]);
    expect(base.addsIntoTaken).toBe(0);
    expect(base.calls.filter((c) => c.startsWith("delete"))).toEqual(["delete 4", "delete 3", "delete 2", "delete 1"]);
    const p = await row(id);
    const shownNow = base.slots.filter(Boolean) as string[];
    expect(p.images).toEqual(shownNow);
    // The BASE import computes the same hash from BASE's item: it sees nothing new.
    expect(p.contentHash).toBe(baseItemContentHash({ ...base.item, images: shownNow }));
    const [change] = await listProductChanges(db, tenantId, id);
    expect(change).toMatchObject({ id: r.changeId, fields: { images: { before: B, after: [B[3], B[0], B[2]] } } });
    expect(change!.targets.map((t) => [t.channel, t.status])).toEqual([["base", "applied"], ["ebay", "pending"]]);
    expect(enqueueEbayUpdate).toHaveBeenCalledWith(id, r.changeId);
    expect(await job(id)).toMatchObject({ phase: "done" });
    expect(stored.size).toBe(0);
  });

  it("leaves the photos at the front that stay where they are untouched", async () => {
    const id = await product("base-160273554", "base", B, []);
    base = new FakeBase(B);
    const r = await editProductPhotos(deps(), id, { seen: B, images: [B[0]!, B[1]!, B[3]!] });
    expect(r.base).toEqual({ status: "done", ebay: "not_listed" });
    expect(base.shown()).toEqual(["b1.jpg", "b2.jpg", "b4.jpg"]);
    expect(base.calls.filter((c) => c !== "read")).toEqual(["delete 4", "delete 3", "add 3"]);
    expect(base.slots.slice(0, 2)).toEqual(B.slice(0, 2));
  });

  it("goes a few steps per request and resumes where BASE really is, even after a lost answer", async () => {
    const id = await product("base-160273554", "base", B, [["ebay", "published"]]);
    base = new FakeBase(B);
    budget = 3;
    const first = await editProductPhotos(deps(), id, { seen: B, images: [B[2]!, B[1]!] });
    expect(first.base?.status).toBe("running");
    // While it runs, the BASE import leaves the product alone.
    expect(await hasPendingChange(db, tenantId, id, "base")).toBe(true);
    expect((await row(id)).images).toEqual(B);
    budget = 5;
    let mid = await continueProductPhotos(deps(), id);
    while (mid.status === "running" && (await job(id))!.phase !== "delete") {
      budget = 5;
      mid = await continueProductPhotos(deps(), id);
    }
    // BASE does the deletion but its answer never arrives.
    base.loseNextAnswer = true;
    budget = 5;
    const cut = await continueProductPhotos(deps(), id);
    expect(cut).toMatchObject({ status: "error", message: expect.stringContaining("途中で止まりました") });
    expect(await runToEnd(id, { changeId: "", base: cut })).toEqual({ status: "done", ebay: "queued" });
    expect(base.shown()).toEqual(["b3.jpg", "b2.jpg"]);
    expect(base.addsIntoTaken).toBe(0);
    expect(await hasPendingChange(db, tenantId, id, "base")).toBe(false);
  });

  it("stops and says so when BASE's photos were changed on BASE meanwhile", async () => {
    const id = await product("base-160273554", "base", B, []);
    base = new FakeBase(B);
    budget = 2;
    const first = await editProductPhotos(deps(), id, { seen: B, images: [B[3]!, B[0]!] });
    expect(first.base?.status).toBe("running");
    base.slots[0] = "https://base-ec2.akamaized.net/images/item/origin/other.jpg";
    budget = 50;
    const r = await continueProductPhotos(deps(), id);
    expect(r).toMatchObject({ status: "conflict", message: expect.stringContaining("BASE 側で写真が先に変わっていた") });
    const [change] = await listProductChanges(db, tenantId, id);
    expect(change!.targets).toEqual([expect.objectContaining({ channel: "base", status: "conflict" })]);
    expect(await job(id)).toMatchObject({ phase: "failed" });
    expect(base.calls.some((c) => c.startsWith("delete") || c.startsWith("add"))).toBe(false);
    expect(await hasPendingChange(db, tenantId, id, "base")).toBe(false);
  });

  it("a product of this service's own on BASE: BASE's copies follow its order, its own photos stay its own", async () => {
    const id = await product("app-2", "ebay", P, [["base", "published", "160273554"], ["ebay", "published"]]);
    base = new FakeBase(B.slice(0, 3));
    const r = await editProductPhotos(deps(), id, { seen: P, images: [P[2]!, P[0]!] });
    expect(r.base).toEqual({ status: "done", ebay: "queued" });
    expect(base.shown()).toEqual(["b3.jpg", "b1.jpg"]);
    expect((await row(id)).images).toEqual([P[2], P[0]]);
  });

  it("refuses to start when BASE changed first, or BASE has a different number of photos", async () => {
    const fromBase = await product("base-160273554", "base", B, []);
    base = new FakeBase(B);
    base.item.title = "BASE で変えた名前";
    await expect(editProductPhotos(deps(), fromBase, { seen: B, images: [B[1]!] })).rejects.toThrow("BASE 側で商品が先に変更されていた");
    const app = await product("app-3", "ebay", P, [["base", "published", "160273554"]]);
    base = new FakeBase(B);
    await expect(editProductPhotos(deps(), app, { seen: P, images: [P[1]!] })).rejects.toThrow("枚数が違う");
    expect(base.calls.every((c) => c === "read")).toBe(true);
    expect((await row(fromBase)).images).toEqual(B);
    expect((await row(app)).images).toEqual(P);
  });

  it("refuses a stale view, an unchanged order, and leaving no photo", async () => {
    const id = await product("app-4", "ebay", P, [["ebay", "published"]]);
    base = new FakeBase([]);
    await expect(editProductPhotos(deps(), id, { seen: [P[0]!, P[1]!], images: [P[1]!] })).rejects.toMatchObject({ code: "photos_changed" });
    await expect(editProductPhotos(deps(), id, { seen: P, images: P })).rejects.toThrow("変わっていません");
    await expect(editProductPhotos(deps(), id, { seen: P, images: [] })).rejects.toThrow("1枚以上");
    expect((await row(id)).images).toEqual(P);
    expect(enqueueEbayUpdate).not.toHaveBeenCalled();
  });
});

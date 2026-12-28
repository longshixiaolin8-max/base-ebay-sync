import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, ConnectionError } from "./api-client";
import { runPhotoAdd } from "./photo-add-run";
import type { ChosenPhoto } from "./photo-send";

const HAD = ["a", "b"];
const photos = (n: number): ChosenPhoto[] => Array.from({ length: n }, (_, i) => ({ key: `${i}`, file: new Blob([`${i + 1}`]) }));
const refused = (status: number, error: string, message: string) => new ApiError(status, JSON.stringify({ error, message }));
const lost = () => new ConnectionError("通信が途切れました。");

/** The product on the server, and what each add meets there: done, refused, or an answer that never came. */
let onServer: string[];
let meets: ("ok" | "lost_before" | "lost_after" | Error)[];
let slotNo = 0;
const ports = {
  slots: vi.fn(async (n: number) => Array.from({ length: n }, () => ({ path: `p${++slotNo}`, token: "t" }))),
  shrink: vi.fn(async (f: Blob) => f),
  upload: vi.fn(async () => true),
  photosNow: vi.fn(async () => [...onServer]),
  add: vi.fn(async (seen: string[], path: string) => {
    const m = meets.shift() ?? "ok";
    if (m instanceof Error) throw m;
    if (m === "lost_before") throw lost();
    if (JSON.stringify(seen) !== JSON.stringify(onServer)) throw refused(409, "photos_changed", "先に変更されていました。");
    onServer = [...onServer, path];
    if (m === "lost_after") throw lost();
    return { images: [...onServer], ebay: "queued" as const };
  }),
};
const run = (list: ChosenPhoto[], before: Parameters<typeof runPhotoAdd>[3] = null) => runPhotoAdd(ports, list, HAD, before, () => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  onServer = [...HAD];
  meets = [];
  slotNo = 0;
});

it("adds all, in order", async () => {
  expect(await run(photos(3))).toEqual({ added: 3, queued: true, images: ["a", "b", "p1", "p2", "p3"], stop: null, problem: null });
});

it("keeps what is not in, and sending it again counts no photo twice against the month", async () => {
  ports.upload.mockResolvedValueOnce(true).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const first = await run(photos(3));
  expect([first.added, first.stop!.rest.length, first.stop!.unsure]).toEqual([1, 2, false]);
  const second = await run(first.stop!.rest, first.stop);
  expect([second.added, second.stop, onServer]).toEqual([2, null, ["a", "b", "p1", "p2", "p3"]]);
  expect(ports.slots).toHaveBeenCalledTimes(1);
  expect(ports.shrink).toHaveBeenCalledTimes(3);
});

it("a lost answer: the photo is never added twice, whether it got in or not", async () => {
  for (const [how, uploads] of [["lost_after", 3], ["lost_before", 4]] as const) {
    onServer = [...HAD];
    slotNo = 0;
    ports.upload.mockClear();
    meets = ["ok", how];
    const first = await run(photos(3));
    expect(first.stop!.unsure).toBe(true);
    expect(first.problem).toContain("2枚になることはありません");
    const second = await run(first.stop!.rest, first.stop);
    expect([how, second.added, second.stop, onServer]).toEqual([how, 2, null, ["a", "b", "p1", "p2", "p3"]]);
    expect(ports.upload).toHaveBeenCalledTimes(uploads);
  }
});

it("stays in doubt through a refusal: BASE has the photo, and this service hears of it only later", async () => {
  meets = [refused(409, "photo_not_added", "確かめられませんでした。")];
  const first = await run(photos(2));
  expect([first.stop!.unsure, first.stop!.rest.length]).toEqual([true, 2]);
  meets = [refused(409, "photos_changed", "BASE 側で商品が先に変更されていたため、足しませんでした。")];
  const second = await run(first.stop!.rest, first.stop);
  expect([second.added, second.stop!.unsure]).toEqual([0, true]);
  onServer = [...HAD, "from-base"]; // BASE was read in
  const third = await run(second.stop!.rest, second.stop);
  expect([third.added, third.stop, onServer]).toEqual([2, null, ["a", "b", "from-base", "p2"]]);
});

it("does not guess when the photos changed in another way too", async () => {
  for (const now of [["b", "a", "p1"], ["a", "b", "p1", "x"], ["a"]]) {
    meets = ["lost_before"];
    onServer = [...HAD];
    const first = await run(photos(2));
    onServer = now;
    ports.add.mockClear();
    const second = await run(first.stop!.rest, first.stop);
    expect([second.added, second.stop!.rest.map((p) => p.key), second.stop!.unsure, second.images]).toEqual([0, ["1"], false, now]);
    expect(second.problem).toContain("その1枚は送らない");
    expect(ports.add).not.toHaveBeenCalled();
    expect((await run(second.stop!.rest, second.stop)).images).toHaveLength(now.length + 1);
  }
});

it("a photo changed elsewhere first: the rest goes after the photos there are now", async () => {
  onServer = ["a", "b", "x"];
  const first = await run(photos(1));
  expect([first.added, first.stop!.unsure]).toEqual([0, false]);
  expect((await run(first.stop!.rest, first.stop)).images).toEqual(["a", "b", "x", "p1"]);
});

it("lets go only of the photo that can never go in, and of one BASE already has", async () => {
  for (const code of ["invalid_edit", "photo_on_base"]) {
    meets = [refused(code === "invalid_edit" ? 400 : 409, code, "写真が小さすぎます。")];
    const r = await run(photos(3));
    expect([r.stop!.rest.map((p) => p.key), r.stop!.unsure]).toEqual([["1", "2"], false]);
  }
  ports.shrink.mockRejectedValueOnce(new Error("no"));
  const r = await run(photos(2));
  expect([r.problem, r.stop!.rest.length]).toEqual(["1枚目の写真を読み取れませんでした。別の写真を選んでください。", 1]);
});

it("no place to be had (the month is used up, no signal): every photo is kept", async () => {
  ports.slots.mockRejectedValueOnce(refused(400, "invalid_edit", "今月の分は使い切りました。"));
  const r = await run(photos(2));
  expect([r.problem, r.stop!.rest.length]).toEqual(["今月の分は使い切りました。", 2]);
});

it("asks for a new place only for the photo whose place ran out", async () => {
  ports.upload.mockResolvedValueOnce(false);
  const first = await run(photos(2));
  await run(first.stop!.rest, first.stop);
  expect(ports.slots.mock.calls).toEqual([[2], [1]]);
  expect(onServer).toEqual(["a", "b", "p3", "p2"]);
});

it("stops before 21 photos, and keeps them when the product cannot be read", async () => {
  const stop = { seen: HAD, unsure: false };
  onServer = Array.from({ length: 19 }, (_, i) => `${i}`);
  const full = await run(photos(2), stop);
  expect([full.problem, full.stop!.rest.length]).toEqual([expect.stringContaining("あと1枚"), 2]);
  ports.photosNow.mockRejectedValueOnce(lost());
  expect((await run(photos(2), stop)).stop!.rest).toHaveLength(2);
  expect(ports.add).not.toHaveBeenCalled();
});

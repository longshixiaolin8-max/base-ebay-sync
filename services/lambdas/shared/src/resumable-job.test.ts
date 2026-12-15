import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const writes: Array<string | undefined> = [];
vi.mock("@ai-ec/db", () => ({
  readJobCursor: async (_db: unknown, job: string) => store.get(job),
  saveJobCursor: async (_db: unknown, job: string, cursor: string | undefined) => {
    writes.push(cursor);
    if (cursor === undefined) store.delete(job);
    else store.set(job, cursor);
  },
}));
const { runResumableJob } = await import("./resumable-job.js");

describe("runResumableJob", () => {
  beforeEach(() => {
    store.clear();
    writes.length = 0;
  });

  it("writes nothing when the round fits in one call", async () => {
    await runResumableJob({} as never, "job", undefined, async () => ({}));
    expect(writes).toEqual([]);
  });

  it("saves where a round stopped, and the next tick's fresh call resumes there", async () => {
    await runResumableJob({} as never, "job", undefined, async () => ({ next: "t1" }));
    await runResumableJob({} as never, "job", "t1", async () => ({ next: "t2" })); // last continuation of the tick
    const seen: Array<string | undefined> = [];
    await runResumableJob({} as never, "job", undefined, async (after) => {
      seen.push(after);
      return {};
    });
    expect(seen).toEqual(["t2"]);
    expect(store.has("job")).toBe(false);
  });

  it("an explicit continuation cursor wins over the saved one", async () => {
    store.set("job", "old");
    const seen: Array<string | undefined> = [];
    await runResumableJob({} as never, "job", "new", async (after) => {
      seen.push(after);
      return {};
    });
    expect(seen).toEqual(["new"]);
  });
});

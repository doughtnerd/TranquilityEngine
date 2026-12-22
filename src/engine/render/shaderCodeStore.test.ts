// ADR 0821 (gap 12): processed shader code kept between runs, in the storage a host names.
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage, type StorageBackend } from "../platform/Storage";
import { shaderCodeStore, type ProcessedShader } from "./shaderCodeStore";

const shader = (n: number, size = 200): ProcessedShader => ({
  vertexCode: `// vertex ${n}\n` + "v".repeat(size),
  fragmentCode: `// fragment ${n} é ✓\n` + "f".repeat(size),
  context: { bindings: [n, "albedo"], free: { group: 1, binding: n } },
});

/** A store over `storage` whose table is read: one session. */
async function session(storage: StorageBackend, tag = "t1", budget?: number) {
  const store = shaderCodeStore(() => Promise.resolve(storage), tag, budget);
  await store.ready;
  return store;
}

afterEach(() => vi.restoreAllMocks());

describe("shader code kept between runs (ADR 0821)", () => {
  it("gives a later session what an earlier one kept, text and context alike", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    expect(first.get("a")).toBeUndefined();
    first.set("a", shader(1));
    first.set("b", shader(2));
    expect(first.get("a")).toEqual(shader(1)); // at once, before anything is written
    await first.flush();

    const second = await session(storage);
    expect(second.get("a")).toStrictEqual(shader(1));
    expect(second.get("b")).toStrictEqual(shader(2));
    expect(second.get("c")).toBeUndefined();
  });

  it("gives a fresh context each time, so a caller that changes one changes no one else's", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("a", shader(1));
    await first.flush();
    const second = await session(storage);
    const got = second.get("a")!;
    (got.context as { bindings: unknown[] }).bindings.push("changed");
    expect(second.get("a")).toStrictEqual(shader(1));
  });

  it("keeps a context's holes, undefined values and nulls as they were", async () => {
    const sparse: unknown[] = [];
    sparse[2] = { entry: undefined, visibility: 3 };
    const context = { layout: [sparse, []], names: [null, "x"], none: undefined, nested: { deep: [undefined, 1] } };
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("a", { vertexCode: "v", fragmentCode: "f", context });
    first.set("none", { vertexCode: "v", fragmentCode: "f", context: null });
    await first.flush();
    const second = await session(storage);
    const got = second.get("a")!.context as typeof context;
    expect(got).toStrictEqual(context);
    expect(1 in got.layout[0]!).toBe(false); // still a hole
    expect("none" in got).toBe(true);
    expect(second.get("none")!.context).toBeNull();
  });

  it("doesn't keep a shader whose context isn't plain data", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("map", { vertexCode: "v", fragmentCode: "f", context: { names: new Map([["a", 1]]) } });
    first.set("nan", { vertexCode: "v", fragmentCode: "f", context: { n: Number.NaN } });
    first.set("ok", shader(1));
    await first.flush();
    const second = await session(storage);
    expect(second.get("map")).toBeUndefined();
    expect(second.get("nan")).toBeUndefined();
    expect(second.get("ok")).toStrictEqual(shader(1));
  });

  it("drops everything another conversion made: its tag isn't this one's", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage, "babylon-1");
    first.set("a", shader(1));
    await first.flush();
    const second = await session(storage, "babylon-2");
    expect(second.get("a")).toBeUndefined();
    second.set("b", shader(2));
    await second.flush();
    const third = await session(storage, "babylon-2");
    expect(third.get("a")).toBeUndefined();
    expect(third.get("b")).toStrictEqual(shader(2));
  });

  it("adds a session's new shaders to what was kept, and a shader kept again replaces the old one", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("a", shader(1));
    await first.flush();
    const second = await session(storage);
    second.set("b", shader(2));
    second.set("a", shader(3));
    await second.flush();
    const third = await session(storage);
    expect(third.get("a")).toStrictEqual(shader(3));
    expect(third.get("b")).toStrictEqual(shader(2));
  });

  it("stays under its budget by dropping what was used longest ago", async () => {
    const storage = new MemoryStorage();
    const one = shader(1, 1000);
    const size = new TextEncoder().encode(one.vertexCode + one.fragmentCode + JSON.stringify(one.context)).length;
    const budget = Math.floor(size * 2.5); // room for two
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const first = await session(storage, "t1", budget);
    first.set("old", shader(1, 1000));
    first.set("used", shader(2, 1000));
    await first.flush();
    expect(info).not.toHaveBeenCalled();
    const second = await session(storage, "t1", budget);
    expect(second.get("used")).toBeDefined(); // used in this session; "old" wasn't
    second.set("new", shader(3, 1000));
    await second.flush();
    // Said once, where a run's log shows it: a store too small for what a project makes converts it again each run.
    expect(info.mock.calls.map((c) => String(c[0]))).toEqual(["[myco] the kept shader code is past its 0 MiB: 1 of 3 entries, those used longest ago, were left out."]);
    const third = await session(storage, "t1", budget);
    expect(third.get("old")).toBeUndefined();
    expect(third.get("used")).toStrictEqual(shader(2, 1000));
    expect(third.get("new")).toStrictEqual(shader(3, 1000));
  });

  it("writes one record, and nothing in a session that made nothing new", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("a", shader(1));
    first.set("b", shader(2));
    await first.flush();
    expect(await storage.list("cache")).toHaveLength(1);
    const save = vi.spyOn(storage, "save");
    const second = await session(storage);
    second.get("a");
    await second.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("leaves the namespace's other records alone", async () => {
    const storage = new MemoryStorage();
    await storage.save("cache", "history-scene", { steps: 3 });
    const first = await session(storage);
    first.set("a", shader(1));
    await first.flush();
    expect(await storage.load("cache", "history-scene")).toEqual({ steps: 3 });
  });

  it("is a store that holds nothing when its storage fails: no call throws, and one warning says so", async () => {
    const debug = vi.spyOn(console, "warn").mockImplementation(() => {});
    const closed = shaderCodeStore(() => Promise.reject(new Error("blocked")), "t1");
    await closed.ready;
    closed.set("a", shader(1));
    expect(closed.get("a")).toEqual(shader(1)); // this session's own
    await closed.flush();

    const storage = new MemoryStorage();
    vi.spyOn(storage, "save").mockRejectedValue(new Error("full"));
    const full = await session(storage);
    full.set("a", shader(1));
    await full.flush();
    full.set("b", shader(2));
    await full.flush();
    expect(storage.save).toHaveBeenCalledTimes(1); // not asked again after a failed write

    const damaged = new MemoryStorage();
    await damaged.save("cache", "shader-code", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    const read = await session(damaged);
    expect(read.get("a")).toBeUndefined();
    read.set("a", shader(1));
    await read.flush();
    expect((await session(damaged)).get("a")).toStrictEqual(shader(1)); // a damaged record is replaced
    expect(debug.mock.calls.map((c) => String(c[0]))).toEqual([
      "[myco] the kept shader code has no storage, so shaders are converted again in each run: blocked",
      "[myco] the kept shader code couldn't be written, so shaders are converted again in each run: full",
      expect.stringMatching(/^\[myco\] the kept shader code couldn't be read, so shaders are converted again in each run: /),
    ]);
  });

  it("misses until its table is read, and keeps what was made meanwhile", async () => {
    const storage = new MemoryStorage();
    const first = await session(storage);
    first.set("a", shader(1));
    await first.flush();
    const second = shaderCodeStore(() => Promise.resolve(storage), "t1");
    expect(second.get("a")).toBeUndefined(); // not read yet
    second.set("b", shader(2));
    await second.ready;
    expect(second.get("a")).toStrictEqual(shader(1));
    await second.flush();
    const third = await session(storage);
    expect(third.get("a")).toStrictEqual(shader(1));
    expect(third.get("b")).toStrictEqual(shader(2));
  });
});

// The editor's app-level import cache: bytes by name in the editor's per-user storage, under a size budget with
// least-recently-used eviction, for projects without a folder to keep `.myco/` caches in (the samples).
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage, type StorageBackend } from "../engine/platform/Storage";
import { boundedCacheStore } from "./importCacheStore";

const bytes = (length: number, fill: number) => new Uint8Array(length).fill(fill);
/** A store as a new editor session opens it: nothing in memory, over `storage`. */
const session = (storage: StorageBackend, budget?: number) => boundedCacheStore(async () => storage, budget);

describe("the editor's app-level import cache", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps bytes by name between sessions", async () => {
    const storage = new MemoryStorage();
    const first = session(storage);
    expect(await first.get("lod/a.lod")).toBeUndefined();
    await first.set("lod/a.lod", bytes(10, 7));
    expect(await first.get("lod/a.lod")).toEqual(bytes(10, 7));
    const second = session(storage);
    expect(await second.get("lod/a.lod")).toEqual(bytes(10, 7));
    expect(await second.get("lod/b.lod")).toBeUndefined();
    // Written again under the same name: the new bytes, counted once.
    await second.set("lod/a.lod", bytes(4, 9));
    expect(await session(storage).get("lod/a.lod")).toEqual(bytes(4, 9));
  });

  it("stays under its budget by dropping what was used longest ago", async () => {
    const storage = new MemoryStorage();
    const first = session(storage, 100);
    await first.set("a", bytes(40, 1));
    await first.set("b", bytes(40, 2));
    // A later session reads `a`, so `b` is now the one used longest ago.
    const second = session(storage, 100);
    expect(await second.get("a")).toEqual(bytes(40, 1));
    await second.set("c", bytes(40, 3));
    expect(await second.get("b")).toBeUndefined();
    expect(await second.get("a")).toEqual(bytes(40, 1));
    expect(await second.get("c")).toEqual(bytes(40, 3));
    // The dropped record is gone from the storage itself, in every later session too.
    const third = session(storage, 100);
    expect(await third.get("b")).toBeUndefined();
    expect(await third.get("a")).toEqual(bytes(40, 1));
    const held = await Promise.all((await storage.list("cache")).map(async (key) => ((await storage.load("cache", key)) as ArrayBuffer | object) instanceof ArrayBuffer ? ((await storage.load("cache", key)) as ArrayBuffer).byteLength : 0));
    expect(held.reduce((sum, n) => sum + n, 0)).toBe(80);
    // Several entries go for one large one, and an entry larger than the whole budget isn't kept at all.
    await third.set("d", bytes(90, 4));
    expect(await third.get("a")).toBeUndefined();
    expect(await third.get("c")).toBeUndefined();
    expect(await session(storage, 100).get("d")).toEqual(bytes(90, 4));
    await third.set("e", bytes(101, 5));
    expect(await session(storage, 100).get("e")).toBeUndefined();
    expect(await session(storage, 100).get("d")).toEqual(bytes(90, 4));
  });

  it("leaves the editor's other records in the cache namespace alone, and removes records it has no entry for", async () => {
    const storage = new MemoryStorage();
    await storage.save("cache", "history-scenes/main.scene.json", { undo: [] });
    await session(storage).set("lod/a.lod", bytes(8, 1));
    const mine = (await storage.list("cache")).filter((k) => k !== "history-scenes/main.scene.json");
    // A record whose entry never reached the index (a write cut short): its size is unknown, so it isn't kept.
    const record = mine.find((k) => k.includes("lod/a.lod"))!;
    await storage.save("cache", record.replace("a.lod", "stray.lod"), bytes(500, 1));
    const next = session(storage);
    expect(await next.get("lod/stray.lod")).toBeUndefined();
    expect(await next.get("lod/a.lod")).toEqual(bytes(8, 1));
    expect((await storage.list("cache")).some((k) => k.includes("stray"))).toBe(false);
    expect(await storage.load("cache", "history-scenes/main.scene.json")).toEqual({ undo: [] });
  });

  it("is a cache that holds nothing when the storage can't be opened, read or written, and says so once", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn");
    // No storage at all (blocked, or a private window).
    const none = boundedCacheStore(async () => {
      throw new Error("storage is blocked");
    });
    await expect(none.set("a", bytes(4, 1))).resolves.toBeUndefined();
    await expect(none.get("a")).resolves.toBeUndefined();
    await expect(none.get("b")).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledTimes(1);

    // A storage that is full: nothing is kept, and it isn't asked to write again this session.
    debug.mockClear();
    const full = new MemoryStorage();
    const save = vi.spyOn(full, "save").mockRejectedValue(new DOMException("full", "QuotaExceededError"));
    const store = session(full);
    await expect(store.set("a", bytes(4, 1))).resolves.toBeUndefined();
    const tries = save.mock.calls.length;
    await expect(store.set("b", bytes(4, 2))).resolves.toBeUndefined();
    expect(save.mock.calls.length).toBe(tries);
    await expect(store.get("a")).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledTimes(1);

    // A record that can't be read is a miss.
    debug.mockClear();
    const unreadable = new MemoryStorage();
    await session(unreadable).set("a", bytes(4, 1));
    const load = unreadable.load.bind(unreadable);
    vi.spyOn(unreadable, "load").mockImplementation(async (ns, key) => {
      if (key.includes("/a")) throw new Error("unreadable");
      return load(ns, key);
    });
    await expect(session(unreadable).get("a")).resolves.toBeUndefined();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

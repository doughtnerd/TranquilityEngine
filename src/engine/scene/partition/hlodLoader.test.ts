// ADR 0786 §2.3 (T21): HLOD proxies load by range from `hlod.mycocells`; a cancelled load never reports; a failed one
// says why; unloading drops the bytes; the description's layers are read leniently.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../Assets";
import { HlodProxyLoader, readHlodLayers } from "./hlodLoader";
import { DEFAULT_PARTITION, type HlodCellRecord } from "./types";

const cells: HlodCellRecord[] = [0, 1, 2].map((i) => ({ layer: 0, key: `0,${i},0`, bounds: [0, 0, 0, 1, 1, 1], offset: i * 4, length: 4 }));
const archive = Uint8Array.from({ length: 12 }, (_, i) => i);
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  Assets.clearSources();
  vi.restoreAllMocks();
});

describe("the HLOD proxy loader (ADR 0786 §2.3)", () => {
  it("reads each proxy's range, reports it once, drops a cancelled load, and frees bytes on unload", async () => {
    const reads: string[] = [];
    const loader = new HlodProxyLoader("hlod.mycocells", cells, async (url, offset, length, signal) => {
      reads.push(`${url} ${offset}+${length}`);
      await settle();
      if (signal?.aborted) throw new Error("aborted");
      if (offset === 8) throw new Error("HTTP 404");
      return archive.subarray(offset, offset + length);
    });
    const events: string[] = [];
    loader.bind({ loaded: (h) => events.push(`loaded ${h}`), failed: (h, why) => events.push(`failed ${h} ${why}`) });
    loader.load(0);
    loader.load(1);
    loader.load(2);
    loader.cancel(1);
    await settle();
    await settle();
    expect(reads).toEqual(["hlod.mycocells 0+4", "hlod.mycocells 4+4", "hlod.mycocells 8+4"]);
    expect(events).toEqual(["loaded 0", "failed 2 HTTP 404"]);
    expect([...loader.proxy(0)!]).toEqual([0, 1, 2, 3]);
    expect(loader.bytesLoaded).toBe(4);
    loader.unload(0);
    expect(loader.proxy(0)).toBeNull();
    expect(loader.bytesLoaded).toBe(0);
  });

  it("reads the description's layers leniently, and warns when it is missing", () => {
    Assets.addSource(Assets.fromObject({ "city.hlod.json": { layers: [{ cells: 4, loadRange: 3072 }, { cells: 16, loadRange: "always" }, { cells: -2, loadRange: "far" }] } }));
    expect(readHlodLayers({ ...DEFAULT_PARTITION, hlod: "city.hlod.json" })).toEqual([
      { cells: 4, loadRange: 3072 },
      { cells: 16, loadRange: "always" },
      { cells: 1, loadRange: 0 },
    ]);
    expect(readHlodLayers(DEFAULT_PARTITION)).toBeNull();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readHlodLayers({ ...DEFAULT_PARTITION, hlod: "gone.hlod.json" })).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("gone.hlod.json"));
  });
});

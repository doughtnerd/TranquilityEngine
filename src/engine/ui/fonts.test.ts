// Project UI fonts that fail to load are tried again: on the first request after a wait that doubles per failure in a
// row, and at once when the font file changes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../scene/Assets";
import { fontEpoch, fontFamilyOf } from "./fonts";

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("project fonts", () => {
  let now = 10_000;
  const failing = new Set<string>();
  const added: string[] = [];
  const source = { has: (p: string) => p.startsWith("fonts/"), get: (p: string) => `blob:${p}` };

  beforeEach(() => {
    class FakeFontFace {
      constructor(readonly family: string, readonly source: string) {}
      load() {
        return failing.has(this.family) ? Promise.reject(new Error("bad font")) : Promise.resolve(this);
      }
    }
    vi.stubGlobal("FontFace", FakeFontFace);
    vi.stubGlobal("document", { fonts: { add: (f: FakeFontFace) => added.push(f.family), delete: () => true } });
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    Assets.addSource(source);
  });
  afterEach(() => {
    Assets.removeSource(source);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("retry a failed font on a request after the wait, doubling the wait while it keeps failing", async () => {
    const family = "myco-font-fonts-a-ttf";
    failing.add(family);
    const tries = () => added.filter((f) => f === family).length;
    expect(fontFamilyOf("fonts/a.ttf")).toMatch(new RegExp(`^${family}, `));
    await flush();
    expect(tries()).toBe(1);
    fontFamilyOf("fonts/a.ttf");
    expect(tries()).toBe(1); // within the first wait (1 s)
    now += 1000;
    fontFamilyOf("fonts/a.ttf");
    fontFamilyOf("fonts/a.ttf"); // one try at a time
    expect(tries()).toBe(2);
    await flush();
    now += 1000;
    fontFamilyOf("fonts/a.ttf");
    expect(tries()).toBe(2); // the wait doubled to 2 s
    now += 1000;
    failing.delete(family);
    const before = fontEpoch();
    fontFamilyOf("fonts/a.ttf");
    expect(tries()).toBe(3);
    await flush();
    expect(fontEpoch()).toBe(before + 1); // it arrived: text measures again
    now += 120_000;
    fontFamilyOf("fonts/a.ttf");
    expect(tries()).toBe(3); // loaded: never tried again
  });

  it("retry a failed font at once when its file changes", async () => {
    const family = "myco-font-fonts-b-ttf";
    failing.add(family);
    fontFamilyOf("fonts/b.ttf");
    await flush();
    failing.delete(family);
    const before = fontEpoch();
    Assets.notifyChanged("fonts/b.ttf");
    expect(added.filter((f) => f === family)).toHaveLength(2);
    await flush();
    expect(fontEpoch()).toBe(before + 1);
  });
});

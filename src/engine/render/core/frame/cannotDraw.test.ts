// What the core frame cannot draw yet (ADR 0834; `core-frame.md` §2): one console warning a thing a surface, the first
// time the surface holds it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANNOT_DRAW, CannotDraw } from "./cannotDraw";

afterEach(() => vi.restoreAllMocks());

describe("the core frame's 'cannot draw yet' warnings", () => {
  it("warns once a key for a surface, every key on its own", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const said = new CannotDraw();
    expect(said.warnOnce("a thing")).toBe(true);
    expect(said.warnOnce("a thing")).toBe(false);
    expect(said.warnOnce("another thing")).toBe(true);
    for (let i = 0; i < 10; i++) said.warnOnce("a thing");
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]![0])).toMatch(/the core frame does not draw "a thing" yet; drawn without it/);
  });

  it("says each key again for another surface (another World)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    new CannotDraw().warnOnce("a thing");
    new CannotDraw().warnOnce("a thing");
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("lists the retasked rows, each row naming its task", () => {
    const task = (key: string): string | undefined => CANNOT_DRAW.find((e) => e.key === key)?.task;
    expect(["virtualShadows"].map(task)).toEqual([undefined]); // drawn (task D8b‴)
    expect(task("terrainLightmaps")).toBe("CM4");
    for (const entry of CANNOT_DRAW) expect(entry.task).not.toBe("");
  });

  it("has no row for what the GPU draws now: static blocks, HLOD proxies, LOD crossfade (task D24), material overrides (task D21′), vertex colours (task D3′), clusters (task D8b″), impostors and morph targets (task D14), a mesh's lightmap (task LM; a terrain's has its own row)", () => {
    const keys = new Set(CANNOT_DRAW.map((e) => e.key));
    for (const key of ["staticBlocks", "hlodProxies", "lodCrossfade", "materialOverrides", "vertexColours", "clusters", "impostors", "morphTargets", "lightmaps"]) expect(keys.has(key)).toBe(false);
  });

  it("names a table entry's thing and task in the design's words, each entry's key unique", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const keys = CANNOT_DRAW.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    const said = new CannotDraw();
    for (const entry of CANNOT_DRAW) {
      said.warnOnce(entry.key);
      expect(String(warn.mock.lastCall![0])).toBe(`[myco] the core frame does not draw ${entry.what} yet (task ${entry.task}); drawn without it.`);
    }
  });
});

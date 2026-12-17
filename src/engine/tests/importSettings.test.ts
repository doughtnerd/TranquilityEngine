import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../index";
import { sidecarValue } from "../scene/Assets";
import {
  defaultImportSettings,
  formatImportSettings,
  importCompanionAsset,
  importCompanionPaths,
  isImportCompanionPath,
  isSidecarPath,
  parseImportSettings,
  sidecarAsset,
  sidecarPath,
  splitSpriteRef,
  whyNotSliceName,
  type ImportSettings,
} from "../scene/importSettings";
import { spriteFrame } from "../render/spriteFrame";

/** The sidecar file's JSON object for `settings`. */
const importSettingsJSON = (settings: ImportSettings): Record<string, unknown> => JSON.parse(formatImportSettings(settings));

afterEach(() => Assets.clearSources());

describe("sidecar paths and slice references", () => {
  it("names a sidecar after its asset", () => {
    expect(sidecarPath("images/player.png")).toBe("images/player.png.meta.json");
    expect(isSidecarPath("images/player.png.meta.json")).toBe(true);
    expect(isSidecarPath("scenes/main.scene.json")).toBe(false);
    expect(sidecarAsset("images/player.png.meta.json")).toBe("images/player.png");
  });

  it("splits a slice reference at #", () => {
    expect(splitSpriteRef("asset:images/sheet.png#walk_0")).toEqual({ path: "images/sheet.png", slice: "walk_0" });
    expect(splitSpriteRef("images/sheet.png")).toEqual({ path: "images/sheet.png", slice: null });
    expect(splitSpriteRef("")).toEqual({ path: "", slice: null });
  });

  it("checks slice names", () => {
    expect(whyNotSliceName("walk_0")).toBeNull();
    expect(whyNotSliceName("")).toMatch(/empty/);
    expect(whyNotSliceName("a#b")).toMatch(/#/);
    expect(whyNotSliceName("a", ["a"])).toMatch(/already/);
  });
});

describe("parseImportSettings", () => {
  it("gives the defaults for a missing sidecar", () => {
    expect(parseImportSettings(undefined).settings).toEqual(defaultImportSettings());
    expect(parseImportSettings({ format: "myco.import@1" }).settings).toEqual(defaultImportSettings());
  });

  it("wraps automatically unless the sidecar says otherwise, and writes an explicit clamp (ADR 0787)", () => {
    expect(defaultImportSettings().wrap).toBe("auto");
    expect(parseImportSettings({ format: "myco.import@1", wrap: "auto" }).settings.wrap).toBe("auto");
    expect(parseImportSettings({ format: "myco.import@1", wrap: "clamp" }).settings.wrap).toBe("clamp");
    expect(JSON.parse(formatImportSettings({ ...defaultImportSettings(), wrap: "clamp" }))).toEqual({ format: "myco.import@1", wrap: "clamp" });
    expect(JSON.parse(formatImportSettings(defaultImportSettings()))).toEqual({ format: "myco.import@1" });
  });

  it("reads every setting, with slice pivots defaulting to the image's", () => {
    const { settings, problems } = parseImportSettings({
      format: "myco.import@1",
      pixelsPerUnit: 16,
      filter: "point",
      wrap: "repeat",
      mipmaps: false,
      pivot: [0.5, 0],
      volume: 0.5,
      stream: true,
      sprites: [
        { name: "a", rect: [0, 0, 8, 8], pivot: [0, 0], border: [1, 1, 1, 1] },
        { name: "b", rect: [8, 0, 8, 8] },
      ],
    });
    expect(problems).toEqual([]);
    expect(settings).toMatchObject({ pixelsPerUnit: 16, filter: "point", wrap: "repeat", mipmaps: false, pivot: [0.5, 0], volume: 0.5, stream: true });
    expect(settings.sprites).toEqual([
      { name: "a", rect: [0, 0, 8, 8], pivot: [0, 0], border: [1, 1, 1, 1] },
      { name: "b", rect: [8, 0, 8, 8], pivot: [0.5, 0] },
    ]);
  });

  it("reads audio loopStart and loopEnd in seconds, leniently", () => {
    const ok = parseImportSettings({ format: "myco.import@1", loopStart: 1.5, loopEnd: 7.25 });
    expect(ok.problems).toEqual([]);
    expect(ok.settings).toMatchObject({ loopStart: 1.5, loopEnd: 7.25 });
    expect(importSettingsJSON(ok.settings)).toMatchObject({ loopStart: 1.5, loopEnd: 7.25 });
    expect(parseImportSettings({ format: "myco.import@1", loopEnd: 2 }).settings).toMatchObject({ loopStart: null, loopEnd: 2 });
    const bad = parseImportSettings({ format: "myco.import@1", loopStart: "x", loopEnd: -1 });
    expect(bad.problems).toHaveLength(2);
    expect(bad.settings).toMatchObject({ loopStart: null, loopEnd: null });
    const inverted = parseImportSettings({ format: "myco.import@1", loopStart: 5, loopEnd: 2 });
    expect(inverted.problems).toHaveLength(1);
    expect(inverted.settings).toMatchObject({ loopStart: null, loopEnd: null });
  });

  it("reads the audio ambisonic block (ADR 0162 §2.4), leniently, and writes only what differs", () => {
    const base = { format: "myco.import@1" };
    expect(parseImportSettings(base).settings.ambisonic).toBeNull();
    const full = parseImportSettings({ ...base, ambisonic: { order: 3, convention: "fuma" } });
    expect(full.problems).toEqual([]);
    expect(full.settings.ambisonic).toEqual({ order: 3, convention: "fuma" });
    expect(importSettingsJSON(full.settings).ambisonic).toEqual({ order: 3, convention: "fuma" });
    // Order inferred, convention AmbiX: an empty block still marks the clip ambisonic.
    const bare = parseImportSettings({ ...base, ambisonic: {} });
    expect(bare.settings.ambisonic).toEqual({ order: null, convention: "ambix" });
    expect(importSettingsJSON(bare.settings).ambisonic).toEqual({});
    expect(importSettingsJSON(parseImportSettings({ ...base, ambisonic: { order: 2, convention: "ambix" } }).settings).ambisonic).toEqual({ order: 2 });
    expect(importSettingsJSON(defaultImportSettings())).not.toHaveProperty("ambisonic");
    expect(formatImportSettings(full.settings)).toContain('"ambisonic"');
    // Bad values never throw: each is a problem and falls back.
    const bad = parseImportSettings({ ...base, ambisonic: { order: 4, convention: "b-format" } });
    expect(bad.problems).toHaveLength(2);
    expect(bad.settings.ambisonic).toEqual({ order: null, convention: "ambix" });
    const notObject = parseImportSettings({ ...base, ambisonic: true });
    expect(notObject.problems).toHaveLength(1);
    expect(notObject.settings.ambisonic).toBeNull();
    expect(parseImportSettings(JSON.parse(formatImportSettings(full.settings))).settings.ambisonic).toEqual({ order: 3, convention: "fuma" });
  });

  it("skips bad values and slices, listing why", () => {
    const { settings, problems } = parseImportSettings({
      format: "myco.import@1",
      filter: "cubic",
      pixelsPerUnit: -1,
      sprites: [{ name: "a", rect: [0, 0, 1, 1] }, { name: "a", rect: [1, 0, 1, 1] }, { name: "z", rect: [0, 0, 0, 4] }, { rect: [0, 0, 1, 1] }],
    });
    expect(settings.filter).toBe("linear");
    expect(settings.pixelsPerUnit).toBe(0);
    expect(settings.sprites.map((s) => s.name)).toEqual(["a"]);
    expect(problems).toHaveLength(5);
  });

  it("refuses another format", () => {
    expect(() => parseImportSettings({ format: "myco.import@2" })).toThrow(/newer than this build reads/);
    expect(() => parseImportSettings({ format: "myco.material@1" })).toThrow(/myco.import@1/);
  });
});

describe("writing sidecars", () => {
  it("writes the format and only what differs from the defaults", () => {
    expect(importSettingsJSON(defaultImportSettings())).toEqual({ format: "myco.import@1" });
    const s = { ...defaultImportSettings(), filter: "point" as const, pixelsPerUnit: 32 };
    expect(importSettingsJSON(s)).toEqual({ format: "myco.import@1", pixelsPerUnit: 32, filter: "point" });
  });

  it("formats one slice per line and round-trips", () => {
    const s = { ...defaultImportSettings(), pivot: [0.5, 0] as [number, number], sprites: [{ name: "walk, 0", rect: [0, 0, 16, 16] as [number, number, number, number], pivot: [0.5, 0] as [number, number] }] };
    const text = formatImportSettings(s);
    expect(text).toBe(
      '{\n  "format": "myco.import@1",\n  "pivot": [0.5, 0],\n  "sprites": [\n    { "name": "walk, 0", "rect": [0, 0, 16, 16], "pivot": [0.5, 0] }\n  ]\n}\n',
    );
    expect(parseImportSettings(JSON.parse(text)).settings).toEqual(s);
  });

  it("keeps top-level keys it doesn't know when the sidecar is rewritten (ADR 0574)", () => {
    const file = { format: "myco.import@1", filter: "point", futureKey: { a: [1, 2] }, "tool.note": "hi" };
    const { settings, problems } = parseImportSettings(file);
    expect(problems).toEqual([]);
    const edited = { ...settings, pixelsPerUnit: 16 };
    expect(importSettingsJSON(edited)).toEqual({ format: "myco.import@1", pixelsPerUnit: 16, filter: "point", futureKey: { a: [1, 2] }, "tool.note": "hi" });
  });
});

describe("Assets.importSettings", () => {
  it("reads the sidecar through the asset sources, defaults without one, and re-reads a changed sidecar", () => {
    const files: Record<string, unknown> = {
      "images/a.png": "blob:a",
      "images/a.png.meta.json": { format: "myco.import@1", filter: "point", sprites: [{ name: "x", rect: [0, 0, 2, 2] }] },
      "images/b.png": "blob:b",
    };
    Assets.addSource(Assets.fromObject(files));
    expect(Assets.importSettings("asset:images/a.png").filter).toBe("point");
    expect(Assets.importSettings("images/a.png#x").sprites[0].name).toBe("x"); // a slice reads its image's
    expect(Assets.importSettings("images/b.png")).toEqual(defaultImportSettings());
    const before = sidecarValue("images/a.png");
    files["images/a.png.meta.json"] = { format: "myco.import@1", filter: "linear" };
    expect(sidecarValue("images/a.png")).not.toBe(before);
    expect(Assets.importSettings("images/a.png").filter).toBe("linear");
  });

  it("warns about a bad sidecar and uses the defaults", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    Assets.addSource(Assets.fromObject({ "a.png.meta.json": { format: "nope" } }));
    expect(Assets.importSettings("a.png")).toEqual(defaultImportSettings());
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/unknown format/));
    warn.mockRestore();
  });
});

describe("spriteFrame", () => {
  const settings = parseImportSettings({
    format: "myco.import@1",
    pixelsPerUnit: 10,
    pivot: [0.5, 0],
    sprites: [{ name: "walk", rect: [20, 0, 20, 10], pivot: [0, 1] }],
  }).settings;

  it("draws the whole image at the sidecar's pixels per unit and pivot", () => {
    expect(spriteFrame(settings, null, 40, 20, { component: 0, project: 100 })).toEqual({ uv: null, size: [4, 2], pivot: [0.5, 0], border: null, fill: "stretch", pixelsPerUnit: 10, pixelSize: [40, 20], missingSlice: false });
  });

  it("draws a slice's rectangle (UVs with v up) at its size and pivot", () => {
    const f = spriteFrame(settings, "walk", 40, 20, { component: 0, project: 100 });
    expect(f.uv).toEqual([0.5, 0.5, 1, 1]); // the top-right quarter
    expect(f.size).toEqual([2, 1]);
    expect(f.pivot).toEqual([0, 1]);
  });

  it("prefers the component's pixels per unit, then the sidecar's, then the project's; size overrides", () => {
    expect(spriteFrame(settings, "walk", 40, 20, { component: 20, project: 100 }).size).toEqual([1, 0.5]);
    expect(spriteFrame(defaultImportSettings(), null, 40, 20, { component: 0, project: 100 }).size).toEqual([0.4, 0.2]);
    expect(spriteFrame(settings, "walk", 40, 20, { component: 0, project: 100 }, { x: 3, y: 3 }).size).toEqual([3, 3]);
  });

  it("flags a missing slice and draws the whole image", () => {
    const f = spriteFrame(settings, "gone", 40, 20, { component: 0, project: 100 });
    expect(f).toMatchObject({ uv: null, missingSlice: true, size: [4, 2] });
  });
});

describe("the clusters import setting (ADR 0781 §1)", () => {
  const parse = (clusters: unknown) => parseImportSettings({ format: "myco.import@1", clusters });
  const defaults = { maxError: 0, attributes: true, minTriangles: 20000 };

  it("is null when absent or null", () => {
    expect(defaultImportSettings().clusters).toBeNull();
    expect(parseImportSettings({ format: "myco.import@1" }).settings.clusters).toBeNull();
    expect(parse(null)).toMatchObject({ settings: { clusters: null }, problems: [] });
    expect("clusters" in importSettingsJSON(defaultImportSettings())).toBe(false);
  });

  it("reads valid keys, and fills missing ones from the defaults", () => {
    expect(parse({ maxError: 0.25, attributes: false, minTriangles: 0 })).toMatchObject({ settings: { clusters: { maxError: 0.25, attributes: false, minTriangles: 0 } }, problems: [] });
    expect(parse({})).toMatchObject({ settings: { clusters: defaults }, problems: [] });
    expect(parse({ maxError: 1, minTriangles: 100_000_000 }).settings.clusters).toEqual({ ...defaults, maxError: 1, minTriangles: 100_000_000 });
  });

  it.each([
    ["maxError", -0.1], ["maxError", 1.5], ["maxError", "0.5"], ["maxError", Number.NaN],
    ["attributes", 1], ["attributes", "true"],
    ["minTriangles", -1], ["minTriangles", 1.5], ["minTriangles", 100_000_001], ["minTriangles", "9"],
  ])("replaces a bad %s (%j) with its default, with a problem", (key, value) => {
    const { settings, problems } = parse({ maxError: 0.5, attributes: false, minTriangles: 7, [key]: value });
    const expected = { maxError: 0.5, attributes: false, minTriangles: 7 } as Record<string, unknown>;
    expected[key] = (defaults as Record<string, unknown>)[key];
    expect(settings.clusters).toEqual(expected);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`clusters.${key}`);
  });

  it("drops a clusters that isn't an object, with a problem", () => {
    const { settings, problems } = parse("on");
    expect(settings.clusters).toBeNull();
    expect(problems).toHaveLength(1);
  });

  it("writes every key to the sidecar and reads it back", () => {
    const settings = { ...defaultImportSettings(), clusters: { maxError: 0.125, attributes: false, minTriangles: 5000 } };
    expect(importSettingsJSON(settings).clusters).toEqual({ maxError: 0.125, attributes: false, minTriangles: 5000 });
    expect(importSettingsJSON({ ...defaultImportSettings(), clusters: defaults }).clusters).toEqual(defaults);
    expect(parseImportSettings(importSettingsJSON(settings))).toMatchObject({ settings: { clusters: settings.clusters }, problems: [] });
  });
});

describe("the distanceField import setting (ADR 0784 §1)", () => {
  const parse = (distanceField: unknown) => parseImportSettings({ format: "myco.import@1", distanceField });

  it("is on by default, at 64 one-sided, and left out of the sidecar", () => {
    expect(defaultImportSettings().distanceField).toEqual({ resolution: 64, twoSided: false });
    expect(parseImportSettings({ format: "myco.import@1" }).settings.distanceField).toEqual({ resolution: 64, twoSided: false });
    expect("distanceField" in importSettingsJSON(defaultImportSettings())).toBe(false);
    expect("distanceField" in importSettingsJSON({ ...defaultImportSettings(), distanceField: { resolution: 64, twoSided: false } })).toBe(false);
  });

  it("reads off, and a build with each key in range", () => {
    expect(parse("off")).toMatchObject({ settings: { distanceField: "off" }, problems: [] });
    expect(parse({ resolution: 16, twoSided: true })).toMatchObject({ settings: { distanceField: { resolution: 16, twoSided: true } }, problems: [] });
    expect(parse({ resolution: 128 }).settings.distanceField).toEqual({ resolution: 128, twoSided: false });
    expect(parse({})).toMatchObject({ settings: { distanceField: { resolution: 64, twoSided: false } }, problems: [] });
  });

  it.each([
    [{ resolution: 15 }, "resolution"],
    [{ resolution: 129 }, "resolution"],
    [{ resolution: 32.5 }, "resolution"],
    [{ twoSided: "yes" }, "twoSided"],
  ])("replaces a bad key with its default, with a problem: %j", (raw, key) => {
    const { settings, problems } = parse(raw);
    expect(settings.distanceField).toEqual({ resolution: 64, twoSided: false });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`distanceField.${key}`);
  });

  it("reads anything else as the default, with a problem", () => {
    const { settings, problems } = parse("on");
    expect(settings.distanceField).toEqual({ resolution: 64, twoSided: false });
    expect(problems).toHaveLength(1);
  });

  it("writes off and a changed build, and reads them back", () => {
    for (const distanceField of ["off", { resolution: 96, twoSided: false }, { resolution: 64, twoSided: true }] as const) {
      const json = importSettingsJSON({ ...defaultImportSettings(), distanceField });
      expect(json.distanceField).toEqual(distanceField);
      expect(parseImportSettings(json)).toMatchObject({ settings: { distanceField }, problems: [] });
    }
  });

  it("keeps a model's .sdf as an import companion", () => {
    expect(importCompanionPaths("models/a.glb")).toContain("models/a.glb.sdf");
    expect(isImportCompanionPath("models/a.glb.sdf")).toBe(true);
    expect(isImportCompanionPath("models/A.GLB.SDF")).toBe(true);
    expect(importCompanionAsset("models/a.glb.sdf")).toBe("models/a.glb");
    expect(importCompanionAsset("models/a.glb.lightmapuv")).toBe("models/a.glb");
    expect(importCompanionAsset("models/a.glb.meta.json")).toBe("models/a.glb");
    expect(isImportCompanionPath("models/a.glb")).toBe(false);
  });
});

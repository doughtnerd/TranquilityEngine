// ADR 0690 §5, §6, §8: the renderer-neutral lightmap rules: the scene's Lightmapping settings, the
// `myco.lightmaps@1` file, chart packing, the bake input hash, directional encode/decode and RGBD, each through its
// module's own interface.
import { describe, expect, it } from "vitest";
import { decodeDirection, encodeDirections, shadeDirectional } from "./directional";
import { formatLightmaps, lightmapsFileOf, parseLightmaps, placementOf, type LightmapsFile } from "./format";
import { hashBakeInputs, lightInput, rendererInput, type BakeInputs } from "./inputHash";
import { applyScaleOffset, packCharts, uvChartStats, type LightmapChart } from "./packing";
import { decodeRGBD, encodeRGBD, rgbdScaleFor } from "./rgbd";
import { DEFAULT_LIGHTMAP_SETTINGS, lightmapSettingsJson, parseLightmapSettings, sceneLightmapSettings } from "./settings";

describe("Lightmapping settings (ADR 0690 §5)", () => {
  it("defaults every key, and reads a scene's section", () => {
    expect(parseLightmapSettings(undefined)).toEqual({ texelsPerUnit: 20, maxAtlasSize: 2048, samples: 256, bounces: 3, directional: true, denoise: true, filtering: "bilinear" });
    const problems: string[] = [];
    const s = sceneLightmapSettings({ preload: [], lightmapping: { texelsPerUnit: 8, directional: false, filtering: "point" } }, problems);
    expect(problems).toEqual([]);
    expect(s).toEqual({ ...DEFAULT_LIGHTMAP_SETTINGS, texelsPerUnit: 8, directional: false, filtering: "point" });
  });

  it("round-trips through the scene file, writing only what differs", () => {
    expect(lightmapSettingsJson(DEFAULT_LIGHTMAP_SETTINGS)).toBeUndefined();
    const s = { ...DEFAULT_LIGHTMAP_SETTINGS, samples: 64, bounces: 1, denoise: false };
    const json = lightmapSettingsJson(s);
    expect(json).toEqual({ samples: 64, bounces: 1, denoise: false });
    expect(parseLightmapSettings(JSON.parse(JSON.stringify(json)))).toEqual(s);
  });

  it("is lenient: broken values take their default or nearest allowed value, each with a problem", () => {
    const problems: string[] = [];
    const s = parseLightmapSettings({ texelsPerUnit: "x", maxAtlasSize: 3000, samples: 0.4, bounces: 99, directional: "yes", filtering: "trilinear" }, problems);
    expect(s).toEqual({ ...DEFAULT_LIGHTMAP_SETTINGS, maxAtlasSize: 2048, samples: 1, bounces: 16 });
    expect(problems).toHaveLength(6);
    expect(problems.join("\n")).toMatch(/maxAtlasSize 3000 .* using 2048/);
    const whole: string[] = [];
    expect(parseLightmapSettings([1, 2], whole)).toBe(DEFAULT_LIGHTMAP_SETTINGS);
    expect(whole).toHaveLength(1);
  });
});

describe("the myco.lightmaps@1 file (ADR 0690 §6)", () => {
  const file: LightmapsFile = {
    settings: { ...DEFAULT_LIGHTMAP_SETTINGS, texelsPerUnit: 10 },
    inputHash: "0123456789abcdef",
    atlases: [
      { width: 512, height: 256, light: "light-0.png", direction: "dir-0.png" },
      { width: 64, height: 64, light: "light-1.png", scale: 16 },
    ],
    renderers: {
      "wall": { atlas: 0, scaleOffset: [0.5, 0.25, 0.125, 0] },
      "crate/lid": { meshes: [{ atlas: 1, scaleOffset: [1, 1, 0, 0] }, null] },
    },
  };

  it("lives beside its scene", () => {
    expect(lightmapsFileOf("scenes/bay.scene.json")).toBe("scenes/bay.lightmaps/lightmaps.json");
    expect(lightmapsFileOf("Boss.Scene.JSON")).toBe("Boss.lightmaps/lightmaps.json");
  });

  it("round-trips, written with sorted keys and number lists on one line", () => {
    const text = formatLightmaps(file);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('"scaleOffset": [0.5, 0.25, 0.125, 0]');
    expect(text.indexOf('"crate/lid"')).toBeLessThan(text.indexOf('"wall"'));
    const { file: back, problems } = parseLightmaps(JSON.parse(text));
    expect(problems).toEqual([]);
    expect(back).toEqual(file);
    expect(formatLightmaps(back!)).toBe(text);
    expect(placementOf(back!.renderers.wall, 3)).toEqual({ atlas: 0, scaleOffset: [0.5, 0.25, 0.125, 0] });
    expect(placementOf(back!.renderers["crate/lid"], 1)).toBeNull();
    expect(placementOf(undefined, 0)).toBeNull();
  });

  it("is lenient: broken entries go with a problem, the rest loads", () => {
    const { file: back, problems } = parseLightmaps({
      format: "myco.lightmaps@1",
      inputHash: 5,
      atlases: [{ width: 16, height: 16, light: "../escape.png" }, { width: 32, height: 32, light: "light-1.png", direction: "a/b.png" }],
      renderers: { a: { atlas: 7, scaleOffset: [1, 1, 0, 0] }, b: { atlas: 1, scaleOffset: [1, 1] }, c: { atlas: 1, scaleOffset: [1, 1, 0, 0] }, d: "x" },
    });
    expect(back!.inputHash).toBe("");
    expect(back!.atlases[0]).toEqual({ width: 0, height: 0, light: "" }); // keeps its place; its renderers fall back
    expect(back!.atlases[1]).toEqual({ width: 32, height: 32, light: "light-1.png" });
    const scales = parseLightmaps({ format: "myco.lightmaps@1", inputHash: "", atlases: [{ width: 4, height: 4, light: "a.png", scale: -2 }, { width: 4, height: 4, light: "b.png", scale: 1 }] });
    expect(scales.file!.atlases.map((a) => a.scale)).toEqual([undefined, undefined]); // a bad scale reads as 1, with a problem
    expect(scales.problems).toHaveLength(1);
    expect(Object.keys(back!.renderers)).toEqual(["c"]);
    expect(problems.length).toBeGreaterThanOrEqual(6);
    expect(parseLightmaps({ format: "myco.lightmaps@2" }).file).toBeNull();
  });
});

describe("chart packing (ADR 0690 §8)", () => {
  /** A chart of `w × h` metres filling its UV2 square. */
  const chart = (id: string, w: number, h: number, scale = 1): LightmapChart => ({ id, uvBounds: [0, 0, w >= h ? 1 : w / h, w >= h ? h / w : 1], surfaceArea: w * h, lightmapScale: scale });
  /** Every placement's padded rectangle, checked not to overlap another in its atlas and to fit it. */
  const checkLayout = (charts: readonly LightmapChart[], result: ReturnType<typeof packCharts>, pad: number) => {
    expect(result.placements).toHaveLength(charts.length);
    for (const a of result.atlases) {
      expect(Math.log2(a.width) % 1).toBe(0);
      expect(Math.log2(a.height) % 1).toBe(0);
    }
    result.placements.forEach((p, i) => {
      const atlas = result.atlases[p.atlas]!;
      const r = p.rect;
      expect(r.x - pad).toBeGreaterThanOrEqual(0);
      expect(r.y - pad).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width + pad).toBeLessThanOrEqual(atlas.width);
      expect(r.y + r.height + pad).toBeLessThanOrEqual(atlas.height);
      for (let j = 0; j < i; j++) {
        const q = result.placements[j]!;
        if (q.atlas !== p.atlas) continue;
        const apart = r.x - pad >= q.rect.x + q.rect.width + pad || q.rect.x - pad >= r.x + r.width + pad || r.y - pad >= q.rect.y + q.rect.height + pad || q.rect.y - pad >= r.y + r.height + pad;
        expect(apart, `${p.id} overlaps ${q.id}`).toBe(true);
      }
      // The scale-offset maps the chart's UV2 bounds onto its rectangle.
      const [u0, v0, u1, v1] = charts[i]!.uvBounds;
      const [x0, y0, x1, y1] = applyScaleOffset([u0, v0, u1, v1], p.scaleOffset);
      expect(x0! * atlas.width).toBeCloseTo(r.x, 6);
      expect(y0! * atlas.height).toBeCloseTo(r.y, 6);
      expect(x1! * atlas.width).toBeCloseTo(r.x + r.width, 6);
      expect(y1! * atlas.height).toBeCloseTo(r.y + r.height, 6);
    });
  };

  it("sizes charts by texels per unit × lightmap scale × surface area", () => {
    const r = packCharts([chart("a", 2, 1), chart("b", 1, 1, 2)], { texelsPerUnit: 10, maxAtlasSize: 1024, padding: 2 });
    expect(r.placements[0]!.rect).toMatchObject({ width: 20, height: 10 });
    expect(r.placements[1]!.rect).toMatchObject({ width: 20, height: 20 });
    // A chart covering a quarter of its bounds gets twice the texels on each side for the same surface.
    const sparse = packCharts([{ id: "s", uvBounds: [0, 0, 1, 1], uvArea: 0.25, surfaceArea: 1 }], { texelsPerUnit: 10, maxAtlasSize: 1024 });
    expect(sparse.placements[0]!.rect).toMatchObject({ width: 20, height: 20 });
  });

  it("gives a chart that asks for its own texels per UV unit that many, whatever its area (a terrain's lightmap)", () => {
    const r = packCharts([{ id: "t", uvBounds: [0, 0, 1, 1], surfaceArea: 1e6, texelsPerUv: 64 }], { texelsPerUnit: 10, maxAtlasSize: 1024 });
    expect(r.placements[0]!.rect).toMatchObject({ width: 64, height: 64 });
  });

  it("packs many charts without overlap into power-of-two atlases, deterministically", () => {
    const charts: LightmapChart[] = [];
    let seed = 7;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 120; i++) charts.push(chart(`c${i}`, 0.2 + rand() * 3, 0.2 + rand() * 2, rand() < 0.2 ? 2 : 1));
    const opts = { texelsPerUnit: 40, maxAtlasSize: 512, padding: 2 };
    const a = packCharts(charts, opts);
    checkLayout(charts, a, 2);
    expect(a.atlases.length).toBeGreaterThan(1); // more than one 512² holds
    expect(a.atlases.every((x) => x.width <= 512 && x.height <= 512)).toBe(true);
    expect(packCharts(charts, opts)).toEqual(a);
    // The order charts come in doesn't change where each goes.
    const shuffled = [...charts].reverse();
    const b = packCharts(shuffled, opts);
    const byId = new Map(b.placements.map((p) => [p.id, p]));
    for (const p of a.placements) expect(byId.get(p.id)).toEqual(p);
  });

  it("shrinks an atlas to what it holds and scales a chart too big for any atlas down to fit", () => {
    const small = packCharts([chart("a", 1, 1)], { texelsPerUnit: 10, maxAtlasSize: 2048 });
    expect(small.atlases).toEqual([{ width: 16, height: 16 }]);
    const big = [chart("huge", 100, 50)];
    const r = packCharts(big, { texelsPerUnit: 20, maxAtlasSize: 256, padding: 2 });
    expect(r.problems).toHaveLength(1);
    checkLayout(big, r, 2);
    expect(r.placements[0]!.rect.width).toBe(252);
  });

  it("measures a chart's UV2 bounds and area from its triangles", () => {
    const stats = uvChartStats([0.1, 0.2, 0.5, 0.2, 0.1, 0.6, 0.5, 0.6], [0, 1, 2, 1, 3, 2]);
    expect(stats.uvBounds.map((v) => +v.toFixed(6))).toEqual([0.1, 0.2, 0.5, 0.6]);
    expect(stats.uvArea).toBeCloseTo(0.16, 6);
  });
});

describe("the bake input hash (ADR 0690 §6)", () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const inputs = (): BakeInputs => ({
    renderers: [
      rendererInput("floor", identity, "builtin:plane", "", 1, [{ albedo: [0.8, 0.8, 0.8, 1], emission: [0, 0, 0] }]),
      rendererInput("wall", identity, "asset:models/wall.glb#Wall", "v3", 2, [{ albedo: [1, 0, 0, 1], emission: [0, 0, 0], textures: ["asset:t.png"] }]),
    ],
    lights: [lightInput("sun", "baked", "directional", [0, 1, 1, 1, 0, 0, 0, 0, -1, 0])],
    environment: { key: "sky", strings: ["asset:skies/day.sky.json"] },
    settings: DEFAULT_LIGHTMAP_SETTINGS,
  });

  it("is stable: the same inputs in any order hash the same, -0 as 0", () => {
    const a = hashBakeInputs(inputs());
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    const reordered = inputs();
    expect(hashBakeInputs({ ...reordered, renderers: [...reordered.renderers].reverse() })).toBe(a);
    const negZero = inputs();
    expect(hashBakeInputs({ ...negZero, lights: [lightInput("sun", "baked", "directional", [-0, 1, 1, 1, 0, 0, 0, 0, -1, 0]), ...negZero.lights.slice(1)] })).toBe(a);
  });

  it("changes with anything the bake read", () => {
    const a = hashBakeInputs(inputs());
    const changes: ((i: BakeInputs) => BakeInputs)[] = [
      (i) => ({ ...i, renderers: [rendererInput("floor", [...identity.slice(0, 12), 0, 0.001, 0, 1], "builtin:plane", "", 1, [{ albedo: [0.8, 0.8, 0.8, 1], emission: [0, 0, 0] }]), i.renderers[1]!] }),
      (i) => ({ ...i, renderers: [i.renderers[0]!, rendererInput("wall", identity, "asset:models/wall.glb#Wall", "v4", 2, [{ albedo: [1, 0, 0, 1], emission: [0, 0, 0], textures: ["asset:t.png"] }])] }),
      (i) => ({ ...i, renderers: [rendererInput("floor", identity, "builtin:plane", "", 1, [{ albedo: [0.8, 0.8, 0.8, 1], emission: [0.1, 0, 0] }]), i.renderers[1]!] }),
      (i) => ({ ...i, renderers: [i.renderers[0]!] }),
      (i) => ({ ...i, lights: [lightInput("sun", "mixed", "directional", [0, 1, 1, 1, 0, 0, 0, 0, -1, 0])] }),
      (i) => ({ ...i, lights: [lightInput("sun", "baked", "directional", [0, 1, 1, 1.5, 0, 0, 0, 0, -1, 0])] }),
      (i) => ({ ...i, environment: null }),
      (i) => ({ ...i, settings: { ...i.settings, bounces: 2 } }),
      (i) => ({ ...i, settings: { ...i.settings, directional: false } }),
    ];
    const seen = new Set([a]);
    for (const change of changes) {
      const h = hashBakeInputs(change(inputs()));
      expect(seen.has(h)).toBe(false);
      seen.add(h);
    }
  });
});

describe("directional lightmaps (ADR 0690 §5)", () => {
  it("decodes a direction within one 8-bit step of what was stored", () => {
    const dirs: number[] = [];
    let seed = 3;
    const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < 500; i++) {
      const v = [rand(), rand(), rand()];
      const len = Math.hypot(v[0]!, v[1]!, v[2]!) || 1;
      const k = Math.abs(rand()) / len; // length up to 1: how directional
      dirs.push(v[0]! * k, v[1]! * k, v[2]! * k);
    }
    const bytes = encodeDirections(dirs, null);
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 500; i++) {
      decodeDirection(bytes, i, out);
      for (let c = 0; c < 3; c++) expect(Math.abs(out[c]! - dirs[i * 3 + c]!)).toBeLessThanOrEqual(1 / 255 + 1e-9);
    }
  });

  it("shades the baked normal with exactly the baked irradiance, brighter toward the light, flat without a direction", () => {
    const normal = [0, 1, 0];
    const bytes = encodeDirections([0.6, 0.6, 0], normal);
    const d = [0, 0, 0, 0];
    decodeDirection(bytes, 0, d);
    expect(shadeDirectional(d, 0, 1, 0)).toBeCloseTo(1, 2);
    const toward = Math.SQRT1_2;
    expect(shadeDirectional(d, toward, toward, 0)).toBeGreaterThan(1.1); // (0.5·0.85 + 0.5) / 0.8
    expect(shadeDirectional(d, -toward, toward, 0)).toBeCloseTo(0.625, 1); // 0.5 / 0.8
    const flat = encodeDirections([0, 0, 0], normal);
    decodeDirection(flat, 0, d);
    for (const n of [[0, 1, 0], [1, 0, 0], [0, 0, -1]]) expect(shadeDirectional(d, n[0]!, n[1]!, n[2]!)).toBeCloseTo(1, 1);
  });
});

describe("RGBD (ADR 0690 §6)", () => {
  it("matches Babylon's toRGBD byte for byte on known values", () => {
    // 0.5: D = floor(255 / 0.5) = 510 → 255; rgb = (0.5 · 1)^(1/2.2) = 0.7297 → 186.
    expect([...encodeRGBD([0.5, 0.5, 0.5])]).toEqual([186, 186, 186, 255]);
    // 4: D = floor(63.75) = 63; 4 · 63 / 255 = 0.988 → 0.9946^… → 254.
    expect([...encodeRGBD([4, 0, 0])]).toEqual([Math.round((4 * (63 / 255)) ** (1 / 2.2) * 255), 0, 0, 63]);
    // Black keeps the largest D; past 255 D is 1 and the colour saturates.
    expect([...encodeRGBD([0, 0, 0])]).toEqual([0, 0, 0, 255]);
    expect([...encodeRGBD([1000, -1, Number.NaN])]).toEqual([255, 0, 0, 1]);
  });

  it("round-trips HDR values within the precision of the texel's brightest channel", () => {
    const values: number[] = [];
    for (let i = 0; i < 300; i++) values.push(Math.exp((i % 37) / 4 - 4) * ((i % 3) + 1) * 0.3, Math.exp((i % 23) / 5 - 3), (i % 11) / 7);
    const bytes = encodeRGBD(values);
    const out = [0, 0, 0];
    for (let i = 0; i < 300; i++) {
      decodeRGBD(bytes, i, out);
      const max = Math.max(values[i * 3]!, values[i * 3 + 1]!, values[i * 3 + 2]!);
      for (let c = 0; c < 3; c++) expect(Math.abs(out[c]! - values[i * 3 + c]!)).toBeLessThanOrEqual(max * 0.012 + 1e-4);
    }
  });

  it("scales light in physical units into its range by a power of two, and back, instead of clipping at 255", () => {
    expect(rgbdScaleFor([0, 12, 255])).toBe(1);
    expect(rgbdScaleFor([3000, 10, 1])).toBe(16); // 3000 / 255 = 11.8 → 16
    expect(rgbdScaleFor([Number.POSITIVE_INFINITY, 300, Number.NaN])).toBe(2);
    const values = [3000, 1500, 40, 255, 255, 255, 0.5, 0.25, 0.125];
    const scale = rgbdScaleFor(values);
    const bytes = encodeRGBD(values, undefined, scale);
    const out = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      decodeRGBD(bytes, i, out, scale);
      const max = Math.max(values[i * 3]!, values[i * 3 + 1]!, values[i * 3 + 2]!);
      // Precision is relative to the texel's brightest channel, with a floor that grows with the scale (dim texels of a bright atlas).
      for (let c = 0; c < 3; c++) expect(Math.abs(out[c]! - values[i * 3 + c]!)).toBeLessThanOrEqual(max * 0.012 + scale * 5e-4);
    }
    decodeRGBD(encodeRGBD([3000, 0, 0]), 0, out);
    expect(out[0]).toBeCloseTo(255, 0); // unscaled, it clips
  });
});

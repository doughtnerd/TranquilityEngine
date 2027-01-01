// ADR 0783 (T17): the ManyLights port on a recording device. Every quality builds; a view's frame records the chain,
// the grid and lists, sampling, the trace, shading and both filters in that order into the caller's encoder; the
// parameters it writes (tiles, tier settings, sample grid, the cut on the first frame and on a resize, last frame's size
// otherwise); outputs and counters are the same objects every frame; a steady frame makes nothing on the device.
import { describe, expect, it } from "vitest";
import { MANY_LIGHTS_TIERS, type ManyLightsLevel } from "../lights/manyLightRules";
import { createManyLights, LIGHT_THRESHOLD, NO_FAR_PLANE } from "./create";
import { REFERENCE_FRAMES } from "./reference";
import { fakeGpu } from "./fakeGpu.testSupport";
import type { ManyLightDescription, ManyLightsOptions, ManyLightsViewState } from "./index";
import { PARAMS, VIEW_FLAGS } from "./layout";
import { gridSize } from "./lightGrid";

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function light(x: number): ManyLightDescription {
  return { type: "point", position: [x, 1, 5], direction: [0, 0, 1], axisX: [1, 0, 0], axisY: [0, 1, 0], areaShape: "rectangle", width: 1, height: 1, range: 8, color: [10, 9, 8], spotAngle: 60, spotSoftness: 0.5, iesRow: -1, castShadows: true, sourceRadius: 0.05, shadowSoftness: 0.3, virtualMap: -1 };
}

function state(over: Partial<ManyLightsViewState> = {}): ManyLightsViewState {
  return { view: IDENTITY, inverseView: IDENTITY, previousClip: IDENTITY, width: 1280, height: 720, near: 0.1, far: 500, projectX: 1.2, projectY: 0.7, jitterX: 0.1, jitterY: -0.2, exposure: 0.5, cut: false, ...over };
}

function setup(quality: ManyLightsLevel = "medium", views = 2) {
  const gpu = fakeGpu();
  const textures: string[] = [];
  const options: ManyLightsOptions = {
    quality,
    maxWidth: 1920,
    maxHeight: 1080,
    views,
    rg11b10: true,
    textures: (w, h, label) => {
      textures.push(`${label} ${w}x${h}`);
      return { storage: { storage: label }, sampled: { sampled: label }, destroy() {} };
    },
  };
  const ml = createManyLights(gpu.device, gpu.commands, options);
  return { gpu, ml, textures };
}

const inputs = { depth: { t: "depth" }, normals: { t: "normals" }, reflectivity: { t: "refl" }, velocity: { t: "vel" }, version: 1 };

/** The last params upload's words. */
function params(gpu: ReturnType<typeof fakeGpu>): { u: (w: number) => number; f: (w: number) => number } {
  const words = gpu.commands.writes.filter((w) => w.buffer.label === "many lights params").at(-1)!.words;
  const f32 = new Float32Array(new Uint32Array(words).buffer);
  return { u: (w) => words[w]!, f: (w) => f32[w]! };
}

describe("createManyLights", () => {
  it("builds at every quality, with two rgba16float lighting textures per view at the largest size", () => {
    for (const q of ["low", "medium", "high"] as ManyLightsLevel[]) {
      const { ml, textures } = setup(q, 1);
      const v = ml.addView()!;
      expect(v).toBe(0);
      expect(textures).toEqual(["many lights diffuse 1920x1080", "many lights specular 1920x1080"]);
      expect(ml.outputs(v)).toEqual({ diffuse: { sampled: "many lights diffuse" }, specular: { sampled: "many lights specular" }, ratio: { sampled: "many lights diffuse" }, version: 1 });
      ml.dispose();
    }
  });
  it("copies the area lights' LTC tables once, as floats after one another, then marks them loaded (T23)", () => {
    const { gpu, ml } = setup("medium", 1);
    const ltc = () => gpu.commands.writes.filter((w) => w.buffer.label === "many lights LTC tables");
    expect(ltc()).toHaveLength(0); // zeros until then: area lights shade their diffuse only
    const texels = 64 * 64 * 4;
    const ltc1 = Array.from({ length: texels }, (_, i) => i / texels);
    const ltc2 = Array.from({ length: texels }, (_, i) => 2 + i / texels);
    expect(() => ml.setAreaTables(ltc1.slice(1), ltc2)).toThrow(/LTC tables/);
    ml.setAreaTables(ltc1, ltc2);
    ml.setAreaTables(ltc2, ltc1); // once only
    expect(ltc()).toHaveLength(1);
    const f = new Float32Array(new Uint32Array(ltc()[0]!.words).buffer);
    expect(f.length).toBe(2 * texels + 4);
    expect(f[1]).toBeCloseTo(ltc1[1]!, 6);
    expect(f[texels + 7]).toBeCloseTo(ltc2[7]!, 6);
    expect(f[2 * texels]).toBe(1);
    ml.dispose();
  });
  it("hands out views until full", () => {
    const { ml } = setup("low", 2);
    expect([ml.addView(), ml.addView(), ml.addView()]).toEqual([0, 1, null]);
    ml.removeView(0);
    expect(ml.addView()).toBe(0);
  });
  it("records a view's passes in order into the caller's encoder", () => {
    const { gpu, ml } = setup();
    ml.setLights([light(0), light(2)], 2);
    const v = ml.addView()!;
    ml.setView(v, state());
    const enc = gpu.encoder();
    ml.encodeView(enc, v, inputs);
    const pipelines = enc.log.filter((l) => l.startsWith("pipeline") || l.startsWith("clear"));
    expect(pipelines).toEqual([
      "pipeline main",
      ...Array.from({ length: 5 }, (_, k) => `pipeline reduce${k + 1}`),
      "clear many lights counters",
      "pipeline coarse",
      "pipeline grid0",
      "pipeline grid1",
      "pipeline grid2",
      "pipeline grid3",
      "pipeline lists",
      "pipeline main",
      "pipeline main",
      "pipeline main",
      "pipeline temporal",
      "pipeline spatial",
    ]);
  });
  it("with the frame's virtual maps: requests their pages after sampling, has them drawn, then traces them (T20)", () => {
    const { gpu, ml } = setup();
    ml.setLights([light(0), { ...light(2), virtualMap: 3 }], 2);
    const v = ml.addView()!;
    ml.setView(v, state());
    const enc = gpu.encoder();
    const b = (label: string) => ({ label, destroy() {} });
    const maps = {
      maps: b("vsm maps"),
      pageTable: b("vsm table"),
      lists: b("vsm lists"),
      items: b("vsm items"),
      requests: b("vsm requests"),
      staticPool: { pool: "static" },
      compositePool: { pool: "composite" },
      staticColumns: 16,
      compositeColumns: 8,
      localBias: 0.5,
      version: 1,
      drawPages: (e: typeof enc) => e.log.push("drawPages"),
    };
    ml.encodeView(enc, v, { ...inputs, virtualMaps: maps });
    const steps = enc.log.filter((l) => l.startsWith("pipeline") || l === "drawPages");
    const lists = steps.indexOf("pipeline lists");
    expect(steps.slice(lists + 1, lists + 6)).toEqual(["pipeline main", "pipeline main", "drawPages", "pipeline main", "pipeline main"]);
    // The request kernel binds the core's request mask; the trace binds the pools after the chain.
    expect(gpu.groups.some((g) => g.entries.some((e) => e.binding === 7 && (e.resource as { buffer?: unknown }).buffer === maps.requests))).toBe(true);
    const trace = gpu.groups.find((g) => g.entries.some((e) => e.binding === 11 && e.resource === maps.staticPool))!;
    expect(trace.entries.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    const words = gpu.commands.writes.filter((w) => w.buffer.label === "many lights vsm params").at(-1)!.words;
    expect([words[0], words[1], new Float32Array(new Uint32Array(words).buffer)[2]]).toEqual([16, 8, 0.5]);
    // Without them nothing requests and nothing draws pages.
    const plain = gpu.encoder();
    ml.setView(v, state());
    ml.encodeView(plain, v, inputs);
    expect(plain.log.filter((l) => l.startsWith("pipeline main")).length).toBe(steps.filter((l) => l.startsWith("pipeline main")).length - 1);
  });
  it("measures the lighting's energy after the filters only while asked, on the view's counters (§11)", () => {
    const { gpu, ml } = setup();
    ml.setLights([light(0)], 1);
    const v = ml.addView()!;
    ml.setView(v, state());
    const plain = gpu.encoder();
    ml.encodeView(plain, v, inputs);
    ml.setEnergy(v, true);
    ml.setView(v, state());
    const enc = gpu.encoder();
    ml.encodeView(enc, v, inputs);
    const passes = (e: typeof enc) => e.log.filter((l) => l.startsWith("pipeline"));
    expect(passes(enc)).toEqual([...passes(plain), "pipeline main"]);
    const energy = gpu.groups.at(-1)!;
    expect(energy.entries).toHaveLength(4);
    ml.setEnergy(v, false);
    ml.setView(v, state());
    const off = gpu.encoder();
    ml.encodeView(off, v, inputs);
    expect(passes(off)).toEqual(passes(plain));
  });
  it("hands the scene's distance field to the trace and the volume (T31)", () => {
    const grid = { columns: 160, rows: 90, slices: 64, start: 0.5, end: 100, anisotropy: 0.2, frame: 3 };
    const { gpu, ml } = setup("medium");
    ml.setLights([light(0)], 1);
    const v = ml.addView()!;
    ml.setView(v, state());
    const b = (label: string) => ({ label, destroy() {} });
    const field = { clipmaps: [{ k: 0 }, { k: 1 }, { k: 2 }, { k: 3 }], uniforms: b("field uniforms"), counters: b("field counters"), version: 1 };
    ml.encodeView(gpu.encoder(), v, { ...inputs, distanceField: field });
    ml.encodeVolume(gpu.encoder(), v, grid);
    const bound = gpu.groups.filter((g) => g.entries.some((e) => (e.resource as { buffer?: unknown }).buffer === field.counters));
    // The trace (after its chain at 6) and the volume (after its chain at 4).
    expect(bound.map((g) => g.entries.find((e) => e.resource === field.clipmaps[0])!.binding)).toEqual([7, 5]);
  });
  it("records the froxel volume after the view's passes, with its maps; none before them or on a tier without it (T27)", () => {
    const grid = { columns: 160, rows: 90, slices: 64, start: 0.5, end: 100, anisotropy: 0.2, frame: 3 };
    const { gpu, ml, textures } = setup("medium");
    ml.setLights([light(0)], 1);
    const v = ml.addView()!;
    ml.setView(v, state());
    expect(ml.encodeVolume(gpu.encoder(), v, grid)).toBeNull(); // not encoded this frame
    ml.encodeView(gpu.encoder(), v, inputs);
    const enc = gpu.encoder();
    const volume = ml.encodeVolume(enc, v, grid)!;
    expect(enc.log.filter((l) => l.startsWith("pipeline"))).toEqual(["pipeline grid", "pipeline main"]);
    expect(volume).toMatchObject({ columns: 80, rows: 45, slices: 32, version: 1 });
    expect(textures.at(-1)).toBe("many lights volume 480x270");
    expect(gpu.commands.writes.at(-1)!.buffer.label).toBe("many lights volume params");
    // The next frame wants its own encodeView first.
    ml.setView(v, state());
    expect(ml.encodeVolume(gpu.encoder(), v, grid)).toBeNull();
    const low = setup("low");
    const lv = low.ml.addView()!;
    low.ml.setView(lv, state());
    low.ml.encodeView(low.gpu.encoder(), lv, inputs);
    expect(low.ml.encodeVolume(low.gpu.encoder(), lv, grid)).toBeNull();
  });

  it("writes the view's parameters: tiles, the tier, the sample grid, the cut on the first frame", () => {
    for (const q of ["low", "medium", "high"] as ManyLightsLevel[]) {
      const { gpu, ml } = setup(q);
      ml.setLights([light(0), light(2), light(4)], 3);
      const v = ml.addView()!;
      ml.setView(v, state());
      ml.encodeView(gpu.encoder(), v, inputs);
      const p = params(gpu);
      const t = MANY_LIGHTS_TIERS[q];
      const g = gridSize(1280, 720);
      expect([p.f(PARAMS.SIZE), p.f(PARAMS.SIZE + 1), p.f(PARAMS.FAR), p.f(PARAMS.EXPOSURE), p.f(PARAMS.THRESHOLD)]).toEqual([1280, 720, 500, 0.5, Math.fround(LIGHT_THRESHOLD)]);
      expect([p.u(PARAMS.TILES_X), p.u(PARAMS.TILES_Y), p.u(PARAMS.LIST_TILES_X), p.u(PARAMS.LIGHT_COUNT)]).toEqual([g.tilesX, g.tilesY, g.listTilesX, 3]);
      expect([p.u(PARAMS.SAMPLES), p.u(PARAMS.SAMPLE_STRIDE), p.u(PARAMS.SCREEN_STEPS), p.u(PARAMS.GRID_LIGHTS), p.u(PARAMS.LIST_LIGHTS), p.u(PARAMS.CELL_LIGHTS)]).toEqual([t.samples, t.sampleStride, t.screenSteps, t.gridLights, t.listLights, t.cellLights]);
      expect([p.u(PARAMS.SAMPLE_WIDTH), p.u(PARAMS.SAMPLE_HEIGHT)]).toEqual([1280 / t.sampleStride, 720 / t.sampleStride]);
      expect(p.u(PARAMS.FLAGS)).toBe(VIEW_FLAGS.CUT | VIEW_FLAGS.DEPTH_SKIP);
    }
  });
  it("cuts on a camera cut and a resize, and otherwise reads last frame's size", () => {
    const { gpu, ml } = setup();
    const v = ml.addView()!;
    const frame = (s: ManyLightsViewState) => {
      ml.setView(v, s);
      ml.encodeView(gpu.encoder(), v, inputs);
      return params(gpu);
    };
    frame(state());
    let p = frame(state());
    expect(p.u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(0);
    expect(p.u(PARAMS.FRAME)).toBe(1);
    expect(frame(state({ cut: true })).u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(VIEW_FLAGS.CUT);
    p = frame(state({ width: 1000, height: 600 }));
    expect(p.u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(VIEW_FLAGS.CUT);
    expect([p.f(PARAMS.PREVIOUS_SIZE), p.f(PARAMS.PREVIOUS_SIZE + 1)]).toEqual([1000, 600]);
    p = frame(state({ width: 1000, height: 600 }));
    expect(p.u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(0);
    expect([p.f(PARAMS.PREVIOUS_SIZE), p.f(PARAMS.PREVIOUS_SIZE + 1)]).toEqual([1000, 600]);
  });
  it("tells each view how many lights went and came since its last frame: none when none did, after a cut or as the world's origin moves (K129)", () => {
    const { gpu, ml } = setup();
    const a = ml.addView()!, b = ml.addView()!;
    const frame = (v: typeof a, s: Partial<ManyLightsViewState> = {}) => {
      ml.setView(v, state(s));
      ml.encodeView(gpu.encoder(), v, inputs);
      const p = params(gpu);
      return [p.u(PARAMS.GONE), p.u(PARAMS.CAME)];
    };
    const at = (x: number) => ({ inverseView: [...IDENTITY.slice(0, 12), x, 0, 0, 1] });
    ml.setLights([light(0), light(2), light(4)], 3);
    expect([frame(a), frame(b)]).toEqual([[0, 0], [0, 0]]);
    ml.setLights([light(0), light(5)], 2);
    expect([frame(a), frame(b), frame(a)]).toEqual([[2, 1], [2, 1], [0, 0]]);
    ml.setLights([light(0)], 1);
    expect([frame(a, { cut: true }), frame(b)]).toEqual([[0, 0], [1, 0]]);
    // The origin moves a whole step of its grid: the camera and every light stand elsewhere, and none changed.
    ml.setLights([light(-1024)], 1);
    expect([frame(a, at(-1024)), frame(b, at(-1024))]).toEqual([[0, 0], [0, 0]]);
    ml.setLights([light(-1022)], 1);
    expect(frame(a, at(-1023))).toEqual([1, 1]);
  });
  it("gives a camera with no far plane the grid's default far", () => {
    const { gpu, ml } = setup();
    const v = ml.addView()!;
    ml.setView(v, state({ far: 0 }));
    ml.encodeView(gpu.encoder(), v, inputs);
    expect(params(gpu).f(PARAMS.FAR)).toBe(NO_FAR_PLANE);
  });
  it("refuses a viewport past its largest", () => {
    const { ml } = setup();
    const v = ml.addView()!;
    expect(() => ml.setView(v, state({ width: 2000 }))).toThrow(/passes/);
  });
  it("makes nothing on the device in a steady frame, and keeps its outputs and counters objects", () => {
    const { gpu, ml } = setup("high");
    const lights = [light(0), light(1), light(2)];
    const v = ml.addView()!;
    const outputs = ml.outputs(v);
    const counters = ml.counters(v);
    for (let f = 0; f < 2; f++) {
      ml.setLights(lights, 3);
      ml.setView(v, state());
      ml.encodeView(gpu.encoder(), v, inputs);
    }
    const made = gpu.made.length;
    for (let f = 0; f < 3; f++) {
      ml.setLights(lights, 3);
      ml.setView(v, state());
      ml.encodeView(gpu.encoder(), v, inputs);
    }
    expect(gpu.made.slice(made)).toEqual([]);
    expect(ml.outputs(v)).toBe(outputs);
    expect(ml.counters(v)).toBe(counters);
    // A new depth texture rebinds; nothing else is made.
    ml.setView(v, state());
    ml.encodeView(gpu.encoder(), v, { ...inputs, version: 2 });
    expect(new Set(gpu.made.slice(made))).toEqual(new Set(["createBindGroup"]));
  });

  describe("debug images and reference mode (T24)", () => {
    /** One frame of view `v`: its pipelines, in order. */
    const frame = (gpu: ReturnType<typeof fakeGpu>, ml: ReturnType<typeof setup>["ml"], v: number, s: ManyLightsViewState = state()) => {
      ml.setView(v, s);
      const enc = gpu.encoder();
      ml.encodeView(enc, v, inputs);
      return enc.log.filter((l) => l.startsWith("pipeline"));
    };
    const writesTo = (gpu: ReturnType<typeof fakeGpu>, label: string) => gpu.commands.writes.filter((w) => w.buffer.label === label).map((w) => w.words[0]);

    it("draws no image until a mode is asked for; then one pass after the filters, into a texture made once at the largest size", () => {
      const { gpu, ml, textures } = setup();
      const v = ml.addView()!;
      const plain = frame(gpu, ml, v);
      expect(ml.debugImage(v)).toBeNull();
      ml.setDebug(v, "trace");
      const shown = frame(gpu, ml, v);
      expect(shown).toEqual([...plain, "pipeline main"]);
      expect(textures).toContain("many lights debug 1920x1080");
      expect(ml.debugImage(v)).toEqual({ storage: "many lights debug" });
      // The image's pass binds the view's records, its newest history, the depth and the diffuse output, and writes the image.
      const debugGroups = gpu.groups.filter((g) => (g.entries[6]?.resource as { buffer?: { label: string } } | undefined)?.buffer?.label === "many lights debug mode");
      expect(debugGroups).toHaveLength(2); // one per history
      const group = debugGroups[0]!.entries;
      expect(group.map((e) => e.binding)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(group.slice(0, 7).map((e) => (e.resource as { buffer: { label: string } }).buffer.label)).toEqual(["many lights params", "many lights cells", "many lights samples", "many lights lists", "many lights raw lighting", "many lights history 0", "many lights debug mode"]);
      expect(group.slice(7).map((e) => e.resource)).toEqual([{ t: "depth" }, { storage: "many lights diffuse" }, { storage: "many lights debug" }]);
      ml.setDebug(v, null);
      expect(frame(gpu, ml, v)).toEqual(plain);
      expect(ml.debugImage(v)).toBeNull();
      expect(textures.filter((t) => t.startsWith("many lights debug"))).toHaveLength(1);
    });

    it("gives every mode its own number, uploaded only when it changes, and makes nothing on a steady frame", () => {
      const { gpu, ml } = setup();
      const v = ml.addView()!;
      const modes = ["complexity", "picked", "listed", "trace", "noisy", "history", "ratio"] as const;
      for (const m of modes) {
        ml.setDebug(v, m);
        frame(gpu, ml, v);
        frame(gpu, ml, v);
      }
      expect(writesTo(gpu, "many lights debug mode")).toEqual([0, 1, 2, 3, 4, 5, 6]);
      const made = gpu.made.length;
      for (let f = 0; f < 3; f++) frame(gpu, ml, v);
      expect(gpu.made.slice(made)).toEqual([]);
    });

    it("reads the history the filters wrote last: the two alternate frame by frame", () => {
      const { gpu, ml } = setup();
      const v = ml.addView()!;
      ml.setDebug(v, "history");
      const label = (g: { entries: { binding: number; resource: unknown }[] }, binding: number) => (g.entries.find((e) => e.binding === binding)!.resource as { buffer: { label: string } }).buffer.label;
      for (let f = 0; f < 4; f++) {
        ml.setView(v, state());
        const enc = gpu.encoder();
        const sets: { entries: { binding: number; resource: unknown }[] }[] = [];
        const begin = enc.beginComputePass;
        enc.beginComputePass = () => {
          const pass = begin();
          const set = pass.setBindGroup;
          pass.setBindGroup = (_i: number, g: unknown) => (sets.push(g as (typeof sets)[number]), set());
          return pass;
        };
        ml.encodeView(enc, v, inputs);
        // The temporal filter's group writes one history (binding 3); the image's pass, last, reads that one (binding 5).
        const temporal = sets.at(-3)!;
        expect(label(sets.at(-1)!, 5)).toBe(label(temporal, 3));
        expect(label(sets.at(-1)!, 5)).toBe(`many lights history ${(f + 1) % 2}`);
      }
      // Two groups were made (one per history), then reused: the frame's pass picks the newest.
      const debugGroups = gpu.groups.filter((g) => (g.entries[6]?.resource as { buffer?: { label: string } } | undefined)?.buffer?.label === "many lights debug mode");
      expect(debugGroups.map((g) => (g.entries[5]!.resource as { buffer: { label: string } }).buffer.label)).toEqual(["many lights history 0", "many lights history 1"]);
    });

    it("runs reference mode in place of the filters: sums reset on the first frame, then counted up to 64", () => {
      const { gpu, ml } = setup();
      const v = ml.addView()!;
      const plain = frame(gpu, ml, v);
      ml.setReference(v, true);
      const ref = frame(gpu, ml, v);
      expect(ref).toEqual([...plain.slice(0, -2), "pipeline main"]);
      expect(ml.counters(v).referenceFrames).toBe(1);
      for (let f = 0; f < 70; f++) frame(gpu, ml, v);
      expect(ml.counters(v).referenceFrames).toBe(REFERENCE_FRAMES);
      // The control word: reset on the first frame, then accumulate (uploaded only when it changes).
      expect(writesTo(gpu, "many lights reference control")).toEqual([1, 0]);
      const group = gpu.groups.at(-1)!.entries;
      expect(group.map((e) => (e.resource as { buffer?: { label: string } }).buffer?.label ?? e.resource)).toEqual(["many lights params", "many lights raw lighting", "many lights reference sums", "many lights reference control", { storage: "many lights diffuse" }, { storage: "many lights specular" }]);
    });

    it("starts the reference over when the camera moves at all or cuts, not when it holds still", () => {
      const { gpu, ml } = setup();
      const v = ml.addView()!;
      ml.setReference(v, true);
      for (let f = 0; f < 5; f++) frame(gpu, ml, v);
      expect(ml.counters(v).referenceFrames).toBe(5);
      const moved = [...IDENTITY];
      moved[12] = 0.001;
      frame(gpu, ml, v, state({ view: moved }));
      expect(ml.counters(v).referenceFrames).toBe(1);
      frame(gpu, ml, v, state({ view: moved }));
      expect(ml.counters(v).referenceFrames).toBe(2);
      frame(gpu, ml, v, state({ view: moved, cut: true }));
      expect(ml.counters(v).referenceFrames).toBe(1);
      expect(writesTo(gpu, "many lights reference control")).toEqual([1, 0, 1, 0, 1]);
    });

    it("goes back to the filters with a cut history when reference mode is turned off, and reads 0 frames", () => {
      const { gpu, ml } = setup();
      const v = ml.addView()!;
      const plain = frame(gpu, ml, v);
      ml.setReference(v, true);
      for (let f = 0; f < 3; f++) frame(gpu, ml, v);
      ml.setReference(v, false);
      expect(frame(gpu, ml, v)).toEqual(plain);
      expect(params(gpu).u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(VIEW_FLAGS.CUT);
      expect(ml.counters(v).referenceFrames).toBe(0);
      frame(gpu, ml, v);
      expect(params(gpu).u(PARAMS.FLAGS) & VIEW_FLAGS.CUT).toBe(0);
    });

    it("leaves other views alone", () => {
      const { gpu, ml } = setup();
      const a = ml.addView()!;
      const b = ml.addView()!;
      frame(gpu, ml, b);
      const plain = frame(gpu, ml, b);
      ml.setDebug(a, "ratio");
      ml.setReference(a, true);
      expect(frame(gpu, ml, b)).toEqual(plain);
      expect(ml.debugImage(b)).toBeNull();
      expect(ml.counters(b).referenceFrames).toBe(0);
    });
  });
});

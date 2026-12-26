// The World's scan for what the core frame cannot draw yet (`worldScan.ts`; ADR 0834, task F2), driven through its own
// interface: a scan allocates nothing once what it found was said, it reads the main view's post-processing as
// `resolvePostEffects` does (that function is the oracle: the scan reads the same rules without making its values), and
// a World claimed after `releaseWorld` is warned from nothing said.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel } from "../../../scene/models";
import { MeshRenderer } from "../../meshRenderer";
import { allocationsIn } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Environment, Fog, Light, PostProcessing, ReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { resolvePostEffects } from "../../postEffects";
import { SCAN_EVERY, WorldScan, WorldWarnings } from "./worldScan";

let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(() => {
  Graphics._apply(tier);
  Assets.clearSources();
  vi.restoreAllMocks();
});

/** The keys the scan says for the main view's post-processing and anti-aliasing. */
const VIEW_KEYS = new Set(["post", "depthOfField", "motionBlur", "ambientOcclusion", "ssr", "ssgi", "taa", "upscaling", "fxaa"]);

/** Settings that turn each effect on, off again by a value, or leave it off. */
const VARIANTS: Record<string, unknown>[] = [
  {},
  { bloom: true },
  { bloom: true, screenSpaceLensFlare: true },
  { screenSpaceLensFlare: true },
  { brightness: 0.5 },
  { hue: 10 },
  { temperature: 10 },
  { tint: -5 },
  { lut: "a.lut" },
  { lut: "a.lut", lutIntensity: 0 },
  { vignette: true },
  { depthOfField: true },
  { chromaticAberration: true },
  { motionBlur: true },
  { motionBlur: true, motionBlurIntensity: 0 },
  { screenSpaceReflections: true },
  { screenSpaceReflections: true, ssrIntensity: 0 },
  { screenSpaceGI: true },
  { screenSpaceGI: true, ssgiIntensity: 0 },
  { ambientOcclusion: true },
  { panini: true },
  { panini: true, paniniDistance: 0 },
  { filmGrain: "fine" },
  { filmGrain: "custom" },
  { filmGrain: "custom", filmGrainTexture: "grain.png" },
  { filmGrain: "large", filmGrainIntensity: 0 },
  { exposureMode: "automatic" },
  { exposureMode: "physical" },
];

/** The oracle: what the scan says for the main view, read from `resolvePostEffects`' answer as wave 1's scan read it. */
function expected(settings: PostProcessing | null, orthographic: boolean): string[] {
  const t = Graphics.tier;
  const effects = resolvePostEffects(settings, t, orthographic).composer;
  if (!effects) return [];
  const out: string[] = [];
  if (effects.bloom || effects.colorGrading || effects.lut || effects.vignette || effects.chromaticAberration || effects.autoExposure || effects.panini || effects.filmGrain || effects.sslf) out.push("post");
  if (effects.depthOfField) out.push("depthOfField");
  if (effects.motionBlur) out.push("motionBlur");
  if (effects.ambientOcclusion) out.push("ambientOcclusion");
  if (effects.ssr) out.push("ssr");
  if (effects.ssgi) out.push("ssgi");
  if (effects.antialias === "taa") {
    out.push("taa");
    if (t.upscaling !== "nativeAA") out.push("upscaling");
  }
  if (effects.antialias === "fxaa" || effects.antialias === "smaa") out.push("fxaa");
  return out.sort();
}

describe("the World's scan for what the core frame cannot draw yet (task F2)", () => {
  it("reads the main view's post-processing and anti-aliasing as resolvePostEffects does, on every tier and each with MSAA", () => {
    // Every default tier, and each again multisampled (where a view's graph keeps the lighting passes per camera).
    const graphics = defaultGraphics();
    graphics.tiers = [...graphics.tiers, ...graphics.tiers.map((t) => ({ ...t, name: `${t.name} MSAA`, antialias: "msaa" as const }))];
    Graphics._configure(graphics);
    const camera = GameObject.create("camera");
    const view = camera.addBehavior(Camera, { projection: "perspective" } as never);
    const post = camera.addBehavior(PostProcessing, {} as never);
    const fields = post as unknown as Record<string, unknown>;
    const defaults = new Map<string, unknown>();
    for (const v of VARIANTS) for (const key of Object.keys(v)) defaults.set(key, fields[key]);
    const world = World.require();
    let cases = 0;
    for (const name of Graphics.tiers) {
      Graphics._apply(name);
      for (const variant of VARIANTS) {
        for (const enabled of [true, false]) {
          for (const projection of ["perspective", "orthographic"] as const) {
            for (const [key, value] of defaults) fields[key] = value;
            Object.assign(fields, variant);
            post.enabled = enabled;
            view.projection = projection;
            const warnings = new WorldWarnings();
            new WorldScan(warnings).sync(world);
            const said = warnings.saidKeys().filter((k) => VIEW_KEYS.has(k)).sort();
            expect({ tier: name, variant, enabled, projection, said }).toEqual({ tier: name, variant, enabled, projection, said: expected(enabled ? post : null, projection === "orthographic") });
            cases++;
          }
        }
      }
    }
    expect(cases).toBe(Graphics.tiers.length * VARIANTS.length * 4);
    Graphics._configure(defaultGraphics());
  });

  it("allocates nothing in a steady scan of a World whose things were said", async () => {
    Graphics._apply("High");
    const add = (name: string, type: never, values: Record<string, unknown> = {}) => GameObject.create(name).addBehavior(type, values as never);
    add("sun", Light as never, { type: "directional", castShadows: true });
    add("lamp", Light as never, { type: "point" });
    add("environment", Environment as never, { map: "studio.env" });
    add("fog", Fog as never, { mode: "linear" });
    add("probe", ReflectionProbe as never);
    const camera = GameObject.create("camera");
    camera.addBehavior(Camera, { projection: "perspective" } as never);
    camera.addBehavior(PostProcessing, { bloom: true, vignette: true, filmGrain: "fine", ambientOcclusion: true } as never);
    const world = World.require();
    const warnings = new WorldWarnings();
    const scan = new WorldScan(warnings);
    for (let i = 0; i < SCAN_EVERY * 20; i++) scan.sync(world);
    expect(warnings.saidKeys()).toEqual(expect.arrayContaining(["sunShadows", "localLights", "environmentMap", "fog", "reflectionProbes", "post", "ambientOcclusion"]));
    // The scan goes on (not every key it can say is said), so every 30th sync below is a whole scan.
    expect(warnings.saidKeys().length).toBeLessThan(26);
    const sampled = await allocationsIn(/render\/(core\/frame\/(worldScan|cannotDraw)|postEffects)\.ts/, () => {
      for (let i = 0; i < SCAN_EVERY * 200; i++) scan.sync(world);
    }, { tries: 40 });
    expect(sampled).toEqual([]);
  });

  describe("cameras whose rectangles overlap (the core frame shares one set of targets between them)", () => {
    const camera = (name: string, x: number, y: number, w: number, h: number) => {
      const c = GameObject.create(name).addBehavior(Camera, {} as never);
      c.viewportPosition.set(x, y);
      c.viewportSize.set(w, h);
      return c;
    };
    const scanned = (scan: WorldScan, warnings: WorldWarnings, syncs = 1) => {
      for (let i = 0; i < syncs; i++) scan.sync(World.require());
      return warnings.hasSaid("overlappingCameras");
    };

    it("warns once for a minimap over a full-screen camera, in the design's words", () => {
      Graphics._apply("Low");
      camera("main", 0, 0, 1, 1);
      camera("minimap", 0.75, 0.75, 0.25, 0.25);
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      expect(scanned(scan, warnings, SCAN_EVERY * 3)).toBe(true);
      const said = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("overlapping rectangles"));
      expect(said).toHaveLength(1);
      expect(String(said[0]![0])).toContain("(task CM2: targets a camera when rectangles overlap)");
    });

    it("does not warn for split-screen cameras that only touch, and does for one that overlaps them", () => {
      Graphics._apply("Low");
      camera("left", 0, 0, 0.5, 1);
      camera("right", 0.5, 0, 0.5, 1);
      const warnings = new WorldWarnings();
      expect(scanned(new WorldScan(warnings), warnings)).toBe(false);
      camera("top", 0, 0, 0.5, 0.5).enabled = true;
      expect(scanned(new WorldScan(warnings), warnings)).toBe(true); // a quarter over the left half does overlap
    });

    it("does not count a disabled camera, and says one enabled or added after the first scan within the scan's period", () => {
      Graphics._apply("Low");
      camera("main", 0, 0, 1, 1);
      const overlay = camera("overlay", 0.2, 0.2, 0.5, 0.5);
      overlay.enabled = false;
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      expect(scanned(scan, warnings)).toBe(false);
      overlay.enabled = true;
      expect(scanned(scan, warnings, SCAN_EVERY - 1)).toBe(false); // between scans
      expect(scanned(scan, warnings)).toBe(true);
      const next = new WorldWarnings();
      const later = new WorldScan(next);
      scan.releaseWorld();
      camera("third", 0.9, 0.9, 0.1, 0.1);
      expect(scanned(later, next)).toBe(true);
    });
  });

  describe("vertex colours (meshBytes.ts sends the core none)", () => {
    /** A one-triangle glTF, with a COLOR_0 stream when `colours`. */
    const triangle = (colours: boolean): string => {
      const bin = new Uint8Array(36 + 48 + 8);
      bin.set(new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), 0);
      bin.set(new Uint8Array(new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]).buffer), 36);
      bin.set(new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), 84);
      const json = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [{ name: "Tri", mesh: 0 }],
        meshes: [{ name: "Tri", primitives: [{ attributes: colours ? { POSITION: 0, COLOR_0: 1 } : { POSITION: 0 }, indices: 2, material: 0 }] }],
        materials: [{ name: "Plain" }],
        accessors: [
          { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
          { bufferView: 1, componentType: 5126, count: 3, type: "VEC4" },
          { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
        ],
        bufferViews: [
          { buffer: 0, byteOffset: 0, byteLength: 36 },
          { buffer: 0, byteOffset: 36, byteLength: 48 },
          { buffer: 0, byteOffset: 84, byteLength: 6 },
        ],
        buffers: [{ uri: `data:application/octet-stream;base64,${Buffer.from(bin).toString("base64")}`, byteLength: bin.length }],
      };
      return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
    };

    const said = async (mesh: string, files: Record<string, unknown>): Promise<boolean> => {
      Graphics._apply("Low");
      Assets.addSource(Assets.fromObject(files));
      await loadModel(mesh);
      GameObject.create("drawn").addBehavior(MeshRenderer, { mesh } as never);
      const warnings = new WorldWarnings();
      new WorldScan(warnings).sync(World.require());
      return warnings.hasSaid("vertexColours");
    };

    it("warns once for a drawn mesh with a colour stream and a material that uses it, in the design's words", async () => {
      expect(await said("coloured.gltf", { "coloured.gltf": triangle(true) })).toBe(true);
      const said1 = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("vertex colours"));
      expect(said1).toHaveLength(1);
      expect(String(said1[0]![0])).toContain("(task CM3)");
    });

    it("says nothing for a mesh without colours", async () => {
      expect(await said("plain.gltf", { "plain.gltf": triangle(false) })).toBe(false);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("vertex colours"))).toHaveLength(0);
    });

    it("does not count a disabled renderer, and says one enabled later within the scan's period", async () => {
      Graphics._apply("Low");
      Assets.addSource(Assets.fromObject({ "coloured.gltf": triangle(true) }));
      await loadModel("coloured.gltf");
      const renderer = GameObject.create("drawn").addBehavior(MeshRenderer, { mesh: "coloured.gltf" } as never) as MeshRenderer;
      renderer.enabled = false;
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      scan.sync(World.require());
      expect(warnings.hasSaid("vertexColours")).toBe(false);
      renderer.enabled = true;
      for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
      expect(warnings.hasSaid("vertexColours")).toBe(false); // between scans
      scan.sync(World.require());
      expect(warnings.hasSaid("vertexColours")).toBe(true);
    });
  });

  it("forgets what was said when the World is let go, and says it again for the next", () => {
    Graphics._apply("Low");
    GameObject.create("probe").addBehavior(ReflectionProbe, {} as never);
    const warnings = new WorldWarnings();
    const scan = new WorldScan(warnings);
    for (let i = 0; i < SCAN_EVERY + 1; i++) scan.sync(World.require());
    expect(warnings.saidKeys()).toEqual(["reflectionProbes"]);
    expect(warnings.hasSaid("reflectionProbes")).toBe(true);
    scan.releaseWorld();
    expect(warnings.saidKeys()).toEqual([]);
    expect(warnings.hasSaid("reflectionProbes")).toBe(false);
    const next = new World("runtime", {}, { name: "next" });
    World._runIn(next, () => GameObject.create("probe").addBehavior(ReflectionProbe, {} as never));
    scan.sync(next); // the first sync after a release scans at once
    expect(warnings.saidKeys()).toEqual(["reflectionProbes"]);
    const said = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("reflection probes"));
    expect(said).toHaveLength(2);
  });
});

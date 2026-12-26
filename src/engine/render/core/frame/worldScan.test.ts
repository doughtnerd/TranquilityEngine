// The World's scan for what the core frame cannot draw yet (`worldScan.ts`; ADR 0834, task F2), driven through its own
// interface: a scan allocates nothing once what it found was said, it reads the main view's post-processing as
// `resolvePostEffects` does (that function is the oracle: the scan reads the same rules without making its values), and
// a World claimed after `releaseWorld` is warned from nothing said.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Color, Engine, GameObject, Material, SceneManager } from "../../../index";
import { loadModel, type ModelMesh } from "../../../scene/models";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { staticBlockRoute } from "../../staticBlocks";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Environment, Fog, Light, PostProcessing, ReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { resolvePostEffects } from "../../postEffects";
import { SCAN_EVERY, WorldScan, WorldWarnings } from "./worldScan";

/** Meshes a test says a reference holds (its model's data, as the import pipeline would have made it), by reference. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());

vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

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
  injected.clear();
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
    expect(warnings.saidKeys()).toEqual(expect.arrayContaining(["localLights", "environmentMap", "fog", "reflectionProbes", "post", "ambientOcclusion"]));
    // The scan goes on (not every key it can say is said), so every 30th sync below is a whole scan.
    expect(warnings.saidKeys().length).toBeLessThan(26);
    const sampled = await steadyAllocations(/render\/(core\/frame\/(worldScan|cannotDraw)|postEffects)\.ts/, () => scan.sync(world), { frames: SCAN_EVERY * 200, tries: 40 });
    expect(sampled).toEqual([]);
  });

  describe("cameras whose rectangles overlap (the core frame gives each its own targets: tasks V1, V1b)", () => {
    const camera = (name: string, x: number, y: number, w: number, h: number) => {
      const c = GameObject.create(name).addBehavior(Camera, {} as never);
      c.viewportPosition.set(x, y);
      c.viewportSize.set(w, h);
      return c;
    };

    it("says nothing for a minimap over a full-screen camera or a stack of picture-in-pictures", () => {
      Graphics._apply("Low");
      camera("main", 0, 0, 1, 1);
      camera("minimap", 0.75, 0.75, 0.25, 0.25);
      for (let i = 1; i <= 5; i++) camera(`inset ${i}`, 0.05 * i, 0.05 * i, 1 - 0.1 * i, 1 - 0.1 * i);
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.saidKeys()).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("overlapping"))).toHaveLength(0);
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
      expect(String(said1[0]![0])).toContain("(task D3′)");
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

  describe("lighting and renderer state the core does not draw yet (CM4, CM5)", () => {
    /** The warnings a scan of the World says after `syncs` syncs, by key. */
    const scanOnce = (syncs = 1): WorldWarnings => {
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < syncs; i++) scan.sync(World.require());
      return warnings;
    };
    /** The console lines that name `what`. */
    const lines = (what: string): string[] => vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).filter((l) => l.includes(what));
    const cube = (name = "drawn", values: Record<string, unknown> = {}): MeshRenderer => GameObject.create(name).addBehavior(MeshRenderer, { mesh: "builtin:cube", ...values } as never) as MeshRenderer;
    const light = (name: string, values: Record<string, unknown>): Light => GameObject.create(name).addBehavior(Light, values as never) as Light;

    afterEach(() => Material._resetShared());

    describe("the studio room's light (environmentRig.ts: lit materials without an environment map)", () => {
      it("is said once, in the table's words, for a World that draws a lit mesh with no Environment", () => {
        Graphics._apply("Low");
        cube();
        const warnings = scanOnce(SCAN_EVERY * 3);
        expect(warnings.hasSaid("studioLight")).toBe(true);
        expect(lines("studio room")).toEqual(["[myco] the core frame does not draw the studio room's light on lit materials when no environment map lights the World yet (task CM4); drawn without it."]);
      });

      it("is said for an Environment without a map, and not for one with a map, a sky, no intensity or a World with no mesh", () => {
        Graphics._apply("Low");
        const env = GameObject.create("environment").addBehavior(Environment, { map: "" } as never) as Environment;
        expect(scanOnce().hasSaid("studioLight")).toBe(false); // nothing drawn
        cube();
        expect(scanOnce().hasSaid("studioLight")).toBe(true);
        env.intensity = 0;
        expect(scanOnce().hasSaid("studioLight")).toBe(false); // the studio room at 0: no light
        env.intensity = 1;
        env.map = "room.hdr";
        const mapped = scanOnce();
        expect([mapped.hasSaid("studioLight"), mapped.hasSaid("environmentMap")]).toEqual([false, true]);
        env.map = "a.sky.json";
        expect(scanOnce().hasSaid("studioLight")).toBe(false); // the sky's bake lights it (the sky row's)
      });

      it("says a mesh added after the first scan within the scan's period", () => {
        Graphics._apply("Low");
        const warnings = new WorldWarnings();
        const scan = new WorldScan(warnings);
        scan.sync(World.require());
        cube();
        for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
        expect(warnings.hasSaid("studioLight")).toBe(false); // between scans
        scan.sync(World.require());
        expect(warnings.hasSaid("studioLight")).toBe(true);
      });
    });

    describe("lights the core lights differently", () => {
      it("says nothing of a sun that casts shadows on a tier with shadows (its cascades are drawn, task D7'), and a lamp's still", () => {
        Graphics._apply("High");
        Graphics.virtualShadows = false; // the cascades, not the virtual maps (their own row)
        try {
          expect(Graphics.tier.shadows).not.toBe("off");
          light("sun", { type: "directional", castShadows: true });
          const warnings = scanOnce();
          expect(warnings.saidKeys()).toEqual([]);
        } finally {
          Graphics.virtualShadows = true;
        }
        light("lamp", { type: "spot", castShadows: true });
        expect(scanOnce().hasSaid("localShadows")).toBe(true);
      });

      it("says a second enabled directional light once, in the table's words, and not one light, a point light or a disabled one", () => {
        Graphics._apply("Low");
        light("sun", { type: "directional" });
        light("lamp", { type: "point" });
        const moon = light("moon", { type: "directional" });
        moon.enabled = false;
        const warnings = new WorldWarnings();
        const scan = new WorldScan(warnings);
        scan.sync(World.require());
        expect(warnings.hasSaid("extraDirectionalLights")).toBe(false);
        expect(warnings.hasSaid("localLights")).toBe(true); // the point light: its own row
        moon.enabled = true;
        for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
        expect(warnings.hasSaid("extraDirectionalLights")).toBe(false); // between scans
        for (let i = 0; i < SCAN_EVERY * 2; i++) scan.sync(World.require());
        expect(lines("more than one directional light")).toEqual(["[myco] the core frame does not draw more than one directional light (it lights with the sun alone) yet (task CM4); drawn without it."]);
      });

      it("says light layers when a light the core lights with leaves out a drawn renderer's layer, once, in the table's words", () => {
        Graphics._apply("Low");
        const sun = light("sun", { type: "directional", cullingMask: ~(1 << 3) });
        const drawn = cube();
        expect(scanOnce().hasSaid("lightLayers")).toBe(false); // the renderer is on layer 0, which the sun lights
        drawn.node.layer = 3;
        expect(scanOnce(SCAN_EVERY * 2).hasSaid("lightLayers")).toBe(true);
        expect(lines("light layers")).toEqual(["[myco] the core frame does not draw light layers (a light's culling mask) yet (task CM4); drawn without it."]);
        sun.cullingMask = -1;
        light("ambient", { type: "ambient", cullingMask: 1 << 3 }); // lights layer 3 only: the renderer is on it
        expect(scanOnce().hasSaid("lightLayers")).toBe(false);
        light("lamp", { type: "point", cullingMask: 0 }); // a point light is not lit with (its own row)
        expect(scanOnce().hasSaid("lightLayers")).toBe(false);
        drawn.enabled = false;
        sun.cullingMask = 1;
        expect(scanOnce().hasSaid("lightLayers")).toBe(false); // a disabled renderer is not drawn
      });

      it("says lightmaps when a renderer draws with its scene's bake, and not without a bake entry", async () => {
        Graphics._apply("Low");
        const node = (id: string, components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, ...components] });
        const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const bake = { format: "myco.lightmaps@1", settings: {}, inputHash: "0123456789abcdef", atlases: [{ width: 64, height: 64, light: "light-0.png" }], renderers: { wall: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] } } };
        Assets.addSource(
          Assets.fromObject({
            "scenes/room.scene.json": { format: "myco.scene@5", nodes: [node("wall", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: false } }]), node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }])] },
            "scenes/room.lightmaps/lightmaps.json": bake,
            "scenes/room.lightmaps/light-0.png": png,
          }),
        );
        await SceneManager.load("scenes/room.scene.json");
        const warnings = new WorldWarnings();
        const scan = new WorldScan(warnings);
        scan.sync(World.require());
        expect(warnings.hasSaid("lightmaps")).toBe(false); // the wall has an entry but no Contribute GI; the prop no entry
        World.require()._componentsOfType(MeshRenderer).find((r) => r.node.name === "wall")!.contributeGI = true;
        for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
        expect(warnings.hasSaid("lightmaps")).toBe(false); // between scans
        scan.sync(World.require());
        expect(lines("lightmaps")).toEqual(["[myco] the core frame does not draw lightmaps (baked lights still light at runtime) yet (task CM4); drawn without it."]);
      });
    });

    describe("material changes worldRows.ts does not read", () => {
      const said = (): boolean => scanOnce().hasSaid("materialOverrides");

      it("says a property override once, in the table's words, the renderer's or a slot's, and nothing for a plain renderer", () => {
        Graphics._apply("Low");
        const drawn = cube("drawn", { materials: ["m/a.material.json"] });
        expect(said()).toBe(false);
        drawn.setMaterialProperty("color", Color.from("#ff0000"));
        expect(scanOnce(SCAN_EVERY * 2).hasSaid("materialOverrides")).toBe(true);
        expect(lines("material changes")).toEqual(["[myco] the core frame does not draw per-renderer and script material changes (material instances, shared Material values, property overrides) yet (task D21′); drawn without it."]);
        drawn.clearMaterialProperties();
        expect(said()).toBe(false);
        drawn.setMaterialProperty("roughness", 0.2, 1);
        expect(said()).toBe(true);
      });

      it("says a material instance that sets values, and a shared Material a script changed, but not an untouched instance", () => {
        Graphics._apply("Low");
        const drawn = cube("drawn", { material: "m/b.material.json" });
        const instance = drawn.getMaterialInstance(0);
        expect(said()).toBe(false); // a copy of the asset as it is: the core draws the same
        instance.setFloat("roughness", 0.1);
        expect(said()).toBe(true);
        const other = cube("other", { material: "m/c.material.json" });
        drawn.enabled = false;
        expect(said()).toBe(false);
        Material.shared("m/c.material.json").setColor("color", Color.from("#00ff00"));
        expect(said()).toBe(true);
        other.material = "m/d.material.json";
        const assigned = new Material("m/e.material.json");
        assigned.setFloat("metalness", 1);
        other.setSharedMaterial(2, assigned); // a slot past 0 extends the list
        expect(said()).toBe(true);
      });

      it("says one set after the first scan within the scan's period", () => {
        Graphics._apply("Low");
        const drawn = cube();
        const warnings = new WorldWarnings();
        const scan = new WorldScan(warnings);
        scan.sync(World.require());
        drawn.setMaterialProperty("metalness", 1);
        for (let i = 1; i < SCAN_EVERY; i++) scan.sync(World.require());
        expect(warnings.hasSaid("materialOverrides")).toBe(false);
        scan.sync(World.require());
        expect(warnings.hasSaid("materialOverrides")).toBe(true);
      });

      it("says a material variant once, in the table's words, and nothing without one", () => {
        Graphics._apply("Low");
        const drawn = cube();
        expect(scanOnce().hasSaid("materialVariants")).toBe(false);
        drawn.variant = "night";
        expect(scanOnce(SCAN_EVERY * 2).hasSaid("materialVariants")).toBe(true);
        expect(lines("material variants")).toEqual(["[myco] the core frame does not draw model material variants yet (task CM5); drawn without it."]);
      });
    });

    it("allocates nothing in a steady scan of a World with renderers and lights whose things are not all said", async () => {
      Graphics._apply("Low");
      light("sun", { type: "directional" });
      for (let i = 0; i < 20; i++) cube(`drawn ${i}`, { materials: ["m/a.material.json", ""] });
      GameObject.create("environment").addBehavior(Environment, { map: "room.hdr" } as never);
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.hasSaid("materialOverrides")).toBe(false); // the renderer walk runs every scan
      const sampled = await steadyAllocations(/render\/core\/frame\/(worldScan|cannotDraw)\.ts/, () => scan.sync(World.require()), { frames: SCAN_EVERY * 200, tries: 40 });
      expect(sampled).toEqual([]);
    });
  });

  describe("meshes, partition and LOD groups the core does not draw yet (D8b′, D14, D24)", () => {
    const NEW_KEYS = ["clusters", "impostors", "staticBlocks", "hlodProxies", "lodCrossfade", "morphTargets"];
    /** The keys among the six that a scan of the World says. */
    const newKeysSaid = (syncs = 1): string[] => {
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < syncs; i++) scan.sync(World.require());
      return warnings.saidKeys().filter((k) => NEW_KEYS.includes(k));
    };
    /** A drawn renderer on a model whose one mesh has `extra` (its LOD data or morph targets). */
    const drawnWith = (extra: Record<string, unknown>): void => {
      const mesh = { name: "m", data: { positions: new Float32Array(9), normals: null, uvs: null, indices: new Uint32Array([0, 1, 2]), groups: [] }, surfaces: [], ...extra };
      injected.set("fake.glb", [mesh]);
      GameObject.create("drawn").addBehavior(MeshRenderer, { mesh: "fake.glb" } as never);
    };
    const lodsOf = (more: Record<string, unknown>) => ({ levels: [], occluder: null, bounds: [0, 0, 0, 1, 1, 1], pixelError: 1, ...more });

    it("says nothing for a World holding none of the six", () => {
      Graphics._apply("High");
      drawnWith({ lods: lodsOf({}) });
      GameObject.create("group").addBehavior(LODGroup, { fade: "none" } as never);
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual([]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => /cluster|impostor|morph|static blocks|HLOD|crossfade/.test(String(c[0])))).toHaveLength(0);
    });

    it("says clusters once, for a drawn mesh with a cluster mesh", () => {
      Graphics._apply("Low");
      drawnWith({ lods: lodsOf({ clusters: { key: "k", mesh: {} } }) });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["clusters"]);
      const lines = vi.mocked(console.warn).mock.calls.map((c) => String(c[0])).filter((l) => l.includes("cluster-rendered meshes"));
      expect(lines).toEqual(["[myco] the core frame does not draw cluster-rendered meshes (virtualised geometry: the plain mesh and its LOD levels are drawn instead) yet (task D8b′); drawn without it."]);
    });

    it("says impostors once, for a drawn mesh whose model has a baked impostor", () => {
      Graphics._apply("Low");
      drawnWith({ lods: lodsOf({ impostor: { level: 1 } }) });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["impostors"]);
    });

    it("says morph targets once, for a drawn mesh that has some, and not for an empty list", () => {
      Graphics._apply("Low");
      drawnWith({ morphTargets: [] });
      expect(newKeysSaid()).toEqual([]);
      injected.clear();
      drawnWith({ morphTargets: [{ name: "smile", positions: null, normals: null }] });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["morphTargets"]);
    });

    it("says static blocks once, for a streamed cell's block (held or waiting for an apply half)", () => {
      Graphics._apply("Low");
      expect(newKeysSaid()).toEqual([]);
      const cell = { key: 7, header: { origin: [0, 0, 0] as const }, json: { statics: null }, draws: { words: new Uint32Array(0), floats: new Float32Array(0), rows: 0 } };
      staticBlockRoute(World.require()).blocks.show(cell, 1); // no apply half attached: the block waits
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["staticBlocks"]);
    });

    it("says HLOD proxies once, for a decoded proxy", () => {
      Graphics._apply("Low");
      const proxies = hlodProxiesOf(World.require());
      proxies.decoded.push(null);
      expect(newKeysSaid()).toEqual([]); // a proxy not decoded yet
      proxies.decoded.push({ header: {} as never, meshes: [] });
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["hlodProxies"]);
    });

    it("says LOD crossfade for an enabled group set to crossfade on a tier that allows it, and not otherwise", () => {
      const group = GameObject.create("group").addBehavior(LODGroup, {} as never) as LODGroup;
      Graphics._apply("Low");
      expect(Graphics.tier.lodCrossfade).toBe(false);
      expect(newKeysSaid()).toEqual([]);
      Graphics._apply("High");
      group.fade = "none";
      expect(newKeysSaid()).toEqual([]);
      group.fade = "crossfade";
      group.enabled = false;
      expect(newKeysSaid()).toEqual([]);
      group.enabled = true;
      expect(newKeysSaid(SCAN_EVERY * 2)).toEqual(["lodCrossfade"]);
    });

    it("says all six, and allocates nothing in a steady scan of a World holding none of them or a few", async () => {
      Graphics._apply("Low"); // crossfade is off on this tier: the group is looked at and not said
      drawnWith({ lods: lodsOf({}), morphTargets: [] });
      GameObject.create("group").addBehavior(LODGroup, {} as never);
      hlodProxiesOf(World.require()).decoded.push(null);
      const warnings = new WorldWarnings();
      const scan = new WorldScan(warnings);
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.saidKeys().filter((k) => NEW_KEYS.includes(k))).toEqual([]);
      const sampled = await steadyAllocations(/render\/core\/frame\/(worldScan|cannotDraw)\.ts/, () => scan.sync(World.require()), { frames: SCAN_EVERY * 200, tries: 40 });
      expect(sampled).toEqual([]);
      // Once each is held, the six are said (a World holding every one).
      injected.clear();
      drawnWith({ lods: lodsOf({ clusters: { key: "k", mesh: {} }, impostor: { level: 1 } }), morphTargets: [{ name: "a", positions: null, normals: null }] });
      Graphics._apply("High");
      staticBlockRoute(World.require()).blocks.show({ key: 1, header: { origin: [0, 0, 0] }, json: { statics: null }, draws: { words: new Uint32Array(0), floats: new Float32Array(0), rows: 0 } }, 1);
      hlodProxiesOf(World.require()).decoded.push({ header: {} as never, meshes: [] });
      for (let i = 0; i < SCAN_EVERY * 3; i++) scan.sync(World.require());
      expect(warnings.saidKeys().filter((k) => NEW_KEYS.includes(k)).sort()).toEqual([...NEW_KEYS].sort());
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
